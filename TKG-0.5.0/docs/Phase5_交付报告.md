# Phase 5 交付报告｜Windows 本地封装与 TKG 1.0 测试交付

日期：2026-11-25
基线：TKG-0.5.0 + Phase 3 / Phase 4
交付形态：**Windows x64 免安装版（解压即用）+ 完整源码 + 可复现构建脚本**

---

## 一、技术选型与 PoC 结果

选型：**轻量启动器（PyInstaller 打包的 FastAPI）+ 系统自带 Edge 的「应用窗口」模式**。
不用 Tauri 2（本机无 Rust / MSVC 工具链，安装需数 GB 且常要管理员权限），也不用 Electron（要额外打包一份 Chromium，体积翻三倍）。
详细对比与逐项 PoC 证据见 `docs/Phase5_技术选型与PoC.md`。

| PoC 要求 | 结果 |
|---|---|
| 桌面外壳加载 production 前端 | ✅ `GET /` 返回 index.html，深链接回落 index，`/docs` 在生产模式 404 |
| 启动 FastAPI sidecar | ✅ 打包后的 `TKGServer.exe` 正常监听 127.0.0.1 |
| 启动器轮询 `/readyz` 后才显示界面 | ✅ 0.35s 轮询 + 子进程存活监控 + 90s 超时 |
| 退出时可靠关闭本应用启动的后端 | ✅ `terminate → 等 6s → kill`，只用自有句柄；验收确认无残留进程、端口释放 |
| sidecar 使用外部指定的用户数据目录 | ✅ `KG_DATA_DIR=%LOCALAPPDATA%\KnowledgeGarden\data` |
| 启动失败 / 端口占用有可理解提示 | ✅ 先 `bind(:0)` 探空闲端口；失败弹窗附日志尾部 |

**PoC 期间真的踩到并修掉的 5 个坑**（都写进选型文档）：系统代理劫持本地请求、窗口程序子进程继承管道卡死、
窗口程序 `sys.stderr is None` 导致日志初始化异常、`--add-data` 用 `;`、onedir/onefile 的取舍。

---

## 二、sidecar 生命周期方案

```
TKG.exe（启动器，onefile）
  ├─ 若 runtime.json 里的实例仍健康 → 直接打开窗口，退出（不启第二个后端）
  ├─ 首次启动：建目录 + 把 seed/ 的 167 个 Markdown 灌进用户目录
  ├─ pick_free_port()：bind(('127.0.0.1', 0)) 取空闲端口
  ├─ Popen(server/TKGServer.exe --host 127.0.0.1 --port N)
  │    env: KG_DATA_DIR / KG_LOG_FILE / KG_PRODUCTION=1 / PYTHONUTF8=1
  │    stdin=DEVNULL, stdout+stderr → logs/server-console.log
  ├─ wait_ready()：轮询 /readyz（同时监控子进程退出）→ 超时或退出则弹窗 + 清理
  ├─ open_ui()：msedge --app=http://127.0.0.1:N/ --user-data-dir=<用户目录>\browser
  ├─ 等待窗口关闭（无 Edge 时退回默认浏览器 + 小面板）
  └─ finally: terminate(6s) → kill，删除 runtime.json
```

安全边界：后端只绑 `127.0.0.1`；不按名字杀进程，只结束自己持有的句柄；生产模式关闭 `/docs`、`/redoc`、`/openapi.json`；
`/api/system/reset` 在生产模式必须带 `?confirm=reset-all-data`，且执行前自动备份。

---

## 三、构建与验收命令（可复现）

```bash
cd TKG-0.5.0
backend/.venv/Scripts/python.exe scripts/build_release.py     # 前端 → 种子 → 后端 → 启动器 → 组装 → zip
backend/.venv/Scripts/python.exe scripts/verify_package.py    # 打包产物 17 项
backend/.venv/Scripts/python.exe scripts/verify_clean_env.py  # 干净环境 20 项
```

前置：Python 3.12（仅构建期）、Node（仅构建期）、PyInstaller 6.22.3（构建期依赖，不随产品分发）。
**产品运行时不需要 Python / Node / npm。**

---

## 四、实际包体积（实测，非估算）

| 项 | 体积 |
|---|---|
| 免安装目录 `TKG-1.0.0-windows-x64\` | **41.2 MB** |
| 启动器 `TKG.exe` | 10.1 MB |
| 后端目录 `server\` | 30.9 MB |
| 种子知识库 `seed\` | 0.1 MB |
| 分发压缩包 `TKG-1.0.0-windows-x64.zip` | **24.8 MB** |

启动耗时：冷启动 3–6 秒（含种子检查与 `/readyz` 就绪），比 Electron 方案少一个 Chromium 运行时。

---

## 五、用户数据目录

```
%LOCALAPPDATA%\KnowledgeGarden\
├─ data\knowledge\nodes\*.md    Markdown 权威源（可直接用记事本编辑）
├─ data\domains.json / queue.json
├─ data\backups\<时间戳>\        备份（与后端 BACKUP_DIR 一致）
├─ config\ai.json              AI 配置与密钥
├─ logs\tkg-server.log         运行日志（2MB 滚动 ×3）
├─ logs\server-console.log     子进程控制台（早期崩溃线索）
└─ browser\                    Edge 应用窗口专用配置目录
```

- 程序目录只放程序；实测「程序目录不产生用户数据」。
- 升级 = 用新目录覆盖程序文件，`data/`、`config/`、`backups/` 不受影响（验收已覆盖）。
- 卸载 = 删除程序目录，**不会**静默删除用户知识（文档已写明手动清理方式）。
- 换位置：设 `TKG_USER_DIR` 即可，启动器会用它并且校验可写。

---

## 六、AI 密钥保存方式

- 只在后端读取；落盘位置 `<用户目录>\config\ai.json`（`requirements` 与本报告均不含真实密钥）。
- 前端只拿到 `has_api_key` + `••••末四位`；`GET /api/ai/settings` 永不返回完整密钥。
- 不进前端 bundle / localStorage / URL / 普通日志；构建与测试里用 `sk-cleanenv-SENTINEL-0001` 之类的假 key 做泄漏扫描。
- 界面可「清除密钥」；未配置/关闭/失败时手动 CRUD 不受影响。

---

## 七、备份与恢复测试

复用既有 `Store.backup()/restore()`（同一 `BACKUP_DIR`），未引入新格式。验收脚本内的完整链路：

| 步骤 | 结果 |
|---|---|
| 创建备份 | ✅ `POST /api/backup` → `20261125-220029` |
| 修改节点 | ✅ 标题改为「（已改）」 |
| 恢复该备份 | ✅ `POST /api/backups/{name}/restore` 200 |
| 校验内容回到备份点 | ✅ 标题恢复为原值 |
| 恢复前自动备份当前状态 | ✅ 备份数 1 → 2 |

---

## 八、干净环境验收结果

**20 / 20 通过**（`scripts/verify_clean_env.py`）。做法与诚实说明：

把分发包复制到一个**全新的临时目录**（模拟解压即用），并把子进程环境**剥离成**：
`PATH=C:\Windows\System32;C:\Windows;C:\Windows\System32\Wbem`，去掉 `VIRTUAL_ENV / CONDA_PREFIX / PYTHONPATH / NODE_OPTIONS`，
`LOCALAPPDATA` 指向临时目录 —— 即「这台机器上没有任何开发环境可用」的状态。

| # | 检查项 | 结果 |
|---|---|---|
| 1 | 环境里没有 Python/Node 开发变量 | ✅ |
| 2 | 环境里没有 uv/npm 路径 | ✅ |
| 3 | 后端就绪且能读取知识库（167 节点） | ✅ |
| 4 | 创建节点成功 | ✅ `n-93b53c4de072` |
| 5 | Markdown 写入用户目录 | ✅ |
| 6 | 程序目录没有产生用户数据 | ✅ |
| 7 | 节点可读取 | ✅ |
| 8 | **重启后节点仍存在** | ✅ |
| 9-13 | 备份 / 修改 / 恢复 / 恢复前自动备份 / 内容回到备份点 | ✅ 5 项 |
| 14 | 设置接口不回显完整密钥 | ✅ |
| 15 | 密钥不在前端文件或日志里 | ✅ |
| 16 | 密钥只存在于 `config/ai.json` | ✅ |
| 17 | **覆盖程序目录升级后节点仍在** | ✅ |
| 18 | 升级后密钥配置仍在 | ✅ |
| 19 | 升级后备份仍在 | ✅ |
| 20 | 退出后端口释放 / 无残留进程（打包验收 17 项内） | ✅ |

打包产物验收（`scripts/verify_package.py`）**17 / 17**，另含：首页 HTML、`/api/health`、生产模式 `/docs` 404、
SPA 深链接回落、新建节点写入 Markdown、日志生成、启动器自检（就绪 → 首页 200 → 干净退出）、种子复制 167/167。

**未做（如实说明）**：没有独立虚拟机或全新 Windows 账户；没有在「从未安装过 Python 的机器」上验证（通过剥离 PATH 与开发变量近似替代）；
没有长时间压力测试与多平台验证。

---

## 九、交付清单

| 交付物 | 位置 |
|---|---|
| Windows x64 免安装包 | `dist/TKG-1.0.0-windows-x64/`（41.2MB）与 `dist/TKG-1.0.0-windows-x64.zip`（24.8MB） |
| 完整源码 | 本仓库（`TKG-0.5.0/`） |
| 可复现构建说明 | `scripts/build_release.py` + `docs/Phase5_技术选型与PoC.md` 第五节 |
| 中文快速开始 | 包内 `docs/快速开始.txt` |
| AI 配置与费用说明 | 包内 `docs/AI配置与费用.txt` |
| 数据目录与备份/卸载说明 | 包内 `docs/数据目录与备份.txt` |
| 已知问题清单 | 包内 `docs/已知问题.txt` |
| 版本信息 | 包内 `版本信息.txt`、`version.json` |
| 干净环境测试记录 | 本文第八节 + `scripts/verify_clean_env.py` 输出 |

---

## 十、未完成项 / 本轮不做

| 项 | 说明 |
|---|---|
| 安装器（MSI/NSIS） | 只做免安装版；提示词允许二选一 |
| 代码签名 | 未做；首次运行可能触发 SmartScreen 提示 |
| 自动更新 | 未做（本轮明确不要求） |
| 原生窗口（Tauri） | 本机缺 Rust/MSVC，已记录理由；界面用 Edge 应用窗口 |
| 自定义应用图标 / 托盘 | 未做；窗口图标由 Edge 提供 |
| 从开发目录一键迁移 | 未做 UI；文档给了手动复制路径（先备份再拷贝 `*.md`） |
| 多平台 | 仅 Windows x64 |

---

## 十一、完成标准对照

| 标准 | 状态 |
|---|---|
| 普通 Windows 用户无需开发环境即可运行 | ✅（剥离 PATH/开发变量的验收通过） |
| 知识库安全保存在独立用户目录 | ✅ `%LOCALAPPDATA%\KnowledgeGarden`，程序目录无用户数据 |
| 手动知识管理可用 | ✅ 新增/编辑/删除/搜索/筛选在打包产物上实测 |
| AI 辅助录入可用 | ✅ 同一套 API 与前端；配置面板可测连接（真实 OpenRouter 联调见 Phase 4 报告） |
| 备份恢复可用 | ✅ 备份→修改→恢复全链路实测 |
| 退出重启数据不丢失 | ✅ |
| AI 未配置时基础功能仍可用 | ✅ |

**结论：TKG 1.0 Windows 本地测试版可以交付。**
