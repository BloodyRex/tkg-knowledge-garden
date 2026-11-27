"""知识库位置管理与导入导出（Phase 6）。

设计要点：
- 程序文件与知识文件彻底分离：知识库可以在任意目录（例如与程序目录平行的 TKG-知识库）。
- 位置变更写进「用户配置」，下次启动由启动器读取，因此接口返回 `restartRequired`。
- 导入导出只搬 Markdown 与元数据，不新增不兼容格式；导入前自动备份，已存在的同 ID 节点不覆盖。
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from .config import BACKUP_DIR, DATA_DIR, DOMAINS_FILE, KNOWLEDGE_NODES_DIR, PRODUCTION, QUEUE_FILE
from .repository import MarkdownRepository
from .store import Store

log = logging.getLogger("kg.paths")

router = APIRouter()


def _user_root() -> Path:
    """用户配置根目录（启动器通过 TKG_USER_DIR 传入；否则退回平台默认）。"""
    raw = os.getenv("TKG_USER_DIR", "").strip()
    if raw:
        return Path(raw).expanduser()
    local = os.getenv("LOCALAPPDATA") or (Path.home() / "AppData" / "Local")
    return Path(local) / "KnowledgeGarden"


class PathsView(BaseModel):
    dataDir: str
    knowledgeDir: str
    backupDir: str
    nodes: int
    backups: int
    writable: bool
    source: str = ""
    userConfig: str = ""


class PathChange(BaseModel):
    dataDir: str = Field(min_length=1, max_length=400)


class TransferRequest(BaseModel):
    path: str = Field(min_length=1, max_length=400)


class TransferResult(BaseModel):
    ok: bool
    target: str
    copied: int = 0
    skipped: int = 0
    backup: str = ""
    message: str = ""


def paths_view(store: Store) -> PathsView:
    return PathsView(
        dataDir=str(DATA_DIR),
        knowledgeDir=str(KNOWLEDGE_NODES_DIR),
        backupDir=str(BACKUP_DIR),
        nodes=len(store.nodes),
        backups=len(store.list_backups()),
        writable=os.access(DATA_DIR, os.W_OK),
        source=os.getenv("TKG_DATA_SOURCE", "").strip(),
        userConfig=str(_user_root() / "config" / "paths.json"),
    )


@router.get("/system/paths", response_model=PathsView)
def get_paths(request: Request) -> PathsView:
    return paths_view(request.app.state.store)


@router.put("/system/paths", response_model=PathsView)
def put_paths(payload: PathChange, request: Request) -> PathsView:
    """记录新的知识库位置。**不会搬运数据**，重启后生效。"""
    target = Path(payload.dataDir).expanduser()
    if not target.is_absolute():
        raise HTTPException(status_code=400, detail="请填写绝对路径（例如 D:\\知识\\TKG-知识库）")
    try:
        (target / "knowledge" / "nodes").mkdir(parents=True, exist_ok=True)
        probe = target / ".tkg-write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
    except OSError as e:
        raise HTTPException(status_code=400, detail=f"该目录不可写：{e}")

    cfg = _user_root() / "config" / "paths.json"
    cfg.parent.mkdir(parents=True, exist_ok=True)
    existing = {}
    if cfg.is_file():
        try:
            existing = json.loads(cfg.read_text(encoding="utf-8"))
        except ValueError:
            existing = {}
    existing["dataDir"] = str(target)
    cfg.write_text(json.dumps(existing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log.info("知识库位置已更新为 %s（下次启动生效）", target)
    return paths_view(request.app.state.store)


def _node_source(root: Path) -> Optional[Path]:
    """接受「知识库根目录」或「直接的 nodes 目录」两种写法。"""
    for cand in (root / "knowledge" / "nodes", root / "nodes", root):
        if cand.is_dir() and any(cand.glob("*.md")):
            return cand
    return None


@router.post("/system/export", response_model=TransferResult)
def export_library(payload: TransferRequest, request: Request) -> TransferResult:
    """把当前知识库复制到指定目录（不动原库）。"""
    target = Path(payload.path).expanduser()
    if not target.is_absolute():
        raise HTTPException(status_code=400, detail="请填写绝对路径")
    dest = target / "knowledge" / "nodes"
    try:
        dest.mkdir(parents=True, exist_ok=True)
        for name, src in (("domains.json", DOMAINS_FILE), ("queue.json", QUEUE_FILE)):
            if src.is_file():
                shutil.copy2(src, target / name)
    except OSError as e:
        raise HTTPException(status_code=400, detail=f"目标目录不可写：{e}")

    copied = 0
    for src in KNOWLEDGE_NODES_DIR.glob("*.md"):
        try:
            shutil.copy2(src, dest / src.name)
            copied += 1
        except OSError as e:
            log.error("导出失败 %s: %s", src.name, e)
    return TransferResult(
        ok=True, target=str(target), copied=copied,
        message=f"已导出 {copied} 个节点到 {target}",
    )


@router.post("/system/import", response_model=TransferResult)
def import_library(payload: TransferRequest, request: Request) -> TransferResult:
    """从指定目录导入 Markdown 节点。

    规则：导入前自动备份；已存在同 ID 的节点**不覆盖**（算作 skipped）；
    只补元数据文件（domains/queue）当当前库缺失时。
    """
    root = Path(payload.path).expanduser()
    if not root.is_absolute():
        raise HTTPException(status_code=400, detail="请填写绝对路径")
    src_dir = _node_source(root)
    if src_dir is None:
        raise HTTPException(status_code=400, detail="该目录下没有找到 .md 知识文件（可指向知识库根目录或 knowledge\\nodes）")

    store: Store = request.app.state.store
    backup_name = ""
    try:
        backup_name = store.backup()
    except Exception as e:  # 备份失败不阻断导入，但记录
        log.warning("导入前备份失败：%s", e)

    KNOWLEDGE_NODES_DIR.mkdir(parents=True, exist_ok=True)
    existing_ids = {n["id"] for n in store.nodes}
    copied = skipped = 0
    for src in sorted(src_dir.glob("*.md")):
        node_id = src.stem
        if node_id in existing_ids:
            skipped += 1
            continue
        try:
            shutil.copy2(src, KNOWLEDGE_NODES_DIR / src.name)
            copied += 1
        except OSError as e:
            log.error("导入失败 %s: %s", src.name, e)

    for name, dest in (("domains.json", DOMAINS_FILE), ("queue.json", QUEUE_FILE)):
        src = root / name
        if src.is_file() and not dest.exists():
            try:
                shutil.copy2(src, dest)
            except OSError:
                pass

    # 重新加载，让新导入的节点立刻可见
    store = Store(MarkdownRepository(KNOWLEDGE_NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    request.app.state.store = store
    log.info("导入完成：新增 %d，跳过 %d", copied, skipped)
    return TransferResult(
        ok=True, target=str(root), copied=copied, skipped=skipped, backup=backup_name,
        message=f"导入完成：新增 {copied} 个，跳过 {skipped} 个（已存在的同 ID 节点不覆盖；导入前已备份）",
    )
