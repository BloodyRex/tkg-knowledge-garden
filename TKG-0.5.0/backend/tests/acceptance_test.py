# -*- coding: utf-8 -*-
"""TKG-0.3 验收测试（非重启部分）：CRUD + 导出导入 + 搜索 + 非法导入安全。"""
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
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read().decode("utf-8")
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


ok = fail = 0


def check(name, cond, extra=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


# 1. 新建词条
s, node = call("POST", "/api/knowledge", {
    "title": "持久化测试词条",
    "englishName": "Persistence Test Entry",
    "domainId": "natural-science",
    "tags": ["测试", "持久化"],
    "relations": ["n-trans-fat"],
    "content": "初始内容",
})
check("新建词条", s == 201 and node.get("id"), f"id={node.get('id') if isinstance(node, dict) else node}")
nid = node["id"]

# 2. 编辑词条
s, node2 = call("PUT", f"/api/knowledge/{nid}", {"content": "修改后的内容", "englishName": "Persistence Test Edited"})
check("编辑词条", s == 200 and node2.get("content") == "修改后的内容")

# 3. 搜索（中文 + 英文）
s, r = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("持久化测试"))
check("中文搜索", s == 200 and any(n["id"] == nid for n in r))
s, r = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("Persistence Test"))
check("英文搜索", s == 200 and any(n["id"] == nid for n in r))

# 4. 导出
s, export = call("GET", "/api/export")
_extra = f"status={s} type={type(export).__name__}" + (f" keys={list(export.keys())}" if isinstance(export, dict) else "")
check("导出", s == 200 and "nodes" in export and export.get("version") == 1, _extra)
check("导出含新词条", any(n["id"] == nid for n in export["nodes"]))

# 5. 导出→导入（round-trip）
s, imp = call("POST", "/api/import", export)
check("导入 round-trip", s == 200 and imp.get("imported") == len(export["nodes"]), f"imported={imp.get('imported') if isinstance(imp, dict) else imp}")
s, r = call("GET", f"/api/knowledge/{nid}")
check("导入后新词条仍在", s == 200 and r.get("content") == "修改后的内容")

# 6. 非法导入安全（数据不受影响）
before = call("GET", "/api/health")[1]["nodes"]
s, _ = call("POST", "/api/import", {"foo": "bar"})
check("非法导入(缺nodes)返回400", s == 400)
s, _ = call("POST", "/api/import", {"nodes": [{"id": "x"}]})  # 缺 title
check("非法导入(缺title)返回400", s == 400)
after = call("GET", "/api/health")[1]["nodes"]
check("非法导入后数据不变", before == after, f"({before}=={after})")

print(f"\n结果: {ok} 通过 / {fail} 失败")
print(f"创建的测试词条 id={nid}（用于重启持久化验证）")
