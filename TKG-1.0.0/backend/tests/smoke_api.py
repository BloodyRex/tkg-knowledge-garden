# -*- coding: utf-8 -*-
"""Smoke-test the backend API with proper UTF-8 (git-bash mangles CJK in curl args)."""
import json
import os
import urllib.request
import urllib.error
import urllib.parse

BASE = os.environ.get("KG_TEST_BASE", "http://127.0.0.1:8000")


def call(method, path, body=None):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read().decode("utf-8")
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


def show(label, status, payload):
    if isinstance(payload, list):
        print(f"{label}: [{status}] list len={len(payload)}")
    elif isinstance(payload, dict):
        keys = list(payload.keys())
        print(f"{label}: [{status}] keys={keys}")
    else:
        print(f"{label}: [{status}] {payload}")


_, h = call("GET", "/api/health"); show("health", 200, h)

s, d = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("光合"))
print("search 光合:", s, [n["title"] for n in d])

s, d = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("trans"))
print("search trans:", s, [n["title"] for n in d])

s, d = call("POST", "/api/knowledge", {"title": "测试词条", "domainId": "natural-science", "content": "临时测试"})
print("create:", s, d.get("id") if isinstance(d, dict) else d)

s, d = call("GET", "/api/queue")
print("queue before:", s, [(q["id"], q["kind"]) for q in d])

s, d = call("POST", "/api/queue/q-1/approve")
print("approve q-1:", s, (d.get("id"), d.get("title")) if isinstance(d, dict) else d)

s, d = call("GET", "/api/queue")
print("queue after:", s, [q["id"] for q in d])

# cleanup: delete the test node we created
s, d = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("测试词条"))
if d:
    nid = d[0]["id"]
    s, _ = call("DELETE", "/api/knowledge/" + nid)
    print("cleanup delete:", s, nid)
