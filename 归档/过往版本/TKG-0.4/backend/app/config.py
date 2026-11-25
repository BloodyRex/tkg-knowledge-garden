"""Backend configuration and path resolution."""
from pathlib import Path

# backend/app/config.py -> parents: app(0) -> backend(1) -> project root(2)
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data"

# User knowledge data (JSON files; Repository abstraction swaps this for
# Markdown in a later phase without touching the service/frontend).
DOMAINS_FILE = DATA_DIR / "domains.json"
NODES_FILE = DATA_DIR / "nodes.json"
QUEUE_FILE = DATA_DIR / "queue.json"
BACKUP_DIR = DATA_DIR / "backups"

# Markdown authoritative knowledge source (Phase 2A).
KNOWLEDGE_DIR = DATA_DIR / "knowledge"
KNOWLEDGE_NODES_DIR = KNOWLEDGE_DIR / "nodes"

HOST = "127.0.0.1"
PORT = 8000

# Dev origins allowed for CORS (Vite dev server).
DEV_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
