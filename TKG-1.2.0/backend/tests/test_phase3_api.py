"""Phase 3 API 层测试（对真实运行的后端，使用隔离临时数据目录）。

需要先启动一个用临时 KG_DATA_DIR 的后端，并把路径通过环境变量传进来：

    KG_DATA_DIR=<tmp>/data .venv/Scripts/python.exe -m uvicorn app.main:app --port 8011
    KG_TEST_BASE=http://127.0.0.1:8011 KG_TEST_DATA=<tmp>/data python tests/test_phase3_api.py

覆盖：/readyz、父级校验 400、关联校验 400、显式清空 parentId（API + Markdown 落盘）、
跨领域改归属被拒、删除、备份包含 Markdown。
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE = os.environ.get("KG_TEST_BASE", "http://127.0.0.1:8011")
DATA_DIR = Path(os.environ.get("KG_TEST_DATA", "")) if os.environ.get("KG_TEST_DATA") else None

ok = 0
fail = 0


def check(name: str, cond: bool, extra: str = "") -> None:
    global ok, fail
    if cond:
        ok += 1
        print(f"  [PASS] {name} {extra}")
    else:
        fail += 1
        print(f"  [FAIL] {name} {extra}")


def call(method: str, path: str, body=None):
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


def main() -> int:
    print("\n① 就绪探针与健康检查")
    status, body = call("GET", "/readyz")
    check("/readyz 返回 200", status == 200, str(body))
    status, health = call("GET", "/api/health")
    check("/api/health 仍可用", status == 200 and health.get("status") == "ok", str(health))
    nodes_before = health.get("nodes", 0)

    print("\n② 写入校验（后端强校验）")
    status, body = call("POST", "/api/knowledge", {
        "title": "跨领域父级", "domainId": "natural-science", "parentId": "n-microeconomics", "content": "c"})
    check("跨领域父级 → 400", status == 400 and "同一领域" in str(body), f"{status} {body}")

    status, body = call("POST", "/api/knowledge", {
        "title": "悬空父级", "domainId": "natural-science", "parentId": "n-ghost", "content": "c"})
    check("父级不存在 → 400", status == 400 and "父级节点不存在" in str(body), f"{status}")

    status, body = call("POST", "/api/knowledge", {
        "title": "悬空关联", "domainId": "natural-science", "relations": ["n-ghost"], "content": "c"})
    check("关联引用不存在 → 400", status == 400 and "关联节点不存在" in str(body), f"{status}")

    status, body = call("POST", "/api/knowledge", {
        "title": "非法领域", "domainId": "no-such", "content": "c"})
    check("领域不存在 → 400", status == 400 and "领域不存在" in str(body), f"{status}")

    status, after = call("GET", "/api/health")
    check("校验失败没有写入任何节点", after.get("nodes") == nodes_before, f"{nodes_before} -> {after.get('nodes')}")

    print("\n③ 显式清空 parentId（API → Markdown）")
    status, created = call("POST", "/api/knowledge", {
        "title": "临时子节点", "domainId": "natural-science", "parentId": "n-physics", "content": "临时内容。"})
    check("创建带父级的节点 → 201", status == 201 and created.get("parentId") == "n-physics", f"{status}")
    nid = created.get("id") if isinstance(created, dict) else None

    status, updated = call("PUT", f"/api/knowledge/{nid}", {"parentId": None})
    check("PUT parentId:null → 200", status == 200, str(status))
    check("响应里 parentId 为 null", isinstance(updated, dict) and updated.get("parentId") is None, str(updated))

    status, fetched = call("GET", f"/api/knowledge/{nid}")
    check("再次读取仍为 null", status == 200 and fetched.get("parentId") is None)

    if DATA_DIR:
        md = DATA_DIR / "knowledge" / "nodes" / f"{nid}.md"
        text = md.read_text(encoding="utf-8") if md.exists() else ""
        check("Markdown 已落盘为 parent_id: null", "parent_id: null" in text)

    print("\n④ 改归属导致跨领域被拒")
    status, child2 = call("POST", "/api/knowledge", {
        "title": "带父级的节点", "domainId": "natural-science", "parentId": "n-physics", "content": "内容。"})
    nid2 = child2.get("id") if isinstance(child2, dict) else None
    status, body = call("PUT", f"/api/knowledge/{nid2}", {"domainId": "life-practice"})
    check("改领域但父级跨域 → 400", status == 400, f"{status} {body}")
    status, still = call("GET", f"/api/knowledge/{nid2}")
    check("被拒后节点领域未变", still.get("domainId") == "natural-science")
    status, _ = call("DELETE", f"/api/knowledge/{nid2}")

    print("\n⑤ 备份包含 Markdown")
    status, backup = call("POST", "/api/backup")
    name = backup.get("name") if isinstance(backup, dict) else None
    check("创建备份 → 200", status == 200 and bool(name), str(backup))
    if DATA_DIR and name:
        bdir = DATA_DIR / "backups" / name
        md_files = list((bdir / "knowledge" / "nodes").glob("*.md")) if (bdir / "knowledge").exists() else []
        check("备份目录含 Markdown 文件", len(md_files) >= 3, f"{len(md_files)} 个")
        check("备份含 manifest", (bdir / "manifest.json").exists())

    print("\n⑥ 删除")
    status, _ = call("DELETE", f"/api/knowledge/{nid}")
    check("删除 → 204", status == 204, str(status))
    status, _ = call("GET", f"/api/knowledge/{nid}")
    check("删除后 404", status == 404, str(status))

    print(f"\n结果: {ok} 通过 / {fail} 失败")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
