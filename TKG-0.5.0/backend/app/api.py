"""REST API routes for the Knowledge Garden backend."""
from fastapi import APIRouter, HTTPException, Query

from .config import DOMAINS_FILE, KNOWLEDGE_NODES_DIR, QUEUE_FILE
from .repository import MarkdownRepository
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

# Single shared Store instance (loaded lazily at first request).
_STORE: Store | None = None


def _store() -> Store:
    global _STORE
    if _STORE is None:
        _STORE = Store(MarkdownRepository(KNOWLEDGE_NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    return _STORE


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
def health() -> HealthResponse:
    s = _store()
    return HealthResponse(
        status="ok", nodes=len(s.nodes), domains=len(s.domains), queue=len(s.queue)
    )


@router.get("/domains", response_model=list[Domain])
def list_domains() -> list[Domain]:
    return [Domain(**d) for d in _store().get_domains()]


@router.get("/nodes", response_model=list[KnowledgeNode])
def list_nodes(domain: str = Query(default="all")) -> list[KnowledgeNode]:
    return [KnowledgeNode(**n) for n in _store().get_nodes(domain)]


@router.get("/graph/{domain_id}", response_model=GraphResponse)
def graph(domain_id: str) -> GraphResponse:
    store = _store()
    return _build_graph(store, store.get_nodes(domain_id))


@router.get("/knowledge/search", response_model=list[KnowledgeNode])
def search(q: str = Query(min_length=1)) -> list[KnowledgeNode]:
    return [KnowledgeNode(**n) for n in _store().search(q)]


@router.get("/knowledge/{node_id}", response_model=KnowledgeNode)
def get_knowledge(node_id: str) -> KnowledgeNode:
    node = _store().get_node(node_id)
    if node is None:
        raise HTTPException(status_code=404, detail="节点不存在")
    return KnowledgeNode(**node)


@router.post("/knowledge", response_model=KnowledgeNode, status_code=201)
def create_knowledge(payload: NodeCreate) -> KnowledgeNode:
    store = _store()
    if not store.domain_exists(payload.domainId):
        raise HTTPException(status_code=400, detail="领域不存在")
    node = store.create_node(payload.model_dump())
    return KnowledgeNode(**node)


@router.put("/knowledge/{node_id}", response_model=KnowledgeNode)
def update_knowledge(node_id: str, payload: NodeUpdate) -> KnowledgeNode:
    try:
        node = _store().update_node(node_id, payload.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if node is None:
        raise HTTPException(status_code=404, detail="节点不存在")
    return KnowledgeNode(**node)


@router.delete("/knowledge/{node_id}", status_code=204)
def delete_knowledge(node_id: str) -> None:
    if not _store().delete_node(node_id):
        raise HTTPException(status_code=404, detail="节点不存在")


@router.get("/queue", response_model=list[QueueItem])
def list_queue() -> list[QueueItem]:
    return [QueueItem(**q) for q in _store().get_queue()]


@router.post("/queue", response_model=QueueItem, status_code=201)
def add_queue(payload: QueueCreate) -> QueueItem:
    item = _store().add_queue_item(payload.model_dump())
    return QueueItem(**item)


@router.post("/queue/{item_id}/approve", response_model=KnowledgeNode)
def approve_queue(item_id: str) -> KnowledgeNode:
    node = _store().approve_queue_item(item_id)
    if node is None:
        raise HTTPException(status_code=404, detail="待审核项不存在")
    return KnowledgeNode(**node)


@router.post("/queue/{item_id}/reject", status_code=204)
def reject_queue(item_id: str) -> None:
    if not _store().reject_queue_item(item_id):
        raise HTTPException(status_code=404, detail="待审核项不存在")


@router.post("/system/reset", status_code=204)
def reset_system() -> None:
    _store().reset()


# --- import / export / backup ----------------------------------------------
@router.get("/export")
def export_data() -> dict:
    """Full data export (domains + nodes + queue) as JSON."""
    return _store().export_data()


@router.post("/import", response_model=ImportResult)
def import_data(payload: ImportRequest) -> ImportResult:
    """Import JSON data. Invalid input leaves the current data untouched."""
    try:
        n = _store().import_data(payload.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return ImportResult(imported=n)


@router.post("/backup", response_model=BackupResult)
def create_backup() -> BackupResult:
    """Snapshot the current data into data/backups/<timestamp>/."""
    name = _store().backup()
    return BackupResult(name=name)


@router.get("/backups", response_model=BackupList)
def list_backups() -> BackupList:
    return BackupList(backups=_store().list_backups())


@router.post("/backups/{name}/restore", response_model=RestoreResult)
def restore_backup(name: str) -> RestoreResult:
    """Restore a previously created backup by its name."""
    try:
        ok = _store().restore(name)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not ok:
        raise HTTPException(status_code=404, detail="备份不存在")
    return RestoreResult(restored=True, nodes=len(_store().nodes))
