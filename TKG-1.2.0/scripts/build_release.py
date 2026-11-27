"""构建 TKG 1.2.0 Windows 免安装包（PyInstaller + Edge 应用窗口）。

用法（在 TKG-1.2.0 目录下）：
    backend/.venv/Scripts/python.exe scripts/build_release.py

产物：
    dist/TKG-1.2.0-windows-x64/      ← 免安装目录
    dist/TKG-1.2.0-windows-x64.zip   ← 可直接分发
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

VERSION = "1.2.0"
NAME = f"TKG-{VERSION}-windows-x64"

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
DIST = ROOT / "dist"
BUILD = ROOT / "build"
STAGE = DIST / NAME
PY = BACKEND / ".venv" / "Scripts" / "python.exe"


def log(msg: str) -> None:
    print(f"[build] {msg}", flush=True)


def run(cmd: list[str], cwd: Path | None = None) -> None:
    log("$ " + " ".join(str(c) for c in cmd))
    result = subprocess.run(cmd, cwd=str(cwd or ROOT))
    if result.returncode != 0:
        raise SystemExit(f"命令失败（{result.returncode}）：{' '.join(str(c) for c in cmd)}")


def dir_size_mb(path: Path) -> float:
    total = 0
    for p in path.rglob("*"):
        if p.is_file():
            total += p.stat().st_size
    return round(total / (1024 * 1024), 1)


# ------------------------------------------------------------------ 1. 前端
def build_frontend() -> Path:
    log("构建前端（Vite production）")
    npm = "npm.cmd" if os.name == "nt" else "npm"
    run([npm, "run", "build"], cwd=FRONTEND)
    dist = FRONTEND / "dist"
    if not (dist / "index.html").is_file():
        raise SystemExit("前端构建产物缺失：frontend/dist/index.html")
    log(f"前端产物：{dir_size_mb(dist)} MB")
    return dist


# ------------------------------------------------------------------ 2. 种子数据
def stage_seed() -> Path:
    """只带「干净」的知识库：Markdown + 领域 + 队列，不带开发时的备份。"""
    seed = BUILD / "seed"
    if seed.exists():
        shutil.rmtree(seed)
    (seed / "knowledge").mkdir(parents=True)
    shutil.copytree(ROOT / "data" / "knowledge" / "nodes", seed / "knowledge" / "nodes")
    for name in ("domains.json", "queue.json"):
        src = ROOT / "data" / name
        if src.is_file():
            shutil.copy2(src, seed / name)
    count = len(list((seed / "knowledge" / "nodes").glob("*.md")))
    log(f"种子知识库：{count} 个 Markdown 节点")
    return seed


# ------------------------------------------------------------------ 3. PyInstaller
def build_server(web: Path) -> Path:
    log("打包后端（onedir）")
    out = DIST / "_server"
    run(
        [
            str(PY), "-m", "PyInstaller",
            "--noconfirm", "--clean", "--onedir", "--noconsole",
            "--name", "TKGServer",
            "--distpath", str(out),
            "--workpath", str(BUILD / "work-server"),
            "--specpath", str(BUILD / "spec"),
            "--paths", str(BACKEND),
            "--add-data", f"{web}{os.pathsep}web",
            "--collect-submodules", "uvicorn",
            "--hidden-import", "app",
            "--hidden-import", "yaml",
            str(BACKEND / "run_server.py"),
        ],
        cwd=BACKEND,
    )
    built = out / "TKGServer"
    if not (built / "TKGServer.exe").is_file():
        raise SystemExit("后端打包失败：找不到 TKGServer.exe")
    return built


def build_launcher() -> Path:
    log("打包启动器（onefile）")
    out = DIST / "_launcher"
    run(
        [
            str(PY), "-m", "PyInstaller",
            "--noconfirm", "--clean", "--onefile", "--noconsole",
            "--name", "TKG",
            "--icon", str(ROOT / "launcher" / "TKG.ico"),
            "--distpath", str(out),
            "--workpath", str(BUILD / "work-launcher"),
            "--specpath", str(BUILD / "spec"),
            "--hidden-import", "tkinter",
            "--hidden-import", "tkinter.messagebox",
            str(ROOT / "launcher" / "tkg_launcher.py"),
        ]
    )
    exe = out / "TKG.exe"
    if not exe.is_file():
        raise SystemExit("启动器打包失败：找不到 TKG.exe")
    return exe


# ------------------------------------------------------------------ 4. 组装
def stage_package(web: Path, seed: Path, server_dir: Path, launcher_exe: Path) -> None:
    log("组装免安装目录")
    if STAGE.exists():
        shutil.rmtree(STAGE)
    STAGE.mkdir(parents=True)
    shutil.copy2(launcher_exe, STAGE / "TKG.exe")
    shutil.copytree(server_dir, STAGE / "server")
    shutil.copytree(seed, STAGE / "seed")

    docs_src = ROOT / "release_docs"
    if docs_src.is_dir():
        shutil.copytree(docs_src, STAGE / "docs")

    # 随包附带默认知识库位置：优先用仓库根目录下的平行知识库（相对路径，便于整体搬动）
    knowledge_root = ROOT.parent / "TKG-知识库"
    if (knowledge_root / "knowledge" / "nodes").is_dir():
        try:
            rel = os.path.relpath(knowledge_root, STAGE).replace("\\", "/")
            (STAGE / "tkg.config.json").write_text(
                json.dumps(
                    {
                        "dataDir": rel,
                        "note": "知识库位置。相对路径以本文件所在目录为基准；也可用界面「知识库设置」修改，或在系统环境变量里设 TKG_DATA_DIR。",
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + chr(10),
                encoding="utf-8",
            )
            log(f"知识库默认位置：{rel} → {knowledge_root}")
        except ValueError:
            pass

    meta = {
        "name": "TKG 万物知识图谱",
        "version": VERSION,
        "edition": "Windows x64 免安装版（测试）",
        "built_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "user_data_dir": "%LOCALAPPDATA%\\KnowledgeGarden",
        "runtime": f"Python {sys.version.split()[0]} (bundled) + Edge/WebView2 (system)",
    }
    (STAGE / "version.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    (STAGE / "版本信息.txt").write_text(
        f"""TKG 万物知识图谱 {VERSION}（Windows x64 免安装版 / 测试）

构建时间：{meta['built_at']}
运行时：内置 Python，界面使用系统自带 Microsoft Edge（WebView2）
用户数据：{meta['user_data_dir']}
程序文件：本目录（可整体替换升级，不影响用户数据）

启动方式：双击 TKG.exe
""",
        encoding="utf-8",
    )


def zip_package() -> Path:
    log("压缩分发包")
    zip_path = DIST / f"{NAME}.zip"
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for path in sorted(STAGE.rglob("*")):
            if path.is_file():
                zf.write(path, path.relative_to(DIST))
    return zip_path


def main() -> int:
    if not PY.is_file():
        raise SystemExit(f"找不到 venv Python：{PY}")
    DIST.mkdir(exist_ok=True)
    BUILD.mkdir(exist_ok=True)

    web = build_frontend()
    seed = stage_seed()
    server_dir = build_server(web)
    launcher_exe = build_launcher()
    stage_package(web, seed, server_dir, launcher_exe)
    zip_path = zip_package()

    print("\n=== 构建结果 ===")
    print(f"免安装目录：{STAGE}  ({dir_size_mb(STAGE)} MB)")
    print(f"启动器      ：{(STAGE / 'TKG.exe').stat().st_size / 1024 / 1024:.1f} MB")
    print(f"后端目录    ：{dir_size_mb(STAGE / 'server')} MB")
    print(f"种子知识库  ：{dir_size_mb(STAGE / 'seed')} MB")
    print(f"分发压缩包  ：{zip_path}  ({zip_path.stat().st_size / 1024 / 1024:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
