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
APP_VERSION = "1.2.0"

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


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def resolve_data_dir() -> tuple[Path, str]:
    """确定知识库位置。返回 (目录, 来源说明)。

    优先级：环境变量 > 用户配置（界面里改的）> 安装配置（随包附带）
            > 程序目录同级的「TKG-知识库」 > 用户目录默认 data。
    支持相对路径（相对配置文件所在目录），这样「程序目录 + 知识库目录」可以整体搬动。
    """
    env = os.getenv("TKG_DATA_DIR", "").strip()
    if env:
        return Path(env).expanduser(), "环境变量 TKG_DATA_DIR"

    for cfg, label in (
        (CONFIG_DIR / "paths.json", "用户配置"),
        (APP_DIR / "tkg.config.json", "安装配置"),
    ):
        raw = str(_read_json(cfg).get("dataDir", "")).strip()
        if raw:
            path = Path(raw).expanduser()
            if not path.is_absolute():
                path = (cfg.parent / path).resolve()
            return path, f"{label}（{cfg.name}）"

    # 向上最多 4 层找「TKG-知识库」：兼容「程序放在 dist/子目录里」的常见布局
    base = APP_DIR
    for _ in range(4):
        base = base.parent
        sibling = base / "TKG-知识库"
        if (sibling / "knowledge" / "nodes").is_dir():
            return sibling, f"自动找到的平行知识库（{sibling}）"

    return USER_ROOT / "data", "用户目录默认"


def ensure_data_dir(data_dir: Path) -> bool:
    """建目录；为空时灌入内置知识库。返回是否发生了初始化。"""
    nodes = data_dir / "knowledge" / "nodes"
    first_run = not nodes.is_dir() or not any(nodes.glob("*.md"))
    for d in (data_dir, LOG_DIR, CONFIG_DIR, USER_ROOT / "backups"):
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

    nodes.mkdir(parents=True, exist_ok=True)
    for src in (seed / "knowledge" / "nodes").glob("*.md"):
        shutil.copy2(src, nodes / src.name)
    for name in ("domains.json", "queue.json"):
        src = seed / name
        if src.is_file() and not (data_dir / name).exists():
            shutil.copy2(src, data_dir / name)
    return True


def ensure_user_data() -> bool:
    """兼容旧调用：初始化当前解析到的知识库目录。"""
    data_dir, _ = resolve_data_dir()
    return ensure_data_dir(data_dir)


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


def save_state(port: int, pid: int, data_dir: Path | None = None) -> None:
    try:
        STATE_FILE.write_text(
            json.dumps(
                {
                    "port": port,
                    "pid": pid,
                    "version": APP_VERSION,
                    "dataDir": str(data_dir) if data_dir else "",
                    "startedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
                },
                ensure_ascii=False,
            ),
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

    data_dir, source = resolve_data_dir()
    nodes = len(list((data_dir / "knowledge" / "nodes").glob("*.md")))
    out(f"[selftest] data dir: {data_dir} | 来源: {source} | 节点: {nodes}")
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


def _process_image(pid: int) -> str:
    """取进程可执行文件名，用来确认窗口确实属于浏览器。"""
    import ctypes

    try:
        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(0x1000, False, pid)
        if not h:
            return ""
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = ctypes.c_uint32(1024)
            if k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                return buf.value.rsplit("\\", 1)[-1].lower()
        finally:
            k32.CloseHandle(h)
    except OSError:
        pass
    return ""


def ui_window_alive() -> bool:
    """应用窗口是否还开着。

    Edge 会把 --app 窗口交给已在运行的浏览器进程，启动器拿到的子进程会立刻退出，
    所以界面寿命不能看子进程，要看「标题属于本应用的浏览器窗口」还在不在。
    """
    if os.name != "nt":
        return True
    import ctypes
    from ctypes import wintypes

    hits: list[str] = []
    try:
        user32 = ctypes.windll.user32
        CB = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def each(hwnd, _lparam):
            if user32.IsWindowVisible(hwnd):
                cls = ctypes.create_unicode_buffer(128)
                user32.GetClassNameW(hwnd, cls, 128)
                if cls.value == "Chrome_WidgetWin_1":
                    n = user32.GetWindowTextLengthW(hwnd)
                    buf = ctypes.create_unicode_buffer(n + 1)
                    user32.GetWindowTextW(hwnd, buf, n + 1)
                    title = buf.value
                    if title and ("TKG" in title or "知识图谱" in title):
                        pid = wintypes.DWORD()
                        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                        if _process_image(pid.value) in ("msedge.exe", "chrome.exe"):
                            hits.append(title)
            return True

        user32.EnumWindows(CB(each), 0)
    except OSError:
        return True
    return bool(hits)


def _wait_for_ui(ui: subprocess.Popen | None, grace: float = 90.0) -> None:
    """先等应用窗口出现，再等它被关掉。"""
    deadline = time.time() + grace
    seen = False
    while time.time() < deadline:
        if ui_window_alive():
            seen = True
            break
        time.sleep(1.0)
    if not seen:
        if LOG_DIR.is_dir():
            try:
                (LOG_DIR / "launcher.log").open("a", encoding="utf-8").write(
                    "[ui] 90 秒内没检测到应用窗口，改为等待浏览器进程退出" + chr(10)
                )
            except OSError:
                pass
        if ui is not None:
            try:
                ui.wait()
            except KeyboardInterrupt:
                raise
        return
    while ui_window_alive():
        time.sleep(1.5)


# ---------------------------------------------------------------- 主流程
def main() -> int:
    existing = running_instance()
    if existing:
        open_ui(f"http://127.0.0.1:{existing}/")
        return 0

    data_dir, source = resolve_data_dir()
    seeded = ensure_data_dir(data_dir)
    try:
        (LOG_DIR / "launcher.log").open("a", encoding="utf-8").write(
            f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] 知识库: {data_dir}（来源: {source}）"
            + (" [已灌入内置知识库]" if seeded else "")
            + chr(10)
)
    except OSError:
        pass

    port = pick_free_port()
    env = os.environ.copy()
    env.update(
        {
            "KG_DATA_DIR": str(data_dir),
            "TKG_USER_DIR": str(USER_ROOT),
            "TKG_DATA_SOURCE": source,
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

    save_state(port, os.getpid(), data_dir)
    ok, reason = wait_ready(port, proc)
    if not ok:
        _terminate(proc)
        clear_state()
        _fatal(f"启动失败：{reason}\n\n最近日志：\n{log_tail()}")
        return 1

    ui = open_ui(f"http://127.0.0.1:{port}/")
    try:
        _wait_for_ui(ui)  # 等应用窗口出现，再等用户把它关掉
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
