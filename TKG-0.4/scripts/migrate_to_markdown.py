#!/usr/bin/env python
"""JSON -> Markdown migration (Phase 2A).

Run from the project root using the backend venv:
    backend\\.venv\\Scripts\\python.exe scripts\\migrate_to_markdown.py            # dry-run
    backend\\.venv\\Scripts\\python.exe scripts\\migrate_to_markdown.py --apply     # migrate

Idempotent: re-running produces the same files (no duplicates — filenames are
stable ids). Never deletes the original JSON. Verifies a full round-trip
(render -> parse -> compare) and aborts on any mismatch.
"""
import argparse
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from app import frontmatter  # noqa: E402

NODES_FILE = ROOT / "data" / "nodes.json"
QUEUE_FILE = ROOT / "data" / "queue.json"
DOMAINS_FILE = ROOT / "data" / "domains.json"
KNOWLEDGE_NODES = ROOT / "data" / "knowledge" / "nodes"
BACKUP_DIR = ROOT / "data" / "backups"

FIELDS = ("title", "englishName", "domainId", "parentId", "stage", "content")
LIST_FIELDS = ("relations", "tags")


def load_json(path: Path):
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and "items" in data:
        return data["items"]
    if isinstance(data, list):
        return data
    raise SystemExit(f"数据格式不正确: {path}")


def compare(a, b):
    """Return a list of difference descriptions (empty == identical)."""
    diffs = []
    if len(a) != len(b):
        diffs.append(f"数量不一致: JSON={len(a)} Markdown={len(b)}")
    map_a = {n["id"]: n for n in a}
    map_b = {n["id"]: n for n in b}
    only_a = set(map_a) - set(map_b)
    only_b = set(map_b) - set(map_a)
    if only_a:
        diffs.append(f"仅 JSON 存在: {sorted(only_a)}")
    if only_b:
        diffs.append(f"仅 Markdown 存在: {sorted(only_b)}")
    for nid in sorted(set(map_a) & set(map_b)):
        x, y = map_a[nid], map_b[nid]
        for field in FIELDS:
            if (x.get(field) or "") != (y.get(field) or ""):
                diffs.append(f"{nid}.{field}: {x.get(field)!r} != {y.get(field)!r}")
        for field in LIST_FIELDS:
            if sorted(x.get(field) or []) != sorted(y.get(field) or []):
                diffs.append(
                    f"{nid}.{field}: {sorted(x.get(field) or [])} != {sorted(y.get(field) or [])}"
                )
    return diffs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="实际写入 Markdown（默认 dry-run）")
    args = ap.parse_args()

    nodes = load_json(NODES_FILE)
    print(f"读取 JSON: {len(nodes)} 个词条")

    rendered = {}
    for n in nodes:
        nid = n.get("id")
        if not nid:
            print(f"✗ 存在缺少 id 的词条，中止: {n.get('title')!r}")
            raise SystemExit(1)
        rendered[nid] = frontmatter.render(n)

    parsed = [frontmatter.parse(text) for text in rendered.values()]
    diffs = compare(nodes, parsed)
    if diffs:
        print("✗ 往返校验不一致，中止：")
        for d in diffs:
            print("  -", d)
        raise SystemExit(1)
    print(f"✓ 往返校验通过：{len(nodes)} 个词条字段与关系完全一致")

    if not args.apply:
        print("\n[dry-run] 未写入任何文件。确认无误后用 --apply 执行正式迁移。")
        return

    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = BACKUP_DIR / f"pre-migrate-{ts}"
    backup.mkdir(parents=True, exist_ok=True)
    for src in (NODES_FILE, QUEUE_FILE, DOMAINS_FILE):
        if src.exists():
            shutil.copy2(src, backup / src.name)
    print(f"✓ 已备份原始 JSON 到 {backup}")

    KNOWLEDGE_NODES.mkdir(parents=True, exist_ok=True)
    for nid, text in rendered.items():
        (KNOWLEDGE_NODES / f"{nid}.md").write_text(text, encoding="utf-8")
    print(f"✓ 已写入 {len(rendered)} 个 Markdown 文件到 {KNOWLEDGE_NODES}")

    scanned = []
    for f in sorted(KNOWLEDGE_NODES.glob("*.md")):
        scanned.append(frontmatter.parse(f.read_text(encoding="utf-8")))
    diffs2 = compare(nodes, scanned)
    if diffs2:
        print("✗ 磁盘重扫校验不一致：")
        for d in diffs2:
            print("  -", d)
        raise SystemExit(1)
    print(f"✓ 磁盘重扫校验通过（{len(scanned)} 个文件）")
    print("\n迁移完成。原始 JSON 保留在 data/（未删除），Markdown 已成为权威源。")
    print("回滚：把 backend/app/api.py 中的 MarkdownRepository 换回 JsonRepository，或从备份恢复。")


if __name__ == "__main__":
    main()
