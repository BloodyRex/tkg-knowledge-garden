"""TKG 0.5.0 验收脚本：数据完整性 + 内容质量（任务书§九）。

用法（在 TKG-0.5.0/ 目录下）::

    python scripts/verify_0.5.py

只读，不写任何文件。退出码 0 = 全部通过。
"""
from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app import frontmatter  # noqa: E402

DATA = ROOT / "data"
NODES_DIR = DATA / "knowledge" / "nodes"
REQUIRED_DOMAINS = [
    "natural-science",
    "mathematics-logic",
    "technology-engineering",
    "medicine-health",
    "history-civilization",
    "humanities-arts",
    "society-politics",
    "economics-business",
    "life-practice",
]
# 0.4.2 时代的 39 个节点 ID：迁移不允许丢失
ORIGINAL_IDS = {
    "n-aesthetics", "n-agent", "n-agriculture", "n-carbon-cycle", "n-chemosynthesis",
    "n-children-media", "n-chlorophyll", "n-chloroplast", "n-climate", "n-cognitive-bias",
    "n-comfyui", "n-complex-life", "n-cosmic-web", "n-deep-sea", "n-evolution",
    "n-faceid", "n-fatty-acid", "n-fed", "n-hydrothermal", "n-inflation",
    "n-inflation-expectations", "n-interest-rate", "n-jingwei", "n-knowledge-graph",
    "n-kuafu", "n-llm", "n-lora", "n-memory", "n-night-sky", "n-photosynthesis",
    "n-rag", "n-renaissance", "n-science-literacy", "n-shanhaijing", "n-silk-road",
    "n-solar-terms", "n-trans-fat", "n-transformer", "n-unsaturated-fat",
}
# 0.4 时代的人文与社会（拆分前的来源）
OLD_HUMANITIES = {
    "n-aesthetics", "n-shanhaijing", "n-jingwei", "n-kuafu",
    "n-science-literacy", "n-children-media", "n-cognitive-bias", "n-memory",
}

results: list[tuple[bool, str]] = []


def check(ok: bool, label: str, detail: str = "") -> None:
    results.append((ok, label))
    mark = "PASS" if ok else "FAIL"
    print(f"  [{mark}] {label}" + (f" — {detail}" if detail else ""))


def main() -> int:
    domains = json.loads((DATA / "domains.json").read_text(encoding="utf-8"))
    domain_ids = [d["id"] for d in domains if d["id"] != "all"]
    labels = {d["id"]: d["label"] for d in domains}
    nodes = [frontmatter.parse(p.read_text(encoding="utf-8")) for p in sorted(NODES_DIR.glob("*.md"))]
    ids = [n["id"] for n in nodes]
    by_id = {n["id"]: n for n in nodes}

    print("\n① 数据完整性")
    check(domain_ids == REQUIRED_DOMAINS, "九个一级分类齐全且顺序正确", ", ".join(labels[d] for d in domain_ids))
    check(len(set(d["color"] for d in domains if d["id"] != "all")) == 9, "九个领域配色互不相同")
    dupes = [i for i, c in Counter(ids).items() if c > 1]
    check(not dupes, "节点 ID 无重复", f"重复: {dupes}" if dupes else f"{len(ids)} 个节点")
    bad_domain = [n["id"] for n in nodes if n["domainId"] not in domain_ids]
    check(not bad_domain, "每个节点都有有效 domainId", f"非法: {bad_domain}" if bad_domain else "全部指向九大分类")
    dangling_parent = [n["id"] for n in nodes if n["parentId"] and n["parentId"] not in by_id]
    check(not dangling_parent, "父级引用无悬空", f"悬空: {dangling_parent}" if dangling_parent else "无")
    dangling_rel = [(n["id"], r) for n in nodes for r in n["relations"] if r not in by_id]
    check(not dangling_rel, "关系引用无悬空", f"悬空: {dangling_rel[:5]}" if dangling_rel else "无")
    self_rel = [n["id"] for n in nodes if n["id"] in n["relations"]]
    check(not self_rel, "没有指向自身的关系", f"自指: {self_rel}" if self_rel else "无")

    # 父级成环
    cyclic = []
    for n in nodes:
        seen, cur = set(), n["id"]
        while cur:
            if cur in seen:
                cyclic.append(n["id"])
                break
            seen.add(cur)
            cur = by_id.get(cur, {}).get("parentId")
    check(not cyclic, "父级链无环", f"成环: {cyclic}" if cyclic else "无环")

    missing = sorted(ORIGINAL_IDS - set(ids))
    check(not missing, "原有 39 个知识节点一个未丢", f"缺失: {missing}" if missing else "全部保留原 ID")
    cross_domain_parent = [
        n["id"] for n in nodes if n["parentId"] and by_id[n["parentId"]]["domainId"] != n["domainId"]
    ]
    check(not cross_domain_parent, "父级与子节点同属一个领域", f"跨域父子: {cross_domain_parent}" if cross_domain_parent else "无")

    print("\n② 内容质量")
    empty_fields = [
        n["id"] for n in nodes
        if not n.get("title") or not n.get("englishName") or not n.get("tags") or not n.get("content")
    ]
    check(not empty_fields, "基础字段完整（标题/英文名/标签/简介）", f"缺字段: {empty_fields}" if empty_fields else "126/126 完整")
    short = [n["id"] for n in nodes if len(n["content"]) < 80]
    long = [n["id"] for n in nodes if len(n["content"]) > 200]
    lens = sorted(len(n["content"]) for n in nodes)
    check(not short, "简介不短于 80 字", f"过短: {short}" if short else f"最短 {lens[0]} 字")
    check(not long, "简介不长于 200 字", f"过长: {long}" if long else f"最长 {lens[-1]} 字")
    iso = [n["id"] for n in nodes if not n["relations"] and not n["parentId"]]
    check(not iso, "没有孤立节点（无关系且无父级）", f"孤立: {iso}" if iso else "0 个孤立节点")
    no_rel = [n["id"] for n in nodes if not n["relations"]]
    check(not no_rel, "每个节点至少一条语义关系", f"无关系: {no_rel}" if no_rel else "126/126")
    cross_edges = {
        tuple(sorted((n["id"], r)))
        for n in nodes
        for r in n["relations"]
        if by_id.get(r) and by_id[r]["domainId"] != n["domainId"]
    }
    check(len(cross_edges) >= 40, "跨领域关系足够多（图谱是一张网，不是九个目录）", f"{len(cross_edges)} 条跨域关系")
    same = {(n["title"]) for n in nodes}
    check(len(same) == len(nodes), "没有重名节点", f"{len(same)} 个唯一标题")

    # 人文与社会的拆分必须真的分散到两个领域
    hum = {n["id"]: n["domainId"] for n in nodes if n["id"] in OLD_HUMANITIES}
    split_ok = (
        all(d in {"humanities-arts", "society-politics", "medicine-health"} for d in hum.values())
        and len(set(hum.values())) >= 2
    )
    check(split_ok, "旧「人文与社会」已按内容拆分（未整体塞进单一新分类）",
          ", ".join(f"{k}→{v}" for k, v in sorted(hum.items())))

    print("\n③ 各领域节点数")
    counts = Counter(n["domainId"] for n in nodes)
    for d in domain_ids:
        print(f"     {labels[d]:6} {counts.get(d, 0):>3}")
    check(all(counts.get(d, 0) >= 10 for d in domain_ids), "每个领域至少 10 个节点")
    total = len(nodes)
    check(100 <= total <= 180, f"节点总量 {total} 落在 100–180 区间（0.5.1 增加二级分支层后上调）")

    print("\n④ 迁移留痕")
    record_file = ROOT / "docs" / "0.5_迁移记录.json"
    branch_file = ROOT / "docs" / "0.5.1_二级分支记录.json"
    if record_file.exists():
        rec = json.loads(record_file.read_text(encoding="utf-8"))
        check(rec["added_count"] > 0, "0.5 新增节点已登记", f"+{rec['added_count']}")
        check(bool(rec["domain_moves"]), "0.5 领域迁移已登记", f"{len(rec['domain_moves'])} 条")
    if branch_file.exists():
        br = json.loads(branch_file.read_text(encoding="utf-8"))
        check(br["nodes_after"] == total, "0.5.1 二级分支记录与当前数据一致", f"{br['nodes_after']} vs {total}")
        roots = br["roots_per_domain"]
        check(all(3 <= c <= 5 for c in roots.values()), "每个领域 3–5 个一级分支",
              ", ".join(f"{k.split('-')[0]}:{v}" for k, v in sorted(roots.items())))
    else:
        check(False, "迁移记录存在", "缺少 docs/0.5_迁移记录.json")

    failed = [label for ok, label in results if not ok]
    print(f"\n结果: {len(results) - len(failed)} 通过 / {len(failed)} 失败")
    if failed:
        for f in failed:
            print("  ✗", f)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
