"""生产模式下托管前端构建产物（桌面版与本地生产运行共用）。

同一份进程同时提供 `/api` 与静态页面 → 同源，不需要 CORS，也不需要 Vite dev server。

查找顺序：
1. 环境变量 `KG_WEB_DIR`（启动器可显式指定）
2. PyInstaller 解包目录下的 `web/`（打包时由 `--add-data` 注入）
3. 仓库里的 `frontend/dist`（本地生产预览）
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Optional

from fastapi import FastAPI
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

log = logging.getLogger("kg.web")


def _candidates() -> list[Path]:
    out: list[Path] = []
    env = os.getenv("KG_WEB_DIR", "").strip()
    if env:
        out.append(Path(env).expanduser())
    meipass = getattr(__import__("sys"), "_MEIPASS", None)
    if meipass:
        out.append(Path(meipass) / "web")
    # backend/app/static_site.py -> parents: app(0) -> backend(1) -> project(2)
    out.append(Path(__file__).resolve().parents[2] / "frontend" / "dist")
    return out


def resolve_web_dir() -> Optional[Path]:
    for path in _candidates():
        if (path / "index.html").is_file():
            return path
    return None


def mount_spa(app: FastAPI, web_dir: Path) -> None:
    """挂 /assets 静态目录 + SPA 兜底路由（刷新深链接不会 404）。"""
    assets = web_dir / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")

    index = web_dir / "index.html"
    reserved = ("api", "readyz", "docs", "redoc", "openapi.json")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        # API 与探针由前面注册的路由处理；走到这里说明是前端路由或静态文件
        head = full_path.split("/", 1)[0]
        if head in reserved:
            return JSONResponse(status_code=404, content={"detail": "Not Found"})
        candidate = (web_dir / full_path).resolve()
        if full_path and candidate.is_file() and web_dir in candidate.parents:
            return FileResponse(candidate)
        return FileResponse(index)

    log.info("static site mounted: %s", web_dir)
