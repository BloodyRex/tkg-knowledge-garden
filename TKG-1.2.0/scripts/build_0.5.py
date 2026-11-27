"""TKG 0.5.0 数据迁移：九大一级领域重分类 + 知识节点扩充。

用法（在 TKG-0.5.0/ 目录下）::

    python scripts/build_0.5.py --check      # 只校验种子与现有数据，不写盘
    python scripts/build_0.5.py --apply      # 备份 → 写 Markdown → 重建 nodes.json

设计要点：

1. **Markdown 仍是唯一权威源**。脚本只负责把 `scripts/seed/0.5/*.json` 这份
   迁移输入渲染成 `data/knowledge/nodes/<id>.md`，写入走 frontmatter.render，
   与后端 Repository 使用同一套字段映射，格式不会走样。
2. **可重复执行**。已有节点保留 created_at；内容与元数据都没变的节点不刷新
   updated_at，因此重复运行不会产生无意义的 diff。
3. **先备份、先校验**。`--apply` 会先把 data/ 整份复制到
   data/backups/migrate-<时间戳>/，校验不通过则直接中止，不写任何文件。
4. **迁移留痕**。每次执行写 `docs/0.5_迁移记录.json`：原有节点的领域变更、
   新增节点、关系变更一目了然。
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

from app import frontmatter  # noqa: E402  (needs the path tweak above)

DATA = ROOT / "data"
NODES_DIR = DATA / "knowledge" / "nodes"
SEED_DIR = ROOT / "scripts" / "seed" / "0.5"
DOMAINS_FILE = DATA / "domains.json"
NODES_JSON = DATA / "nodes.json"
QUEUE_JSON = DATA / "queue.json"
BACKUP_DIR = DATA / "backups"
RECORD_FILE = ROOT / "docs" / "0.5_迁移记录.json"

CONTENT_MIN, CONTENT_MAX = 80, 200
NOW = datetime.now().astimezone().isoformat(timespec="seconds")

# 旧分类 ID → 新分类 ID（humanities-society 是拆分，单独处理）
DOMAIN_REMAP = {
    "technology-ai": "technology-engineering",
    "history-culture": "history-civilization",
    "economics-finance": "economics-business",
    "natural-science": "natural-science",
}
# 旧 humanities-society 的节点逐个判定，不整体塞进同一个新分类
HUMANITIES_SPLIT = {
    "n-aesthetics": "humanities-arts",
    "n-shanhaijing": "humanities-arts",
    "n-jingwei": "humanities-arts",
    "n-kuafu": "humanities-arts",
    "n-science-literacy": "society-politics",
    "n-children-media": "society-politics",
    "n-cognitive-bias": "medicine-health",
    "n-memory": "medicine-health",
}


def load_domains() -> list[dict]:
    return json.loads(DOMAINS_FILE.read_text(encoding="utf-8"))


def load_seed() -> list[dict]:
    """Read every seed file, stamping the domain from the filename."""
    domain_ids = {d["id"] for d in load_domains() if d["id"] != "all"}
    nodes: list[dict] = []
    for path in sorted(SEED_DIR.glob("*.json")):
        domain = path.stem
        if domain not in domain_ids:
            raise SystemExit(f"种子文件名不是合法领域 ID: {path.name}")
        for item in json.loads(path.read_text(encoding="utf-8")):
            item["domain"] = domain
            nodes.append(item)
    return nodes


def load_existing(base: Path | None = None) -> dict[str, dict]:
    """Read the current nodes, or a baseline snapshot (0.4) for the record."""
    directory = (base / "knowledge" / "nodes") if base else NODES_DIR
    out: dict[str, dict] = {}
    for path in sorted(directory.glob("*.md")):
        node = frontmatter.parse(path.read_text(encoding="utf-8"))
        out[node["id"]] = node
    return out


def validate(nodes: list[dict], domains: list[dict]) -> list[str]:
    """Every rule the 0.5 任务书 requires the data to satisfy."""
    errors: list[str] = []
    domain_ids = {d["id"] for d in domains if d["id"] != "all"}
    ids = [n["id"] for n in nodes]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        errors.append(f"重复 ID: {sorted(dupes)}")
    by_id = {n["id"]: n for n in nodes}

    for n in nodes:
        label = f"{n['id']}「{n['title']}」"
        if n["domain"] not in domain_ids:
            errors.append(f"{label} 的领域 {n['domain']} 不在九大分类内")
        if n.get("parent") and n["parent"] not in by_id:
            errors.append(f"{label} 的父节点 {n['parent']} 不存在")
        if n.get("parent") == n["id"]:
            errors.append(f"{label} 的父节点是自身")
        for r in n.get("relations", []):
            if r not in by_id:
                errors.append(f"{label} 的关系指向不存在的节点 {r}")
            if r == n["id"]:
                errors.append(f"{label} 的关系指向自身")
        if not n.get("tags"):
            errors.append(f"{label} 缺少标签")
        length = len(n.get("content", ""))
        if length < CONTENT_MIN:
            errors.append(f"{label} 简介过短（{length} 字）")
        elif length > CONTENT_MAX:
            errors.append(f"{label} 简介过长（{length} 字）")
        if not (n.get("en") or "").strip():
            errors.append(f"{label} 缺少英文名")

    # 父级环检测
    for n in nodes:
        seen, cur, guard = set(), n["id"], 0
        while cur and guard < 100:
            guard += 1
            if cur in seen:
                errors.append(f"父级成环: {n['id']}")
                break
            seen.add(cur)
            cur = by_id.get(cur, {}).get("parent")

    # 关系对称性提示（不是错误，仅提示：A→B 但 B 未列 A）
    for n in nodes:
        for r in n.get("relations", []):
            if n["id"] not in by_id.get(r, {}).get("relations", []):
                pass  # 目前的数据规范允许单向关系，此处不强制
    return errors


def stats(nodes: list[dict], domains: list[dict]) -> dict:
    """Counts for both seed items (`domain`/`parent`) and stored nodes
    (`domainId`/`parentId`) — the "before" side is read from Markdown."""
    domain_ids = [d["id"] for d in domains if d["id"] != "all"]

    def dom_of(n: dict) -> str:
        return n.get("domain") or n.get("domainId") or "?"

    def parent_of(n: dict) -> str | None:
        return n.get("parent") or n.get("parentId")

    by_domain = {d: 0 for d in domain_ids}
    for n in nodes:
        d = dom_of(n)
        by_domain[d] = by_domain.get(d, 0) + 1
    pairs = set()
    for n in nodes:
        for r in n.get("relations", []):
            pairs.add(tuple(sorted((n["id"], r))))
    isolated = [n["id"] for n in nodes if not n.get("relations") and not parent_of(n)]
    present = {d for d in (dom_of(n) for n in nodes) if d and d != "?"}
    return {
        "domains": len(domain_ids),
        "domains_present": len(present),
        "domains_present_ids": sorted(present),
        "nodes": len(nodes),
        "relations": len(pairs),
        "isolated": len(isolated),
        "isolated_ids": sorted(isolated),
        "by_domain": by_domain,
    }


def nodes_from_seed(seed: list[dict], existing: dict[str, dict]) -> list[dict]:
    nodes = []
    for item in seed:
        old = existing.get(item["id"])
        created = old.get("createdAt") if old else NOW
        nodes.append(
            {
                "id": item["id"],
                "title": item["title"],
                "englishName": item.get("en", ""),
                "type": "concept",
                "domainId": item["domain"],
                "parentId": item.get("parent"),
                "relations": list(dict.fromkeys(item.get("relations", []))),
                "tags": list(dict.fromkeys(item.get("tags", []))),
                "stage": item.get("stage") or (old.get("stage") if old else "常青") or "常青",
                "createdAt": created,
                "updatedAt": NOW,
                "content": item["content"].strip(),
            }
        )
    return nodes


def is_unchanged(old: dict, new: dict) -> bool:
    keys = ("title", "englishName", "domainId", "parentId", "relations", "tags", "stage", "content")
    return all(old.get(k) == new.get(k) for k in keys)


def backup() -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"migrate-0.5-{stamp}"
    target.mkdir(parents=True, exist_ok=False)
    for sub in ("knowledge/nodes",):
        shutil.copytree(DATA / sub, target / sub)
    for name in ("domains.json", "nodes.json", "queue.json"):
        src = DATA / name
        if src.exists():
            shutil.copy2(src, target / name)
    return target


def write_nodes(nodes: list[dict]) -> None:
    NODES_DIR.mkdir(parents=True, exist_ok=True)
    keep = set()
    for n in nodes:
        keep.add(n["id"])
        (NODES_DIR / f"{n['id']}.md").write_text(frontmatter.render(n), encoding="utf-8")
    for path in NODES_DIR.glob("*.md"):
        if path.stem not in keep:
            path.unlink()


def rebuild_nodes_json(nodes: list[dict]) -> None:
    payload = json.dumps({"version": 1, "items": nodes}, ensure_ascii=False, indent=2) + "\n"
    NODES_JSON.write_text(payload, encoding="utf-8")


def remap_queue(valid_domains: set[str]) -> list[str]:
    """Queue items keep their workflow state but must point at a real domain."""
    if not QUEUE_JSON.exists():
        return []
    data = json.loads(QUEUE_JSON.read_text(encoding="utf-8"))
    changed = []
    for item in data.get("items", []):
        old = item.get("domainId")
        new = DOMAIN_REMAP.get(old, HUMANITIES_SPLIT.get(old, old))
        if new != old:
            item["domainId"] = new
            changed.append(f"{item.get('id')}: {old} → {new}")
        if item["domainId"] not in valid_domains:
            item["domainId"] = "natural-science"
            changed.append(f"{item.get('id')}: 未知领域回退为 natural-science")
    QUEUE_JSON.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return changed


def build_record(seed: list[dict], existing: dict[str, dict], before: dict, after: dict) -> dict:
    seed_ids = {n["id"] for n in seed}
    added = sorted(seed_ids - set(existing))
    kept = sorted(seed_ids & set(existing))
    removed = sorted(set(existing) - seed_ids)
    domain_moves = []
    for nid in kept:
        old = existing[nid]
        # 以迁移后实际写盘的领域为准：旧 id 的映射表只用于队列，不覆盖种子判断
        new_domain = next(n["domain"] for n in seed if n["id"] == nid)
        old_domain = old["domainId"]
        if old_domain != new_domain:
            domain_moves.append(
                {"id": nid, "title": old["title"], "from": old_domain, "to": new_domain}
            )
    return {
        "version": "0.5.0",
        "generated_at": NOW,
        "before": before,
        "after": after,
        "added": added,
        "added_count": len(added),
        "kept": len(kept),
        "removed": removed,
        "domain_moves": domain_moves,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="写入磁盘（默认只做校验）")
    ap.add_argument("--check", action="store_true", help="只校验")
    ap.add_argument(
        "--record-from",
        metavar="DATA_DIR",
        help="以某个历史版本的 data/ 为基线，只重算并重写迁移记录（不写知识数据）",
    )
    args = ap.parse_args()

    if args.record_from:
        baseline = load_existing(Path(args.record_from).resolve())
        seed = load_seed()
        domains = load_domains()
        missing = sorted(set(baseline) - {n["id"] for n in seed})
        if missing:
            print(f"基线中这些节点在新数据里不存在: {missing}")
        before = stats(list(baseline.values()), domains)
        after = stats(seed, domains)
        record = build_record(seed, baseline, before, after)
        RECORD_FILE.write_text(
            json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"迁移前: {before}")
        print(f"迁移后: {after}")
        print(f"新增 {record['added_count']}，保留 {record['kept']}，领域迁移 {len(record['domain_moves'])}")
        print(f"迁移记录已重写: {RECORD_FILE.relative_to(ROOT)}")
        return 0

    domains = load_domains()
    seed = load_seed()
    existing = load_existing()
    errors = validate(seed, domains)

    missing = sorted(set(existing) - {n["id"] for n in seed})
    if missing:
        errors.append(f"原有节点在新数据中缺失: {missing}")

    before = stats(list(existing.values()), domains)

    print(f"种子节点: {len(seed)} | 现有节点: {len(existing)} | 领域: {len(domains) - 1}")
    print(f"迁移前: {before}")
    if errors:
        print("\n校验未通过：")
        for e in errors:
            print("  ✗", e)
        return 1
    print("校验通过 ✓")

    if not args.apply:
        print("\n（dry-run，加 --apply 才会写盘）")
        return 0

    backup_path = backup()
    print(f"已备份到 {backup_path.relative_to(ROOT)}")

    nodes = nodes_from_seed(seed, existing)
    # 未变化的节点保留原 updatedAt，重复执行不产生噪音 diff
    for n in nodes:
        old = existing.get(n["id"])
        if old and is_unchanged(old, n):
            n["updatedAt"] = old.get("updatedAt") or NOW
    write_nodes(nodes)
    rebuild_nodes_json(nodes)

    valid_domains = {d["id"] for d in domains if d["id"] != "all"}
    queue_changes = remap_queue(valid_domains)

    after = stats(nodes, domains)
    record = build_record(seed, existing, before, after)
    record["queue_remaps"] = queue_changes
    RECORD_FILE.write_text(
        json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    print(f"迁移后: {after}")
    print(f"新增 {record['added_count']} 个节点，领域迁移 {len(record['domain_moves'])} 个")
    print(f"迁移记录: {RECORD_FILE.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
