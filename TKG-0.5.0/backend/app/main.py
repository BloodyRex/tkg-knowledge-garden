"""Knowledge Garden backend entry point.

Run from backend/:  uvicorn app.main:app --host 127.0.0.1 --port 8000

Phase 3：
- Store 在 lifespan 里创建（不再惰性全局），挂到 `app.state.store`。
- 基础 logging：启动、数据目录、未处理异常。不记录密钥或完整请求体。
- `/readyz` 供桌面启动器轮询；`/api/health` 保留给前端。
"""
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api import router
from .config import (
    DATA_DIR,
    DEV_ORIGINS,
    DOMAINS_FILE,
    KNOWLEDGE_NODES_DIR,
    LOG_LEVEL,
    QUEUE_FILE,
)
from .repository import MarkdownRepository, RepositoryError
from .store import Store

log = logging.getLogger("kg.app")


def configure_logging() -> None:
    level = getattr(logging, LOG_LEVEL, logging.INFO)
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )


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


app = FastAPI(title="Knowledge Garden API", version="0.5.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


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


@app.get("/")
def root() -> dict:
    return {
        "service": "Knowledge Garden",
        "version": "0.5.0",
        "docs": "/docs",
        "api": "/api",
        "readyz": "/readyz",
    }
