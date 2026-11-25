"""Phase 6 冒烟：知识库位置 + 导入导出（进程内起服务，指向平行知识库）。"""
import json
import os
import shutil
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KB = ROOT.parent / "TKG-知识库"
TMP = Path(tempfile.mkdtemp(prefix="tkg_p6_"))

os.environ["KG_DATA_DIR"] = str(KB)
os.environ["TKG_USER_DIR"] = str(TMP / "user")
os.environ["TKG_DATA_SOURCE"] = "测试：平行知识库"
os.environ["KG_PRODUCTION"] = "1"

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok = fail = 0


def check(name, cond, extra=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def call(port, path, method="GET", payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with OPENER.open(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw.decode()) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw.decode())
        except ValueError:
            return e.code, raw[:200].decode("utf-8", "replace")


import uvicorn  # noqa: E402

from app.main import app  # noqa: E402

PORT = 8455
srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning"))
threading.Thread(target=srv.run, daemon=True).start()
for _ in range(120):
    time.sleep(0.25)
    if call(PORT, "/readyz")[0] == 200:
        break
print(f"知识库: {KB}（节点文件 {len(list((KB / 'knowledge' / 'nodes').glob('*.md')))} 个）")

print("\n① 位置视图")
code, body = call(PORT, "/api/system/paths")
check("GET /api/system/paths", code == 200, str(code))
check("dataDir 指向平行知识库", body["dataDir"].replace("\\", "/").endswith("TKG-知识库"), body["dataDir"])
check("节点数与磁盘一致", body["nodes"] == len(list((KB / "knowledge" / "nodes").glob("*.md"))), str(body["nodes"]))
check("来源说明透传", body["source"] == "测试：平行知识库", body["source"])
check("可写", body["writable"] is True)

print("\n② 导出")
export_dir = TMP / "导出目标"
code, body = call(PORT, "/api/system/export", "POST", {"path": str(export_dir)})
check("导出成功", code == 200 and body["copied"] > 0, f"{code} copied={body.get('copied')}")
check("目标目录有 md", len(list((export_dir / "knowledge" / "nodes").glob("*.md"))) == body["copied"])
check("元数据也导出", (export_dir / "domains.json").is_file() and (export_dir / "queue.json").is_file())

print("\n③ 导出后再导入（全部已存在 → 全部跳过）")
code, body = call(PORT, "/api/system/import", "POST", {"path": str(export_dir)})
check("导入接口成功", code == 200, str(code))
check("已存在的节点被跳过", body["copied"] == 0 and body["skipped"] > 0, f"copied={body['copied']} skipped={body['skipped']}")
check("导入前自动备份", bool(body["backup"]), body["backup"])

print("\n④ 导入新节点（只补缺）")
incoming = TMP / "外部知识库"
(incoming / "knowledge" / "nodes").mkdir(parents=True)
for nid, title in (("n-phase6-alpha", "Phase6 导入测试甲"), ("n-phase6-beta", "Phase6 导入测试乙")):
    (incoming / "knowledge" / "nodes" / f"{nid}.md").write_text(
        f"---\nid: {nid}\ntitle: {title}\ndomainId: natural-science\nparentId: null\nrelations: []\ntags: [测试]\nstage: 常青\ncontent: 由 Phase 6 冒烟脚本创建。\n---\n\n由 Phase 6 冒烟脚本创建。\n",
        encoding="utf-8",
    )
before = len(list((KB / "knowledge" / "nodes").glob("*.md")))
code, body = call(PORT, "/api/system/import", "POST", {"path": str(incoming)})
after = len(list((KB / "knowledge" / "nodes").glob("*.md")))
check("只导入了 2 个新节点", code == 200 and body["copied"] == 2 and after == before + 2, f"{code} {before}→{after}")
code, health = call(PORT, "/api/health")
check("导入后立即可见（无需重启）", health["nodes"] == after, f"{health['nodes']} vs {after}")

print("\n⑤ 更改位置（写用户配置，重启生效）")
new_dir = TMP / "新知识库"
code, body = call(PORT, "/api/system/paths", "PUT", {"dataDir": str(new_dir)})
check("PUT 成功", code == 200, str(code))
cfg = Path(os.environ["TKG_USER_DIR"]) / "config" / "paths.json"
check("写了用户配置", cfg.is_file(), str(cfg))
check("配置里是绝对路径", json.loads(cfg.read_text(encoding="utf-8"))["dataDir"] == str(new_dir))
check("目录已建好 nodes", (new_dir / "knowledge" / "nodes").is_dir())
code, body = call(PORT, "/api/system/paths", "PUT", {"dataDir": "relative/path"})
check("相对路径被拒绝", code == 400, str(code))

srv.should_exit = True
time.sleep(1)
print(f"\n结果：{ok} 通过 / {fail} 失败")
print(f"临时目录：{TMP}")
shutil.rmtree(TMP, ignore_errors=True)
raise SystemExit(0 if fail == 0 else 1)
