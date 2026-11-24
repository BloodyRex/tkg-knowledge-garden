"""Backend configuration and path resolution."""
from pathlib import Path

# backend/app/config.py -> parents: app(0) -> backend(1) -> project root(2)
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data"
CONFIG_DIR = DATA_DIR / "config"
SEED_DIR = DATA_DIR / "seed"

DOMAINS_FILE = CONFIG_DIR / "domains.json"
NODES_FILE = SEED_DIR / "nodes.json"
QUEUE_FILE = SEED_DIR / "queue.json"

HOST = "127.0.0.1"
PORT = 8000

# Dev origins allowed for CORS (Vite dev server).
DEV_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
