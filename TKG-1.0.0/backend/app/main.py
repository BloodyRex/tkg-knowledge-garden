"""Knowledge Garden backend entry point.

Run from backend/:  uvicorn app.main:app --host 127.0.0.1 --port 8000

Phase 3：
- Store 在 lifespan 里创建（不再惰性全局），挂到 `app.state.store`。
- 基础 logging：启动、数据目录、未处理异常。不记录密钥或完整请求体。
- `/readyz` 供桌面启动器轮询；`/api/health` 保留给前端。
"""
import logging
import os
import sys
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api import router
from .paths_api import router as paths_router
from .config import (
    DATA_DIR,
    PRODUCTION,
    DEV_ORIGINS,
    DOMAINS_FILE,
    KNOWLEDGE_NODES_DIR,
    LOG_LEVEL,
    QUEUE_FILE,
)
from .repository import MarkdownRepository, RepositoryError
from .store import Store

log = logging.getLogger("kg.app")

# 生产（桌面）模式：关掉交互式文档，只留 API + 静态页面（来源见 config.PRODUCTION）。


def configure_logging() -> None:
    level = getattr(logging, LOG_LEVEL, logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s")
    # 打包成窗口程序后 sys.stderr 为 None，写日志会抛异常 → 有控制台才加 StreamHandler
    handlers: list[logging.Handler] = []
    if sys.stderr is not None:
        handlers.append(logging.StreamHandler())
    log_file = os.getenv("KG_LOG_FILE", "").strip()
    if log_file:
        try:
            path = os.path.expanduser(log_file)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            file_handler = RotatingFileHandler(path, maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8")
            file_handler.setFormatter(fmt)
            handlers.append(file_handler)
        except OSError:
            pass  # 日志文件不可写不能拖垮启动
    if not handlers:
        handlers.append(logging.NullHandler())
    logging.basicConfig(level=level, format="%(asctime)s %(levelname)-7s %(name)s: %(message)s", handlers=handlers)


@asynccontextmanager
async def lifespan(app: FastAPI):
    configure_logging()
    log.info("starting Knowledge Garden (data_dir=%s)", DATA_DIR)
    KNOWLEDGE_NODES_DIR.mkdir(parents=True, exist_ok=True)
    try:
        store = Store(MarkdownRepository(KNOWLEDGE_NODES_DIR, QUEUE_FILE), DOMAINS_FILE)
    except RepositoryError:
        log.exception("知识库加载失败，服务不会就绪")
        raise
    app.state.store = store
    log.info("ready: %d nodes / %d domains", len(store.nodes), len(store.domains))
    try:
        yield
    finally:
        app.state.store = None
        log.info("shutting down")


app = FastAPI(
    title="Knowledge Garden API",
    version="1.0.0",
    lifespan=lifespan,
    # 桌面生产环境不暴露交互式文档（减少误操作面），开发模式保持可用
    docs_url=None if PRODUCTION else "/docs",
    redoc_url=None if PRODUCTION else "/redoc",
    openapi_url=None if PRODUCTION else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
app.include_router(paths_router, prefix="/api")


@app.exception_handler(RepositoryError)
async def repository_error_handler(request: Request, exc: RepositoryError):
    # 存储失败 → 明确的 500，前端可以据此提示「未保存」，绝不静默丢数据。
    log.error("存储错误: %s", exc)
    return JSONResponse(status_code=500, content={"detail": str(exc)})


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception):  # pragma: no cover
    log.exception("未处理异常: %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "服务器内部错误，请查看后端日志"})


@app.get("/readyz")
def readyz(request: Request) -> JSONResponse:
    """就绪探针：Store 初始化完成才返回 200，供桌面启动器轮询。"""
    store = getattr(request.app.state, "store", None)
    if store is None:
        return JSONResponse(status_code=503, content={"status": "starting"})
    return JSONResponse(
        status_code=200,
        content={"status": "ready", "nodes": len(store.nodes)},
    )


from .static_site import mount_spa, resolve_web_dir  # noqa: E402

WEB_DIR = resolve_web_dir()
if WEB_DIR is not None:
    mount_spa(app, WEB_DIR)
    log.info("serving frontend from %s (production=%s)", WEB_DIR, PRODUCTION)


@app.get("/")
def root():
    """有前端产物时直接返回首页；纯后端模式（开发）返回服务信息。"""
    if WEB_DIR is not None:
        from fastapi.responses import FileResponse

        return FileResponse(WEB_DIR / "index.html")
    return {
        "service": "Knowledge Garden",
        "version": "1.0.0",
        "docs": "/docs" if not PRODUCTION else None,
        "api": "/api",
        "readyz": "/readyz",
    }
