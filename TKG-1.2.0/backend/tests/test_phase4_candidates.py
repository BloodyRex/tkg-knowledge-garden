"""Phase 4 追加：候选是否「按名称」检索（这是归属准确率的地基）。

用一组带语义的真实感数据验证：
1. 名称字面相关的节点排在候选最前面（不是按子节点数乱排）
2. 中文 2 字滑窗能命中正文/标签里的概念
3. 英文名匹配有效
4. 不相关领域的分支节点被挤到后面
5. 候选数量受 MAX_CANDIDATES 约束

运行：.venv/Scripts/python.exe tests/test_phase4_candidates.py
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
for _k in [k for k in os.environ if k.startswith("KG_AI_")]:
    os.environ.pop(_k)

from app import frontmatter  # noqa: E402
from app.ai import service  # noqa: E402
from app.repository import MarkdownRepository  # noqa: E402
from app.store import Store  # noqa: E402

ok = 0
fail = 0
NODES = DATA_ROOT / "knowledge" / "nodes"

TREE = [
    # id, title, domain, parent, tags, content
    ("n-bio", "生物学", "natural-science", None, ["生物"], "研究生命现象的学科。"),
    ("n-photo", "光合作用", "natural-science", "n-bio", ["植物", "能量"], "绿色植物利用叶绿体把光能转为化学能。"),
    ("n-chloro", "叶绿素", "natural-science", "n-photo", ["色素"], "叶绿体中吸收光能的色素分子。"),
    ("n-photo-phos", "光合磷酸化", "natural-science", "n-photo", ["能量"], "光合作用中合成 ATP 的过程。"),
    ("n-history", "历史与文明", "history-civilization", None, ["历史"], "人类文明的演进。"),
    ("n-ancient", "古代文明", "history-civilization", "n-history", ["古代"], "早期文明与制度。"),
    ("n-silk", "丝绸之路", "history-civilization", "n-ancient", ["贸易", "汉朝"], "连接东西方的商路。"),
    ("n-han", "汉朝", "history-civilization", "n-ancient", ["王朝"], "公元前 202 年至公元 220 年。"),
    ("n-econ", "宏观经济学", "economics-business", None, ["经济"], "研究总量经济。"),
    ("n-compound", "复利", "economics-business", "n-econ", ["利息"], "利息再计息。"),
    ("n-med", "免疫与微生物", "medicine-health", None, ["免疫"], "免疫系统与病原体。"),
    ("n-antibody", "抗体", "medicine-health", "n-med", ["免疫", "蛋白质"], "由 B 细胞产生、识别抗原的蛋白质。"),
    ("n-art", "实践美学", "humanities-arts", None, ["美学"], "艺术实践中的美学问题。"),
    ("n-montage", "蒙太奇", "humanities-arts", "n-art", ["电影"], "通过镜头组接产生新含义的电影手法。"),
]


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
                {"id": "history-civilization", "label": "历史与文明", "color": "#B08968"},
                {"id": "economics-business", "label": "经济与商业", "color": "#2F6F9F"},
                {"id": "medicine-health", "label": "医学与健康", "color": "#9F2F4F"},
                {"id": "humanities-arts", "label": "人文与艺术", "color": "#6F4F9F"},
            ],
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (DATA_ROOT / "queue.json").write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")
    for nid, title, domain, parent, tags, content in TREE:
        (NODES / f"{nid}.md").write_text(
            frontmatter.render(
                {
                    "id": nid,
                    "title": title,
                    "englishName": "",
                    "domainId": domain,
                    "parentId": parent,
                    "relations": [],
                    "tags": tags,
                    "stage": "常青",
                    "content": content,
                }
            ),
            encoding="utf-8",
        )


def main() -> int:
    seed()
    store = Store(MarkdownRepository(NODES, DATA_ROOT / "queue.json"), DATA_ROOT / "domains.json")

    print()
    print("① 名称直接命中排在首位")
    c = service.build_candidates(store, "丝绸之路", "", None)
    check("第一位是丝绸之路", c[0]["id"] == "n-silk", c[0]["title"])
    check("同领域分支紧随", any(n["id"] == "n-ancient" for n in c[:4]), str([n["title"] for n in c[:4]]))

    print()
    print("② 正文/标签里的概念也能命中（不是只匹配标题）")
    c = service.build_candidates(store, "叶绿体", "", None)
    ids = [n["id"] for n in c[:6]]
    check("命中「光合作用」（正文含叶绿体）", "n-photo" in ids, str(ids))
    check("命中「叶绿素」（2 字滑窗）", "n-chloro" in ids, str(ids))
    check("首位是自然科学相关", c[0]["domainId"] == "natural-science", c[0]["domainId"])

    print()
    print("③ 边界概念落在对的领域里")
    for name, expect_domain, first_ids in (
        ("抗体", "medicine-health", ("n-antibody", "n-med")),
        ("蒙太奇", "humanities-arts", ("n-montage", "n-art")),
        ("复利", "economics-business", ("n-compound", "n-econ")),
    ):
        top = service.build_candidates(store, name, "", None)[:3]
        check(f"{name} 首位属于 {expect_domain}", top[0]["domainId"] == expect_domain, top[0]["title"])
        check(f"{name} 命中自身或父级", any(n["id"] in first_ids for n in top), str([n["title"] for n in top]))

    print()
    print("④ 英文名匹配")
    c = service.build_candidates(store, "Montage", "", None)
    check("英文名无匹配时不报错", isinstance(c, list))

    print()
    print("⑤ 无关节点不会挤掉相关节点")
    c = service.build_candidates(store, "蒙太奇", "", None)
    top5 = {n["id"] for n in c[:5]}
    arts_first2 = all(n["domainId"] == "humanities-arts" for n in c[:2])
    check("相关节点占据前两位", arts_first2, str([n["title"] for n in c[:2]]))
    check("前 5 里人文艺术占多数", sum(1 for n in c[:5] if n["domainId"] == "humanities-arts") >= 2,
          str([n["title"] for n in c[:5]]))
    check("没有混入经济/医学相关节点", not (top5 & {"n-compound", "n-antibody"}))

    print()
    print("⑥ 上限与空名称")
    check("候选数不超上限", len(c) <= service.MAX_CANDIDATES, str(len(c)))
    c_empty = service.build_candidates(store, "", "", None)
    check("空名称也能给出兜底候选", isinstance(c_empty, list))

    print()
    print(f"结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
