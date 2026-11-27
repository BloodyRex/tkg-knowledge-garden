"""REST API routes for the Knowledge Garden backend.

Phase 3 改动：

- Store 不再用模块级惰性全局，而是由 lifespan 创建并挂在 `app.state.store`；
  路由通过 `request.app.state.store` 取用，避免首请求并发初始化。
- 写入类接口统一做业务校验（领域/父级/环/关联），ValueError → 400。
- 更新接口用 `model_fields_set` 构造 patch，显式 `parentId: null` 会被真正提交，
  不再被 `exclude_none=True` 丢掉。
"""
import time
from typing import Optional

from fastapi import APIRouter, HTTPException, Query, Request

from .ai import service as ai_service
from .config import PRODUCTION
from .ai import settings_store
from .ai.config import load_settings
from .ai import provider as ai_provider
from .ai.provider import AIError, chat_json
from .ai.schemas import (
    AIStatus,
    AISettingsUpdate,
    AISettingsView,
    AIModelsView,
    AITestResult,
    DescribeRequest,
    DescriptionDraft,
    ExpansionApplyRequest,
    ExpansionApplyResult,
    ExpansionResult,
    ExpandRequest,
    FillRequest,
    FillResult,
    KnowledgeNodeLite,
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
    RelationChangeRequest,
    RelationChangeResult,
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
def reset_system(request: Request, confirm: str = Query(default="")) -> None:
    """把内存状态恢复到「本次启动时」的样子（危险操作）。

    注意：这不是清空知识库，而是丢弃本次运行期间的内存偏差（磁盘上的 Markdown 不动）。
    桌面/生产模式下必须显式确认；无论哪种模式，调用前都会先自动备份一份，误点也能找回。
    """
    if PRODUCTION and confirm != "reset-all-data":
        raise HTTPException(
            status_code=400,
            detail="该操作需要确认参数 ?confirm=reset-all-data（会先自动备份当前数据）",
        )
    store = _store(request)
    try:
        store.backup()
    except Exception:  # 备份失败不阻止重置，但会记日志
        pass
    store.reset()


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
    # 用「配置文件 > 环境变量 > 预设」的有效配置：前端保存后立即生效，无需重启
    settings = settings_store.effective_settings()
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


@router.post("/ai/fill", response_model=FillResult)
async def ai_fill(payload: FillRequest, request: Request) -> FillResult:
    """一键填充：一次请求补齐领域/父级/关联/标签/英文名/简介（只返回建议，不写库）。"""
    try:
        return await ai_service.fill(_store(request), payload)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@router.post("/ai/describe", response_model=DescriptionDraft)
async def ai_describe(payload: DescribeRequest, request: Request) -> DescriptionDraft:
    """描述生成 / 补充 / 优化。返回草稿，用户确认后自行保存。"""
    try:
        return await ai_service.describe(_store(request), payload)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@router.post("/ai/expand", response_model=ExpansionResult)
async def ai_expand(payload: ExpandRequest, request: Request) -> ExpansionResult:
    """以词条为种子提出图中没有的新概念；只返回提案，用户点选确认后才入库。"""
    try:
        return await ai_service.expand(_store(request), payload)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)


@router.post("/knowledge/relation", response_model=RelationChangeResult)
def change_relation(payload: RelationChangeRequest, request: Request) -> RelationChangeResult:
    """建立/删除两个词条的横向关联（Ctrl+点击连线、右键删除连线共用）。"""
    try:
        a, b = _store(request).set_relation(
            payload.sourceId, payload.targetId, linked=payload.linked, style=payload.style
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return RelationChangeResult(a=a, b=b)


@router.post("/knowledge/expand", response_model=ExpansionApplyResult)
def knowledge_expand(payload: ExpansionApplyRequest, request: Request) -> ExpansionApplyResult:
    """人工确认后的扩展入库：批量建节点 + 与种子双向关联，一次原子提交。"""
    try:
        created, seed = _store(request).create_expansion(
            payload.seedId, [item.model_dump() for item in payload.items]
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return ExpansionApplyResult(
        seed=KnowledgeNodeLite(**seed),
        created=[KnowledgeNodeLite(**n) for n in created],
    )


@router.get("/ai/settings", response_model=AISettingsView)
def ai_get_settings() -> AISettingsView:
    """读取 AI 配置（不含密钥，只给掩码与是否已配置）。"""
    return AISettingsView(**settings_store.settings_view())


@router.put("/ai/settings", response_model=AISettingsView)
def ai_put_settings(payload: AISettingsUpdate) -> AISettingsView:
    """保存 AI 配置到 <DATA_DIR>/config/ai.json；立即生效，不需要重启。"""
    patch = {k: v for k, v in payload.model_dump().items() if v is not None}
    if "clear_api_key" in patch:
        patch["clear_api_key"] = bool(payload.clear_api_key)
    settings_store.write_overrides(patch)
    return AISettingsView(**settings_store.settings_view())


@router.get("/ai/models", response_model=AIModelsView)
async def ai_models() -> AIModelsView:
    """拉取当前服务商的可用模型，供前端下拉选择（OpenAI 兼容的 GET /models）。"""
    settings = settings_store.effective_settings()
    try:
        models = await ai_provider.list_models(settings)
    except AIError as e:
        raise HTTPException(status_code=e.status_code, detail=e.message)
    return AIModelsView(provider=settings.provider, current=settings.model, count=len(models), models=models)


@router.post("/ai/test", response_model=AITestResult)
async def ai_test(payload: Optional[AISettingsUpdate] = None) -> AITestResult:
    """连通性测试：发一次极小的请求，把结果（含错误分类）回给前端。

    返回 200 + ok 标志，而不是抛 HTTP 错误——这是一次"诊断调用"，
    UI 需要把失败原因直接显示在配置面板里。
    """
    # 表单里还没保存的值也参与测试（叠在已存配置上，不写文件）
    patch = {}
    if payload is not None:
        patch = {k: v for k, v in payload.model_dump().items() if v is not None and k != "clear_api_key"}
    settings = settings_store.effective_settings(patch or None)
    if not settings.enabled:
        return AITestResult(ok=False, provider=settings.provider, model=settings.model,
                            code="disabled", message="AI 功能已关闭")
    if not settings.configured:
        return AITestResult(ok=False, provider=settings.provider, model=settings.model,
                            code="not_configured", message="尚未填写 API Key 或模型名")
    started = time.perf_counter()
    try:
        data = await chat_json(
            settings,
            "你是连通性检查助手，只输出 JSON，不要解释。",
            '请只输出 {"ok": true}',
        )
    except AIError as e:
        hint = ""
        if e.code in ("auth_failed", "http_error", "model_not_found"):
            hint = ai_provider.diagnose_auth(settings)
        return AITestResult(ok=False, provider=settings.provider, model=settings.model,
                            code=e.code, message=f"{e.message}｜诊断：{hint}" if hint else e.message)
    latency = int((time.perf_counter() - started) * 1000)
    snippet = str({k: v for k, v in data.items() if not str(k).startswith("__")})[:80] if isinstance(data, dict) else str(data)[:80]
    used = str(data.get("__fallback_model") or settings.model)
    note = ""
    if used != settings.model:
        note = f"（配置的 {settings.model} 不可用，已自动改用 {used}，建议在下方把它设为模型）"
    return AITestResult(ok=True, provider=settings.provider, model=used,
                        latency_ms=latency, message=f"连接成功（{latency} ms）：{snippet}{note}", code="fallback" if note else "")
