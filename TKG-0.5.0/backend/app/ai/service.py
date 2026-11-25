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
    DESCRIBE_TASK,
    DESCRIBE_USER_TEMPLATE,
    PLACEMENT_SYSTEM,
    PLACEMENT_USER_TEMPLATE,
)
from .provider import AIError, chat_json
from .schemas import (
    DescriptionDraft,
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


def build_candidates(store, req: PlacementRequest, domain_id: Optional[str]) -> List[dict]:
    """挑选有限候选：名称/英文名命中 → 同领域节点 → 命中节点的父级。"""
    seen: Dict[str, dict] = {}

    def push(node: Optional[dict]) -> None:
        if not node or node["id"] in seen:
            return
        if len(seen) >= MAX_CANDIDATES:
            return
        seen[node["id"]] = node

    for node in store.search(req.name):
        push(node)
    if req.englishName:
        for node in store.search(req.englishName):
            push(node)
    if domain_id:
        for node in store.get_nodes(domain_id):
            push(node)
    for node in list(seen.values()):
        if node.get("parentId"):
            push(store.get_node(node["parentId"]))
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
    candidates = build_candidates(store, req, domain_id)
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
