"""REST API routes for the Knowledge Garden backend.

Phase 3 改动：

- Store 不再用模块级惰性全局，而是由 lifespan 创建并挂在 `app.state.store`；
  路由通过 `request.app.state.store` 取用，避免首请求并发初始化。
- 写入类接口统一做业务校验（领域/父级/环/关联），ValueError → 400。
- 更新接口用 `model_fields_set` 构造 patch，显式 `parentId: null` 会被真正提交，
  不再被 `exclude_none=True` 丢掉。
"""
from fastapi import APIRouter, HTTPException, Query, Request

from .ai import service as ai_service
from .ai.config import load_settings
from .ai.provider import AIError
from .ai.schemas import (
    AIStatus,
    DescribeRequest,
    DescriptionDraft,
    PlacementRequest,
    PlacementSuggestion,
)
from .schemas import (
    BackupList,
    BackupResult,
    Domain,
    GraphEdge,
    GraphNode,
    GraphResponse,
    HealthResponse,
    ImportRequest,
    ImportResult,
    KnowledgeNode,
    NodeCreate,
    NodeUpdate,
    QueueCreate,
    QueueItem,
    RestoreResult,
)
from .store import Store

router = APIRouter(prefix="/api")


def _store(request: Request) -> Store:
    store = getattr(request.app.state, "store", None)
    if store is None:  # pragma: no cover - 只会在启动失败时出现
        raise HTTPException(status_code=503, detail="知识库尚未就绪")
    return store


def _domain_color(store: Store, domain_id: str) -> str:
    d = next((x for x in store.domains if x["id"] == domain_id), None)
    return d["color"] if d else "#555b60"


def _build_graph(store: Store, nodes: list[dict]) -> GraphResponse:
    ids = {n["id"] for n in nodes}
    child_ids = {n.get("parentId") for n in nodes if n.get("parentId")}
    gnodes = []
    for n in nodes:
        has_children = n["id"] in child_ids
        gnodes.append(
            GraphNode(
                id=n["id"],
                label=n["title"],
                type="category" if has_children else "concept",
                domainId=n["domainId"],
                color=_domain_color(store, n["domainId"]),
                isRoot=n.get("parentId") is None,
                hasChildren=has_children,
                stage=n.get("stage", ""),
            )
        )
    gedges: list[GraphEdge] = []
    seen: set[str] = set()
    for n in nodes:
        if n.get("parentId") and n["parentId"] in ids:
            gedges.append(
                GraphEdge(
                    id=f"h-{n['parentId']}-{n['id']}",
                    source=n["parentId"],
                    target=n["id"],
                    kind="hierarchy",
                    color=_domain_color(store, n["domainId"]),
                )
            )
        for r in n.get("relations", []):
            if r in ids:
                key = tuple(sorted((n["id"], r)))
                if key in seen:
                    continue
                seen.add(key)
                target = store.get_node(r)
                cross = bool(target and target["domainId"] != n["domainId"])
                gedges.append(
                    GraphEdge(
                        id=f"r-{key[0]}-{key[1]}",
                        source=n["id"],
                        target=r,
                        kind="relation",
                        color="#D9485F" if cross else "#b4b7ad",
                        crossDomain=cross,
                    )
                )
    return GraphResponse(nodes=gnodes, edges=gedges)


@router.get("/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    s = _store(request)
    return HealthResponse(
        status="ok", nodes=len(s.nodes), domains=len(s.domains), queue=len(s.queue)
    )


@router.get("/domains", response_model=list[Domain])
def list_domains(request: Request) -> list[Domain]:
    return [Domain(**d) for d in _store(request).get_domains()]


@router.get("/nodes", response_model=list[KnowledgeNode])
def list_nodes(
    request: Request, domain: str = Query(default="all")
) -> list[KnowledgeNode]:
    return [KnowledgeNode(**n) for n in _store(request).get_nodes(domain)]


@router.get("/graph/{domain_id}", response_model=GraphResponse)
def graph(domain_id: str, request: Request) -> GraphResponse:
    store = _store(request)
    return _build_graph(store, store.get_nodes(domain_id))


@router.get("/knowledge/search", response_model=list[KnowledgeNode])
def search(request: Request, q: str = Query(min_length=1)) -> list[KnowledgeNode]:
    return [KnowledgeNode(**n) for n in _store(request).search(q)]


@router.get("/knowledge/{node_id}", response_model=KnowledgeNode)
def get_knowledge(node_id: str, request: Request) -> KnowledgeNode:
    node = _store(request).get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="节点不存在")
    return KnowledgeNode(**node)


@router.post("/knowledge", response_model=KnowledgeNode, status_code=201)
def create_knowledge(payload: NodeCreate, request: Request) -> KnowledgeNode:
    try:
        node = _store(request).create_node(payload.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return KnowledgeNode(**node)


@router.put("/knowledge/{node_id}", response_model=KnowledgeNode)
def update_knowledge(
    node_id: str, payload: NodeUpdate, request: Request
) -> KnowledgeNode:
    # 只对「客户端显式提交过的字段」做更新：显式 null 会清空字段，
    # 未提交的字段保持不变。
    patch = {name: getattr(payload, name) for name in payload.model_fields_set}
    try:
        node = _store(request).update_node(node_id, patch)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if node is None:
        raise HTTPException(status_code=404, detail="节点不存在")
    return KnowledgeNode(**node)


@router.delete("/knowledge/{node_id}", status_code=204)
def delete_knowledge(node_id: str, request: Request) -> None:
    if not _store(request).delete_node(node_id):
        raise HTTPException(status_code=404, detail="节点不存在")


@router.get("/queue", response_model=list[QueueItem])
def list_queue(request: Request) -> list[QueueItem]:
    return [QueueItem(**q) for q in _store(request).get_queue()]


@router.post("/queue", response_model=QueueItem, status_code=201)
def add_queue(payload: QueueCreate, request: Request) -> QueueItem:
    try:
        item = _store(request).add_queue_item(payload.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return QueueItem(**item)


@router.post("/queue/{item_id}/approve", response_model=KnowledgeNode)
def approve_queue(item_id: str, request: Request) -> KnowledgeNode:
    try:
        node = _store(request).approve_queue_item(item_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if node is None:
        raise HTTPException(status_code=404, detail="待审核项不存在")
    return KnowledgeNode(**node)


@router.post("/queue/{item_id}/reject", status_code=204)
def reject_queue(item_id: str, request: Request) -> None:
    if not _store(request).reject_queue_item(item_id):
        raise HTTPException(status_code=404, detail="待审核项不存在")


@router.post("/system/reset", status_code=204)
def reset_system(request: Request) -> None:
    _store(request).reset()


# --- import / export / backup ----------------------------------------------
@router.get("/export")
def export_data(request: Request) -> dict:
    """Full data export (domains + nodes + queue) as JSON."""
    return _store(request).export_data()


@router.post("/import", response_model=ImportResult)
def import_data(payload: ImportRequest, request: Request) -> ImportResult:
    """Import JSON data. Invalid input leaves the current data untouched."""
    try:
        n = _store(request).import_data(payload.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return ImportResult(imported=n)


@router.post("/backup", response_model=BackupResult)
def create_backup(request: Request) -> BackupResult:
    """Snapshot Markdown + domains + queue into data/backups/<timestamp>/."""
    name = _store(request).backup()
    return BackupResult(name=name)


@router.get("/backups", response_model=BackupList)
def list_backups(request: Request) -> BackupList:
    return BackupList(backups=_store(request).list_backups())


@router.post("/backups/{name}/restore", response_model=RestoreResult)
def restore_backup(name: str, request: Request) -> RestoreResult:
    """Restore a previously created backup by its name."""
    try:
        ok = _store(request).restore(name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not ok:
        raise HTTPException(status_code=404, detail="备份不存在")
    return RestoreResult(restored=True, nodes=len(_store(request).nodes))


# --- AI 辅助（Phase 4）------------------------------------------------------
# 只产出建议与草稿，绝不写库；密钥只在后端读取，响应里永远不含密钥。
@router.get("/ai/status", response_model=AIStatus)
def ai_status() -> AIStatus:
    settings = load_settings()
    if not settings.enabled:
        message = "AI 功能已关闭（KG_AI_ENABLED=0）"
    elif not settings.configured:
        message = "AI 尚未配置：缺少 API Key 或模型名"
    else:
        message = ""
    return AIStatus(**settings.public(), message=message)


@router.post("/ai/placement", response_model=PlacementSuggestion)
async def ai_placement(payload: PlacementRequest, request: Request) -> PlacementSuggestion:
    """领域 / 父节点 / 横向关联建议。结果已对照真实候选校验。"""
    try:
        return await ai_service.suggest_placement(_store(request), payload)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@router.post("/ai/describe", response_model=DescriptionDraft)
async def ai_describe(payload: DescribeRequest, request: Request) -> DescriptionDraft:
    """描述生成 / 补充 / 优化。返回草稿，用户确认后自行保存。"""
    try:
        return await ai_service.describe(_store(request), payload)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)
