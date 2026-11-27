"""Phase 7 / 1.1：新增节点被 AI 忽略、笔记落盘、AI 知识扩展。

覆盖：
1. 本次会话新建的节点进入 AI 候选（即使它没有子节点、名称也不相关）
2. notes 字段 Markdown 往返（多行原文块、空值不落盘）
3. create_expansion 原子批量入库：父子/双向关联/默认笔记/去重/全败不写盘
4. service.expand 对模型输出的逐项校验（重复标题、虚构领域、虚构父级、排除列表）
5. AI 扩展只出提案、不写库

运行：.venv/Scripts/python.exe tests/test_phase7_expansion.py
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
from app.ai.schemas import ExpandRequest  # noqa: E402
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


DOMAIN_ROWS = [
    {"id": "all", "label": "全部领域", "color": "#555b60"},
    {"id": "natural-science", "label": "自然科学", "color": "#0F8A5F"},
    {"id": "life-practice", "label": "生活与实践", "color": "#B8558C"},
    {"id": "medicine-health", "label": "医学与健康", "color": "#9F2F4F"},
]


def write_node(nid: str, title: str, domain: str, parent=None, content="测试简介。", notes=""):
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
                "content": content,
                "notes": notes,
            }
        ),
        encoding="utf-8",
    )


def seed() -> None:
    NODES.mkdir(parents=True, exist_ok=True)
    DOMAINS.write_text(json.dumps(DOMAIN_ROWS, ensure_ascii=False), encoding="utf-8")
    QUEUE.write_text(json.dumps({"version": 1, "items": []}), encoding="utf-8")
    write_node("n-bio", "生物学", "natural-science")
    write_node("n-photo", "光合作用", "natural-science", "n-bio", "绿色植物把光能转为化学能。")
    write_node("n-chloro", "叶绿素", "natural-science", "n-photo")
    write_node("n-life", "生活与实践", "life-practice")
    write_node("n-cook", "烹饪", "life-practice", "n-life")
    write_node("n-med", "医学与健康", "medicine-health")
    write_node("n-vaccine", "疫苗", "medicine-health", "n-med")
    # 把候选池灌满：验证新节点仍能挤进候选（不是靠名称匹配）
    for i in range(52):
        write_node(f"n-fill-{i:02d}", f"填充概念{i:02d}", "medicine-health", "n-med")


CANNED: dict = {}


async def fake_chat(settings, system, user, **kwargs):
    value = CANNED.get("result")
    if isinstance(value, Exception):
        raise value
    return value


def run(coro):
    return asyncio.run(coro)


def main() -> int:
    seed()
    store = Store(MarkdownRepository(NODES, QUEUE), DOMAINS)
    before = len(store.nodes)

    print("\n① 新节点进入 AI 候选（本次会话新增优先）")
    created = store.create_node(
        {
            "title": "刚新增的叶子概念",
            "englishName": "Freshly Added Leaf",
            "domainId": "natural-science",
            "parentId": "n-photo",
            "tags": ["新词条"],
            "content": "用户刚刚录入、还没有任何子节点的概念。",
        }
    )
    cands = service.build_candidates(store, "完全无关的名称", "", "natural-science")
    ids = [n["id"] for n in cands]
    check("新节点出现在候选里", created["id"] in ids, str(ids[:5]))
    check("新节点排在前 10（新条目优先给模型看）", created["id"] in ids[:10])
    check("候选不超上限", len(cands) <= service.MAX_CANDIDATES, str(len(cands)))
    check("同领域无子节点的叶子也在候选里", "n-chloro" in ids)

    print("\n② notes 字段 Markdown 往返")
    notes = (
        "1. 维基百科：[光合作用](https://zh.wikipedia.org/wiki/光合作用)\n"
        "2. 关联到 [叶绿体](https://zh.wikipedia.org/wiki/叶绿体)\n"
        "3. 待补充：\n"
    )
    text = frontmatter.render(
        {
            "id": "n-note",
            "title": "带笔记的节点",
            "englishName": "Note",
            "domainId": "natural-science",
            "parentId": None,
            "relations": [],
            "tags": [],
            "stage": "萌芽",
            "content": "正文",
            "notes": notes,
        }
    )
    check("多行笔记写成 YAML 块", "notes: |" in text, text.split("---")[1][:200])
    parsed = frontmatter.parse(text)
    check("笔记内容逐字往返（行尾空白规范化）", parsed["notes"] == notes.rstrip(), repr(parsed["notes"]))
    empty = frontmatter.render({"id": "n-empty", "title": "空笔记", "domainId": "natural-science", "notes": ""})
    check("空笔记不写入 frontmatter", "notes:" not in empty)

    print("\n③ create_expansion：默认父级、双向关联、默认笔记")
    created_nodes, seed_updated = store.create_expansion(
        "n-photo",
        [
            {
                "title": "光呼吸",
                "englishName": "Photorespiration",
                "domainId": "natural-science",
                "parentId": None,
                "reason": "与光合作用共用 Rubisco，是同一代谢网络的分支",
                "summary": "光呼吸是植物在光照下消耗氧气并释放二氧化碳的过程。",
                "tags": ["代谢", "植物"],
            },
            {
                "title": "光合有效辐射",
                "englishName": "PAR",
                "domainId": "natural-science",
                "parentId": "n-ghost",
                "reason": "衡量植物可用来进行光合作用的波段能量",
                "summary": "光合有效辐射指 400-700 纳米波段内可被色素吸收的辐射。",
                "tags": ["光", "测量"],
            },
            {
                "title": "人工光栽培",
                "domainId": "life-practice",
                "parentId": "n-cook",
                "reason": "把光合作用原理用于室内种植",
                "summary": "人工光栽培用灯具代替日照，在室内为植物提供生长所需的光。",
                "tags": ["园艺"],
            },
        ],
    )
    check("批量创建 3 个节点", len(created_nodes) == 3, str([n["title"] for n in created_nodes]))
    by_title = {n["title"]: n for n in created_nodes}
    check("同领域缺父级时挂到种子下", by_title["光呼吸"]["parentId"] == "n-photo")
    check("虚构父级回落到种子", by_title["光合有效辐射"]["parentId"] == "n-photo")
    check("跨领域沿用真实父级", by_title["人工光栽培"]["parentId"] == "n-cook")
    check("新节点都关联种子", all("n-photo" in n["relations"] for n in created_nodes))
    check("种子补上双向关联", set(seed_updated["relations"]) == {n["id"] for n in created_nodes},
          str(seed_updated["relations"]))
    check("默认笔记包含发散理由", by_title["光呼吸"]["notes"].startswith("1. AI 扩展：由「光合作用」发散"))
    check("默认笔记固定挂维基百科链接",
          "https://zh.wikipedia.org/wiki/" in by_title["光呼吸"]["notes"])
    check("新节点落盘", (NODES / f"{created_nodes[0]['id']}.md").exists())

    reloaded = Store(MarkdownRepository(NODES, QUEUE), DOMAINS)
    again = reloaded.get_node("n-photo")
    loaded_new = reloaded.get_node(created_nodes[0]["id"])
    check("重新加载后关联仍在", set(again["relations"]) == {n["id"] for n in created_nodes})
    check("重新加载后笔记仍在", loaded_new["notes"] == created_nodes[0]["notes"])

    print("\n④ 重复标题全批拒绝、不写盘")
    count_before = len(store.nodes)
    md_before = len(list(NODES.glob("*.md")))
    try:
        store.create_expansion(
            "n-photo",
            [
                {"title": "光呼吸2", "domainId": "natural-science", "summary": "新词条"},
                {"title": "光呼吸", "domainId": "natural-science", "summary": "重复词条"},
            ],
        )
        check("重复标题会报错", False)
    except ValueError as e:
        check("重复标题会报错", "已存在" in str(e), str(e))
    check("失败时节点数不变", len(store.nodes) == count_before)
    check("失败时没有多写文件", len(list(NODES.glob("*.md"))) == md_before)

    print("\n⑤ service.expand 逐项校验（mock 模型，不联网）")
    service.chat_json = fake_chat
    CANNED["result"] = {
        "items": [
            {
                "title": "卡尔文循环",
                "englishName": "Calvin cycle",
                "domainId": "natural-science",
                "parentId": "n-photo",
                "reason": "光合作用暗反应的核心途径",
                "summary": "卡尔文循环是光合作用中固定二氧化碳并合成糖的循环反应。",
                "tags": ["暗反应", "碳固定"],
            },
            {
                "title": "光合作用",
                "domainId": "natural-science",
                "reason": "重复现有节点",
                "summary": "已存在。",
            },
            {
                "title": "光饱和点",
                "domainId": "fake-domain",
                "parentId": "n-ghost",
                "reason": "光合速率不再随光强增加而上升的临界点",
                "summary": "光饱和点是光合速率达到最大时对应的光照强度。",
                "tags": "光强, 测量",
            },
            {
                "title": "光饱和点",
                "domainId": "natural-science",
                "reason": "同批重复",
                "summary": "重复。",
            },
            {
                "title": "已排除概念",
                "domainId": "natural-science",
                "reason": "用户已看过",
                "summary": "不应出现。",
            },
        ]
    }
    res = run(service.expand(store, ExpandRequest(nodeId="n-photo", count=6, excludeTitles=["已排除概念"])))
    titles = [i.title for i in res.items]
    check("有效提案保留", "卡尔文循环" in titles, str(titles))
    check("现有节点被过滤", "光合作用" not in titles)
    check("排除列表被尊重", "已排除概念" not in titles)
    check("同批重复只留一条", titles.count("光饱和点") == 1, str(titles))
    check("虚构领域回落到种子领域", res.items[1].domainId == "natural-science", res.items[1].domainId)
    check("虚构父级回落到种子", res.items[1].parentId == "n-photo", str(res.items[1].parentId))
    check("领域标签已给出", res.items[0].domainLabel == "自然科学")
    check("重复标题给出告警", any("已在知识库中" in w for w in res.warnings), str(res.warnings))
    check("扩展不写库", len(store.nodes) == count_before)
    check("模型信息透传", res.provider == "" or isinstance(res.provider, str))

    print("\n⑥ 全部重复时明确报错")
    CANNED["result"] = {"items": [{"title": "光合作用"}, {"title": "叶绿素"}]}
    try:
        run(service.expand(store, ExpandRequest(nodeId="n-photo")))
        check("没有可用提案会报错", False)
    except AIError as e:
        check("没有可用提案会报错", e.code == "empty_result", e.message)

    print(f"\n结果: {ok} 通过 / {fail} 失败（种子库 {before} -> {len(store.nodes)} 节点）")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        _TMP.cleanup()
