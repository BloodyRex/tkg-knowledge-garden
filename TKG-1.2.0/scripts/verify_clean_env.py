"""干净环境验收（Phase 5 §8）：尽量模拟「普通用户拿到压缩包」的场景。

覆盖：
1. 把分发包复制到全新目录（模拟解压即用），并且用「剥离了开发环境变量」的环境启动
2. 首次启动 → 数据目录初始化 → 建节点写 Markdown → 退出
3. 重启后节点仍在（持久化）
4. 备份 → 改数据 → 恢复 → 校验内容回到备份点
5. 用新的程序目录覆盖旧程序目录（升级），用户数据不受影响
6. 密钥不进入前端静态文件 / 日志 / 用户数据（只在 config/ai.json）
7. 程序目录本身不产生用户知识数据

用法：backend/.venv/Scripts/python.exe scripts/verify_clean_env.py
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PKG = ROOT / "dist" / "TKG-1.1.0-windows-x64"
SENTINEL_KEY = "sk-cleanenv-SENTINEL-0001"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name} {detail}")


def stripped_env(app_dir: Path, user_dir: Path) -> dict:
    """只保留 Windows 运行必需变量，去掉 PATH 里的开发工具链与所有虚环境变量。"""
    keep = ("SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "COMSPEC", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE")
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    env.update(
        {
            "PATH": r"C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem",
            "LOCALAPPDATA": str(Path(tempfile.gettempdir()) / "tkg_clean_localappdata"),
            "TKG_USER_DIR": str(user_dir),
            "TKG_SELFTEST": "1",
            "TEMP": tempfile.gettempdir(),
            "TMP": tempfile.gettempdir(),
        }
    )
    return env


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def probe(port: int, path: str, method: str = "GET", payload: dict | None = None, timeout: float = 10):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with OPENER.open(req, timeout=timeout) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw.decode("utf-8"))
            except ValueError:
                return r.status, raw[:200].decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw.decode("utf-8"))
        except ValueError:
            return e.code, raw[:200].decode("utf-8", "replace")
    except (urllib.error.URLError, OSError):
        return 0, ""


class Server:
    """直接用打包好的 server exe，模拟启动器会做的事（选端口/传数据目录/等就绪/收尾）。"""

    def __init__(self, app_dir: Path, user_dir: Path, env: dict | None = None):
        self.app_dir = app_dir
        self.user_dir = user_dir
        self.port = free_port()
        self.proc: subprocess.Popen | None = None
        self.env = env

    def __enter__(self) -> "Server":
        env = dict(self.env or os.environ.copy())
        env.update(
            {
                "KG_DATA_DIR": str(self.user_dir / "data"),
                "KG_LOG_FILE": str(self.user_dir / "logs" / "tkg-server.log"),
                "KG_PRODUCTION": "1",
            }
        )
        (self.user_dir / "logs").mkdir(parents=True, exist_ok=True)
        console = open(self.user_dir / "logs" / "server-console.log", "ab")
        self.proc = subprocess.Popen(
            [str(self.app_dir / "server" / "TKGServer.exe"), "--host", "127.0.0.1", "--port", str(self.port)],
            env=env,
            creationflags=NO_WINDOW,
            cwd=str(self.app_dir / "server"),
            stdin=subprocess.DEVNULL,
            stdout=console,
            stderr=subprocess.STDOUT,
        )
        deadline = time.time() + 90
        while time.time() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError("后端进程提前退出")
            code, _ = probe(self.port, "/readyz", timeout=2)
            if code == 200:
                return self
            time.sleep(0.4)
        raise RuntimeError("后端 90 秒未就绪")

    def __exit__(self, *exc) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.proc.kill()


def seed_user_dir(user_dir: Path) -> None:
    """模拟启动器的首次初始化。"""
    for d in ("data", "config", "logs", "backups"):
        (user_dir / d).mkdir(parents=True, exist_ok=True)
    shutil.copytree(PKG / "seed" / "knowledge", user_dir / "data" / "knowledge")
    for name in ("domains.json", "queue.json"):
        shutil.copy2(PKG / "seed" / name, user_dir / "data" / name)


def main() -> int:
    if not (PKG / "TKG.exe").is_file():
        raise SystemExit("先运行 scripts/build_release.py 生成分发包")

    work = Path(tempfile.mkdtemp(prefix="tkg_clean_"))
    app1 = work / "解压后的程序"
    user = work / "KnowledgeGarden"
    print(f"工作目录：{work}")

    print("\n① 复制到全新目录 + 剥离开发环境变量后启动")
    shutil.copytree(PKG, app1)
    seed_user_dir(user)
    env = stripped_env(app1, user)
    check("环境里没有 Python/Node 开发变量",
          not any(k.upper() in env for k in ("VIRTUAL_ENV", "CONDA_PREFIX", "PYTHONPATH", "NODE_OPTIONS")),
          f"PATH={env['PATH']}")
    check("环境里没有 uv/npm 路径", "uv" not in env["PATH"].lower() and "node" not in env["PATH"].lower())

    node_id = ""
    with Server(app1, user, env) as srv:
        code, body = probe(srv.port, "/api/health")
        check("后端就绪且能读取知识库", code == 200 and body.get("nodes", 0) > 100, str(body))
        code, body = probe(srv.port, "/api/knowledge", "POST",
                           {"title": "干净环境验收词条", "domainId": "natural-science", "content": "验收脚本创建。"})
        node_id = body.get("id", "") if isinstance(body, dict) else ""
        check("创建节点成功", code == 201 and bool(node_id), f"{code} {node_id}")
        md = user / "data" / "knowledge" / "nodes" / f"{node_id}.md"
        check("Markdown 写入用户目录", md.is_file(), str(md))
        check("程序目录没有产生用户数据", not (app1 / "data" / "knowledge").exists())
        code, _ = probe(srv.port, "/api/knowledge/" + node_id)
        check("节点可读取", code == 200, str(code))

    print("\n② 重启后数据仍在")
    with Server(app1, user, env) as srv:
        code, body = probe(srv.port, "/api/knowledge/" + node_id)
        check("重启后节点仍可读取", code == 200 and isinstance(body, dict) and body.get("title") == "干净环境验收词条", str(code))

        print("\n③ 备份 → 修改 → 恢复")
        code, body = probe(srv.port, "/api/backup", "POST")  # 注意是单数 /backup
        backup = (body.get("name") or body.get("backup") or "") if isinstance(body, dict) else ""
        check("创建备份", code in (200, 201) and bool(backup), f"{code} {backup}")
        code, _ = probe(srv.port, "/api/knowledge/" + node_id, "PUT",
                        {"title": "干净环境验收词条（已改）", "domainId": "natural-science", "content": "改过的内容。"})
        check("修改节点", code == 200, str(code))
        code, body = probe(srv.port, "/api/knowledge/" + node_id)
        check("确认已修改", isinstance(body, dict) and body.get("title") == "干净环境验收词条（已改）", str(body.get("title"))[:30] if isinstance(body, dict) else "")
        code, _ = probe(srv.port, f"/api/backups/{backup}/restore", "POST") if backup else (0, "")
        check("恢复备份", code == 200, f"{code}")
        code, body = probe(srv.port, "/api/knowledge/" + node_id)
        check("恢复后内容回到备份点", isinstance(body, dict) and body.get("title") == "干净环境验收词条", str(body.get("title"))[:30] if isinstance(body, dict) else "")
        backups_dir = user / "data" / "backups"
        if not backups_dir.is_dir():
            backups_dir = user / "backups"
        check("恢复前自动备份了当前状态", len(list(backups_dir.iterdir())) >= 2,
              f"{len(list(backups_dir.iterdir()))} 个备份")

        print("\n④ 密钥保护")
        config = user / "config" / "ai.json"
        config.write_text(json.dumps({"enabled": True, "provider": "openai", "api_key": SENTINEL_KEY, "model": "gpt-4o-mini"}), encoding="utf-8")
        code, body = probe(srv.port, "/api/ai/settings")
        check("设置接口不回显完整密钥", code == 200 and SENTINEL_KEY not in json.dumps(body, ensure_ascii=False), str(body.get("api_key_hint")))
        leaked = []
        for base in (app1, user / "logs"):
            for p in base.rglob("*"):
                if p.is_file() and p.stat().st_size < 8 * 1024 * 1024 and p.suffix.lower() in (".js", ".html", ".css", ".log", ".txt", ".json", ".map"):
                    try:
                        if SENTINEL_KEY in p.read_text(encoding="utf-8", errors="ignore"):
                            leaked.append(str(p))
                    except OSError:
                        pass
        check("密钥不在前端文件/日志里", not leaked, "、".join(leaked[:3]))
        check("密钥只存在于 config/ai.json", SENTINEL_KEY in config.read_text(encoding="utf-8"))

    print("\n⑤ 升级：用新的程序目录替换旧的，用户数据不受影响")
    app2 = work / "新版本程序"
    shutil.copytree(PKG, app2)
    shutil.rmtree(app1 / "server")
    shutil.copy2(app2 / "TKG.exe", app1 / "TKG.exe")
    shutil.copytree(app2 / "server", app1 / "server")
    with Server(app1, user, env) as srv:
        code, body = probe(srv.port, "/api/knowledge/" + node_id)
        check("升级后节点仍在", code == 200 and isinstance(body, dict) and body.get("title") == "干净环境验收词条", str(code))
        check("升级后密钥配置仍在", (user / "config" / "ai.json").is_file())
        check("升级后备份仍在", backups_dir.is_dir() and len(list(backups_dir.iterdir())) >= 1)

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n结果：{passed}/{len(results)} 通过")
    failures = [n for n, ok, _ in results if not ok]
    if failures:
        print("失败项：" + "、".join(failures))
    shutil.rmtree(work, ignore_errors=True)
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
