"""AI 业务层：有限上下文 → 调模型 → 逐项对照真实数据 → 返回建议（不写库）。

两条硬规则在这里落实：
1. 模型输出是不可信输入：domainId / parentId / relationIds 全部要能对上**服务端提供
   的真实候选**，否则丢弃并在 warnings 里说明。
2. 本模块不调用任何写方法：没有 create/update/delete，也没有 Repository 引用。
"""
from __future__ import annotations

import logging
from typing import Dict, List, Optional

from pydantic import ValidationError

from .config import AISettings
from .settings_store import effective_settings
from .prompts import (
    DESCRIBE_SYSTEM,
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
    FillRequest,
    FillResult,
    RawFill,
    DescribeRequest,
    PlacementRequest,
    PlacementSuggestion,
    RawDescription,
    RawPlacement,
    SuggestionOption,
)

log = logging.getLogger("kg.ai")

MAX_CANDIDATES = 40
MAX_NEIGHBOURS = 6
MAX_ALTERNATIVES = 2
MAX_RELATIONS = 4
MAX_DIRECTIONS = 3
MAX_UNCERTAINTY = 3
SUMMARY_MAX = 240
CONTENT_MAX = 4000


def _clip(text: str, limit: int) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _short(text: str, limit: int = 100) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _domain_map(store) -> Dict[str, dict]:
    return {d["id"]: d for d in store.domains if d["id"] != "all"}


def build_candidates(store, name: str, english_name: str, domain_id: Optional[str]) -> List[dict]:
    """挑选有限候选：名称/英文名命中 → 同领域节点 → 命中节点的父级。"""
    seen: Dict[str, dict] = {}

    def push(node: Optional[dict]) -> None:
        if not node or node["id"] in seen:
            return
        if len(seen) >= MAX_CANDIDATES:
            return
        seen[node["id"]] = node

    for node in store.search(name):
        push(node)
    if english_name:
        for node in store.search(english_name):
            push(node)
    if domain_id:
        for node in store.get_nodes(domain_id):
            push(node)
    for node in list(seen.values()):
        if node.get("parentId"):
            push(store.get_node(node["parentId"]))

    # 新词条往往还没有领域/没有名称匹配 —— 此时把「分支节点」（已经有子节点的）
    # 按子节点数从多到少补进候选，父级建议才有意义；有领域时只取同领域。
    children: Dict[str, int] = {}
    for node in store.nodes:
        pid = node.get("parentId")
        if pid:
            children[pid] = children.get(pid, 0) + 1
    branches = [n for n in store.nodes if n["id"] in children]
    if domain_id:
        same = [n for n in branches if n["domainId"] == domain_id]
        if same:
            branches = same
    branches.sort(key=lambda n: (-children.get(n["id"], 0), n["title"]))
    for node in branches:
        push(node)
    return list(seen.values())


def _candidate_lines(nodes: List[dict]) -> str:
    if not nodes:
        return "（没有匹配到候选节点，请把 parentId 设为 null 并说明原因）"
    return "\n".join(
        f"- {n['id']} | {n['title']} | {n['domainId']} | {n.get('parentId') or '-'} | {_short(n.get('content', ''), 60)}"
        for n in nodes
    )


async def suggest_placement(
    store, req: PlacementRequest, settings: Optional[AISettings] = None
) -> PlacementSuggestion:
    settings = settings or effective_settings()
    domains = _domain_map(store)
    domain_id = req.domainId if req.domainId in domains else None
    candidates = build_candidates(store, req.name, req.englishName, domain_id)
    candidate_ids = {n["id"] for n in candidates}

    domain_lines = "\n".join(f"- {d['id']} | {d['label']}" for d in domains.values())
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
        elif parent_id not in candidate_ids:
            warnings.append("推荐的父节点不在本次候选范围内，已忽略")
            parent_id = None
        elif picked_domain and node["domainId"] != picked_domain:
            warnings.append("推荐的父节点属于其它领域；跨领域只能作为横向关联，已忽略")
            parent_id = None

    # --- 备选父节点 -------------------------------------------------------
    alternatives: List[SuggestionOption] = []
    for alt in raw.alternatives[:MAX_ALTERNATIVES]:
        node = store.get_node(alt.id) if alt.id in candidate_ids else None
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
        if rid in used or rid == parent_id or rid not in candidate_ids:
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
    dropped = len([r for r in raw.relations if r.id and r.id not in candidate_ids])
    if dropped:
        warnings.append(f"{dropped} 条关联建议引用了候选之外的节点，已过滤")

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
    candidate_ids = {n["id"] for n in candidates}

    domain_lines = "\n".join(f"- {d['id']} | {d['label']}" for d in domains.values())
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
            if rid not in candidate_ids:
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
