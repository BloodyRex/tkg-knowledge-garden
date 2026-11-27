"""打「分享给测试用户」的干净压缩包：只含程序 + 种子知识库 + 中文指南。

与 build_release.py 的区别：这里是分发前的最后一道闸门——
- 不含 tkg.config.json（里面是开发机上的相对路径，换机器就是错的）
- 不含任何 logs/、data/、__pycache__、*.pyc
- 根目录补一份简短的「开始使用.txt」
"""
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "dist" / "TKG-1.1.0-windows-x64"
OUT = ROOT / "dist" / "TKG-1.1.0-测试版-windows-x64.zip"
PKG_ROOT = "TKG-万物知识图谱-1.0.0"
SKIP_FILES = {"tkg.config.json"}
SKIP_DIRS = {"__pycache__", "logs", "data"}

README = """TKG 万物知识图谱 1.0.0 ｜ Windows x64 免安装测试版
================================================

1. 解压到一个你**有写权限**的目录（不要放在 C:\\Program Files 下）。
2. 双击 TKG.exe，等几秒会自动弹出应用窗口（用的是系统自带的 Edge）。
3. 首次启动会创建你自己的知识库：%LOCALAPPDATA%\\KnowledgeGarden\\data，
   并自动灌入 167 个内置词条。
   注意：程序目录里**不含**你的知识，升级换程序不会碰数据。
4. 换知识库位置 / 导入导出：右上「⋯」→「知识库设置（位置 / 导入 / 导出）」。
5. AI 辅助是**可选**的：右上「AI 配置」填自己的 API Key（可能产生第三方费用）；
   不配也能正常手动增删改查。
6. 备份：右上「⋯」→「备份」；备份在知识库目录的 backups\\ 里。

详细说明见 docs\\ 目录：
  docs\\快速开始.txt          第一次怎么用
  docs\\AI配置与费用.txt      AI 怎么配、费用谁承担
  docs\\数据目录与备份.txt    数据放哪、怎么搬家、怎么卸载
  docs\\已知问题.txt          已知限制

出问题时先看：%LOCALAPPDATA%\\KnowledgeGarden\\logs\\
   launcher.log        启动器日志（含实际使用的知识库路径与来源）
   tkg-server.log      后端日志
   server-console.log  后端子进程原始输出

卸载：关掉窗口，删除程序文件夹即可。程序不写注册表、不装服务，
      **不会**删除你的知识库（要清理请先自行备份后手动删除）。
"""


def copy_tree(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        if item.is_dir():
            if item.name in SKIP_DIRS:
                continue
            copy_tree(item, dst / item.name)
        else:
            if item.name in SKIP_FILES or item.suffix == ".pyc":
                continue
            shutil.copy2(item, dst / item.name)


def main() -> int:
    if not (RELEASE / "TKG.exe").is_file():
        raise SystemExit(f"找不到打包产物：{RELEASE / 'TKG.exe'}，请先跑 build_release.py")

    stage = ROOT / "dist" / "_share"
    shutil.rmtree(stage, ignore_errors=True)
    target = stage / PKG_ROOT
    target.mkdir(parents=True)

    shutil.copy2(RELEASE / "TKG.exe", target / "TKG.exe")
    for name in ("server", "seed", "docs"):
        if (RELEASE / name).is_dir():
            copy_tree(RELEASE / name, target / name)
    for name in ("version.json", "版本信息.txt"):
        if (RELEASE / name).is_file():
            shutil.copy2(RELEASE / name, target / name)
    (target / "开始使用.txt").write_text(README, encoding="utf-8")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.unlink(missing_ok=True)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(target.rglob("*")):
            if f.is_file():
                z.write(f, f"{PKG_ROOT}/{f.relative_to(target).as_posix()}")

    files = [f for f in target.rglob("*") if f.is_file()]
    print("=== 分享包 ===")
    print(f"内容目录：{target}")
    print(f"文件数  ：{len(files)}")
    print(f"压缩包  ：{OUT}  ({OUT.stat().st_size / 1048576:.1f} MB)")
    for name in ("TKG.exe", "server", "seed", "docs"):
        p = target / name
        if p.is_dir():
            size = sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
            print(f"  {name:<10} {size / 1048576:.1f} MB")
        elif p.is_file():
            print(f"  {name:<10} {p.stat().st_size / 1048576:.1f} MB")
    bad = [str(f) for f in files if f.name in SKIP_FILES]
    if bad:
        print("!! 混入了不该有的文件:", bad)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
