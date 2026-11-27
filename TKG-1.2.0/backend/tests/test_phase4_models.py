"""Phase 4 追加：模型列表接口的解析逻辑（纯函数，不联网）。

运行：.venv/Scripts/python.exe tests/test_phase4_models.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.ai.config import AISettings  # noqa: E402
from app.ai.provider import AIError, list_models, normalize_models  # noqa: E402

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


def settings(**kw) -> AISettings:
    base = dict(
        enabled=True,
        provider="openrouter",
        base_url="https://openrouter.ai/api/v1",
        model="m",
        api_key="sk-test",
        timeout_s=30.0,
        max_output_tokens=1200,
        max_context_chars=6000,
    )
    base.update(kw)
    return AISettings(**base)


def main() -> int:
    print()
    print("① OpenAI 风格：只有 id")
    got = normalize_models({"data": [{"id": "b-model"}, {"id": "a-model"}]})
    check("按 id 排序", [x["id"] for x in got] == ["a-model", "b-model"], str([x["id"] for x in got]))
    check("缺 name 时回落 id", got[0]["name"] == "a-model")
    check("非免费", got[0]["free"] is False)

    print()
    print("② OpenRouter 风格：name / context_length / pricing")
    got = normalize_models(
        {
            "data": [
                {
                    "id": "nvidia/nemotron-3.5-lightning:free",
                    "name": "NVIDIA: Nemotron 3.5 Lightning (free)",
                    "context_length": 1000000,
                    "pricing": {"prompt": "0", "completion": "0"},
                },
                {
                    "id": "openai/gpt-x",
                    "name": "OpenAI: GPT-X",
                    "context_length": 128000,
                    "pricing": {"prompt": "0.000003", "completion": "0.000012"},
                },
            ]
        }
    )
    by_id = {x["id"]: x for x in got}
    target = by_id["nvidia/nemotron-3.5-lightning:free"]
    check("name 保留", target["name"].startswith("NVIDIA"), target["name"])
    check("context 保留", target["context"] == 1000000, str(target["context"]))
    check(":free 后缀识别为免费", target["free"] is True)
    check("pricing=0 识别为免费", by_id["openai/gpt-x"]["free"] is False)

    print()
    print("③ 脏数据与去重")
    got = normalize_models(
        {
            "data": [
                {"id": "dup"},
                {"id": "dup"},
                {"id": ""},
                {"name": "no-id-but-name"},
                "not-a-dict",
                {"id": "  padded  "},
            ]
        }
    )
    ids = [x["id"] for x in got]
    check("去重", ids.count("dup") == 1, str(ids))
    check("丢弃空 id 与非 dict", "" not in ids and len(ids) == 3, str(ids))
    check("id 去空白", "padded" in ids, str(ids))
    check("没有 id 时用 name 兜底", "no-id-but-name" in ids, str(ids))

    print()
    print("④ 顶层直接是数组也能解析")
    got = normalize_models([{"id": "x"}, {"id": "y"}])
    check("数组响应", [x["id"] for x in got] == ["x", "y"], str([x["id"] for x in got]))

    print()
    print("⑤ 结构异常与前置条件")
    for bad in ({"data": "nope"}, {}, 42):
        try:
            normalize_models(bad)
            check(f"拒绝 {type(bad).__name__}", False)
        except AIError as e:
            check(f"拒绝异常结构 {type(bad).__name__}", e.code == "bad_response", e.code)

    try:
        asyncio.run(list_models(settings(api_key="")))
        check("无 Key 时不发请求", False)
    except AIError as e:
        check("无 Key 时直接拒绝", e.code == "not_configured", e.code)

    try:
        asyncio.run(list_models(settings(enabled=False)))
        check("关闭时不发请求", False)
    except AIError as e:
        check("关闭时直接拒绝", e.code == "disabled", e.code)

    print()
    print(f"结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
