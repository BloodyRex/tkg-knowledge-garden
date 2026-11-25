"""完整备份（复用后端 Store.backup，不另写一套备份逻辑）。

用法：
    backend\\.venv\\Scripts\\python.exe scripts\\backup.py [--data-dir DIR]

默认读取 `KG_DATA_DIR`，未设置则用仓库内 `data/`。备份内容与 API 的
`POST /api/backup` 完全一致：Markdown 权威知识文件 + 领域 + 队列 + manifest.json。
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", help="数据根目录（默认取 KG_DATA_DIR 或仓库内 data/）")
    args = ap.parse_args()
    if args.data_dir:
        # 必须在导入 config 之前设置：config 在导入时解析路径。
        os.environ["KG_DATA_DIR"] = str(Path(args.data_dir).expanduser().resolve())

    from app import config  # noqa: E402
    from app.repository import MarkdownRepository  # noqa: E402
    from app.store import Store  # noqa: E402

    if not config.KNOWLEDGE_NODES_DIR.exists():
        print(f"[错误] 找不到知识库目录：{config.KNOWLEDGE_NODES_DIR}")
        return 1
    store = Store(
        MarkdownRepository(config.KNOWLEDGE_NODES_DIR, config.QUEUE_FILE),
        config.DOMAINS_FILE,
    )
    name = store.backup()
    target = config.BACKUP_DIR / name
    md = len(list((target / "knowledge" / "nodes").glob("*.md"))) if (target / "knowledge").exists() else 0
    print(f"备份完成：{target}")
    print(f"  Markdown 知识文件 {md} 个 / 节点 {len(store.nodes)} / 领域 {len(store.domains)} / 队列 {len(store.queue)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
