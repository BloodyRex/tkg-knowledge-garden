# Phase 5 技术选型与 PoC 记录

日期：2026-11-25
环境：Windows 11 x64（本机），Python 3.12 打包，Node 构建前端
结论：**采用「轻量启动器 + PyInstaller 打包 FastAPI + Edge 应用窗口」**，不采用 Tauri 2，也不采用 Electron。

## 一、候选方案对比

| 维度 | Tauri 2 | Electron | **轻量启动器（选用）** |
|---|---|---|---|
| 对现有前端的改动 | 需要一个 Tauri 前端配置与 IPC，构建产物要指向 `distDir`；`/api` 相对路径可用 | 需要主进程/预加载脚本，打包链路全新 | **零改动**：前端仍走 `/api` 相对路径，后端同源托管 `frontend/dist` |
| Python 后端打包 | 同样要 PyInstaller，再用 `externalBin` + target-triple 命名 | 同样要 PyInstaller，放 `extraResources` | 直接 PyInstaller onedir，启动器按路径拉起 |
| 本机构建前提 | **需要 Rust 工具链 + MSVC Build Tools（数 GB，通常需管理员权限）** | Node 打包工具（electron-builder，需联网下载预编译二进制） | 只需要现有 Python + PyInstaller |
| 安装包体积 | 外壳小（~5MB）但 WebView 之外仍是 Python 运行时，本项目约 30–40MB | 再叠约 120–150MB Chromium | 实测 **41.2MB 目录 / 24.8MB 压缩包** |
| 启动速度 | 外壳快，Python sidecar 仍需数秒 | 同左 + Electron 自身启动 | 实测 3–6 秒（含种子数据检查） |
| sidecar 生命周期 | 需 shell plugin + capabilities 配置，权限模型较复杂 | 主进程管理，较直接 | 启动器自己 `Popen` + `terminate`，代码 40 行 |
| 用户数据目录 | 需自建 | 需自建 | 启动器直接传 `KG_DATA_DIR` / `TKG_USER_DIR` |
| 维护成本 | 高（Rust 侧 + 版本升级频繁） | 中高（Electron 版本与安全更新） | 低（纯 Python，无额外运行时依赖） |

### 为什么没选 Tauri
本机 `rustc` / `cargo` 均不存在，`Microsoft Visual Studio` 目录下只有 Installer，没有 MSVC 生成工具。
装齐 Rust + MSVC Build Tools 需要数 GB 下载且通常要管理员权限，与「先过 PoC 再决定」的原则冲突。
提示词第 1 节明确允许「若 Tauri 实现成本/兼容性不合适，可选择 Electron 或轻量启动器，并说明理由」——
本机情况正属于这一类，且轻量启动器还有一个实际优势：**不需要再打包一份 Chromium**，
直接使用系统自带的 Edge（WebView2 Runtime 158.0.4370.33 已在本机存在），因此体积只有 Electron 方案的三分之一左右。

### 界面为什么用 Edge 的 `--app` 模式
- `msedge.exe --app=<url> --window-size=1440,940 --user-data-dir=<用户目录>\browser`
  会打开一个**没有地址栏、没有标签页**的独立窗口，观感与桌面应用一致，并且用独立配置文件，不污染用户日常浏览。
- 系统没有 Edge 时退回默认浏览器（`webbrowser.open`），并提供「关闭窗口即退出」的小面板。
- 这是本方案唯一的「非原生」妥协：窗口标题栏由 Edge 绘制，没有自定义图标/菜单。已知问题已记录。

## 二、PoC 结果（全部实测，非推断）

| PoC 要求 | 做法 | 结果 |
|---|---|---|
| 桌面外壳加载 production 前端 | FastAPI 挂载 `frontend/dist`，`GET /` 返回 index.html，未知深链接回落 index | ✅ `/` 200 text/html；`/deep/route` 200 text/html |
| 启动 FastAPI sidecar | 启动器选空闲端口后 `Popen(TKGServer.exe --host 127.0.0.1 --port N)` | ✅ 打包 exe 正常监听 |
| 启动器轮询 `/readyz` 就绪后再显示界面 | `wait_ready()` 每 0.35s 轮询，同时监控子进程是否已退出；90s 超时 | ✅ 就绪后才开窗口；超时/退出有明确错误 |
| 退出时可靠关闭自己启动的后端 | `terminate()` → 等 6s → `kill()`；只用自己持有的 `Popen` 句柄，不按名字杀进程 | ✅ 验收脚本确认「退出后端口释放」「无残留 TKGServer 进程」 |
| sidecar 使用外部指定的用户数据目录 | 启动器传 `KG_DATA_DIR=%LOCALAPPDATA%\KnowledgeGarden\data` | ✅ 数据落在用户目录，程序目录不产生数据 |
| 启动失败 / 端口占用有可理解提示 | 端口先用 `bind(('127.0.0.1',0))` 探空闲再传；失败弹窗附日志尾部 | ✅ 附 `logs/tkg-server.log` 最近 18 行 |

## 三、PoC 中真的踩到的坑（都已修）

1. **系统代理劫持本地请求**：本机有 `HTTP_PROXY/HTTPS_PROXY`，而 Python 的 `urllib` 只认小写 `no_proxy`，
   大写 `NO_PROXY` 不生效 → 启动器连自己的后端会走代理并超时。
   修法：启动器所有回环请求使用 `ProxyHandler({})` 的 opener。
2. **窗口程序的子进程继承父管道会卡住**：PyInstaller `--noconsole` 构建的 server 在被直接 `Popen`
   （不重定向 stdout/stderr）时卡在启动阶段。修法：子进程 `stdin=DEVNULL, stdout/stderr → logs/server-console.log`。
3. **窗口程序没有 stderr**：`logging.StreamHandler()` 在 `sys.stderr is None` 时会抛异常，导致服务起不来。
   修法：只有存在 stderr 时才加 StreamHandler，否则退回 NullHandler + 文件日志。
4. **`--add-data` 分隔符**：Windows 上用 `;`（`frontend/dist;web`），不是 `:`。
5. **onedir vs onefile**：实测选择 server 用 onedir（启动快、体积相近、无每次解包开销），
   启动器用 onefile（10.1MB，单文件方便）。

## 四、最终结构

```
TKG-1.0.0-windows-x64\
├─ TKG.exe                 # 启动器（onefile，10.1MB）
├─ server\                 # 后端 onedir，内含 _internal/web 前端产物
├─ seed\                   # 首次启动复制的内置知识库（167 节点）
├─ docs\                   # 快速开始 / AI 配置与费用 / 数据目录与备份
└─ 版本信息.txt / version.json
```

用户数据：`%LOCALAPPDATA%\KnowledgeGarden\{data,backups,config,logs,browser}`

## 五、构建与验收命令

```bash
# 构建（自动完成 前端 → 种子 → 后端 → 启动器 → 组装 → 压缩）
backend/.venv/Scripts/python.exe scripts/build_release.py

# 打包产物验收（只用 dist 里的 exe）
backend/.venv/Scripts/python.exe scripts/verify_package.py

# 干净环境验收（复制安装 / 剥离开发环境 / 重启 / 备份恢复 / 密钥 / 升级）
backend/.venv/Scripts/python.exe scripts/verify_clean_env.py
```

实测体积：免安装目录 **41.2MB**，压缩包 **24.8MB**（启动器 10.1MB + 后端 30.9MB + 种子 0.1MB）。
