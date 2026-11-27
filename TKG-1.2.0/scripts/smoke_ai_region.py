"""真实网络联调：验证「地区限制/模型下架」的错误提示与自动回退。

用法（key 从环境变量读，不落盘、不打印）：
    OR_KEY=... backend/.venv/Scripts/python.exe scripts/smoke_ai_region.py
"""
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

KEY = os.environ.get("OR_KEY", "")
if not KEY:
    raise SystemExit("缺少 OR_KEY 环境变量")

os.environ.setdefault("KG_DATA_DIR", str(ROOT.parent / "TKG-知识库"))
os.environ["TKG_USER_DIR"] = os.path.join(os.environ.get("TEMP", "."), "tkg_ai_probe")
os.environ["KG_PRODUCTION"] = "1"

import uvicorn  # noqa: E402
from app.main import app  # noqa: E402

PORT = 8491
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


def call(path, payload=None, method=None, timeout=180):
    data = json.dumps(payload).encode() if payload is not None else None
    if method:
        req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=data, method=method)
    else:
        req = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=data,
                                     method="POST" if data is not None else "GET")
    if data:
        req.add_header("Content-Type", "application/json")
    t0 = time.time()
    try:
        with OPENER.open(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw.decode()) if raw else None), int((time.time() - t0) * 1000)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw.decode()), int((time.time() - t0) * 1000)
        except ValueError:
            return e.code, {"raw": raw[:200].decode("utf-8", "replace")}, int((time.time() - t0) * 1000)


srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, log_level="warning"))
threading.Thread(target=srv.run, daemon=True).start()
for _ in range(120):
    time.sleep(0.25)
    if call("/readyz", timeout=3)[0] == 200:
        break

print("① 保存配置（先用一个已下架的 free 模型，检验自动回退）")
code, body, _ = call("/api/ai/settings", {"provider": "openrouter", "model": "deepseek/deepseek-chat-v3-0324:free",
                                          "api_key": KEY, "max_output_tokens": 900}, method="PUT")
check("PUT /api/ai/settings", code == 200, str(code))
check("不回显完整密钥", KEY not in json.dumps(body, ensure_ascii=False), "只有末 4 位")
print("   ->", {k: body.get(k) for k in ("enabled", "provider", "model", "key_hint", "has_api_key")})

print("\n② 测试连接（应自动回退到内置可用模型）")
code, body, ms = call("/api/ai/test", {}, method="POST")
print(f"   {code} {ms}ms {json.dumps(body, ensure_ascii=False)[:220]}")
check("/api/ai/test 成功", code == 200 and body.get("ok") is True, f"{ms}ms")

print("\n③ 一键填充（真实模型，名称=敦煌壁画）")
code, body, ms = call("/api/ai/fill", {"name": "敦煌壁画", "fields": ["domain", "parent", "tags", "englishName", "summary"]}, method="POST")
print(f"   {code} {ms}ms")
print("   ", json.dumps(body, ensure_ascii=False)[:400])
check("/api/ai/fill 有结果", code == 200 and isinstance(body, dict), str(code))
filled = body.get("fields") or body
check("返回领域", bool(filled.get("domain") or filled.get("domainId")), str(filled.get("domain")))

print("\n④ 换回内置可用模型并复测")
code, body, _ = call("/api/ai/settings", {"model": "nvidia/nemotron-3.5-lightning:free"}, method="PUT")
check("PUT 模型", code == 200 and body.get("model") == "nvidia/nemotron-3.5-lightning:free", str(body.get("model")))
code, body, ms = call("/api/ai/test", {}, method="POST")
check("/api/ai/test 直连可用模型", code == 200 and body.get("ok") is True, f"{ms}ms")
check("密钥仍未回显", KEY not in json.dumps(body, ensure_ascii=False))

srv.should_exit = True
time.sleep(1)
print(f"\n结果：{ok} 通过 / {fail} 失败")
raise SystemExit(0 if fail == 0 else 1)
