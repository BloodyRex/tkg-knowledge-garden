"""Phase 4 追加：一键填充（/api/ai/fill 的业务层，mock 模型，不联网、不写库）。

运行：.venv/Scripts/python.exe tests/test_phase4_fill.py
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

from app import frontmatter  # noqa: E402
from app.ai import service  # noqa: E402
from app.ai.provider import AIError  # noqa: E402
from app.ai.schemas import FillRequest, RawFill  # noqa: E402
from app.repository import MarkdownRepository  # noqa: E402
from app.store import Store  # noqa: E402

ok = 0
fail = 0
NODES = DATA_ROOT / "knowledge" / "nodes"


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def seed() -> None:
    NODES.mkdir(parents=True, exist_ok=True)
    (DATA_ROOT / "domains.json").write_text(
        json.dumps(
            [
                {"id": "natural-science", "label": "自然科学", "color": "#0F8A5F"},
                {"id": "life-practice", "label": "生活与实践", "color": "#B8558C"},
            ],
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (DATA_ROOT / "queue.json").write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")

    def w(nid, title, domain, parent=None):
        (NODES / f"{nid}.md").write_text(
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
                    "content": "说明。",
                }
            ),
            encoding="utf-8",
        )

    w("n-bio", "生物学", "natural-science")
    w("n-cell", "细胞", "natural-science", "n-bio")
    w("n-garden", "园艺", "life-practice")


CANNED = {}


async def fake_chat(settings, system, user, max_tokens=None):
    value = CANNED["canned"]
    if isinstance(value, Exception):
        raise value
    return value


def run(req: FillRequest):
    return asyncio.run(service.fill(STORE, req))


def main() -> int:
    seed()
    global STORE
    STORE = Store(MarkdownRepository(NODES, DATA_ROOT / "queue.json"), DATA_ROOT / "domains.json")
    service.chat_json = fake_chat
    before = len(STORE.nodes)
    md_before = len(list(NODES.glob("*.md")))

    print()
    print("① 全字段一键填充")
    CANNED["canned"] = {
        "domainId": "natural-science",
        "parentId": "n-cell",
        "relations": ["n-bio"],  # 故意用字符串数组，验证容错
        "tags": "线粒体, 能量转换",
        "englishName": "Mitochondrion",
        "summary": "线粒体是真核细胞的能量工厂，通过氧化磷酸化产生 ATP。",
        "why": "属细胞器，父级为细胞",
    }
    r = run(FillRequest(name="线粒体", fields=["domain", "parent", "relations", "tags", "englishName", "summary"]))
    check("六个字段全填上", sorted(r.filled) == sorted(["domain", "parent", "relations", "tags", "englishName", "summary"]), str(r.filled))
    check("领域映射到中文名", r.domainLabel == "自然科学", str(r.domainLabel))
    check("父级给出标题", r.parentTitle == "细胞", str(r.parentTitle))
    check("关系字符串被容错", [x.id for x in r.relations] == ["n-bio"], str([x.id for x in r.relations]))
    check("标签字符串被拆分", r.tags == ["线粒体", "能量转换"], str(r.tags))
    check("英文名", r.englishName == "Mitochondrion")
    check("简介非空", len(r.summary) > 10)
    check("why 透传", bool(r.why))

    print()
    print("② 只返回被请求的字段")
    CANNED["canned"] = {
        "domainId": "natural-science",
        "parentId": "n-cell",
        "tags": ["多余标签"],
        "englishName": "Mitochondrion",
        "summary": "不该出现",
    }
    r = run(FillRequest(name="线粒体", fields=["domain"]))
    check("只填 domain", r.filled == ["domain"], str(r.filled))
    check("未请求的标签不返回", r.tags == [], str(r.tags))
    check("未请求的简介不返回", r.summary == "", str(r.summary))

    print()
    print("③ 虚构与跨领域校验")
    CANNED["canned"] = {
        "domainId": "fake-domain",
        "parentId": "n-garden",
        "relations": [{"id": "n-ghost"}, {"id": "n-bio"}],
        "tags": [],
        "englishName": "",
        "summary": "",
        "why": "",
    }
    r = run(FillRequest(name="线粒体", domainId="natural-science", fields=["parent", "relations", "summary"]))
    check("跨领域父级被拒绝", r.parentId is None, str(r.parentId))
    check("虚构关联被过滤", [x.id for x in r.relations] == ["n-bio"], str([x.id for x in r.relations]))
    check("有告警说明原因", any(("跨领域" in w or "候选" in w) for w in r.warnings), str(r.warnings))

    print()
    print("④ 质量兜底")
    CANNED["canned"] = {
        "tags": ["a", "a", "b", "c", "d", "e", "f"],
        "englishName": "线粒体 Mitochondrion",
        "summary": "长" * 400,
    }
    r = run(FillRequest(name="线粒体", fields=["tags", "englishName", "summary"]))
    check("标签去重且最多 5 个", r.tags == ["a", "b", "c", "d", "e"], str(r.tags))
    check("非 ASCII 英文名被丢弃", r.englishName == "", str(r.englishName))
    check("简介被截断到 240 字", len(r.summary) == 240, str(len(r.summary)))

    print()
    print("⑤ 失败与前置条件")
    CANNED["canned"] = {"tags": [], "englishName": "", "summary": "", "domainId": "", "parentId": None}
    try:
        run(FillRequest(name="线粒体", fields=["summary"]))
        check("全空时报错", False)
    except AIError as e:
        check("全空时报错", e.code == "empty_result", e.code)

    CANNED["canned"] = {"tags": ["甲", "乙"], "englishName": "X", "summary": "有效简介", "domainId": "natural-science"}
    r = run(FillRequest(name="线粒体", fields=[]))
    check("空 fields 默认按全部字段处理", "tags" in r.filled and "domain" in r.filled, str(r.filled))

    print()
    print("⑥ 原始输出容错（Pydantic）")
    raw = RawFill(relations=["n-a", "n-b"], tags="x、y", parentId="null")
    check("字符串关系", [x.id for x in raw.relations] == ["n-a", "n-b"])
    check("顿号标签", raw.tags == ["x", "y"], str(raw.tags))
    check("'null' 父级归 None", raw.parentId is None)

    print()
    print("⑦ 不写库")
    check("节点数未变", len(STORE.nodes) == before, f"{before} -> {len(STORE.nodes)}")
    check("Markdown 文件未新增", len(list(NODES.glob("*.md"))) == md_before)

    print()
    print(f"结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
