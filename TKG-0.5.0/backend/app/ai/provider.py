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
from typing import Any, Dict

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


async def chat_json(settings: AISettings, system: str, user: str) -> Dict[str, Any]:
    """调用模型并返回解析后的 JSON 对象。"""
    if not settings.enabled:
        raise AIError("disabled", "AI 功能已在配置中关闭（KG_AI_ENABLED=0）", 503)
    if not settings.configured:
        raise AIError("not_configured", "AI 尚未配置：请设置 KG_AI_API_KEY（以及 KG_AI_MODEL）", 503)
    url = chat_completions_url(settings)
    if not url:
        raise AIError("not_configured", "AI 尚未配置：缺少 KG_AI_BASE_URL", 503)

    payload = {
        "model": settings.model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": 0.2,
        "max_tokens": settings.max_output_tokens,
        "stream": False,
    }
    log.info("ai request: provider=%s model=%s chars=%d", settings.provider, settings.model, len(user))
    data = await asyncio.to_thread(_post_json, url, payload, settings.api_key, settings.timeout_s)

    try:
        content = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as e:
        raise AIError("bad_response", "AI 响应结构异常（缺少 choices/message）", 502) from e
    if not isinstance(content, str) or not content.strip():
        raise AIError("bad_response", "AI 返回了空内容", 502)
    return extract_json(content)
