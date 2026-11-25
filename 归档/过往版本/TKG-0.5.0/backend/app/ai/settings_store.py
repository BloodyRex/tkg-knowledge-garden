"""AI 配置的持久化覆盖层（Phase 4 追加：让用户在前端直接填写）。

分层优先级：**配置文件 > 环境变量 > 厂商预设**。

- 配置文件位置：`<DATA_DIR>/config/ai.json`。Phase 5 把 DATA_DIR 指到用户目录后，
  配置自然跟着用户数据走，不落在安装目录。
- 密钥只存在这个文件里，权限尽量收紧，永不返回给前端（只给 has_api_key + 末 4 位）。
- 环境变量仍然有效：文件里没有的字段才回落，老用户 `.env` 的用法不破坏。
"""
from __future__ import annotations

import json
import logging
import os
from dataclasses import replace
from pathlib import Path
from typing import Any, Dict, Optional

from ..config import DATA_DIR
from .config import (
    DEFAULT_MAX_CONTEXT_CHARS,
    DEFAULT_MAX_OUTPUT_TOKENS,
    DEFAULT_TIMEOUT_S,
    PROVIDER_PRESETS,
    AISettings,
    load_settings,
)

log = logging.getLogger("kg.ai")

CONFIG_DIR = DATA_DIR / "config"
SETTINGS_FILE = CONFIG_DIR / "ai.json"

# 允许通过配置文件覆盖的字段
EDITABLE = ("enabled", "provider", "base_url", "model", "api_key", "timeout_s", "max_output_tokens", "max_context_chars")


def read_overrides() -> Dict[str, Any]:
    if not SETTINGS_FILE.exists():
        return {}
    try:
        data = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as e:
        log.error("AI 配置读取失败（已忽略，回落到环境变量）: %s", e)
        return {}
    if not isinstance(data, dict):
        return {}
    return {k: data[k] for k in EDITABLE if k in data}


def write_overrides(patch: Dict[str, Any]) -> Dict[str, Any]:
    """合并写入。`clear_api_key=True` 时删除密钥。"""
    current = read_overrides()
    clear_key = bool(patch.pop("clear_api_key", False))
    for key in EDITABLE:
        if key not in patch:
            continue
        value = patch[key]
        if key == "api_key":
            if value:  # 空字符串视为「不修改」，避免误清
                current["api_key"] = str(value).strip()
            continue
        if value is None:
            current.pop(key, None)
            continue
        current[key] = value
    if clear_key:
        current.pop("api_key", None)

    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(current, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, SETTINGS_FILE)
    try:  # 尽力收紧权限（Windows 上意义有限，Linux 上 600）
        os.chmod(SETTINGS_FILE, 0o600)
    except OSError:  # pragma: no cover
        pass
    log.info("AI 配置已更新（字段: %s）", ", ".join(sorted(current)))
    return current


def effective_settings(extra_patch: Optional[Dict[str, Any]] = None) -> AISettings:
    """环境变量打底，配置文件覆盖。

    `extra_patch` 用于「测试连接」：把表单里还没保存的值临时叠上来，**不落盘**。
    """
    base = load_settings()
    ov = read_overrides()
    if extra_patch:
        clean = {k: v for k, v in extra_patch.items() if k in EDITABLE and v not in (None, "")}
        ov = {**ov, **clean}
    if not ov:
        return base

    provider = str(ov.get("provider") or base.provider).strip().lower()
    preset = PROVIDER_PRESETS.get(provider, PROVIDER_PRESETS["custom"])
    # 用户显式填了 base_url/model 就用；只换 provider 时取该 provider 的预设
    base_url = str(ov.get("base_url") or "").strip()
    if not base_url:
        base_url = preset["base_url"] if "provider" in ov else (base.base_url or preset["base_url"])
    model = str(ov.get("model") or "").strip()
    if not model:
        model = preset["model"] if "provider" in ov else (base.model or preset["model"])

    return replace(
        base,
        enabled=bool(ov.get("enabled", base.enabled)),
        provider=provider,
        base_url=base_url.rstrip("/"),
        model=model,
        api_key=str(ov.get("api_key", base.api_key) or ""),
        timeout_s=float(ov.get("timeout_s") or DEFAULT_TIMEOUT_S),
        max_output_tokens=int(ov.get("max_output_tokens") or DEFAULT_MAX_OUTPUT_TOKENS),
        max_context_chars=int(ov.get("max_context_chars") or DEFAULT_MAX_CONTEXT_CHARS),
    )


def _key_hint(api_key: str) -> str:
    if not api_key:
        return ""
    tail = api_key[-4:] if len(api_key) >= 4 else ""
    return f"••••{tail}" if tail else "••••"


def settings_view(settings: Optional[AISettings] = None) -> Dict[str, Any]:
    """给前端的视图：**绝不含完整密钥**。"""
    s = settings or effective_settings()
    ov = read_overrides()
    return {
        "enabled": s.enabled,
        "configured": s.configured,
        "provider": s.provider,
        "base_url": s.base_url,
        "model": s.model,
        "has_api_key": bool(s.api_key),
        "api_key_hint": _key_hint(s.api_key),
        "timeout_s": s.timeout_s,
        "max_output_tokens": s.max_output_tokens,
        "max_context_chars": s.max_context_chars,
        "source": "file" if ov else ("env" if s.api_key else "none"),
        "providers": [
            {"id": pid, "label": p["label"], "base_url": p["base_url"], "model": p["model"]}
            for pid, p in PROVIDER_PRESETS.items()
        ],
    }
