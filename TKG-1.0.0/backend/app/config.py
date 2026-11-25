"""Backend configuration and path resolution.

数据根目录可通过环境变量 `KG_DATA_DIR` 覆盖（Phase 3 / Phase 5 共用同一条路径）：

- 开发模式：不设该变量，继续使用仓库内的 `data/`，行为与之前完全一致。
- 桌面版：启动器把 `%LOCALAPPDATA%\\KnowledgeGarden\\data` 之类路径传进来，
  程序文件与用户知识库、备份、日志因此分离。

Markdown、领域、队列、备份全部由同一个 `DATA_DIR` 派生，避免出现两套路径。
"""
import os
from pathlib import Path

# backend/app/config.py -> parents: app(0) -> backend(1) -> project root(2)
PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _env_path(name: str) -> Path | None:
    raw = os.getenv(name, "").strip()
    if not raw:
        return None
    return Path(raw).expanduser().resolve()


DATA_DIR = _env_path("KG_DATA_DIR") or (PROJECT_ROOT / "data")

# User knowledge data.
DOMAINS_FILE = DATA_DIR / "domains.json"
NODES_FILE = DATA_DIR / "nodes.json"  # 旧 JSON 快照（非权威，仅供导入导出）
QUEUE_FILE = DATA_DIR / "queue.json"
BACKUP_DIR = DATA_DIR / "backups"

# Markdown authoritative knowledge source (Phase 2A).
KNOWLEDGE_DIR = DATA_DIR / "knowledge"
KNOWLEDGE_NODES_DIR = KNOWLEDGE_DIR / "nodes"

HOST = os.getenv("KG_HOST", "127.0.0.1")
PORT = int(os.getenv("KG_PORT", "8000"))
LOG_LEVEL = os.getenv("KG_LOG_LEVEL", "INFO").upper()
PRODUCTION = os.getenv("KG_PRODUCTION", "").strip().lower() in ("1", "true", "yes")

# Dev origins allowed for CORS (Vite dev server). 桌面版由同源 / 本地外壳加载，
# 因此这里保持最小白名单，不引入任意来源。
DEV_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
