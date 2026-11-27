"""打包后的后端入口（PyInstaller 目标）。

只管三件事：解析参数 → 绑定 127.0.0.1 → 跑 uvicorn。
启动器通过 `--host/--port` 传入实际端口，环境变量传入 KG_DATA_DIR 等。
"""
from __future__ import annotations

import argparse
import os
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Knowledge Garden backend (packaged)")
    parser.add_argument("--host", default=os.getenv("KG_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("KG_PORT", "8000")))
    args = parser.parse_args()

    # 只允许回环地址：桌面版绝不对局域网开放
    if args.host not in ("127.0.0.1", "localhost"):
        args.host = "127.0.0.1"

    import uvicorn

    from app.main import app

    uvicorn.run(app, host=args.host, port=args.port, log_level=os.getenv("KG_LOG_LEVEL", "info").lower(), access_log=False)
    return 0


if __name__ == "__main__":
    sys.exit(main())
