"""AI provider 配置：环境变量优先，支持主流 OpenAI-compatible 服务。

设计取舍：
- **只做一种协议**（Chat Completions + JSON 输出），用「预设 + 覆盖」适配厂商。
  OpenAI / DeepSeek / Grok(xAI) / OpenRouter 原生兼容；Anthropic 提供
  OpenAI SDK 兼容层（`https://api.anthropic.com/v1`），因此同一套代码可用。
- 密钥只从环境变量读取，**不进前端、不进 Git、不进日志**；Phase 5 会把环境变量
  换成用户配置目录里的文件，读取入口仍在这里。
- 模型名会随厂商更新而变，预设只给一个可用起点，`KG_AI_MODEL` 永远可覆盖。
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Dict, Optional

# 预设：base_url + 建议模型。只作为起点，任何一项都能被环境变量覆盖。
PROVIDER_PRESETS: Dict[str, Dict[str, str]] = {
    "openai": {
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "label": "OpenAI",
    },
    "deepseek": {
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
        "label": "DeepSeek",
    },
    "grok": {
        "base_url": "https://api.x.ai/v1",
        "model": "grok-3-mini",
        "label": "Grok (xAI)",
    },
    "openrouter": {
        "base_url": "https://openrouter.ai/api/v1",
        # 默认用免费模型：gpt-4o-mini 等付费模型在部分网络/地区会 403（地区限制），
        # 免费模型里的 nvidia/nemotron-3.5-lightning 实测可用且不产生费用。
        "model": "nvidia/nemotron-3.5-lightning:free",
        "label": "OpenRouter",
    },
    "anthropic": {
        "base_url": "https://api.anthropic.com/v1",
        "model": "claude-3-5-sonnet-latest",
        "label": "Claude (Anthropic 兼容层)",
    },
    "custom": {"base_url": "", "model": "", "label": "自定义 OpenAI 兼容服务"},
}

DEFAULT_TIMEOUT_S = 30.0
DEFAULT_MAX_OUTPUT_TOKENS = 2400  # 推理型模型会先消耗思考 token，额度太小会导致 content 为空
DEFAULT_MAX_CONTEXT_CHARS = 6000


def _flag(name: str, default: bool = False) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, "") or default)
    except ValueError:
        return default


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, "") or default)
    except ValueError:
        return default


@dataclass
class AISettings:
    enabled: bool
    provider: str
    base_url: str
    model: str
    api_key: str = field(default="", repr=False)  # repr=False：永不进日志
    timeout_s: float = DEFAULT_TIMEOUT_S
    max_output_tokens: int = DEFAULT_MAX_OUTPUT_TOKENS
    max_context_chars: int = DEFAULT_MAX_CONTEXT_CHARS

    @property
    def configured(self) -> bool:
        return bool(self.enabled and self.base_url and self.model and self.api_key)

    def public(self) -> dict:
        """给前端的视图：绝不包含密钥。"""
        return {
            "enabled": self.enabled,
            "configured": self.configured,
            "provider": self.provider,
            "model": self.model,
            "base_url_host": self.base_url.split("//")[-1].split("/")[0] if self.base_url else "",
        }


def load_settings() -> AISettings:
    """每次调用都重新读取环境变量（测试与热改配置都更方便）。"""
    provider = (os.getenv("KG_AI_PROVIDER") or "openai").strip().lower()
    preset = PROVIDER_PRESETS.get(provider, PROVIDER_PRESETS["custom"])
    base_url = (os.getenv("KG_AI_BASE_URL") or preset["base_url"]).strip().rstrip("/")
    model = (os.getenv("KG_AI_MODEL") or preset["model"]).strip()
    # 常见兼容写法：有些部署只设置 OPENAI_API_KEY
    api_key = (os.getenv("KG_AI_API_KEY") or "").strip()
    enabled = _flag("KG_AI_ENABLED", True)
    return AISettings(
        enabled=enabled,
        provider=provider,
        base_url=base_url,
        model=model,
        api_key=api_key,
        timeout_s=_float("KG_AI_TIMEOUT_S", DEFAULT_TIMEOUT_S),
        max_output_tokens=_int("KG_AI_MAX_OUTPUT_TOKENS", DEFAULT_MAX_OUTPUT_TOKENS),
        max_context_chars=_int("KG_AI_MAX_CONTEXT_CHARS", DEFAULT_MAX_CONTEXT_CHARS),
    )


def chat_completions_url(settings: AISettings) -> str:
    """兼容 base_url 带不带 `/v1` 两种写法。"""
    if not settings.base_url:
        return ""
    base = settings.base_url.rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return f"{base}/chat/completions"


def example_env() -> str:
    """生成 .env.example 内容（不含真实密钥）。"""
    lines = [
        "# AI 辅助知识管理配置（Phase 4）",
        "# 复制为 .env（已在 .gitignore 中）或直接 set 环境变量。",
        "KG_AI_ENABLED=1",
        "# 可选：openai | deepseek | grok | openrouter | anthropic | custom",
        "KG_AI_PROVIDER=deepseek",
        "# 留空则使用预设；自定义服务必须填写",
        "KG_AI_BASE_URL=",
        "KG_AI_MODEL=",
        "KG_AI_API_KEY=sk-xxxx",
        "KG_AI_TIMEOUT_S=30",
        "KG_AI_MAX_OUTPUT_TOKENS=2400",
        "KG_AI_MAX_CONTEXT_CHARS=6000",
    ]
    return "\n".join(lines) + "\n"
