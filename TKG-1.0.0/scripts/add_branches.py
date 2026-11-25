"""TKG 0.5.1：注入二级分支层（A 方案）。

把九个领域各自收敛成 3–5 个分支概念，原有顶层概念挂到分支之下。
不改任何节点 ID、不改内容，只增加 39 个分支节点并调整 parent 指向。

用法（在 TKG-0.5.0/ 目录下）::

    python scripts/add_branches.py --check
    python scripts/add_branches.py --apply
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app import frontmatter  # noqa: E402

DATA = ROOT / "data"
NODES_DIR = DATA / "knowledge" / "nodes"
SEED = ROOT / "scripts" / "seed" / "branches-0.5.1.json"
RECORD = ROOT / "docs" / "0.5.1_二级分支记录.json"
NOW = datetime.now().astimezone().isoformat(timespec="seconds")
CONTENT_MIN, CONTENT_MAX = 80, 200


def load_nodes() -> dict[str, dict]:
    return {
        p.stem: frontmatter.parse(p.read_text(encoding="utf-8"))
        for p in sorted(NODES_DIR.glob("*.md"))
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    seed = json.loads(SEED.read_text(encoding="utf-8"))
    branches = seed["branches"]
    reparent = seed["reparent"]
    domains = {d["id"] for d in json.loads((DATA / "domains.json").read_text(encoding="utf-8")) if d["id"] != "all"}

    nodes = load_nodes()
    before = len(nodes)
    errors: list[str] = []

    for b in branches:
        if b["domain"] not in domains:
            errors.append(f"{b['id']} 领域非法: {b['domain']}")
        n = len(b.get("content", ""))
        if not (CONTENT_MIN <= n <= CONTENT_MAX):
            errors.append(f"{b['id']} 简介 {n} 字，超出 {CONTENT_MIN}-{CONTENT_MAX}")
        if not b.get("tags"):
            errors.append(f"{b['id']} 缺标签")
    for nid, pid in reparent.items():
        if nid not in nodes:
            errors.append(f"待改父级的节点不存在: {nid}")
        if pid not in nodes and pid not in {b["id"] for b in branches}:
            errors.append(f"{nid} 的目标父级不存在: {pid}")

    if errors:
        print("校验未通过：")
        for e in errors:
            print("  ✗", e)
        return 1

    # 组装最终节点表
    merged = dict(nodes)
    added = 0
    for b in branches:
        new_node = {
            "id": b["id"],
            "title": b["title"],
            "englishName": b["en"],
            "type": "concept",
            "domainId": b["domain"],
            "parentId": b.get("parent"),
            "relations": list(dict.fromkeys(b.get("relations", []))),
            "tags": list(dict.fromkeys(b.get("tags", []))),
            "stage": "常青",
            "createdAt": nodes.get(b["id"], {}).get("createdAt") or NOW,
            "updatedAt": NOW,
            "content": b["content"].strip(),
        }
        if b["id"] not in merged:
            added += 1
        merged[b["id"]] = new_node

    moved = []
    for nid, pid in reparent.items():
        node = merged[nid]
        if node["parentId"] != pid:
            moved.append({"id": nid, "title": node["title"], "from": node["parentId"] or "（顶层）", "to": pid})
            node["parentId"] = pid
            node["updatedAt"] = NOW

    # 结构校验：父级存在、无环
    by_id = merged
    for node in merged.values():
        cur, seen, guard = node["id"], set(), 0
        while cur and guard < 100:
            guard += 1
            if cur in seen:
                errors.append(f"父级成环: {node['id']}")
                break
            seen.add(cur)
            parent = by_id.get(cur, {}).get("parentId")
            cur = parent or ""
        if node["parentId"] and node["parentId"] not in by_id:
            errors.append(f"{node['id']} 父级悬空: {node['parentId']}")
        if node["parentId"] and by_id[node["parentId"]]["domainId"] != node["domainId"]:
            errors.append(f"{node['id']} 跨领域挂父级: {node['parentId']}")
    if errors:
        print("结构校验未通过：")
        for e in errors[:20]:
            print("  ✗", e)
        return 1

    # 每个领域的顶层节点数（分支层）
    roots: dict[str, int] = {}
    for n in merged.values():
        if not n["parentId"]:
            roots[n["domainId"]] = roots.get(n["domainId"], 0) + 1

    print(f"节点 {before} → {len(merged)}（新增分支 {added}，改父级 {len(moved)}）")
    print("各领域顶层节点数（应 3–5）：")
    for d, c in sorted(roots.items()):
        flag = "" if 3 <= c <= 5 else "  ← 超出 3–5"
        print(f"   {d:24} {c}{flag}")

    if not args.apply:
        print("\n（dry-run，加 --apply 才写盘）")
        return 0

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = DATA / "backups" / f"branches-0.5.1-{stamp}"
    backup.mkdir(parents=True, exist_ok=False)
    shutil.copytree(NODES_DIR, backup / "knowledge/nodes")
    for name in ("domains.json", "nodes.json", "queue.json"):
        if (DATA / name).exists():
            shutil.copy2(DATA / name, backup / name)
    print(f"已备份到 {backup.relative_to(ROOT)}")

    for node in merged.values():
        (NODES_DIR / f"{node['id']}.md").write_text(frontmatter.render(node), encoding="utf-8")
    (DATA / "nodes.json").write_text(
        json.dumps({"version": 1, "items": sorted(merged.values(), key=lambda n: n["id"])}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    RECORD.write_text(
        json.dumps(
            {
                "version": "0.5.1",
                "generated_at": NOW,
                "branches_added": [b["id"] for b in branches],
                "reparented": moved,
                "roots_per_domain": roots,
                "nodes_before": before,
                "nodes_after": len(merged),
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print("已写入 Markdown 与 nodes.json；记录:", RECORD.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
