"""Phase 4 AI 层测试（进程内，mock 模型，不消耗真实 API；不触碰正式知识库）。

覆盖：
1. 未配置 / 已关闭时明确报错，且不发起任何网络请求
2. 正常结构化响应解析
3. 虚构 domain / parent / relation 被过滤并给出 warnings
4. 跨领域父节点被拒绝；自引用与重复关联被过滤
5. generate / expand / refine；expand 无原文时降级为 generate
6. 长度上限截断
7. AI 不写库（节点数与 Markdown 文件数不变）
8. JSON 提取鲁棒性；密钥不进入 repr / 错误信息

运行：.venv/Scripts/python.exe tests/test_phase4_ai.py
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

from app import config, frontmatter  # noqa: E402
from app.ai import provider, service  # noqa: E402
from app.ai.config import load_settings  # noqa: E402
from app.ai.provider import AIError  # noqa: E402
from app.ai.schemas import DescribeRequest, PlacementRequest  # noqa: E402
from app.repository import MarkdownRepository  # noqa: E402
from app.store import Store  # noqa: E402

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


DOMAINS = [
    {"id": "all", "label": "全部领域", "color": "#555b60"},
    {"id": "natural-science", "label": "自然科学", "color": "#0F8A5F"},
    {"id": "life-practice", "label": "生活与实践", "color": "#B8558C"},
]
NODES_DIR = DATA_ROOT / "knowledge" / "nodes"
QUEUE_FILE = DATA_ROOT / "queue.json"
DOMAINS_FILE = DATA_ROOT / "domains.json"


def seed() -> None:
    NODES_DIR.mkdir(parents=True, exist_ok=True)
    DOMAINS_FILE.write_text(json.dumps(DOMAINS, ensure_ascii=False), encoding="utf-8")
    QUEUE_FILE.write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")

    def w(nid, title, domain, parent=None, content="测试简介。"):
        (NODES_DIR / f"{nid}.md").write_text(
            frontmatter.render(
                {
                    "id": nid,
                    "title": title,
                    "englishName": "",
                    "domainId": domain,
                    "parentId": parent,
                    "relations": [],
                    "tags": ["测试"],
                    "stage": "常青",
                    "content": content,
                }
            ),
            encoding="utf-8",
        )

    w("n-bio", "生物学", "natural-science")
    w("n-cell", "细胞", "natural-science", "n-bio")
    w("n-garden", "园艺", "life-practice")


CANNED = {}


async def fake_chat(settings, system, user):
    if "canned" not in CANNED:
        raise AssertionError("未设置 canned 响应")
    value = CANNED["canned"]
    if isinstance(value, Exception):
        raise value
    return value


def run(coro):
    return asyncio.run(coro)


def main() -> int:
    seed()
    store = Store(MarkdownRepository(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    nodes_before = len(store.nodes)
    md_before = len(list(NODES_DIR.glob("*.md")))

    print("\n① 未配置 / 已关闭")
    for k in list(os.environ):
        if k.startswith("KG_AI_"):
            os.environ.pop(k)
    os.environ["KG_AI_API_KEY"] = ""
    settings = load_settings()
    check("未配置时 configured=False", settings.configured is False)
    try:
        run(provider.chat_json(settings, "sys", "user"))
        check("未配置调用会抛错", False)
    except AIError as e:
        check("未配置调用会抛错", e.code == "not_configured", e.message)
    os.environ["KG_AI_ENABLED"] = "0"
    os.environ["KG_AI_API_KEY"] = "sk-test-secret"
    try:
        run(provider.chat_json(load_settings(), "sys", "user"))
        check("关闭时调用会抛错", False)
    except AIError as e:
        check("关闭时调用会抛错", e.code == "disabled", e.message)

    print("\n② 正常结构化响应")
    service.chat_json = fake_chat  # mock，不联网
    CANNED["canned"] = {
        "domainId": "natural-science",
        "domainReason": "研究对象是细胞结构",
        "parentId": "n-cell",
        "parentReason": "线粒体属于细胞器",
        "alternatives": [{"id": "n-bio", "reason": "更大的上位概念"}],
        "relations": [{"id": "n-bio", "reason": "上位概念，可做横向关联"}],
        "directions": ["细胞呼吸", "ATP 合成", "内膜折叠"],
        "uncertainty": ["不同教材对内膜描述略有差异"],
    }
    req = PlacementRequest(name="线粒体", domainId="natural-science", description="细胞内的能量工厂")
    res = run(service.suggest_placement(store, req))
    check("领域被采纳", res.domainId == "natural-science" and res.domainLabel == "自然科学")
    check("父节点被采纳", res.parentId == "n-cell" and res.parentTitle == "细胞")
    check("横向关联保留（与父节点不同）", [r.id for r in res.relations] == ["n-bio"], str([r.id for r in res.relations]))
    check("备选父节点保留", [a.id for a in res.alternatives] == ["n-bio"])
    check("子节点方向最多 3 条", len(res.directions) == 3)
    check("无告警", res.warnings == [], str(res.warnings))

    print("\n③ 虚构 ID 与跨领域父级")
    CANNED["canned"] = {
        "domainId": "fake-domain",
        "parentId": "n-garden",
        "alternatives": [{"id": "n-ghost", "reason": "不存在"}],
        "relations": [{"id": "n-ghost"}, {"id": "n-bio"}],
        "directions": [],
        "uncertainty": [],
    }
    res = run(service.suggest_placement(store, req))
    check("虚构领域被忽略并告警", any("不存在" in w for w in res.warnings), str(res.warnings))
    check("跨领域父节点被拒绝", res.parentId is None, str(res.parentId))
    check("虚构备选被过滤", res.alternatives == [])
    check("虚构关联被过滤、真实关联保留", [r.id for r in res.relations] == ["n-bio"], str([r.id for r in res.relations]))

    print("\n④ 自引用与重复关联")
    CANNED["canned"] = {
        "domainId": "natural-science",
        "parentId": "n-cell",
        "relations": [{"id": "n-cell"}, {"id": "n-cell"}, {"id": "n-bio"}, {"id": "n-bio"}],
        "alternatives": [],
        "directions": [],
        "uncertainty": [],
    }
    res = run(service.suggest_placement(store, req))
    ids = [r.id for r in res.relations]
    check("父节点不会重复出现在关联里", "n-cell" not in ids, str(ids))
    check("重复关联被去重", len(ids) == len(set(ids)), str(ids))

    print("\n⑤ 描述生成 / 补充 / 优化")
    CANNED["canned"] = {"summary": "线粒体是细胞的能量工厂。", "content": "正文内容。" * 10, "notes": ["需核实数字"]}
    d1 = run(service.describe(store, DescribeRequest(operation="generate", name="线粒体", domainId="natural-science")))
    check("generate 返回摘要与正文", bool(d1.summary) and bool(d1.content))
    check("notes 透传", d1.notes == ["需核实数字"])

    d2 = run(service.describe(store, DescribeRequest(operation="expand", name="线粒体", existingContent="")))
    check("expand 无原文时降级为 generate", d2.operation == "generate" and any("按「生成」处理" in w for w in d2.warnings))

    d3 = run(service.describe(store, DescribeRequest(operation="refine", name="线粒体", existingContent="旧描述")))
    check("refine 可用", d3.operation == "refine")

    CANNED["canned"] = {"summary": "短", "content": "长" * 5000, "notes": []}
    d4 = run(service.describe(store, DescribeRequest(operation="generate", name="线粒体")))
    check("超长正文被截断", len(d4.content) <= service.CONTENT_MAX, f"{len(d4.content)}")
    check("截断有告警", any("截断" in w for w in d4.warnings), str(d4.warnings))

    print("\n⑥ 失败路径")
    CANNED["canned"] = {"summary": "", "content": "", "notes": []}
    try:
        run(service.describe(store, DescribeRequest(operation="generate", name="线粒体")))
        check("空结果会报错", False)
    except AIError as e:
        check("空结果会报错", e.code == "empty_result", e.message)

    CANNED["canned"] = AIError("timeout", "AI 请求超时（>30s）", 504)
    try:
        run(service.suggest_placement(store, req))
        check("provider 错误向上传递", False)
    except AIError as e:
        check("provider 错误向上传递", e.code == "timeout" and e.status_code == 504)

    print("\n⑦ JSON 提取与密钥保护")
    check("去除代码围栏", provider.extract_json('```json\n{"a": 1}\n```') == {"a": 1})
    check("容忍前后废话", provider.extract_json('好的：\n{"a": 2}\n以上。') == {"a": 2})
    try:
        provider.extract_json("no json here")
        check("无 JSON 时报错", False)
    except AIError as e:
        check("无 JSON 时报错", e.code == "invalid_json")

    os.environ["KG_AI_API_KEY"] = "sk-super-secret"
    os.environ["KG_AI_ENABLED"] = "1"
    s2 = load_settings()
    check("settings repr 不含密钥", "sk-super-secret" not in repr(s2))
    check("public() 不含密钥", "sk-super-secret" not in json.dumps(s2.public(), ensure_ascii=False))
    err = AIError("auth_failed", "AI 鉴权失败，请检查 API Key 是否正确/有权限", 502)
    check("错误信息不含密钥", "sk-super-secret" not in err.message)

    print("\n⑧ AI 不写库")
    check("节点数未变", len(store.nodes) == nodes_before, f"{nodes_before} -> {len(store.nodes)}")
    check("Markdown 文件数未变", len(list(NODES_DIR.glob("*.md"))) == md_before)
    reloaded = Store(MarkdownRepository(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    check("重新加载后仍无新节点", len(reloaded.nodes) == nodes_before)

    print(f"\n结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
