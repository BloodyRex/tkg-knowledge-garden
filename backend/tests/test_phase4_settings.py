"""Phase 4 追加：AI 配置持久化 + 连通性测试（进程内，mock 模型，不联网）。

验证：配置落盘位置、密钥掩码、密钥更新语义、provider 预设、优先级（文件>环境>预设）、
/ai/test 四分支、Pydantic 校验、文件字段白名单。

运行：.venv/Scripts/python.exe tests/test_phase4_settings.py
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_TMP = tempfile.TemporaryDirectory()
DATA_ROOT = Path(_TMP.name) / "data"
os.environ["KG_DATA_DIR"] = str(DATA_ROOT)
for _k in [k for k in os.environ if k.startswith("KG_AI_")]:
    os.environ.pop(_k)

from app import api  # noqa: E402
from app.ai import settings_store  # noqa: E402
from app.ai.provider import AIError  # noqa: E402
from app.ai.schemas import AISettingsUpdate  # noqa: E402

CFG = Path(settings_store.SETTINGS_FILE)
ok = 0
fail = 0


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def put(**kw):
    return api.ai_put_settings(AISettingsUpdate(**kw))


def section(title: str) -> None:
    print()
    print(title)


def main() -> int:
    section("① 初始状态（无配置文件）")
    view = api.ai_get_settings()
    check("source=none", view.source == "none", view.source)
    check("未配置", view.configured is False)
    check("默认 openai 预设", view.provider == "openai" and view.model == "gpt-4o-mini", view.model)
    check(
        "预设齐全",
        {p["id"] for p in view.providers} >= {"openai", "deepseek", "grok", "openrouter", "anthropic", "custom"},
        str(sorted(p["id"] for p in view.providers)),
    )

    section("② 保存后立即生效")
    v = put(provider="deepseek", api_key="sk-test-abcd1234efgh", model="deepseek-chat")
    check("配置文件落盘", CFG.exists(), str(CFG))
    check("落在 DATA_DIR/config 下", str(DATA_ROOT) in str(CFG))
    check("已配置", v.configured is True)
    check("base_url 取 deepseek 预设", v.base_url == "https://api.deepseek.com/v1", v.base_url)
    check("source=file", v.source == "file", v.source)
    check("掩码只露末 4 位", v.api_key_hint == "••••efgh", v.api_key_hint)
    check("视图不含完整密钥", "sk-test-abcd1234efgh" not in json.dumps(v.model_dump(), ensure_ascii=False))
    check("status 立即变已配置", api.ai_status().configured is True)

    section("③ 密钥更新语义")
    v = put(model="deepseek-reasoner")
    check("不提交 api_key 保留原密钥", v.has_api_key is True and v.api_key_hint == "••••efgh")
    v = put(api_key="")
    check("空字符串不清除密钥", v.has_api_key is True)
    v = put(api_key="sk-second-key-9999")
    check("新密钥覆盖", v.api_key_hint == "••••9999")
    v = put(clear_api_key=True)
    check("clear_api_key 清除", v.has_api_key is False and v.configured is False)

    section("④ provider 切换与手填优先")
    # 语义：文件里显式存过 model 就以它为准（前端表单总是连同 model 一起提交）；
    # 只换 provider 且未指定 model 时，取该厂商预设。
    CFG.unlink(missing_ok=True)
    v = put(provider="grok", api_key="sk-x-1111")
    check(
        "只换 provider 取 grok 预设",
        v.base_url == "https://api.x.ai/v1" and v.model == "grok-3-mini",
        f"{v.base_url} {v.model}",
    )
    v = put(base_url="http://127.0.0.1:11434/v1", model="qwen2.5:7b", provider="custom")
    check("手填 base_url/model 优先", v.base_url == "http://127.0.0.1:11434/v1" and v.model == "qwen2.5:7b")

    section("⑤ 优先级：文件 > 环境变量")
    os.environ["KG_AI_PROVIDER"] = "openai"
    os.environ["KG_AI_MODEL"] = "gpt-4o-mini"
    os.environ["KG_AI_API_KEY"] = "sk-from-env"
    eff = settings_store.effective_settings()
    check("文件里的 provider 胜出", eff.provider == "custom", eff.provider)
    check("文件里的 model 胜出", eff.model == "qwen2.5:7b", eff.model)
    check("文件里的 key 胜出", eff.api_key.endswith("1111"))
    CFG.unlink(missing_ok=True)
    eff2 = settings_store.effective_settings()
    check("删文件后回落环境变量", eff2.provider == "openai" and eff2.api_key == "sk-from-env", eff2.provider)
    for _k in [k for k in os.environ if k.startswith("KG_AI_")]:
        os.environ.pop(_k)

    section("⑥ /ai/test 四分支")
    r = asyncio.run(api.ai_test())
    check("未配置 → not_configured", r.ok is False and r.code == "not_configured", r.message)

    put(provider="deepseek", api_key="sk-test-abcd1234efgh")
    os.environ["KG_AI_ENABLED"] = "0"
    r = asyncio.run(api.ai_test())
    check("已关闭 → disabled", r.ok is False and r.code == "disabled", r.message)
    os.environ.pop("KG_AI_ENABLED")

    async def fake_ok(settings, system, user):
        return {"ok": True}

    async def fake_fail(settings, system, user):
        raise AIError("auth_failed", "AI 鉴权失败，请检查 API Key 是否正确/有权限", 502)

    original = api.chat_json
    api.chat_json = fake_ok
    r = asyncio.run(api.ai_test())
    check("成功带延迟", r.ok is True and r.provider == "deepseek" and r.latency_ms >= 0, r.message)
    api.chat_json = fake_fail
    r = asyncio.run(api.ai_test())
    check("鉴权失败 → code 透传", r.ok is False and r.code == "auth_failed", r.message)
    check("失败信息不含密钥", "sk-test-abcd1234efgh" not in r.message)
    api.chat_json = original

    section("⑦ Pydantic 校验")
    for bad in ({"timeout_s": 1}, {"max_output_tokens": 10}, {"model": "x" * 300}, {"max_context_chars": 100}):
        try:
            AISettingsUpdate(**bad)
            check(f"拒绝非法值 {list(bad)[0]}", False)
        except Exception:
            check(f"拒绝非法值 {list(bad)[0]}", True)

    section("⑧ 配置文件字段白名单")
    put(provider="openai", api_key="sk-secret-until-the-end")
    raw = json.loads(CFG.read_text(encoding="utf-8"))
    check("密钥存在于本地配置文件", raw.get("api_key") == "sk-secret-until-the-end")
    check("只有白名单字段", set(raw) <= set(settings_store.EDITABLE), str(sorted(raw)))

    print()
    print(f"结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
