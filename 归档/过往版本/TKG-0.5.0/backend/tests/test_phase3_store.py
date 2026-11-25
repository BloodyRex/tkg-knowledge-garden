"""Phase 3 后端单元测试（进程内，无需启动服务）。

**隔离数据目录**：在导入 app 之前把 `KG_DATA_DIR` 指向临时目录，因此备份、Markdown、
领域与队列全部落在临时目录里，不会碰正式知识库。

覆盖：
1. 父级/领域/环/关系引用校验
2. 显式 parentId=None 的清除与重新加载
3. 持久化失败时内存与磁盘保持一致
4. 队列批准的两个写入失败场景（不产生重复节点）
5. 备份包含 Markdown 权威文件
6. frontmatter schema_version 向后兼容

运行：.venv/Scripts/python.exe tests/test_phase3_store.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

# 关键：先设环境变量，再导入应用模块（config 在导入时解析路径）。
_TMP = tempfile.TemporaryDirectory()
DATA_ROOT = Path(_TMP.name) / "data"
os.environ["KG_DATA_DIR"] = str(DATA_ROOT)

from app import config, frontmatter  # noqa: E402
from app.repository import MarkdownRepository, RepositoryError  # noqa: E402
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

    def write(nid: str, title: str, domain: str, parent: str | None = None) -> None:
        node = {
            "id": nid,
            "title": title,
            "englishName": "",
            "domainId": domain,
            "parentId": parent,
            "relations": [],
            "tags": ["测试"],
            "stage": "常青",
            "content": f"{title} 的测试简介。",
        }
        (NODES_DIR / f"{nid}.md").write_text(frontmatter.render(node), encoding="utf-8")

    write("n-root", "根节点", "natural-science")
    write("n-child", "子节点", "natural-science", "n-root")
    write("n-other", "异构节点", "life-practice")


class FailingNodesRepo(MarkdownRepository):
    """save_nodes 永远失败，用来验证写入失败不污染内存。"""

    def save_nodes(self, nodes):  # type: ignore[override]
        raise RepositoryError("模拟：Markdown 写入失败")


class FailingQueueRepo(MarkdownRepository):
    """节点能写、队列写失败，用来验证 approve 的回滚。"""

    def save_queue(self, queue):  # type: ignore[override]
        raise RepositoryError("模拟：队列写入失败")


def main() -> int:
    seed()
    fresh = lambda: Store(MarkdownRepository(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)  # noqa: E731

    print("\n① 环境变量与路径解析")
    check("KG_DATA_DIR 决定数据根目录", config.DATA_DIR == DATA_ROOT, str(config.DATA_DIR))
    check("备份目录随之迁移", config.BACKUP_DIR == DATA_ROOT / "backups")

    print("\n② 业务校验")
    store = fresh()

    def expect_error(fn, label: str, needle: str) -> None:
        try:
            fn()
        except ValueError as e:
            check(label, needle in str(e), f"→ {e}")
        else:
            check(label, False, "未抛错")

    expect_error(
        lambda: store.create_node({"title": "X", "domainId": "no-such", "content": "c"}),
        "创建：领域不存在被拒", "领域不存在")
    expect_error(
        lambda: store.create_node({"title": "X", "domainId": "natural-science", "parentId": "n-other", "content": "c"}),
        "创建：跨领域父级被拒", "同一领域")
    expect_error(
        lambda: store.create_node({"title": "X", "domainId": "natural-science", "parentId": "n-ghost", "content": "c"}),
        "创建：父级不存在被拒", "父级节点不存在")
    expect_error(
        lambda: store.create_node({"title": "X", "domainId": "natural-science", "relations": ["n-ghost"], "content": "c"}),
        "创建：关联引用不存在被拒", "关联节点不存在")
    expect_error(
        lambda: store.update_node("n-root", {"parentId": "n-child"}),
        "更新：父级成环被拒", "环")
    expect_error(
        lambda: store.update_node("n-child", {"domainId": "life-practice"}),
        "更新：改领域导致跨领域父子被拒", "同一领域")
    check("校验失败后节点数不变", len(store.nodes) == 3, f"nodes={len(store.nodes)}")
    check("校验失败后磁盘节点数不变", len(list(NODES_DIR.glob("*.md"))) == 3)

    print("\n③ 显式清空 parentId")
    updated = store.update_node("n-child", {"parentId": None})
    check("Store 返回的 parentId 为空", updated is not None and updated["parentId"] is None)
    reloaded = fresh()
    check("重新加载后 parentId 仍为空", reloaded.get_node("n-child")["parentId"] is None)
    raw = (NODES_DIR / "n-child.md").read_text(encoding="utf-8")
    check("Markdown 里 parent_id 为 null", "parent_id: null" in raw)

    print("\n④ 持久化失败回滚")
    bad = Store(FailingNodesRepo(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    before = len(bad.nodes)
    try:
        bad.create_node({"title": "写不进去", "domainId": "natural-science", "content": "c"})
        check("create 失败会抛 RepositoryError", False)
    except RepositoryError:
        check("create 失败会抛 RepositoryError", True)
    check("create 失败后内存不变", len(bad.nodes) == before, f"{before} -> {len(bad.nodes)}")

    try:
        bad.update_node("n-root", {"title": "改个名"})
        check("update 失败会抛 RepositoryError", False)
    except RepositoryError:
        check("update 失败会抛 RepositoryError", True)
    check("update 失败后内存不变", bad.get_node("n-root")["title"] == "根节点")

    try:
        bad.delete_node("n-root")
        check("delete 失败会抛 RepositoryError", False)
    except RepositoryError:
        check("delete 失败会抛 RepositoryError", True)
    check("delete 失败后内存不变", bad.get_node("n-root") is not None)
    check("delete 失败后磁盘未变", (NODES_DIR / "n-root.md").exists())

    print("\n⑤ 队列批准一致性")
    # 先在有能力的 store 里建好队列项，再用「队列写入必失败」的 store 读取它并批准
    seeder = Store(MarkdownRepository(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    seeder.add_queue_item({"kind": "inbox", "title": "待入库词条", "domainId": "natural-science"})
    qid = seeder.queue[0]["id"]
    corrupt = Store(FailingQueueRepo(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    md_before = len(list(NODES_DIR.glob("*.md")))
    try:
        corrupt.approve_queue_item(qid)
        check("approve 队列写入失败会抛错", False)
    except RepositoryError:
        check("approve 队列写入失败会抛错", True)
    check("失败后磁盘没有多出节点", len(list(NODES_DIR.glob("*.md"))) == md_before,
          f"{md_before} -> {len(list(NODES_DIR.glob('*.md')))}")
    check("失败后队列项仍在", any(q["id"] == qid for q in corrupt.queue))

    healthy = Store(MarkdownRepository(NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    healthy.add_queue_item({"kind": "inbox", "title": "正常入库词条", "domainId": "natural-science"})
    qid2 = healthy.queue[0]["id"]
    node = healthy.approve_queue_item(qid2)
    check("approve 成功返回新节点", node is not None and node["id"].startswith("n-"))
    check("approve 成功后队列项移除", all(q["id"] != qid2 for q in healthy.queue))
    check("approve 成功后才落盘", bool(node) and (NODES_DIR / f"{node['id']}.md").exists())

    print("\n⑥ 备份与恢复")
    name = healthy.backup()
    backup_dir = config.BACKUP_DIR / name
    md_in_backup = list((backup_dir / "knowledge" / "nodes").glob("*.md"))
    manifest = json.loads((backup_dir / "manifest.json").read_text(encoding="utf-8"))
    check("备份包含 Markdown 权威文件", len(md_in_backup) >= 3, f"{len(md_in_backup)} 个 .md")
    check("备份清单记录 markdown_files", manifest.get("markdown_files", 0) >= 3, str(manifest.get("markdown_files")))
    check("备份包含 domains/queue", (backup_dir / "domains.json").exists() and (backup_dir / "queue.json").exists())
    healthy.delete_node("n-child")
    restored = healthy.restore(name)
    check("恢复成功", restored)
    check("恢复后节点回来了", healthy.get_node("n-child") is not None)

    print("\n⑦ frontmatter schema_version")
    text = (NODES_DIR / "n-root.md").read_text(encoding="utf-8")
    check("写入时带 schema_version", "schema_version: 1" in text)
    legacy = (
        "---\nid: n-legacy\ntitle: 旧文件\ntype: concept\ndomain: natural-science\n"
        "parent_id: null\nrelated_ids: []\ntags: []\nstage: 常青\n---\n\n旧格式正文。\n"
    )
    parsed = frontmatter.parse(legacy)
    check("缺少 schema_version 的旧文件仍能读取", parsed["id"] == "n-legacy" and parsed["title"] == "旧文件")

    print(f"\n结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
