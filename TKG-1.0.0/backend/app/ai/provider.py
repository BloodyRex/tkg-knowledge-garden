"""OpenAI-compatible Chat Completions 客户端 + 错误分类。

说明：计划里优先 `httpx.AsyncClient`，但本项目后端环境在离线状态下无法安装 httpx
（本机无网络）。这里用标准库 `urllib.request` + `asyncio.to_thread` 提供**同样的
异步接口**：调用方 `await chat_json(...)`，阻塞 IO 在线程池里跑，不卡事件循环。
接口被隔离在 `_post_json` 一个函数里，日后装好 httpx 只需替换它。
"""
from __future__ import annotations

import asyncio
import json
import logging
import socket
import urllib.error
import urllib.request
from typing import Any, Dict, Optional

from .config import AISettings, chat_completions_url

log = logging.getLogger("kg.ai")


class AIError(Exception):
    """AI 调用失败。message 面向用户，绝不含密钥。"""

    def __init__(self, code: str, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def _upstream_reason(detail: str) -> str:
    """从上游错误体里取一句可读原因，用于填空而不是整段抛给用户。"""
    if not detail:
        return ""
    try:
        data = json.loads(detail)
        msg = data.get("error", {}).get("message") if isinstance(data, dict) else None
        if not isinstance(msg, str):
            msg = data.get("message") if isinstance(data, dict) else None
        if isinstance(msg, str) and msg.strip():
            clean = " ".join(msg.split())[:120]
            return f" · {clean}"
    except (json.JSONDecodeError, AttributeError):
        pass
    clean = " ".join(detail.split())[:100]
    return f" · {clean}" if clean else ""


DEFAULT_FREE_MODEL = "nvidia/nemotron-3.5-lightning:free"
# 这些错误说明「不是你的问题，是这个模型对你不可用」，可以自动换个模型重试
RETRY_ON_MODEL_ERRORS = {"model_region_blocked", "model_unavailable", "model_not_found"}


def _looks_region_blocked(code: int, detail: str) -> bool:
    d = (detail or "").lower()
    return code == 403 and any(k in d for k in ("region", "地区", "country", "territory"))


def _looks_model_gone(code: int, detail: str) -> bool:
    d = (detail or "").lower()
    return code in (403, 404) and any(
        k in d
        for k in ("unavailable for free", "no longer available", "not available for free", "deprecat", "does not exist")
    )


def _fallback_model(settings: AISettings) -> str:
    """OpenRouter 上免费模型下架很频繁，失败时回退到内置可用的免费模型。"""
    if "openrouter.ai" not in (settings.base_url or ""):
        return ""
    return "" if settings.model == DEFAULT_FREE_MODEL else DEFAULT_FREE_MODEL


def _probe_openrouter_key(settings: AISettings) -> Dict[str, Any]:
    """OpenRouter 专用：GET /key 判断密钥类型。失败返回 {'__status': code} 或 {}。"""
    base = settings.base_url.rstrip("/")
    req = urllib.request.Request(f"{base}/key", method="GET")
    req.add_header("Authorization", f"Bearer {settings.api_key}")
    try:
        with urllib.request.urlopen(req, timeout=min(settings.timeout_s, 15)) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        return data.get("data", {}) if isinstance(data, dict) else {}
    except urllib.error.HTTPError as e:
        return {"__status": e.code}
    except Exception:  # 网络问题等，静默
        return {}


def diagnose_auth(settings: AISettings) -> str:
    """鉴权失败后的补充诊断。只对 OpenRouter 生效，其他厂商返回空串。"""
    if "openrouter.ai" not in (settings.base_url or ""):
        return ""
    info = _probe_openrouter_key(settings)
    status = info.get("__status")
    if status:
        return f"密钥校验接口返回 HTTP {status}：这个 Key 无效或已被撤销。"
    if info.get("is_management_key") or info.get("is_provisioning_key"):
        return (
            "该 Key 是 OpenRouter 的「管理/配置密钥（provisioning key）」，"
            "只能创建和管理其他密钥，不能调用推理接口。"
            "请到 openrouter.ai/settings/keys 新建一个普通 API Key，再填到这里。"
        )
    if info:
        return "Key 本身有效，但推理请求被拒绝：可能是余额不足、免费额度用尽、地区限制或内容策略限制。"
    return ""


MAX_MODELS = 2000  # 实际上不截断：OpenRouter 有 470+，本地接口 40KB 级可接受


def _get_json(url: str, api_key: str, timeout_s: float) -> Any:
    req = urllib.request.Request(url, method="GET")
    req.add_header("Authorization", f"Bearer {api_key}")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", errors="replace")[:400]
        except Exception:  # pragma: no cover
            pass
        reason = _upstream_reason(detail)
        if e.code in (401, 403):
            raise AIError("auth_failed", f"获取模型列表失败：鉴权失败（HTTP {e.code}{reason}）", 502) from e
        if e.code == 404:
            raise AIError("unsupported", f"该服务商不提供模型列表接口（HTTP 404{reason}）", 502) from e
        if e.code == 429:
            raise AIError("rate_limited", "获取模型列表被限流，请稍后重试", 429) from e
        raise AIError("http_error", f"获取模型列表失败（HTTP {e.code}{reason}）", 502) from e
    except (socket.timeout, TimeoutError) as e:
        raise AIError("timeout", f"获取模型列表超时（>{timeout_s:.0f}s）", 504) from e
    except urllib.error.URLError as e:
        raise AIError("network", f"无法连接 AI 服务：{e.reason}", 502) from e
    except OSError as e:  # pragma: no cover
        raise AIError("network", f"无法连接 AI 服务：{e}", 502) from e
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        raise AIError("bad_response", "模型列表不是合法 JSON", 502) from e


def _is_free(model: Dict[str, Any]) -> bool:
    if str(model.get("id", "")).endswith(":free"):
        return True
    pricing = model.get("pricing")
    if isinstance(pricing, dict):
        prompt = str(pricing.get("prompt", "")).strip()
        completion = str(pricing.get("completion", "")).strip()
        return prompt in ("0", "0.0") and completion in ("0", "0.0")
    return False


def normalize_models(data: Any) -> list:
    """把各家的 /models 响应统一成 [{id, name, context, free}]。"""
    raw = data.get("data") if isinstance(data, dict) else data
    if not isinstance(raw, list):
        raise AIError("bad_response", "模型列表格式异常（缺少 data 数组）", 502)
    out = []
    seen = set()
    for m in raw:
        if not isinstance(m, dict):
            continue
        mid = m.get("id") or m.get("name")
        if not isinstance(mid, str) or not mid.strip() or mid in seen:
            continue
        seen.add(mid)
        name = m.get("name") if isinstance(m.get("name"), str) and m.get("name").strip() else mid
        ctx = m.get("context_length") or m.get("context_window") or m.get("max_context_length")
        out.append({
            "id": mid.strip(),
            "name": name.strip(),
            "context": ctx if isinstance(ctx, int) else None,
            "free": _is_free(m),
        })
    out.sort(key=lambda x: x["id"].lower())
    return out[:MAX_MODELS]


def _list_models_sync(settings: AISettings) -> list:
    base = (settings.base_url or "").rstrip("/")
    if not base:
        raise AIError("not_configured", "尚未配置 Base URL", 503)
    return normalize_models(_get_json(f"{base}/models", settings.api_key, min(settings.timeout_s, 30)))


async def list_models(settings: AISettings) -> list:
    """拉取该服务商可用模型（OpenAI 兼容的 GET /models）。"""
    if not settings.enabled:
        raise AIError("disabled", "AI 功能已在配置中关闭", 503)
    if not settings.api_key:
        raise AIError("not_configured", "请先填写 API Key 再获取模型列表", 503)
    return await asyncio.to_thread(_list_models_sync, settings)


def _post_json(url: str, payload: Dict[str, Any], api_key: str, timeout_s: float) -> Dict[str, Any]:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST")
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Bearer {api_key}")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", errors="replace")[:400]
        except Exception:  # pragma: no cover
            pass
        reason = _upstream_reason(detail)
        if _looks_region_blocked(e.code, detail):
            raise AIError(
                "model_region_blocked",
                f"该模型在你当前网络所在地区不可用（HTTP {e.code}{reason}）。"
                f"这不是 Key 的问题：换一个模型（「AI 配置」有模型下拉），或开启/更换代理节点后再试。",
                502,
            ) from e
        if _looks_model_gone(e.code, detail):
            raise AIError(
                "model_unavailable",
                f"该模型已不可用（HTTP {e.code}{reason}）：免费额度取消或已下架。请在「AI 配置」换一个模型。",
                502,
            ) from e
        if e.code in (401, 403):
            raise AIError("auth_failed", f"AI 鉴权失败（HTTP {e.code}{reason}），请检查 API Key 是否正确/有权限", 502) from e
        if e.code == 404:
            raise AIError("model_not_found", f"AI 模型不存在或该账号不可用（HTTP 404{reason}），请检查模型名", 502) from e
        if e.code == 429:
            raise AIError("rate_limited", "AI 请求被限流，请稍后重试或降低频率", 429) from e
        if 500 <= e.code < 600:
            raise AIError("provider_error", f"AI 服务暂时不可用（HTTP {e.code}）", 502) from e
        raise AIError("http_error", f"AI 请求失败（HTTP {e.code}）{detail}", 502) from e
    except (socket.timeout, TimeoutError) as e:
        raise AIError("timeout", f"AI 请求超时（>{timeout_s:.0f}s），可缩短描述或稍后重试", 504) from e
    except urllib.error.URLError as e:
        raise AIError("network", f"无法连接 AI 服务：{e.reason}", 502) from e
    except OSError as e:  # pragma: no cover - 连接被拒等
        raise AIError("network", f"无法连接 AI 服务：{e}", 502) from e

    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        raise AIError("bad_response", "AI 服务返回的不是合法 JSON", 502) from e


def extract_json(text: str) -> Dict[str, Any]:
    """从模型输出里取出 JSON 对象（容忍 ``` 围栏与前后废话）。"""
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[-1]
        if cleaned.rstrip().endswith("```"):
            cleaned = cleaned.rstrip()[:-3]
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start < 0 or end <= start:
        raise AIError("invalid_json", "模型没有返回 JSON 对象，请重试", 502)
    try:
        data = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as e:
        raise AIError("invalid_json", "模型返回的 JSON 无法解析，请重试", 502) from e
    if not isinstance(data, dict):
        raise AIError("invalid_json", "模型返回的 JSON 不是对象", 502)
    return data


def _message_text(message: Dict[str, Any]) -> str:
    """兼容 content 为字符串 / 片段数组两种返回形态。"""
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict):
                piece = part.get("text") or part.get("content")
                if isinstance(piece, str):
                    parts.append(piece)
            elif isinstance(part, str):
                parts.append(part)
        return "".join(parts)
    return ""


async def chat_json(
    settings: AISettings, system: str, user: str, max_tokens: Optional[int] = None
) -> Dict[str, Any]:
    """调用模型并返回解析后的 JSON 对象。

    `max_tokens` 可按调用覆盖：一次性填多个字段时给多一点，单字段时给少一点（更快）。
    """
    if not settings.enabled:
        raise AIError("disabled", "AI 功能已在配置中关闭（KG_AI_ENABLED=0）", 503)
    if not settings.configured:
        raise AIError("not_configured", "AI 尚未配置：请设置 KG_AI_API_KEY（以及 KG_AI_MODEL）", 503)
    url = chat_completions_url(settings)
    if not url:
        raise AIError("not_configured", "AI 尚未配置：缺少 KG_AI_BASE_URL", 503)

    base_payload: Dict[str, Any] = {
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": 0.2,
        "max_tokens": max_tokens or settings.max_output_tokens,
        "stream": False,
    }
    # OpenRouter 上很多免费/推理模型会把额度全烧在思考过程上：显式关掉后
    # 实测同一模型 8.1s/空内容 → 1.4s/正常内容。需要思考过程时设 KG_AI_REASONING=1。
    import os as _os

    if "openrouter.ai" in (settings.base_url or "") and _os.environ.get("KG_AI_REASONING", "0") not in ("1", "true", "yes"):
        base_payload["reasoning"] = {"enabled": False}

    async def _once(model_name: str) -> Dict[str, Any]:
        payload = dict(base_payload, model=model_name)
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_post_json, url, payload, settings.api_key, settings.timeout_s),
                timeout=settings.timeout_s + 3,
            )
        except asyncio.TimeoutError:
            raise AIError(
                "timeout",
                f"AI 超过 {settings.timeout_s:.0f} 秒没有返回（免费模型排队时常见）。可以再点一次，或在「AI 配置」换一个更快的模型。",
                504,
            )

    log.info("ai request: provider=%s model=%s chars=%d", settings.provider, settings.model, len(user))
    try:
        data = await _once(settings.model)
    except AIError as err:
        alt = _fallback_model(settings)
        if (
            err.code in RETRY_ON_MODEL_ERRORS
            and alt
            and alt != settings.model
            and _os.environ.get("KG_AI_NO_FALLBACK") != "1"
        ):
            # 模型被地区限制/免费额度取消/下架：自动换内置可用模型重试一次，避免用户卡死
            log.warning("ai model fallback: %s -> %s（%s）", settings.model, alt, err.code)
            data = await _once(alt)
            data["__fallback_model"] = alt
        else:
            raise

    try:
        choice = data["choices"][0]
        message = choice["message"]
    except (KeyError, IndexError, TypeError) as e:
        reason = data.get("error", {}).get("message") if isinstance(data, dict) else None
        raise AIError("bad_response", f"AI 响应结构异常（缺少 choices/message）{('：' + str(reason)[:120]) if reason else ''}", 502) from e

    content = _message_text(message)
    if not content.strip():
        # 推理型模型会把 max_tokens 全部用在 reasoning 上，导致 content 为空
        reasoning = message.get("reasoning") or message.get("reasoning_content") or ""
        finish = choice.get("finish_reason") or ""
        used = (data.get("usage") or {}).get("completion_tokens") or 0
        if finish == "length" and reasoning:
            raise AIError(
                "truncated",
                f"这个模型是推理型：{used} 个输出 token 全用在思考上，没有余量写结果。"
                f"请在「AI 配置」把「最大输出」调到 4000 以上，或换一个非推理模型（如 deepseek-chat、gpt-4o-mini）。",
                502,
            )
        if finish == "length":
            raise AIError("truncated", f"输出被长度限制截断（finish_reason=length，已用 {used} token），请调大「最大输出」。", 502)
        if reasoning:
            raise AIError("empty_result", "模型只输出了思考过程，没有给出结果。请换非推理模型或调大「最大输出」。", 502)
        refusal = message.get("refusal")
        if isinstance(refusal, str) and refusal.strip():
            raise AIError("refused", f"模型拒绝了这个请求：{refusal[:120]}", 502)
        raise AIError("empty_result", "AI 返回了空内容，请重试或换一个模型", 502)
    result = extract_json(content)
    # 若发生过模型回退，标记实际回答的模型，供 /api/ai/test 提示用户改配置
    if isinstance(result, dict) and data.get("__fallback_model"):
        result["__fallback_model"] = data["__fallback_model"]
    return result
