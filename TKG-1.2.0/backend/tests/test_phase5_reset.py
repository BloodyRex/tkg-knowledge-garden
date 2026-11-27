"""Phase 5：危险操作防护（/system/reset 需要确认 + 先自动备份）。

运行：.venv/Scripts/python.exe tests/test_phase5_reset.py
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
DATA = Path(_TMP.name) / "data"
os.environ["KG_DATA_DIR"] = str(DATA)

from app import api, frontmatter  # noqa: E402
from app.repository import MarkdownRepository  # noqa: E402
from app.store import Store  # noqa: E402
from fastapi import HTTPException  # noqa: E402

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


class FakeRequest:
    def __init__(self, store):
        self.app = type("A", (), {"state": type("S", (), {"store": store})()})()


def make_store() -> Store:
    nodes = DATA / "knowledge" / "nodes"
    nodes.mkdir(parents=True, exist_ok=True)
    (DATA / "domains.json").write_text(json.dumps([{"id": "natural-science", "label": "自然科学"}], ensure_ascii=False), encoding="utf-8")
    (DATA / "queue.json").write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")
    for i in range(3):
        (nodes / f"n-{i}.md").write_text(
            frontmatter.render(
                {
                    "id": f"n-{i}",
                    "title": f"词条{i}",
                    "englishName": "",
                    "domainId": "natural-science",
                    "parentId": None,
                    "relations": [],
                    "tags": [],
                    "stage": "常青",
                    "content": "内容。",
                }
            ),
            encoding="utf-8",
        )
    return Store(MarkdownRepository(nodes, DATA / "queue.json"), DATA / "domains.json")


def main() -> int:
    store = make_store()
    req = FakeRequest(store)

    print()
    print("① 生产模式必须显式确认")
    api.PRODUCTION = True
    try:
        api.reset_system(req)
        check("无确认参数被拒绝", False)
    except HTTPException as e:
        check("无确认参数被拒绝", e.status_code == 400, e.detail[:40])
    check("数据没有被清空", len(store.nodes) == 3, str(len(store.nodes)))

    print()
    print("② 带确认参数才会执行，且先自动备份")
    backups_before = len(store.list_backups())
    # 语义是「恢复到本次启动时的状态」，不是清空知识库
    store.create_node({"title": "临时词条", "domainId": "natural-science", "content": "写完就撤。"})
    check("先制造一次内存变更", len(store.nodes) == 4, str(len(store.nodes)))
    api.reset_system(req, confirm="reset-all-data")
    check("确认后恢复到启动时状态", len(store.nodes) == 3, str(len(store.nodes)))
    check("不删除磁盘上的已有知识", len(list((DATA / "knowledge" / "nodes").glob("*.md"))) == 3,
          str(len(list((DATA / "knowledge" / "nodes").glob("*.md")))))
    check("操作前自动备份", len(store.list_backups()) == backups_before + 1, f"{backups_before} → {len(store.list_backups())}")

    print()
    print("③ 开发模式保持原行为")
    store2 = make_store()
    req2 = FakeRequest(store2)
    api.PRODUCTION = False
    api.reset_system(req2)
    check("开发模式无需确认", len(store2.nodes) == 3, str(len(store2.nodes)))
    check("开发模式也会先备份", len(store2.list_backups()) >= 1, str(len(store2.list_backups())))

    print()
    print(f"结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
