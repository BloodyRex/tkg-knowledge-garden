"""AI 相关的 Pydantic 模型：API 请求/响应 + 模型原始输出（不可信）。"""
from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field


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


class AIStatus(BaseModel):
    enabled: bool
    configured: bool
    provider: str
    model: str
    base_url_host: str = ""
    message: str = ""
