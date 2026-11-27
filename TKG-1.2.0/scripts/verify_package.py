"""打包产物验收：只用 dist 里的 exe，不碰开发环境的 python。

检查项：
1. TKGServer.exe 能启动并绑定指定端口（窗口程序，靠 KG_LOG_FILE 与 HTTP 探针判断）
2. /readyz 就绪、/ 返回 HTML（静态资源来自 _internal/web）
3. /api/health 正常、生产模式下 /docs 关闭
4. 结束进程后端口释放、无残留
5. TKG.exe 首次启动会把种子知识库复制到用户目录，且能正常退出（含子进程回收）
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PKG = ROOT / "dist" / "TKG-1.2.0-windows-x64"
SERVER_EXE = PKG / "server" / "TKGServer.exe"
LAUNCHER_EXE = PKG / "TKG.exe"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name} {detail}")


_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 本机探测不走系统代理


def probe(port: int, path: str, timeout: float = 5) -> tuple[int, str, str]:
    try:
        with _OPENER.open(f"http://127.0.0.1:{port}{path}", timeout=timeout) as r:
            return r.status, r.headers.get("content-type", ""), r.read(300).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("content-type", ""), e.read(300).decode("utf-8", "replace")
    except (urllib.error.URLError, OSError):
        return 0, "", ""


def wait_ready(port: int, proc: subprocess.Popen, timeout: float = 90) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            return False
        code, _, body = probe(port, "/readyz", 2)
        if code == 200 and "ready" in body:
            return True
        time.sleep(0.4)
    return False


def port_free(port: int) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def part_server() -> None:
    print("\n① 打包后的后端 exe")
    check("TKGServer.exe 存在", SERVER_EXE.is_file(), str(SERVER_EXE))
    if not SERVER_EXE.is_file():
        return
    tmp = Path(tempfile.mkdtemp(prefix="tkg_pkg_"))
    data = tmp / "data"
    shutil.copytree(PKG / "seed", data / "seed_tmp")
    for item in (data / "seed_tmp").iterdir():
        shutil.move(str(item), str(data / item.name))
    shutil.rmtree(data / "seed_tmp")

    env = os.environ.copy()
    env.update(
        {
            "KG_DATA_DIR": str(data),
            "KG_LOG_FILE": str(tmp / "server.log"),
            "KG_PRODUCTION": "1",
            "PYTHONUTF8": "1",
        }
    )
    port = 8321
    console = open(tmp / "server-console.log", "wb")
    proc = subprocess.Popen(
        [str(SERVER_EXE), "--host", "127.0.0.1", "--port", str(port)],
        env=env,
        creationflags=NO_WINDOW,
        cwd=str(SERVER_EXE.parent),
        stdin=subprocess.DEVNULL,
        stdout=console,
        stderr=subprocess.STDOUT,
    )
    try:
        ok = wait_ready(port, proc)
        check("打包后端就绪 (/readyz)", ok)
        if ok:
            code, ctype, body = probe(port, "/")
            check("首页返回 HTML", code == 200 and "text/html" in ctype and "<!doctype" in body.lower(), f"{code} {ctype}")
            code, _, body = probe(port, "/api/health")
            check("/api/health 正常", code == 200 and '"status":"ok"' in body.replace(" ", ""), body[:60])
            code, _, _ = probe(port, "/docs")
            check("生产模式 /docs 已关闭", code == 404, str(code))
            code, ctype, _ = probe(port, "/deep/route")
            check("SPA 深链接回落 index", code == 200 and "text/html" in ctype, f"{code}")
            # 写入一条数据，确认落到临时用户目录
            payload = json.dumps({"title": "打包验收词条", "domainId": "natural-science", "content": "由验收脚本创建。"}).encode()
            req = urllib.request.Request(f"http://127.0.0.1:{port}/api/knowledge", data=payload, method="POST")
            req.add_header("Content-Type", "application/json")
            try:
                with _OPENER.open(req, timeout=10) as r:
                    body = json.loads(r.read().decode())
                created = body.get("id", "")
                md = list((data / "knowledge" / "nodes").glob("*.md"))
                check("新建节点写入 Markdown", r.status == 201 and any(created in p.name for p in md), f"{created}")
            except urllib.error.HTTPError as e:
                check("新建节点写入 Markdown", False, f"HTTP {e.code} {e.read(80)!r}")
        log = tmp / "server.log"
        check("日志文件已生成", log.is_file(), str(log) if log.is_file() else "缺失")
        if not log.is_file() and (tmp / "server-console.log").is_file():
            print("      控制台输出：", (tmp / "server-console.log").read_text(errors="replace")[-300:])
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
    time.sleep(1)
    check("退出后端口已释放", port_free(port))
    shutil.rmtree(tmp, ignore_errors=True)


def part_launcher() -> None:
    print("\n② 启动器 TKG.exe（自检模式，不弹界面）")
    check("TKG.exe 存在", LAUNCHER_EXE.is_file(), str(LAUNCHER_EXE))
    if not LAUNCHER_EXE.is_file():
        return
    user_dir = Path(tempfile.mkdtemp(prefix="tkg_user_")) / "KnowledgeGarden"
    env = os.environ.copy()
    # 隔离验收：强制用临时用户目录，避免安装配置指向项目里的 TKG-知识库而跳过「首次灌种子」
    env.update(
        {
            "TKG_USER_DIR": str(user_dir),
            "TKG_DATA_DIR": str(user_dir / "data"),
            "TKG_SELFTEST": "1",
        }
    )

    before = set(p.pid for p in _server_pids())
    proc = subprocess.Popen([str(LAUNCHER_EXE)], env=env, creationflags=NO_WINDOW, cwd=str(LAUNCHER_EXE.parent))
    selftest_file = user_dir / "logs" / "selftest.txt"
    ok = False
    for _ in range(150):
        if selftest_file.is_file():
            ok = True
            break
        if proc.poll() is not None and not selftest_file.is_file():
            break
        time.sleep(1)
    try:
        proc.wait(timeout=20)
    except subprocess.TimeoutExpired:
        proc.kill()

    check("启动器自检产出记录", ok, str(selftest_file) if ok else "未生成")
    if ok:
        text = selftest_file.read_text(encoding="utf-8", errors="replace")
        check("自检：后端就绪", "ready=True" in text)
        check("自检：首页可访问", "index 200 html=True" in text)
        check("自检：退出后子进程已清理", "server alive after terminate: False" in text)
    nodes = list((user_dir / "data" / "knowledge" / "nodes").glob("*.md")) if (user_dir / "data").is_dir() else []
    seed_count = len(list((PKG / "seed" / "knowledge" / "nodes").glob("*.md")))
    check("首次启动把种子知识库复制到用户目录", len(nodes) == seed_count, f"{len(nodes)}/{seed_count}")
    check("用户目录含 config/logs/backups", all((user_dir / d).is_dir() for d in ("config", "logs", "backups")),
          str([d for d in ("config", "logs", "backups") if not (user_dir / d).is_dir()]))

    time.sleep(1)
    after = set(p.pid for p in _server_pids())
    leaked = after - before
    check("没有残留 TKGServer 进程", not leaked, str(leaked) if leaked else "")
    shutil.rmtree(user_dir.parent, ignore_errors=True)


def _server_pids():
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "Get-Process TKGServer -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id"],
            capture_output=True,
            text=True,
            timeout=30,
        ).stdout
        return [type("P", (), {"pid": int(x)})() for x in out.split() if x.strip().isdigit()]
    except Exception:
        return []


def main() -> int:
    print("=== 打包产物验收（只用 dist 里的 exe）===")
    part_server()
    part_launcher()
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n结果：{passed}/{total} 通过")
    failures = [name for name, ok, _ in results if not ok]
    if failures:
        print("失败项：" + "、".join(failures))
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
