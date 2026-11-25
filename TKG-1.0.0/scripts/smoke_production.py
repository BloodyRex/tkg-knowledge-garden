"""生产模式冒烟：在临时数据目录+静态站点下探测关键路径（自起自停，不留后台进程）。"""
import json
import os
import shutil
import tempfile
import threading
import time
import urllib.error
import urllib.request

DATA = tempfile.mkdtemp(prefix="kgprod_")
os.environ["KG_DATA_DIR"] = DATA
os.environ["KG_WEB_DIR"] = "../frontend/dist"
os.environ["KG_PRODUCTION"] = "1"

shutil.copy("../data/domains.json", os.path.join(DATA, "domains.json"))
shutil.copytree("../data/knowledge", os.path.join(DATA, "knowledge"))
shutil.copy("../data/queue.json", os.path.join(DATA, "queue.json"))

import uvicorn  # noqa: E402

from app.main import app  # noqa: E402

PORT = 8123
cfg = uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning")
srv = uvicorn.Server(cfg)
threading.Thread(target=srv.run, daemon=True).start()

ready = False
for _ in range(80):
    time.sleep(0.25)
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/readyz", timeout=2) as r:
            if r.status == 200:
                ready = True
                print("readyz:", r.read().decode())
                break
    except Exception:
        pass
print("ready:", ready)


def probe(path):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=5) as r:
            return r.status, r.headers.get("content-type", "")[:28], r.read(90)
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("content-type", "")[:28], e.read(90)


for p in ("/", "/api/health", "/api/domains", "/some/deep/route", "/docs", "/openapi.json", "/assets"):
    code, ctype, body = probe(p)
    print(f"{p:22} {code} {ctype:28} {body[:60]!r}")

srv.should_exit = True
time.sleep(1.2)
print("shutdown clean")
