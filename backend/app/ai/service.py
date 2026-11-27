"""AI 业务层：有限上下文 → 调模型 → 逐项对照真实数据 → 返回建议（不写库）。

两条硬规则在这里落实：
1. 模型输出是不可信输入：domainId / parentId / relationIds 全部要能对上**服务端提供
   的真实候选**，否则丢弃并在 warnings 里说明。
2. 本模块不调用任何写方法：没有 create/update/delete，也没有 Repository 引用。
"""
from __future__ import annotations

import logging
import re
from typing import Dict, List, Optional

from pydantic import ValidationError

from .config import AISettings
from .settings_store import effective_settings
from .prompts import (
    DESCRIBE_SYSTEM,
    EXPAND_SYSTEM,
    EXPAND_USER_TEMPLATE,
    FILL_SYSTEM,
    FILL_USER_TEMPLATE,
    DESCRIBE_TASK,
    DESCRIBE_USER_TEMPLATE,
    PLACEMENT_SYSTEM,
    PLACEMENT_USER_TEMPLATE,
)
from .provider import AIError, chat_json
from .schemas import (
    FILL_FIELD_KEYS,
    DescriptionDraft,
    ExpansionItem,
    ExpansionResult,
    ExpandRequest,
    FillRequest,
    FillResult,
    RawExpansion,
    RawFill,
    DescribeRequest,
    PlacementRequest,
    PlacementSuggestion,
    RawDescription,
    RawPlacement,
    SuggestionOption,
)

log = logging.getLogger("kg.ai")

MAX_CANDIDATES = 48
MAX_RECENT = 10
MAX_NEIGHBOURS = 6
MAX_ALTERNATIVES = 2
MAX_RELATIONS = 4
MAX_DIRECTIONS = 3
MAX_UNCERTAINTY = 3
MAX_EXPANSIONS = 8
SUMMARY_MAX = 240
CONTENT_MAX = 4000
EXPANSION_TAG_MAX = 16


def _clip(text: str, limit: int) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _short(text: str, limit: int = 100) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _domain_map(store) -> Dict[str, dict]:
    return {d["id"]: d for d in store.domains if d["id"] != "all"}


def _name_tokens(name: str) -> set:
    """把名称拆成检索用片段：中文取 2 字滑窗，英文取 3 字以上的词。"""
    text = (name or "").strip()
    toks = set()
    han = "".join(re.findall(r"[一-鿿]", text))
    if han:
        if len(han) <= 2:
            toks.add(han)
        else:
            toks.update(han[i : i + 2] for i in range(len(han) - 1))
    for word in re.findall(r"[A-Za-z]{3,}", text):
        toks.add(word.lower())
    return toks


def _match_score(node: dict, name: str, tokens: set) -> int:
    """名称相关性打分：标题完全一致 > 标题包含 > 标签/正文出现。"""
    title = node.get("title") or ""
    english = node.get("englishName") or ""
    tags = " ".join(node.get("tags") or [])
    body = node.get("content") or ""
    haystack = f"{title} {english} {tags} {body}"
    score = 0
    if name and title == name:
        score += 100
    if name and (name in title or (title and title in name)):
        score += 40
    for tok in tokens:
        if tok in title:
            score += 12
        elif tok in english.lower():
            score += 10
        elif tok in tags:
            score += 8
        elif tok in haystack:
            score += 3
    return score


def build_candidates(store, name: str, english_name: str, domain_id: Optional[str]) -> List[dict]:
    """按「名称 + 本次会话新增」检索候选，而不是给一堆通用节点。

    顺序（前 10 个最重要）：
    1. 本次运行期刚新建/扩展出的节点 —— 刚录入的词条必须能被下一条推荐到；
    2. 名称/英文名直接命中的节点；
    3. 与名称字面相关（标题/标签/正文）的节点；
    4. 这些节点所属领域的分支节点与父节点；
    5. 其它节点补足（同领域优先）。

    候选只是给模型看的「可选范围」，最终仍逐项对照真实节点校验；但候选里
    没有的叶子节点，模型永远不可能推荐，所以这里要保证新节点与同领域叶子
    节点都能进入名单。
    """
    seen: Dict[str, dict] = {}

    def push(node: Optional[dict], force: bool = False) -> None:
        if not node or node["id"] in seen:
            return
        if not force and len(seen) >= MAX_CANDIDATES:
            return
        seen[node["id"]] = node

    # 1) 本次会话新增的节点（刚建完就能被 AI 看到）
    for node in store.recent_nodes(MAX_RECENT):
        push(node, force=True)

    # 2) 名称直接命中
    for node in store.search(name):
        push(node)
    if english_name:
        for node in store.search(english_name):
            push(node)

    # 3) 名称相关性排序（覆盖全库，不限领域）
    tokens = _name_tokens(name) | _name_tokens(english_name)
    scored = []
    if name or tokens:
        for node in store.nodes:
            sc = _match_score(node, name.strip(), tokens)
            if sc > 0:
                scored.append((sc, node))
        scored.sort(key=lambda x: (-x[0], x[1]["title"]))
        matched_domains: List[str] = []
        for _, node in scored[:24]:
            push(node)
            if node["domainId"] not in matched_domains:
                matched_domains.append(node["domainId"])
    else:
        matched_domains = []

    children: Dict[str, int] = {}
    for node in store.nodes:
        pid = node.get("parentId")
        if pid:
            children[pid] = children.get(pid, 0) + 1
    branches = [n for n in store.nodes if n["id"] in children]

    # 4) 命中领域的分支节点 + 命中节点的父级（补全上下文与层级）
    hint_domain = domain_id or (matched_domains[0] if matched_domains else None)
    if hint_domain:
        for node in sorted(branches, key=lambda n: (-children.get(n["id"], 0), n["title"])):
            if node["domainId"] == hint_domain:
                push(node)
    for node in list(seen.values()):
        if node.get("parentId"):
            push(store.get_node(node["parentId"]))

    # 5) 同领域叶子节点（新词条常常是叶子，不能因为没有子节点就被排除）
    if hint_domain:
        for node in store.nodes:
            if node["domainId"] == hint_domain:
                push(node)

    for node in sorted(branches, key=lambda n: (-children.get(n["id"], 0), n["title"])):
        push(node)

    # 6) 仍有余量时用其它节点补足，保持跨领域关联的可能性
    for node in store.nodes:
        push(node)
    return list(seen.values())


# 各领域一句话范围（写进提示词，边界概念才有依据可判：如 抗体 属医学还是生物学）
DOMAIN_SCOPE = {
    "natural-science": "物理、化学、生物、天文、地球、海洋、生态等基础科学",
    "mathematics-logic": "数学、几何、代数、概率统计、数论、逻辑、计算思维",
    "technology-engineering": "人工智能、计算机、软件、机器人、机械、电子、材料、能源、通信、航天",
    "medicine-health": "人体结构与生理、疾病、药理、临床、营养、公共卫生、心理健康、运动健康",
    "history-civilization": "世界史、中国史、古代文明、考古、历史人物与事件、文化遗产、战争史",
    "humanities-arts": "哲学、文学、语言学、音乐、美术、电影、建筑艺术、设计、审美",
    "society-politics": "社会学、政治学、法律、国际关系、教育、人类学、社会制度、公共治理",
    "economics-business": "宏观经济、微观经济、金融、投资、货币、商业、企业管理、创业、营销",
    "life-practice": "日常生活、饮食烹饪、农业、旅行、体育运动、户外、手工艺、实用技能、消费",
}


def _domain_lines(domains: Dict[str, dict]) -> str:
    lines = []
    for d in domains.values():
        scope = DOMAIN_SCOPE.get(d["id"], "")
        lines.append(f"- {d['id']} | {d['label']}" + (f" | {scope}" if scope else ""))
    return chr(10).join(lines)

def _recent_lines(store, limit: int = 8) -> str:
    """本次会话新建/扩展出的节点：单独点名，避免模型把它们当普通老节点忽略。"""
    lines = [
        f"- {n['id']} | {n['title']} | {n['domainId']}"
        for n in store.recent_nodes(limit)
    ]
    return chr(10).join(lines) or "（本次会话暂无新增）"


def _candidate_lines(nodes: List[dict]) -> str:
    if not nodes:
        return "（没有匹配到候选节点，请把 parentId 设为 null 并说明原因）"
    return "\n".join(
        f"- {n['id']} | {n['title']} | {n['domainId']} | {n.get('parentId') or '-'} | {_short(n.get('content', ''), 36)}"
        for n in nodes
    )


async def suggest_placement(
    store, req: PlacementRequest, settings: Optional[AISettings] = None
) -> PlacementSuggestion:
    settings = settings or effective_settings()
    domains = _domain_map(store)
    domain_id = req.domainId if req.domainId in domains else None
    candidates = build_candidates(store, req.name, req.englishName, domain_id)

    domain_lines = _domain_lines(domains)
    user = PLACEMENT_USER_TEMPLATE.format(
        name=req.name,
        english_name=req.englishName or "（无）",
        description=_short(req.description, 300) or "（无）",
        domains=domain_lines,
        candidates=_candidate_lines(candidates),
    )
    user = user[: settings.max_context_chars]

    raw_dict = await chat_json(settings, PLACEMENT_SYSTEM, user)
    try:
        raw = RawPlacement(**raw_dict)
    except ValidationError as e:
        raise AIError("schema", "AI 返回的字段结构不符合要求，请重试", 502) from e

    warnings: List[str] = []

    # --- 领域 -------------------------------------------------------------
    picked_domain: Optional[str] = raw.domainId or None
    if picked_domain and picked_domain not in domains:
        warnings.append(f"模型给出的领域「{picked_domain}」不存在，已忽略")
        picked_domain = None
    if picked_domain is None and domain_id:
        picked_domain = domain_id
        warnings.append("已沿用表单中选择的领域")

    # --- 父节点（必须真实存在且同领域） ----------------------------------
    parent_id: Optional[str] = raw.parentId or None
    if parent_id:
        node = store.get_node(parent_id)
        if node is None:
            warnings.append("推荐的父节点不在知识库中，已忽略")
            parent_id = None
        elif picked_domain and node["domainId"] != picked_domain:
            # 候选名单只是提示，真正的边界是「节点存在 + 同领域」。
            warnings.append("推荐的父节点属于其它领域；跨领域只能作为横向关联，已忽略")
            parent_id = None

    # --- 备选父节点 -------------------------------------------------------
    alternatives: List[SuggestionOption] = []
    for alt in raw.alternatives[:MAX_ALTERNATIVES]:
        node = store.get_node(alt.id)
        if node is None or node["id"] == parent_id:
            continue
        if picked_domain and node["domainId"] != picked_domain:
            continue
        alternatives.append(
            SuggestionOption(
                id=node["id"], title=node["title"], domainId=node["domainId"], reason=_clip(alt.reason, 120)
            )
        )

    # --- 横向关联（去重、排除父节点与自身） -------------------------------
    relations: List[SuggestionOption] = []
    used = set()
    for rel in raw.relations:
        rid = rel.id
        if rid in used or rid == parent_id:
            continue
        node = store.get_node(rid)
        if node is None:
            continue
        used.add(rid)
        relations.append(
            SuggestionOption(
                id=node["id"], title=node["title"], domainId=node["domainId"], reason=_clip(rel.reason, 120)
            )
        )
        if len(relations) >= MAX_RELATIONS:
            break
    dropped = len([r for r in raw.relations if r.id and store.get_node(r.id) is None])
    if dropped:
        warnings.append(f"{dropped} 条关联建议引用了不存在的节点，已过滤")

    return PlacementSuggestion(
        domainId=picked_domain,
        domainLabel=domains[picked_domain]["label"] if picked_domain in domains else None,
        domainReason=_clip(raw.domainReason, 160),
        parentId=parent_id,
        parentTitle=store.get_node(parent_id)["title"] if parent_id else None,
        parentReason=_clip(raw.parentReason, 160),
        alternatives=alternatives,
        relations=relations,
        directions=[_clip(d, 120) for d in raw.directions[:MAX_DIRECTIONS]],
        uncertainty=[_clip(u, 160) for u in raw.uncertainty[:MAX_UNCERTAINTY]],
        warnings=warnings,
        provider=settings.provider,
        model=settings.model,
    )


async def describe(
    store, req: DescribeRequest, settings: Optional[AISettings] = None
) -> DescriptionDraft:
    settings = settings or effective_settings()
    domains = _domain_map(store)
    operation = req.operation
    existing = req.existingContent.strip()
    warnings: List[str] = []

    if operation in ("expand", "refine") and not existing:
        warnings.append("没有已有描述，已按「生成」处理")
        operation = "generate"

    # 邻近知识：客户端指定的 id 优先，其次按名称匹配（都必须是真实节点）
    neighbours: List[dict] = []
    for nid in req.contextNodeIds:
        node = store.get_node(nid)
        if node and node not in neighbours:
            neighbours.append(node)
        if len(neighbours) >= MAX_NEIGHBOURS:
            break
    if len(neighbours) < MAX_NEIGHBOURS:
        for node in store.search(req.name):
            if node not in neighbours:
                neighbours.append(node)
            if len(neighbours) >= MAX_NEIGHBOURS:
                break

    neighbour_lines = (
        "\n".join(f"- {n['title']}（{n['domainId']}）：{_short(n.get('content', ''), 60)}" for n in neighbours)
        or "（无）"
    )
    domain_label = domains[req.domainId]["label"] if req.domainId in domains else "（未指定）"

    user = DESCRIBE_USER_TEMPLATE.format(
        task=DESCRIBE_TASK[operation],
        name=req.name,
        english_name=req.englishName or "（无）",
        domain=domain_label,
        tags=", ".join(req.tags) or "（无）",
        existing=_short(existing, 1500) or "（无，请写全新内容）",
        neighbours=neighbour_lines,
    )
    user = user[: settings.max_context_chars]

    raw_dict = await chat_json(settings, DESCRIBE_SYSTEM, user)
    try:
        raw = RawDescription(**raw_dict)
    except ValidationError as e:
        raise AIError("schema", "AI 返回的字段结构不符合要求，请重试", 502) from e

    summary = _clip(raw.summary, SUMMARY_MAX)
    content = raw.content.strip()
    if len(content) > CONTENT_MAX:
        warnings.append(f"正文超过 {CONTENT_MAX} 字，已截断，请手动补齐")
        content = content[:CONTENT_MAX]

    if not summary and not content:
        raise AIError("empty_result", "AI 没有返回可用内容，请换个说法重试", 502)

    return DescriptionDraft(
        operation=operation,
        summary=summary,
        content=content,
        notes=[_clip(n, 200) for n in raw.notes[:3]],
        warnings=warnings,
        provider=settings.provider,
        model=settings.model,
    )


# --- 一键填充 -------------------------------------------------------------
# 每个字段对应的 JSON 键，用于提示词里点名，避免模型输出多余内容（省 token、更快）
FIELD_TO_KEYS = {
    "domain": ["domainId"],
    "parent": ["parentId"],
    "relations": ["relations"],
    "tags": ["tags"],
    "englishName": ["englishName"],
    "summary": ["summary"],
}


def _fill_budget(fields: List[str]) -> int:
    """请求字段越少，给的上限越小 → 更快返回。"""
    n = len(fields)
    if n <= 1:
        return 700
    if n <= 3:
        return 1000
    return 1400


async def fill(store, req: FillRequest, settings: Optional[AISettings] = None) -> FillResult:
    """一次请求补齐多个字段。返回的值仍然逐项对照真实数据校验。"""
    settings = settings or effective_settings()
    domains = _domain_map(store)

    wanted: List[str] = []
    for f in req.fields or list(FILL_FIELD_KEYS):
        if f in FILL_FIELD_KEYS and f not in wanted:
            wanted.append(f)
    if not wanted:
        raise AIError("bad_request", "没有指定要填充的字段", 400)

    domain_id = req.domainId if req.domainId in domains else None
    candidates = build_candidates(store, req.name, req.englishName, domain_id)

    domain_lines = _domain_lines(domains)
    keys: List[str] = []
    for f in wanted:
        keys.extend(FIELD_TO_KEYS[f])
    keys.append("why")

    user = FILL_USER_TEMPLATE.format(
        name=req.name,
        english_name=req.englishName or "（无）",
        domain=domains[domain_id]["label"] if domain_id else "（未指定）",
        description=_short(req.description, 400) or "（无）",
        tags=", ".join(req.tags[:8]) or "（无）",
        fields="、".join(wanted),
        domains=domain_lines,
        recent=_recent_lines(store),
        candidates=_candidate_lines(candidates),
        json_keys=", ".join(keys),
    )
    user = user[: settings.max_context_chars]

    raw_dict = await chat_json(settings, FILL_SYSTEM, user, max_tokens=_fill_budget(wanted))
    try:
        raw = RawFill(**raw_dict)
    except ValidationError as e:
        raise AIError("schema", "AI 返回的字段结构不符合要求，请重试", 502) from e

    warnings: List[str] = []
    result = FillResult(filled=[], why=_clip(raw.why, 60), provider=settings.provider, model=settings.model)

    # --- 领域 ---
    if "domain" in wanted:
        picked = raw.domainId or None
        if picked and picked not in domains:
            warnings.append(f"模型给出的领域「{picked}」不存在，已忽略")
            picked = None
        if picked:
            result.domainId = picked
            result.domainLabel = domains[picked]["label"]
            result.filled.append("domain")
        elif domain_id:
            result.domainId, result.domainLabel = domain_id, domains[domain_id]["label"]
            warnings.append("沿用表单已选领域")

    effective_domain = result.domainId or domain_id

    # --- 父节点（必须真实存在、在候选内、同领域） ---
    if "parent" in wanted:
        pid = raw.parentId or None
        if pid:
            node = store.get_node(pid)
            if node is None:
                # 不存在的 id 一定是编造，直接丢弃
                warnings.append("推荐的父节点在知识库中不存在，已忽略")
                pid = None
            elif effective_domain and node["domainId"] != effective_domain:
                warnings.append("推荐的父节点属于其它领域（跨领域只能做横向关联），已忽略")
                pid = None
        if pid:
            result.parentId = pid
            result.parentTitle = store.get_node(pid)["title"]
            result.filled.append("parent")

    # --- 横向关联（去重、排除父级、必须在候选内） ---
    if "relations" in wanted:
        used = set()
        for rel in raw.relations:
            rid = rel.id
            if not rid or rid in used or rid in (result.parentId, req.parentId):
                continue
            node = store.get_node(rid)
            if node is None:
                continue
            used.add(rid)
            result.relations.append(
                SuggestionOption(
                    id=node["id"], title=node["title"], domainId=node["domainId"], reason=_clip(rel.reason, 80)
                )
            )
            if len(result.relations) >= MAX_RELATIONS:
                break
        if result.relations:
            result.filled.append("relations")

    # --- 标签 ---
    if "tags" in wanted:
        seen = set()
        for tag in raw.tags:
            t = " ".join(str(tag).split())[:20]
            if not t or t in seen:
                continue
            seen.add(t)
            result.tags.append(t)
            if len(result.tags) >= 5:
                break
        if result.tags:
            result.filled.append("tags")

    # --- 英文名（只接受 ASCII 术语） ---
    if "englishName" in wanted:
        name_en = " ".join(raw.englishName.split())[:120]
        if name_en and all(ord(c) < 128 for c in name_en):
            result.englishName = name_en
            result.filled.append("englishName")
        elif name_en:
            warnings.append("英文名里出现了非 ASCII 字符，已忽略")

    # --- 简介 ---
    if "summary" in wanted:
        summary = raw.summary.strip()
        if len(summary) > SUMMARY_MAX:
            warnings.append(f"简介超过 {SUMMARY_MAX} 字，已截断")
            summary = summary[:SUMMARY_MAX]
        if summary:
            result.summary = summary
            result.filled.append("summary")

    if not result.filled:
        raise AIError("empty_result", "AI 没有给出可用的字段，请补充一点描述后重试，或换一个模型", 502)

    result.warnings = warnings
    return result


# --- AI 知识扩展（Phase 7 / 1.1）--------------------------------------------
def _norm_title(title: str) -> str:
    return re.sub(r"[\s\W_]+", "", (title or "").lower())


def _seed_neighbour_lines(store, seed: dict) -> str:
    """种子在图里的既有关系：父级、子节点、横向关联。"""
    lines: List[str] = []
    parent = store.get_node(seed.get("parentId")) if seed.get("parentId") else None
    if parent:
        lines.append(f"- 父级：{parent['title']}（{parent['domainId']}）")
    for n in store.nodes:
        if n.get("parentId") == seed["id"]:
            lines.append(f"- 子级：{n['title']}（{n['domainId']}）")
    for rid in seed.get("relations") or []:
        node = store.get_node(rid)
        if node:
            lines.append(f"- 关联：{node['title']}（{node['domainId']}）")
    return chr(10).join(lines) or "（暂无已有关联）"


def _title_index(store, limit: int = 300) -> str:
    titles = []
    for n in store.nodes[:limit]:
        t = (n.get("title") or "").strip()
        if t:
            titles.append(t)
    if len(store.nodes) > limit:
        titles.append("…")
    return "、".join(titles) or "（空）"


async def expand(
    store, req: ExpandRequest, settings: Optional[AISettings] = None
) -> ExpansionResult:
    """以某个词条为种子，提出图中没有的新概念（只返回提案，绝不写库）。

    模型输出全部按「不可信输入」处理：标题去重、领域/父级对照真实数据，
    不合法的一律丢弃或回落，并在 warnings 里说明。
    """
    settings = settings or effective_settings()
    seed = store.get_node(req.nodeId)
    if seed is None:
        raise AIError("not_found", "种子词条不存在，可能已被删除", 404)

    domains = _domain_map(store)
    seed_domain = seed["domainId"]
    seed_domain_label = domains.get(seed_domain, {}).get("label", seed_domain)
    exclude_keys = {_norm_title(t) for t in req.excludeTitles if _norm_title(t)}
    count = max(3, min(req.count, MAX_EXPANSIONS))

    candidates = build_candidates(store, seed["title"], seed.get("englishName", ""), seed_domain)
    candidates = [c for c in candidates if c["id"] != seed["id"]]
    exclude_line = (
        "【用户已经看过、不要再提】" + "、".join(t.strip() for t in req.excludeTitles if t.strip())
        if req.excludeTitles
        else ""
    )

    user = EXPAND_USER_TEMPLATE.format(
        name=seed["title"],
        english_name=seed.get("englishName") or "（无）",
        domain=seed_domain_label,
        tags=", ".join(seed.get("tags") or []) or "（无）",
        content=_short(seed.get("content", ""), 500) or "（无）",
        neighbours=_seed_neighbour_lines(store, seed),
        existing_titles=_title_index(store),
        domains=_domain_lines(domains),
        candidates=_candidate_lines(candidates),
        count=count,
        exclude=exclude_line,
    )
    # 截断只可能截到候选列表尾部；输出格式在 system prompt 里，不会被切掉。
    user = user[: settings.max_context_chars]

    raw_dict = await chat_json(settings, EXPAND_SYSTEM, user)
    try:
        raw = RawExpansion(**raw_dict)
    except ValidationError as e:
        raise AIError("schema", "AI 返回的扩展结果结构不符合要求，请重试", 502) from e

    existing = {_norm_title(n.get("title", "")) for n in store.nodes}
    seen: set = set()
    items: List[ExpansionItem] = []
    warnings: List[str] = []

    for cand in raw.items:
        title = " ".join((cand.title or "").split()).strip()
        if not title:
            continue
        key = _norm_title(title)
        if key in existing:
            warnings.append(f"「{title}」已在知识库中，已跳过")
            continue
        if key in exclude_keys:
            continue
        if key in seen:
            continue
        seen.add(key)

        if len(title) > 60:
            title = title[:60].rstrip()
        domain_id = cand.domainId if cand.domainId in domains else seed_domain
        if cand.domainId and cand.domainId not in domains:
            warnings.append(f"「{title}」的领域「{cand.domainId}」不存在，已按种子领域处理")

        parent_id = cand.parentId
        parent = store.get_node(parent_id) if parent_id else None
        if parent is None or parent.get("domainId") != domain_id:
            parent_id = seed["id"] if seed_domain == domain_id else None
            parent = store.get_node(parent_id) if parent_id else None

        summary = _clip(" ".join((cand.summary or "").split()), 240)
        reason = _clip(" ".join((cand.reason or "").split()), 180)
        english = " ".join((cand.englishName or "").split())[:120]
        if english and not all(ord(c) < 128 for c in english):
            warnings.append(f"「{title}」的英文名不是 ASCII 术语，已忽略")
            english = ""

        tags: List[str] = []
        for tag in cand.tags:
            t = " ".join(str(tag).split())[:EXPANSION_TAG_MAX]
            if t and t not in tags:
                tags.append(t)
            if len(tags) >= 4:
                break

        items.append(
            ExpansionItem(
                title=title,
                englishName=english,
                domainId=domain_id,
                domainLabel=domains[domain_id]["label"],
                parentId=parent_id,
                parentTitle=parent["title"] if parent else None,
                reason=reason,
                summary=summary,
                tags=tags,
            )
        )
        if len(items) >= count:
            break

    if not items:
        raise AIError(
            "empty_result",
            "AI 没有给出可用的新概念（可能都与现有节点重复），请再试一次或换个种子词条",
            502,
        )

    return ExpansionResult(
        seedId=seed["id"],
        seedTitle=seed["title"],
        items=items,
        warnings=warnings,
        provider=settings.provider,
        model=settings.model,
    )
