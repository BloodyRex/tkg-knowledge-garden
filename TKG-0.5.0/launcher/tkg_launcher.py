"""TKG 万物知识图谱 —— Windows 桌面启动器（无第三方依赖）。

职责：
1. 选一个空闲端口，启动打包好的 FastAPI 后端（只绑 127.0.0.1）；
2. 轮询 `/readyz`，就绪后才打开界面（不靠固定 sleep）；
3. 用 Edge 的应用窗口模式打开界面（系统自带，无需 Electron）；
4. 退出时只杀自己启动的那个后端进程。

用户数据固定在 %LOCALAPPDATA%\\KnowledgeGarden，安装目录只放程序文件。
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

APP_NAME = "TKG"
APP_TITLE = "TKG 万物知识图谱"
APP_VERSION = "1.0.0"

IS_FROZEN = bool(getattr(sys, "frozen", False))
APP_DIR = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parents[1]
BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR))

USER_ROOT = Path(os.getenv("TKG_USER_DIR") or (Path(os.getenv("LOCALAPPDATA", Path.home())) / "KnowledgeGarden"))
DATA_DIR = USER_ROOT / "data"
LOG_DIR = USER_ROOT / "logs"
CONFIG_DIR = USER_ROOT / "config"
BROWSER_PROFILE = USER_ROOT / "browser"
STATE_FILE = USER_ROOT / "runtime.json"

STARTUP_TIMEOUT_S = 90
SERVER_POLL_S = 0.35

# Python 的 urllib 只认小写 no_proxy，而 Windows 上常见的是大写 NO_PROXY。
# 系统代理（如 Clash）开着时，连本机后端也会被塞进代理 → 超时。
# 因此访问 127.0.0.1 一律显式禁用代理。
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _get_local(url: str, timeout: float = 2.0) -> bytes:
    with _LOCAL_OPENER.open(url, timeout=timeout) as r:
        return r.read()


# ---------------------------------------------------------------- 基础设施
def _server_command(port: int) -> tuple[list[str], str]:
    """打包后跑 TKGServer.exe；源码模式下退回 venv 里的 run_server.py。"""
    exe = APP_DIR / "server" / "TKGServer.exe"
    if exe.is_file():
        return [str(exe), "--host", "127.0.0.1", "--port", str(port)], str(exe.parent)
    backend = APP_DIR / "backend"
    venv_python = backend / ".venv" / "Scripts" / "python.exe"
    if not venv_python.is_file():
        venv_python = Path(sys.executable)
    return [str(venv_python), str(backend / "run_server.py"), "--host", "127.0.0.1", "--port", str(port)], str(backend)


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def ensure_user_data() -> bool:
    """建目录 + 首次启动时灌入内置知识库。返回是否发生了初始化。"""
    first_run = not (DATA_DIR / "knowledge" / "nodes").is_dir() or not any((DATA_DIR / "knowledge" / "nodes").glob("*.md"))
    for d in (DATA_DIR, LOG_DIR, CONFIG_DIR, USER_ROOT / "backups"):
        d.mkdir(parents=True, exist_ok=True)
    if not first_run:
        return False

    seed = None
    for cand in (BUNDLE_DIR / "seed", APP_DIR / "seed", APP_DIR / "data"):
        if (cand / "knowledge" / "nodes").is_dir():
            seed = cand
            break
    if seed is None:
        return True

    dest_nodes = DATA_DIR / "knowledge" / "nodes"
    dest_nodes.mkdir(parents=True, exist_ok=True)
    for src in (seed / "knowledge" / "nodes").glob("*.md"):
        shutil.copy2(src, dest_nodes / src.name)
    for name in ("domains.json", "queue.json"):
        src = seed / name
        if src.is_file() and not (DATA_DIR / name).exists():
            shutil.copy2(src, DATA_DIR / name)
    return True


def wait_ready(port: int, proc: subprocess.Popen) -> tuple[bool, str]:
    """轮询 /readyz，同时盯着子进程是否已经死了。"""
    url = f"http://127.0.0.1:{port}/readyz"
    deadline = time.time() + STARTUP_TIMEOUT_S
    while time.time() < deadline:
        if proc.poll() is not None:
            return False, f"后端进程已退出（退出码 {proc.returncode}）"
        try:
            if json.loads(_get_local(url, 2).decode("utf-8") or "{}"):
                return True, ""
        except (urllib.error.URLError, OSError, ValueError):
            pass
        time.sleep(SERVER_POLL_S)
    return False, f"后端在 {STARTUP_TIMEOUT_S} 秒内没有就绪"


def log_tail(lines: int = 18) -> str:
    path = LOG_DIR / "tkg-server.log"
    if not path.is_file():
        return "（没有日志文件）"
    try:
        text = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(text[-lines:])
    except OSError as e:
        return f"（日志读取失败：{e}）"


def find_edge() -> Path | None:
    candidates = [
        Path(os.getenv("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(os.getenv("ProgramFiles", r"C:\Program Files")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
        Path(os.getenv("LOCALAPPDATA", "")) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
    ]
    for c in candidates:
        if c.is_file():
            return c
    return None


def open_ui(url: str) -> subprocess.Popen | None:
    """优先用 Edge 的应用窗口（看起来像桌面应用）；没有 Edge 就退回默认浏览器。"""
    edge = find_edge()
    BROWSER_PROFILE.mkdir(parents=True, exist_ok=True)
    if edge:
        try:
            return subprocess.Popen(
                [
                    str(edge),
                    f"--app={url}",
                    f"--user-data-dir={BROWSER_PROFILE}",
                    "--window-size=1440,940",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-features=Translate",
                ],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError:
            pass
    import webbrowser

    webbrowser.open(url)
    return None


def save_state(port: int, pid: int) -> None:
    try:
        STATE_FILE.write_text(
            json.dumps({"port": port, "pid": pid, "version": APP_VERSION, "startedAt": time.strftime("%Y-%m-%dT%H:%M:%S")}, ensure_ascii=False),
            encoding="utf-8",
        )
    except OSError:
        pass


def clear_state() -> None:
    try:
        STATE_FILE.unlink(missing_ok=True)
    except OSError:
        pass


def running_instance() -> int | None:
    """已有实例在跑就返回它的端口，避免重复启动两个后端。"""
    if not STATE_FILE.is_file():
        return None
    try:
        info = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        port = int(info["port"])
        json.loads(_get_local(f"http://127.0.0.1:{port}/readyz", 1.5).decode("utf-8"))
        return port
    except (OSError, ValueError, KeyError, urllib.error.URLError):
        pass
    return None



def _selftest(cmd: list[str], workdir: str, env: dict, port: int, creationflags: int) -> int:
    """TKG_SELFTEST=1：只验证「起服务 → 就绪 → 首页可访问 → 干净退出」，不弹界面。

    打包成窗口程序后没有 stdout，所以结果同时写 logs/selftest.txt 便于验收。
    """
    lines: list[str] = []

    def out(msg: str) -> None:
        print(msg)
        lines.append(msg)

    out(f"[selftest] data dir: {DATA_DIR}")
    out(f"[selftest] cmd: {' '.join(cmd)}")
    console_log = open(LOG_DIR / "server-console.log", "ab", buffering=0)
    proc = subprocess.Popen(
        cmd, env=env, creationflags=creationflags, cwd=workdir,
        stdin=subprocess.DEVNULL, stdout=console_log, stderr=subprocess.STDOUT,
    )
    ok, reason = wait_ready(port, proc)
    out(f"[selftest] ready={ok} {reason}")
    if not ok:
        _terminate(proc)
        out(log_tail(12))
        return 1
    try:
        body = _get_local(f"http://127.0.0.1:{port}/", 5).decode("utf-8", "replace")
        out(f"[selftest] index 200 html={body.lstrip().lower().startswith('<!doctype')}")
        out(f"[selftest] health 200 {_get_local(f'http://127.0.0.1:{port}/api/health', 5).decode()}")
        out(f"[selftest] readyz {_get_local(f'http://127.0.0.1:{port}/readyz', 5).decode()}")
    finally:
        _terminate(proc)
    out(f"[selftest] server alive after terminate: {proc.poll() is None}")
    try:
        (LOG_DIR / "selftest.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        pass
    return 0 if proc.poll() is not None else 1

# ---------------------------------------------------------------- 主流程
def main() -> int:
    existing = running_instance()
    if existing:
        open_ui(f"http://127.0.0.1:{existing}/")
        return 0

    if ensure_user_data():
        pass  # 首次启动：已把内置知识库复制到用户目录

    port = pick_free_port()
    env = os.environ.copy()
    env.update(
        {
            "KG_DATA_DIR": str(DATA_DIR),
            "KG_LOG_FILE": str(LOG_DIR / "tkg-server.log"),
            "KG_PRODUCTION": "1",
            "KG_HOST": "127.0.0.1",
            "KG_PORT": str(port),
            "PYTHONUTF8": "1",
        }
    )

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    cmd, workdir = _server_command(port)
    # 子进程的 stdout/stderr 一律写文件：windowed 程序没有有效控制台句柄，
    # 继承父进程管道时可能卡在启动阶段；同时也能留下早期崩溃的线索。
    console_log = open(LOG_DIR / "server-console.log", "ab", buffering=0)
    if os.getenv("TKG_SELFTEST") == "1":
        return _selftest(cmd, workdir, env, port, creationflags)
    try:
        proc = subprocess.Popen(
            cmd,
            env=env,
            creationflags=creationflags,
            cwd=workdir,
            stdin=subprocess.DEVNULL,
            stdout=console_log,
            stderr=subprocess.STDOUT,
        )
    except OSError as e:
        _fatal(f"无法启动后端进程：{e}")
        return 1

    save_state(port, os.getpid())
    ok, reason = wait_ready(port, proc)
    if not ok:
        _terminate(proc)
        clear_state()
        _fatal(f"启动失败：{reason}\n\n最近日志：\n{log_tail()}")
        return 1

    ui = open_ui(f"http://127.0.0.1:{port}/")
    try:
        if ui is not None:
            ui.wait()  # 用户关掉应用窗口
        else:
            _wait_until_closed(f"http://127.0.0.1:{port}/")
    except KeyboardInterrupt:
        pass
    finally:
        _terminate(proc)
        clear_state()
    return 0


def _terminate(proc: subprocess.Popen, timeout: float = 6.0) -> None:
    """只结束本进程启动的后端：先温和终止，超时再强杀。"""
    if proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=timeout)
    except (subprocess.TimeoutExpired, OSError):
        try:
            proc.kill()
            proc.wait(timeout=3)
        except (subprocess.TimeoutExpired, OSError):
            pass


def _wait_until_closed(url: str) -> None:
    """没有 Edge 时的兜底：弹一个小窗口，关掉即退出。"""
    import tkinter as tk
    from tkinter import messagebox

    messagebox.showinfo(APP_TITLE, f"TKG 已在浏览器中打开：\n{url}\n\n点确定后关闭服务。")
    root = tk.Tk()
    root.title(APP_TITLE)
    root.geometry("360x120")
    tk.Label(root, text="TKG 正在运行\n关闭此窗口即退出", justify="center").pack(expand=True)
    root.protocol("WM_DELETE_WINDOW", root.destroy)
    root.mainloop()


def _fatal(message: str) -> None:
    try:
        import tkinter as tk
        from tkinter import messagebox

        root = tk.Tk()
        root.withdraw()
        messagebox.showerror(f"{APP_TITLE} 启动失败", message)
        root.destroy()
    except Exception:  # 没有 tkinter 就写日志 + 控制台
        try:
            (LOG_DIR / "launcher-error.log").write_text(message, encoding="utf-8")
        except OSError:
            pass
        print(message, file=sys.stderr)


if __name__ == "__main__":
    sys.exit(main())
