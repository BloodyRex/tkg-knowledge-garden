"""AI 相关的 Pydantic 模型：API 请求/响应 + 模型原始输出（不可信）。"""
from __future__ import annotations

import re
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator


# --- 客户端 → 服务端 --------------------------------------------------------
class PlacementRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    englishName: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=2000)
    domainId: Optional[str] = None  # 用户在表单里已经选的领域（可为空）
    existingContent: str = Field(default="", max_length=4000)


class DescribeRequest(BaseModel):
    operation: Literal["generate", "expand", "refine"]
    name: str = Field(min_length=1, max_length=120)
    englishName: str = Field(default="", max_length=200)
    domainId: Optional[str] = None
    existingContent: str = Field(default="", max_length=4000)
    tags: List[str] = Field(default_factory=list)
    contextNodeIds: List[str] = Field(default_factory=list)


# --- 模型原始输出（不可信输入，先按这个 schema 解析，再逐项对照真实数据） -----
class RawAlternative(BaseModel):
    id: str = ""
    reason: str = ""


class RawRelation(BaseModel):
    id: str = ""
    reason: str = ""


class RawPlacement(BaseModel):
    domainId: str = ""
    domainReason: str = ""
    parentId: Optional[str] = None
    parentReason: str = ""
    alternatives: List[RawAlternative] = Field(default_factory=list)
    relations: List[RawRelation] = Field(default_factory=list)
    directions: List[str] = Field(default_factory=list)
    uncertainty: List[str] = Field(default_factory=list)


class RawDescription(BaseModel):
    summary: str = ""
    content: str = ""
    notes: List[str] = Field(default_factory=list)


# --- 服务端 → 客户端（已校验） ----------------------------------------------
class SuggestionOption(BaseModel):
    id: str
    title: str
    domainId: str
    reason: str = ""


class PlacementSuggestion(BaseModel):
    domainId: Optional[str] = None
    domainLabel: Optional[str] = None
    domainReason: str = ""
    parentId: Optional[str] = None
    parentTitle: Optional[str] = None
    parentReason: str = ""
    alternatives: List[SuggestionOption] = Field(default_factory=list)
    relations: List[SuggestionOption] = Field(default_factory=list)
    directions: List[str] = Field(default_factory=list)
    uncertainty: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)  # 服务端过滤/纠正的记录
    provider: str = ""
    model: str = ""


class DescriptionDraft(BaseModel):
    operation: str
    summary: str = ""
    content: str = ""
    notes: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    provider: str = ""
    model: str = ""


class AISettingsUpdate(BaseModel):
    """前端提交的配置补丁。未提交的字段保持原值；api_key 为空表示不修改。"""

    enabled: Optional[bool] = None
    provider: Optional[str] = Field(default=None, max_length=40)
    base_url: Optional[str] = Field(default=None, max_length=500)
    model: Optional[str] = Field(default=None, max_length=200)
    api_key: Optional[str] = Field(default=None, max_length=500)
    clear_api_key: bool = False
    timeout_s: Optional[float] = Field(default=None, ge=3, le=180)
    max_output_tokens: Optional[int] = Field(default=None, ge=64, le=8000)
    max_context_chars: Optional[int] = Field(default=None, ge=500, le=50000)


class AIModelsView(BaseModel):
    provider: str
    current: str = ""
    count: int = 0
    models: List[dict] = Field(default_factory=list)


class AITestResult(BaseModel):
    ok: bool
    provider: str = ""
    model: str = ""
    latency_ms: int = 0
    message: str = ""
    code: str = ""


class AISettingsView(BaseModel):
    enabled: bool
    configured: bool
    provider: str
    base_url: str = ""
    model: str = ""
    has_api_key: bool = False
    api_key_hint: str = ""
    timeout_s: float = 30
    max_output_tokens: int = 1200
    max_context_chars: int = 6000
    source: str = "none"
    providers: List[dict] = Field(default_factory=list)


class AIStatus(BaseModel):
    enabled: bool
    configured: bool
    provider: str
    model: str
    base_url_host: str = ""
    message: str = ""


FILL_FIELD_KEYS = ("domain", "parent", "relations", "tags", "englishName", "summary")


class FillRequest(BaseModel):
    """一键填充：只请求需要的字段，一次返回，减少往返。"""

    name: str = Field(min_length=1, max_length=120)
    englishName: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=2000)
    domainId: Optional[str] = None
    parentId: Optional[str] = None
    tags: List[str] = Field(default_factory=list, max_length=12)
    fields: List[str] = Field(default_factory=list)
    contextNodeIds: List[str] = Field(default_factory=list, max_length=8)


class RawFill(BaseModel):
    """模型输出（不可信）。这里对常见偏差做容错，避免因为格式小差异整次失败。"""

    domainId: str = ""
    parentId: Optional[str] = None
    relations: List[RawRelation] = Field(default_factory=list)
    tags: List[str] = Field(default_factory=list)
    englishName: str = ""
    summary: str = ""
    why: str = ""

    @field_validator("relations", mode="before")
    @classmethod
    def _coerce_relations(cls, v):
        """接受 ["n-a"] / [{"id": "n-a"}] / {"id": "n-a"} 三种写法。"""
        if isinstance(v, dict):
            v = [v]
        if not isinstance(v, list):
            return []
        out = []
        for item in v:
            if isinstance(item, str):
                if item.strip():
                    out.append({"id": item.strip()})
            elif isinstance(item, dict):
                rid = item.get("id") or item.get("nodeId") or item.get("node_id")
                if isinstance(rid, str) and rid.strip():
                    reason = item.get("reason") or item.get("why") or ""
                    out.append({"id": rid.strip(), "reason": str(reason)})
        return out

    @field_validator("tags", mode="before")
    @classmethod
    def _coerce_tags(cls, v):
        """接受 ["a","b"] 或 "a, b" 或 "a、b"。"""
        if isinstance(v, str):
            return [t.strip() for t in re.split(r"[,，、;；/|]", v) if t.strip()]
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        return []

    @field_validator("domainId", "englishName", "summary", "why", mode="before")
    @classmethod
    def _coerce_text(cls, v):
        return "" if v is None else (v if isinstance(v, str) else str(v))

    @field_validator("parentId", mode="before")
    @classmethod
    def _coerce_parent(cls, v):
        if v is None:
            return None
        text = str(v).strip()
        return None if text in ("", "null", "None", "none", "-") else text


class FillResult(BaseModel):
    filled: List[str] = Field(default_factory=list)
    domainId: Optional[str] = None
    domainLabel: Optional[str] = None
    parentId: Optional[str] = None
    parentTitle: Optional[str] = None
    relations: List[SuggestionOption] = Field(default_factory=list)
    tags: List[str] = Field(default_factory=list)
    englishName: str = ""
    summary: str = ""
    why: str = ""
    warnings: List[str] = Field(default_factory=list)
    provider: str = ""
    model: str = ""


# --- AI 知识扩展（Phase 7 / 1.1）---------------------------------------------
class ExpandRequest(BaseModel):
    """以某个已有词条为种子，请模型提出「图中还没有」的相关概念。"""

    nodeId: str = Field(min_length=1, max_length=80)
    count: int = Field(default=6, ge=3, le=10)
    # 用户上一轮否掉/换掉的标题：再次生成时排除，避免反复给同几条。
    excludeTitles: List[str] = Field(default_factory=list, max_length=60)


class RawExpansionItem(BaseModel):
    """模型输出（不可信）：字段尽量宽松，交给 service 逐项对照真实数据。"""

    title: str = ""
    englishName: str = ""
    domainId: str = ""
    parentId: Optional[str] = None
    reason: str = ""
    summary: str = ""
    tags: List[str] = Field(default_factory=list)

    @field_validator("title", "englishName", "domainId", "reason", "summary", mode="before")
    @classmethod
    def _coerce_text(cls, v):
        return "" if v is None else (v if isinstance(v, str) else str(v))

    @field_validator("parentId", mode="before")
    @classmethod
    def _coerce_parent(cls, v):
        if v is None:
            return None
        text = str(v).strip()
        return None if text in ("", "null", "None", "none", "-") else text

    @field_validator("tags", mode="before")
    @classmethod
    def _coerce_tags(cls, v):
        if isinstance(v, str):
            return [t.strip() for t in re.split(r"[,，、;；/|]", v) if t.strip()]
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        return []


class RawExpansion(BaseModel):
    items: List[RawExpansionItem] = Field(default_factory=list)

    @field_validator("items", mode="before")
    @classmethod
    def _coerce_items(cls, v):
        """容忍模型用 concepts / suggestions / nodes 等键名，或直接给数组。"""
        if isinstance(v, dict):
            for key in ("items", "concepts", "suggestions", "nodes", "expansions"):
                if key in v:
                    v = v[key]
                    break
            else:
                v = [v]
        return v if isinstance(v, list) else []


class ExpansionItem(BaseModel):
    """校验后的扩展提案（还没有 id，也还没有入图）。"""

    title: str
    englishName: str = ""
    domainId: str
    domainLabel: str = ""
    parentId: Optional[str] = None
    parentTitle: Optional[str] = None
    reason: str = ""
    summary: str = ""
    tags: List[str] = Field(default_factory=list)


class ExpansionResult(BaseModel):
    seedId: str
    seedTitle: str
    items: List[ExpansionItem] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    provider: str = ""
    model: str = ""


class ExpansionApplyItem(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    englishName: str = Field(default="", max_length=200)
    domainId: str
    parentId: Optional[str] = None
    reason: str = Field(default="", max_length=400)
    summary: str = Field(default="", max_length=1200)
    tags: List[str] = Field(default_factory=list, max_length=8)
    notes: str = Field(default="", max_length=20000)


class ExpansionApplyRequest(BaseModel):
    seedId: str = Field(min_length=1, max_length=80)
    items: List[ExpansionApplyItem] = Field(min_length=1, max_length=12)


class KnowledgeNodeLite(BaseModel):
    """扩展接口返回的节点视图（与 schemas.KnowledgeNode 对齐，避免循环导入）。"""

    id: str
    title: str
    englishName: str = ""
    domainId: str
    parentId: Optional[str] = None
    stage: str = "萌芽"
    tags: List[str] = Field(default_factory=list)
    relations: List[str] = Field(default_factory=list)
    content: str = ""
    notes: str = ""
    linkStyles: Dict[str, str] = Field(default_factory=dict)


class ExpansionApplyResult(BaseModel):
    seed: KnowledgeNodeLite
    created: List[KnowledgeNodeLite] = Field(default_factory=list)

