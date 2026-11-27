"""Phase 8（1.1 交互增强）：连线样式持久化 + 双向关联原子增删。

覆盖：
1. frontmatter 的 link_styles 映射往返、空映射不落盘
2. set_relation 建立双向关联并把实线样式记在 id 较小的一端
3. set_relation 取消关联：两边都移除 + 清掉两端样式
4. 非法自关联 / 端点不存在 → 报错且不写盘
5. 重新加载后关联与线型仍在

运行：.venv/Scripts/python.exe tests/test_phase8_graph_ops.py
"""
from __future__ import annotations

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

from app import frontmatter  # noqa: E402
from app.repository import MarkdownRepository  # noqa: E402
from app.store import Store  # noqa: E402

ok = 0
fail = 0
NODES = DATA_ROOT / "knowledge" / "nodes"
QUEUE = DATA_ROOT / "queue.json"
DOMAINS = DATA_ROOT / "domains.json"


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def write_node(nid: str, title: str, domain: str = "natural-science", link_styles=None):
    (NODES / f"{nid}.md").write_text(
        frontmatter.render(
            {
                "id": nid,
                "title": title,
                "englishName": "",
                "domainId": domain,
                "parentId": None,
                "relations": [],
                "tags": [],
                "stage": "常青",
                "content": "测试。",
                "notes": "",
                "linkStyles": link_styles or {},
            }
        ),
        encoding="utf-8",
    )


def seed():
    NODES.mkdir(parents=True, exist_ok=True)
    DOMAINS.write_text(
        json.dumps(
            [
                {"id": "natural-science", "label": "自然科学", "color": "#0F8A5F"},
                {"id": "life-practice", "label": "生活与实践", "color": "#B8558C"},
            ],
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    QUEUE.write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")
    write_node("n-a", "甲概念")
    write_node("n-b", "乙概念")
    write_node("n-c", "丙概念", "life-practice")


def main() -> int:
    seed()
    store = Store(MarkdownRepository(NODES, QUEUE), DOMAINS)

    print("\n① frontmatter 线型映射")
    text = frontmatter.render(
        {
            "id": "n-style",
            "title": "线型",
            "domainId": "natural-science",
            "linkStyles": {"n-b": "solid", "n-c": "dashed"},
        }
    )
    check("link_styles 写入 frontmatter", "link_styles:" in text)
    parsed = frontmatter.parse(text)
    check("线型往返一致", parsed["linkStyles"] == {"n-b": "solid", "n-c": "dashed"}, str(parsed["linkStyles"]))
    empty = frontmatter.render({"id": "n-empty", "title": "空线型", "domainId": "natural-science", "linkStyles": {}})
    check("空线型不写字段", "link_styles:" not in empty)

    print("\n② 建立关联（Ctrl+点击等价操作）")
    a, b = store.set_relation("n-a", "n-b", linked=True, style="solid")
    check("甲方 relations 含乙方", "n-b" in a["relations"])
    check("乙方 relations 含甲方（双向）", "n-a" in b["relations"])
    check("实线样式记录在 id 较小端", a["linkStyles"].get("n-b") == "solid", str(a["linkStyles"]))
    check("另一端不重复记录", "n-a" not in b["linkStyles"], str(b["linkStyles"]))
    check("写入 Markdown", "link_styles:" in (NODES / "n-a.md").read_text(encoding="utf-8"))

    print("\n③ 切换线型")
    a, b = store.set_relation("n-a", "n-b", linked=True, style="dashed")
    check("改为虚线", a["linkStyles"].get("n-b") == "dashed", str(a["linkStyles"]))
    check("重复建立不会产生重复 id", a["relations"].count("n-b") == 1)

    print("\n④ 删除连线")
    a, b = store.set_relation("n-a", "n-b", linked=False)
    check("两边都移除关联", "n-b" not in a["relations"] and "n-a" not in b["relations"])
    check("两边都清掉线型", not a["linkStyles"] and not b["linkStyles"], f"{a['linkStyles']} {b['linkStyles']}")
    check("文件里不再有样式覆盖", "link_styles:" not in (NODES / "n-a.md").read_text(encoding="utf-8"))

    print("\n⑤ 异常路径不写盘")
    count = len(store.nodes)
    md_before = len(list(NODES.glob("*.md")))
    for src, dst, name in [("n-a", "n-a", "自关联"), ("n-a", "n-ghost", "端点不存在")]:
        try:
            store.set_relation(src, dst, linked=True)
            check(f"{name} 应报错", False)
        except ValueError as e:
            check(f"{name} 应报错", bool(str(e)), str(e))
    check("异常后节点数不变", len(store.nodes) == count)
    check("异常后文件数不变", len(list(NODES.glob("*.md"))) == md_before)

    print("\n⑥ 重新加载后仍一致")
    store.set_relation("n-a", "n-c", linked=True, style="solid")
    reloaded = Store(MarkdownRepository(NODES, QUEUE), DOMAINS)
    ra = reloaded.get_node("n-a")
    rc = reloaded.get_node("n-c")
    check("关联仍在", "n-c" in ra["relations"] and "n-a" in rc["relations"])
    check("线型仍在", ra["linkStyles"].get("n-c") == "solid", str(ra["linkStyles"]))

    print("\n⑦ 线型脏值被清理")
    ra2 = store.update_node("n-a", {"linkStyles": {"n-b": "wavy", "n-c": "solid"}})
    check("非法线型被丢弃", ra2["linkStyles"] == {"n-c": "solid"}, str(ra2["linkStyles"]))

    print("\n⑧ 删除中间节点：子节点提升一级")
    store.update_node("n-a", {"parentId": None})
    store.update_node("n-b", {"parentId": "n-a"})
    mid = store.create_node({"title": "中间节点", "domainId": "natural-science", "parentId": "n-a"})
    leaf = store.create_node({"title": "叶子节点", "domainId": "natural-science", "parentId": mid["id"]})
    store.set_relation("n-a", "n-b", linked=True, style="solid")
    store.set_relation(mid["id"], "n-c", linked=True, style="solid")
    store.delete_node(mid["id"])
    check("叶子提升到祖父节点", store.get_node(leaf["id"])["parentId"] == "n-a", str(store.get_node(leaf["id"])["parentId"]))
    nc = store.get_node("n-c")
    check(
        "删除节点后另一端关联与线型被清理",
        mid["id"] not in nc["relations"] and mid["id"] not in (nc.get("linkStyles") or {}),
        f"{nc['relations']} {nc.get('linkStyles')}",
    )

    print(f"\n结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
