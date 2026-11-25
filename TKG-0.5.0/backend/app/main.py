"""Knowledge Garden backend entry point.

Run from backend/:  uvicorn app.main:app --host 127.0.0.1 --port 8000
"""
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .api import router
from .config import DEV_ORIGINS
from .repository import RepositoryError

app = FastAPI(title="Knowledge Garden API", version="0.5.0")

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
    # Storage failure → clear 500 with the message (never silent data loss).
    return JSONResponse(status_code=500, content={"detail": str(exc)})


@app.get("/")
def root() -> dict:
    return {"service": "Knowledge Garden", "version": "0.5.0", "docs": "/docs", "api": "/api"}
