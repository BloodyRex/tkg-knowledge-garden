"""YAML frontmatter parsing/rendering for knowledge Markdown files.

Frontmatter is the authoritative metadata for a knowledge node; the Markdown
body is `node["content"]`. Field names are snake_case in the file and mapped
to the camelCase keys used by the service layer (schemas.py).

A parse failure raises ValueError (surfaced as a clear RepositoryError by the
repository) — the app must never silently drop a node whose YAML is broken.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Dict

import yaml

# frontmatter (snake_case) -> node dict (camelCase)
FM_TO_NODE = {
    "id": "id",
    "title": "title",
    "english_name": "englishName",
    "type": "type",
    "domain": "domainId",
    "parent_id": "parentId",
    "related_ids": "relations",
    "tags": "tags",
    "stage": "stage",
    "created_at": "createdAt",
    "updated_at": "updatedAt",
}
NODE_TO_FM = {v: k for k, v in FM_TO_NODE.items()}

DEFAULT_TYPE = "concept"
# 轻量 schema 标记：写盘时固定写 1，读取时缺失也能用（旧文件无需迁移）。
SCHEMA_VERSION = 1


class _StringLoader(yaml.SafeLoader):
    """SafeLoader variant that keeps YAML 1.1 booleans (yes/on/true) as strings,
    so a title like 'yes' round-trips without becoming True."""


def _load_bool(loader: yaml.Loader, node: yaml.Node) -> str:
    return str(node.value)


_StringLoader.add_constructor("tag:yaml.org,2002:bool", _load_bool)


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _str(value, default: str = "") -> str:
    if value is None:
        return default
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _str_list(value) -> list:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(v) for v in value]
    return [str(value)]


def parse(text: str) -> Dict:
    """Parse a Markdown file (frontmatter + body) into a camelCase node dict."""
    if not text.startswith("---"):
        raise ValueError("缺少 YAML frontmatter（文件需以 --- 开头）")
    rest = text[3:]
    end = rest.find("\n---")
    if end < 0:
        raise ValueError("frontmatter 未闭合（缺少结尾 ---）")
    fm_text = rest[:end]
    body = rest[end + 4:].lstrip("\n").rstrip("\n")

    try:
        meta = yaml.load(fm_text, Loader=_StringLoader) or {}
    except yaml.YAMLError as e:
        raise ValueError(f"YAML 解析失败: {e}") from e
    if not isinstance(meta, dict):
        raise ValueError("frontmatter 必须是 YAML 键值映射")

    node_id = _str(meta.get("id")).strip()
    title = _str(meta.get("title")).strip()
    if not node_id:
        raise ValueError("frontmatter 缺少 id")
    if not title:
        raise ValueError(f"frontmatter 缺少 title（id={node_id}）")

    return {
        "id": node_id,
        "title": title,
        "englishName": _str(meta.get("english_name")),
        "type": _str(meta.get("type"), DEFAULT_TYPE),
        "domainId": _str(meta.get("domain"), "general"),
        "parentId": _str(meta.get("parent_id")) or None,
        "relations": _str_list(meta.get("related_ids")),
        "tags": _str_list(meta.get("tags")),
        "stage": _str(meta.get("stage"), "萌芽"),
        "createdAt": _str(meta.get("created_at"), _now_iso()),
        "updatedAt": _str(meta.get("updated_at"), _now_iso()),
        "content": body,
    }


def render(node: Dict) -> str:
    """Render a camelCase node dict into a Markdown file (frontmatter + body)."""
    meta: Dict = {"schema_version": SCHEMA_VERSION}
    for fm_key, node_key in FM_TO_NODE.items():
        if node_key == "content":
            continue
        value = node.get(node_key)
        if node_key == "parentId":
            meta[fm_key] = value or None
        elif node_key == "type":
            meta[fm_key] = value or DEFAULT_TYPE
        elif node_key in ("createdAt", "updatedAt"):
            meta[fm_key] = _str(value) if value else _now_iso()
        elif node_key in ("relations", "tags"):
            meta[fm_key] = value if isinstance(value, list) else []
        else:
            meta[fm_key] = _str(value) if node_key != "id" else _str(value)

    fm = yaml.safe_dump(
        meta,
        allow_unicode=True,
        sort_keys=False,
        default_flow_style=False,
        width=1000,
    )
    body = node.get("content") or ""
    return f"---\n{fm}---\n\n{body.rstrip()}\n"
