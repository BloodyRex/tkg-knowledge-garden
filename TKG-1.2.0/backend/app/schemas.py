"""Pydantic request/response schemas for the Phase 1 API."""
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field


class Domain(BaseModel):
    id: str
    label: str
    color: str


class KnowledgeNode(BaseModel):
    id: str
    title: str
    englishName: str = ""
    domainId: str
    parentId: Optional[str] = None
    stage: str = "常青"
    tags: List[str] = Field(default_factory=list)
    relations: List[str] = Field(default_factory=list)
    content: str = ""
    notes: str = ""
    linkStyles: Dict[str, str] = Field(default_factory=dict)


class NodeCreate(BaseModel):
    title: str = Field(min_length=1)
    englishName: str = ""
    domainId: str
    parentId: Optional[str] = None
    stage: str = "萌芽"
    tags: List[str] = Field(default_factory=list)
    relations: List[str] = Field(default_factory=list)
    content: str = ""
    notes: str = ""
    linkStyles: Dict[str, str] = Field(default_factory=dict)


class NodeUpdate(BaseModel):
    title: Optional[str] = None
    englishName: Optional[str] = None
    domainId: Optional[str] = None
    parentId: Optional[str] = None
    stage: Optional[str] = None
    tags: Optional[List[str]] = None
    relations: Optional[List[str]] = None
    content: Optional[str] = None
    notes: Optional[str] = None
    linkStyles: Optional[Dict[str, str]] = None


class QueueItem(BaseModel):
    id: str
    kind: Literal["proposal", "inbox"]
    title: str
    englishName: str = ""
    domainId: str = "natural-science"
    tags: List[str] = Field(default_factory=list)
    relations: List[str] = Field(default_factory=list)
    content: str = ""
    reason: str = ""


class QueueCreate(BaseModel):
    kind: Literal["proposal", "inbox"] = "inbox"
    title: str = Field(min_length=1)
    englishName: str = ""
    domainId: str = "natural-science"
    tags: List[str] = Field(default_factory=list)
    relations: List[str] = Field(default_factory=list)
    content: str = ""
    reason: str = ""


class GraphNode(BaseModel):
    id: str
    label: str
    type: Literal["domain", "category", "concept"]
    domainId: str
    color: str
    isRoot: bool
    hasChildren: bool
    stage: str = ""


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    kind: Literal["hierarchy", "relation"]
    color: str = "#b4b7ad"
    crossDomain: bool = False


class GraphResponse(BaseModel):
    nodes: List[GraphNode]
    edges: List[GraphEdge]


class HealthResponse(BaseModel):
    status: str
    nodes: int
    domains: int
    queue: int


# --- import / export / backup ----------------------------------------------
class ImportRequest(BaseModel):
    nodes: List[dict] = Field(default_factory=list)
    queue: List[dict] = Field(default_factory=list)
    domains: List[dict] = Field(default_factory=list)


class ImportResult(BaseModel):
    imported: int


class BackupResult(BaseModel):
    name: str


class BackupList(BaseModel):
    backups: List[str]


class RestoreResult(BaseModel):
    restored: bool
    nodes: int


class RelationChangeRequest(BaseModel):
    sourceId: str
    targetId: str
    linked: bool = True
    style: Optional[Literal["solid", "dashed"]] = None


class RelationChangeResult(BaseModel):
    a: KnowledgeNode
    b: KnowledgeNode
