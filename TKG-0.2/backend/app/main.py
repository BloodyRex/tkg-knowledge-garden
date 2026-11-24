"""Knowledge Garden backend entry point (Phase 1).

Run from backend/:  uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
"""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api import router
from .config import DEV_ORIGINS

app = FastAPI(title="Knowledge Garden API", version="0.1")

app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


@app.get("/")
def root() -> dict:
    return {"service": "Knowledge Garden", "docs": "/docs", "api": "/api"}
