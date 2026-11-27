# -*- coding: utf-8 -*-
"""TKG-0.4 Phase 2A 测试：CRUD(落盘为Markdown) + 父级环校验 + 备份恢复 + 搜索/导入导出。

在真实后端运行。验证 Markdown 是权威源（CRUD 后 .md 文件真实变化）。
"""
import json
import os
import urllib.request
import urllib.error
import urllib.parse
from pathlib import Path

BASE = os.environ.get("KG_TEST_BASE", "http://127.0.0.1:8000")
PROJECT_ROOT = Path(__file__).resolve().parents[2]
# 与后端保持一致：优先用 KG_TEST_DATA（隔离目录），未设置则用仓库内 data/
DATA_ROOT = Path(os.environ.get("KG_TEST_DATA", str(PROJECT_ROOT / "data")))
KNOWLEDGE_NODES = DATA_ROOT / "knowledge" / "nodes"

ok = fail = 0


def call(method, path, body=None):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode("utf-8")
            return r.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


def check(name, cond, extra=""):
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def md_exists(nid):
    return (KNOWLEDGE_NODES / f"{nid}.md").exists()


def md_content(nid):
    p = KNOWLEDGE_NODES / f"{nid}.md"
    return p.read_text(encoding="utf-8") if p.exists() else None


# 1. 新建词条 → 生成 .md 文件
s, node = call("POST", "/api/knowledge", {
    "title": "Markdown测试词条", "englishName": "Markdown Test Entry",
    "domainId": "natural-science", "tags": ["测试"], "content": "初始正文",
})
check("新建词条", s == 201 and node.get("id"), f"id={node.get('id') if isinstance(node, dict) else node}")
nid = node["id"]
check("新建后生成 .md 文件", md_exists(nid))

# 2. 编辑词条 → .md 文件同步更新
s, _ = call("PUT", f"/api/knowledge/{nid}", {"content": "修改后的正文", "englishName": "Markdown Test Edited"})
check("编辑词条", s == 200)
check("编辑后 .md 文件包含新正文", md_content(nid) is not None and "修改后的正文" in md_content(nid))

# 3. 搜索（中文 + 英文）
s, r = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("Markdown测试"))
check("中文搜索", s == 200 and any(n["id"] == nid for n in r))
s, r = call("GET", "/api/knowledge/search?q=" + urllib.parse.quote("Markdown Test Edited"))
check("英文搜索", s == 200 and any(n["id"] == nid for n in r))

# 4. 父级环校验
s, e = call("PUT", f"/api/knowledge/n-llm", {"parentId": "n-llm"})
check("自身为父级 → 400", s == 400, f"(status={s})")
s, e = call("PUT", f"/api/knowledge/n-llm", {"parentId": "n-lora"})
check("后代为父级 → 400", s == 400, f"(status={s})")

# 5. 导出 → 导入 round-trip
s, export = call("GET", "/api/export")
check("导出", s == 200 and "nodes" in export)
s, imp = call("POST", "/api/import", export)
check("导入 round-trip", s == 200 and imp.get("imported") == len(export["nodes"]))

# 6. 非法导入安全
before = call("GET", "/api/health")[1]["nodes"]
s, _ = call("POST", "/api/import", {"foo": "bar"})
check("非法导入返回400", s == 400)
s, _ = call("POST", "/api/import", {"nodes": []})
check("空nodes导入返回400", s == 400)
after = call("GET", "/api/health")[1]["nodes"]
check("非法导入后数据不变", before == after, f"({before}=={after})")

# 7. 备份 + 恢复（恢复前自动备份）
s, bak = call("POST", "/api/backup")
check("创建备份", s == 200 and bak.get("name"))
name = bak["name"]
s, backups = call("GET", "/api/backups")
check("备份列表含新备份", s == 200 and name in backups["backups"])
s, _ = call("POST", "/api/knowledge", {"title": "恢复前临时词条", "domainId": "natural-science", "content": "x"})
s, r = call("POST", f"/api/backups/{name}/restore")
check("恢复", s == 200 and r.get("restored"))
s, backups_after = call("GET", "/api/backups")
check("恢复前自动备份已创建", len(backups_after["backups"]) >= len(backups["backups"]) + 1)

# 8. 删除词条 → .md 文件删除
s, _ = call("DELETE", f"/api/knowledge/{nid}")
check("删除词条", s == 204)
check("删除后 .md 文件已移除", not md_exists(nid))

print(f"\n结果: {ok} 通过 / {fail} 失败")
