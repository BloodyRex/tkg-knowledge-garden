# CHANGELOG

## 修复：AI 403「This model is not available in your region」（2026-11-26）

现象：Key 有效，但推理请求返回 403 地区不可用。

根因：用户配置里 `model` 为空 → 落回 OpenRouter 预设的 `openai/gpt-4o-mini`，该模型在国内网络出口被地区限制。
实测同一 Key 走代理：`nvidia/nemotron-3.5-lightning:free` 200 / 1.2s 正常返回，`gpt-4o-mini` 系付费模型 403。
另外 8 个 `:free` 模型里已有 6 个返回 "unavailable for free"（免费额度被取消）。

改动：
- OpenRouter 预设默认模型 → `nvidia/nemotron-3.5-lightning:free`（免费、免地区限制）
- 错误分类新增 `model_region_blocked` / `model_unavailable`，消息直接说明「不是 Key 的问题，换模型或换代理节点」
- 模型不可用时自动回退到内置免费模型重试一次（`KG_AI_NO_FALLBACK=1` 可关闭）
- `/api/ai/test` 返回实际回答的模型（`model` 字段）并在 message 里提示「已自动改用 X，建议设为模型」

验证（scripts/smoke_ai_region.py，真实网络，8/8）：
- 故意配置已下架的 `deepseek/deepseek-chat-v3-0324:free` → 自动回退 nemotron，测试连接 1.7s 通过
- 真实「敦煌壁画」一键填充：3.0s 返回 历史与文明 / 古代文明 父级 / 敦煌壁画主题 / Dunhuang Murals / 摘要
- 换回默认模型后直连 2.2s 通过；全程密钥不回显
- 既有测试全绿：store 33 / ai 32 / settings 33 / models 17 / fill 24 / candidates 17


## 修复：双击后窗口显示 ERR_CONNECTION_REFUSED（2026-11-26）

现象：双击 TKG.exe，Edge 应用窗口打开但页面连不上，日志显示后端已就绪（`ready: 167 nodes`）后立刻消失。

原因：启动器用 `ui.wait()` 等「自己拉起的 msedge.exe 进程退出」来判断界面寿命。Edge 会把 `--app` 窗口交给
已在运行的浏览器进程，启动器拿到的子进程随即退出 → 启动器以为用户关了窗口 → 结束后端 → 窗口报连接被拒。

修复：界面寿命改为「按窗口判断」——枚举可见的 `Chrome_WidgetWin_1` 窗口，标题含 TKG/知识图谱且进程为
msedge/chrome 才算应用窗口；窗口消失才结束后端。窗口一直没出现时回退为等浏览器进程退出。

验证：源码模式实测窗口打开后服务存活 25 秒以上（旧逻辑此时已退出）；关闭窗口后端口立即释放、
启动器退出、无残留进程。


## Phase 6 — 真实使用验证：程序与知识彻底分离（2026-11-25）

目录整理
- 新建 `TKG-1.0.0/` 承载当前版本；旧版本 `TKG-0.1 … TKG-0.5.0` 全部归位到 `归档/过往版本/`
- 知识库独立为与 `TKG-1.0.0` 平行的 `TKG-知识库/`（167 个 Markdown + domains/queue）

程序与知识分离
- 启动器新增「知识库位置解析」，优先级：`TKG_DATA_DIR` > 用户 `config/paths.json` > 程序目录 `tkg.config.json`
  > 向上 4 层自动查找 `TKG-知识库` > `%LOCALAPPDATA%\KnowledgeGarden\data`
- 随包附带 `tkg.config.json`（相对路径），并把解析来源写入 `logs/launcher.log`、`runtime.json`、自检输出
- 首次启动若目标库为空，自动灌入内置种子（167 节点）

新增能力
- `GET /api/system/paths` / `PUT /api/system/paths`：查看与更改知识库位置（校验绝对路径与可写性，重启生效）
- `POST /api/system/export`：导出知识库到指定文件夹
- `POST /api/system/import`：从文件夹导入（只补缺不覆盖、导入前自动备份、完成后热加载无需重启）
- 前端「知识库设置」对话框（⋯ 菜单进入）：当前位置/节点数/备份数/来源 + 改位置 + 导入导出

验证
- `scripts/smoke_phase6.py` 18/18：位置视图、导出 167、导出后再导入全跳过、外部导入 2 个新节点并热加载、改位置写配置
- 打包产物实测三条解析路径：安装配置 → 平行知识库；删配置 → 自动查找；用户配置 → 覆盖优先
- 写入验证：新建节点落在 `TKG-知识库`（167→168），程序目录无新增；读回/删除正常
- 用户目录只有 backups/config/logs，无 data/


## Phase 5 — Windows 本地封装与 TKG 1.0 测试交付（2026-11-25）

技术选型：轻量启动器（PyInstaller 打包 FastAPI）+ 系统 Edge 应用窗口；不引入 Tauri/Electron（本机无 Rust/MSVC，
且不必再打包一份 Chromium）。决策与 PoC 见 `docs/Phase5_技术选型与PoC.md`。

新增
- `backend/app/static_site.py`：生产模式同源托管前端构建产物（`/assets` + SPA 深链接回落），无需 CORS、无需 Vite
- `backend/run_server.py`：打包入口（`--host/--port`，强制回环绑定）
- `launcher/tkg_launcher.py`：选空闲端口 → 起后端 → 轮询 `/readyz` → 打开 Edge 应用窗口 → 退出时只杀自己起的进程；
  首次启动把 `seed/` 的 167 个 Markdown 灌入 `%LOCALAPPDATA%\KnowledgeGarden`；单实例检测；失败弹窗附日志
- `scripts/build_release.py`：一条命令完成 前端构建 → 种子 → 后端 onedir → 启动器 onefile → 组装 → zip
- `scripts/verify_package.py`（17 项）、`scripts/verify_clean_env.py`（20 项）、`tests/test_phase5_reset.py`（8 项）
- `release_docs/`：快速开始 / AI 配置与费用 / 数据目录与备份 / 已知问题

修复（PoC 中真实踩到）
- 系统代理劫持本地请求：urllib 只认小写 `no_proxy`，大写 `NO_PROXY` 无效 → 启动器回环请求统一走 `ProxyHandler({})`
- 窗口程序子进程继承父管道会卡死在启动阶段 → 子进程 `stdin=DEVNULL`、stdout/stderr 落 `logs/server-console.log`
- 窗口程序 `sys.stderr is None` 时 `StreamHandler` 抛异常 → 无 stderr 时退回 NullHandler + 文件日志
- `/api/system/reset` 在生产模式必须显式确认，且执行前自动备份

生产加固
- 生产模式关闭 `/docs`、`/redoc`、`/openapi.json`；日志 2MB 滚动 ×3，写入用户目录
- 应用名统一为「TKG 万物知识图谱」，版本号 1.0.0

交付物：`dist/TKG-1.0.0-windows-x64/`（41.2MB）与同名 zip（24.8MB）


## Phase 4 补充 — 归属按名称对齐 + 一键清空（2026-11-25）

- 候选改为按名称检索：名称相关性打分（标题精确/包含、中文 2 字滑窗命中标题/英文名/标签/正文）+ 命中领域分支优先
- 提示词升级：名称是唯一依据；界面默认领域「不是命令」；9 个领域加范围说明；9 组边界判例
- 归属准确率实测 4/8 → **10/10**（在故意给错领域默认值的条件下）
- 新增「一键清空」：清英文名/标签/关联/父级/简介，保留名称与领域，可撤销
- 新增整体超时闸门 asyncio.wait_for(timeout+3s)，按钮显示已等待秒数（原先可挂 45s+）
- 新增 tests/test_phase4_candidates.py（17 项）：名称排序、滑窗命中、边界概念、去噪、上限

## Phase 4 补充 — AI 面板按字段一键填充（2026-11-25）

- 新增 `POST /api/ai/fill`：按 `fields` 一次补齐领域/父级/关联/标签/英文名/简介，返回前逐项对真实数据校验
- 前端面板重做为「字段行 + 固定按钮」：⚡一键补全 / 生成英文名 / 推荐标签 / 定归属 / 简介生成·补充·优化；
  点完直接写入表单并给「撤销」
- 修空内容：推理型模型把 max_tokens 烧在 reasoning 上 → OpenRouter 默认 `reasoning:{enabled:false}`（8.1s/空 → 1.4s/正常）；
  `finish_reason=length`、`reasoning`、`refusal`、content 片段数组全部纳入判断与提示
- 修结构校验：`RawFill` 容错 `relations:["id"]`、`tags:"a,b"`、`parentId:"null"` 等常见偏差
- 修父级给不出：候选补充「分支节点」（按子节点数排序），父级只要求真实存在 + 同领域
- 默认 `max_output_tokens` 1200 → 2400；「AI 配置」新增「最大输出」输入框
- 新增 `tests/test_phase4_fill.py`（24 项）：全字段、按需字段、虚构/跨领域、标签去重、非 ASCII 英文名、截断、不写库

## Phase 4 补充 — 模型名下拉选择（2026-11-25）

- 新增 `GET /api/ai/models`：OpenAI 兼容 `GET /models`，输出 `{id, name, context, free}`（去重/排序/免费识别）
- 前端模型名输入框接 `datalist`：点击出候选、输入即筛选；「获取可用模型」按钮 + 测试连通成功后自动拉取
- 「只看免费模型」过滤（OpenRouter 实测 437 个 / 免费 14 个）；拉取失败不影响手动输入
- 新增 `tests/test_phase4_models.py`（17 项）覆盖解析、去重、脏数据、前置条件

## Phase 4 补充 — 页面内模型配置 + 依赖复核（2026-11-25）

- 新增 `app/ai/settings_store.py`：配置文件（`<DATA_DIR>/config/ai.json`）覆盖环境变量，保存即生效无需重启
- 新增 `GET/PUT /api/ai/settings`、`POST /api/ai/test`（测试连接，支持未保存的表单值，恒 200 + ok 标志）
- 新增前端 `AISettingsDialog` + 顶栏「AI 配置」入口：选厂商自动带预设、测试连接、密钥掩码、清除密钥
- 保存后 AI 面板状态即时刷新（`aiVersion`）；密钥只单向提交，读回只有 `••••后四位`
- 依赖：`requirements.txt` 补 `pydantic`（直接 import 的传递依赖），新增 `pyproject.toml`，
  `requirements.lock` 改由「只装 requirements.txt 的全新 venv」导出（19 包）；全新环境实测全绿
- 文档：`docs/依赖与运行环境.md`（新增）、API 文档与 Phase 4 报告补充

## Phase 4 — AI 辅助知识管理（2026-11-25）

- 新增 `backend/app/ai/`：config（厂商预设：OpenAI/DeepSeek/Grok/OpenRouter/Anthropic/自定义）+ schemas + prompts + provider + service
- 新增三个接口：`GET /api/ai/status`、`POST /api/ai/placement`、`POST /api/ai/describe`
- 模型输出全部经服务端校验：虚构领域/父节点/关联被过滤并提示；跨领域父级拒绝；关联去重、排除父级
- 有限上下文（≤40 个候选、≤6000 字），只发必要信息，不整库外发；无 Embedding/RAG
- 前端 `AIAssistPanel` 内嵌新增/编辑弹窗：归属建议逐项采用、描述草稿可编辑后填入、替换正文需确认
- 密钥仅在后端读取；`/api/ai/status` 与错误信息均不含密钥；`.env.example` 提供模板
- AI 未配置/关闭/失败时手动 CRUD 完全可用（已实测 503 + 手动保存仍在）

详见 `docs/Phase4_AI辅助交付报告.md`。

## Phase 3 — 必要缺陷修复与桌面化准备（2026-11-25）

**数据一致性**：领域/父级/同领域/环/关联引用的后端强校验；显式 `parentId: null` 真正生效；
create/update/delete/approve 改为「先落盘再提交内存」，队列批准不再产生重复节点。
**交互可靠性**：新增/编辑与队列操作均有 pending 锁、防重复提交、错误反馈，失败保留输入。
**移除假 AI**：详情卡不再假装「演示记录已生成」，改为明确禁用的占位。
**工程准备**：`KG_DATA_DIR` 等环境变量、lifespan 初始化 Store、`/readyz`、基础日志、
`schema_version: 1`、`requirements.lock`、轻量 GitHub Actions。
**备份修复**：备份包现在包含 `knowledge/nodes/*.md` 与 `manifest.json`（之前只有 JSON）。

详见 `docs/Phase3_交付报告.md`。

## 0.5.0 — 九大知识领域（2026-11-25）

一级分类体系从 5 个升级为 9 个，知识图谱从 39 个词条扩充到 **126 个**，总览由「一字排开的泳道」改为 **3×3 九宫格**，连线粗细改为按**离中心的远近**分级。

### 数据

- **九大一级领域**：自然科学 / 数学与逻辑 / 技术与工程 / 医学与健康 / 历史与文明 / 人文与艺术 / 社会与政治 / 经济与商业 / 生活与实践。每域一个专属色，左色带九段一一对应。
- **节点 39 → 126**：原有 39 个全部保留原 ID 与语义，新增 87 个（桥梁概念优先：细胞、DNA、原子、熵、信息论、免疫系统、供需关系等）。
- **关系 36 → 269 对**，其中 **101 对跨领域**，孤立节点 1 → 0。`n-trans-fat` 原本没有任何关系，现已接入不饱和脂肪酸、心血管、营养三条线。
- **简介全部重写**：39 个旧词条从 30–47 字扩写到 99–138 字（原句保留为内核），新增词条同标准。长度区间 99–138 字，无空洞套话。
- **分类迁移 24 个**：`technology-ai → technology-engineering`（8）、`history-culture → history-civilization`（4）、`economics-finance → economics-business`（4）、`humanities-society` 按内容拆到 `humanities-arts`／`society-politics`／`medicine-health`（5）、《山海经》神话三则随文学属性移到 `humanities-arts`（3）。
- **层级结构**：57 个节点有父级、形成深度 1–3 的链条（如 生物演化 → 复杂生命的演化 → 细胞 → DNA），69 个是领域内根节点。

### 图谱显示

- **3×3 九宫格总览**：九个领域各占一格，按 `domains.json` 顺序排成阅读顺序。列宽/行高由该列该行最大的簇决定，富余宽度按上限 +30% 分摊给各列，避免方形网格在 16:10 画布上留半屏空白。
- **连线按层级加粗/变细**：每条边带 `level`（离所属 Hub 的环序号）。环 0 的边 2.8px，每往外一环 −0.45px（下限 0.7px），透明度同步从 1 递减到 0.42。关系边保持虚线，但同样按 `level` 分级（×0.72，视觉上比同级实线更轻）。
- **等级判定用「环」而不是「深度」**：同一个簇内，第 0 环的根节点连线也该最粗——用眼睛看到的远近，而不是语义深度。
- **标签锚点改为按簇**：文字朝所在簇的外侧翻转（原来用一条全局中线，九宫格下会错位）。
- **去掉「深度差 > 1 就丢弃关系边」的过滤**：层级变深后该规则会吃掉大部分跨域关系，与「图谱是一张网」的目标冲突。
- **共享坐标存储升到 v2**（`kg_shared_layout_v2`）：0.4 的旧坐标不再被读取，新图谱从引擎坐标开始，不会被旧数据污染。
- 顶部导航改为两行：品牌/搜索/操作一行，十个领域标签单独一行（原单行布局在九域下把标签挤成横向滚动，甚至整块被隐藏）。

### 工程

- `scripts/build_0.5.py`：迁移入口。`--check` 只校验、`--apply` 备份后写盘、`--record-from <旧版 data/>` 重算迁移记录。写入走 `frontmatter.render`，与后端 Repository 同一套字段映射；重复执行不产生噪音 diff。
- `scripts/verify_0.5.py`：23 项验收（分类齐全、ID 唯一、引用无悬空、无父级环、原有节点不丢、简介字数、跨域关系数量、人文与社会确实拆分、迁移留痕）。
- `scripts/seed/0.5/*.json`：九份迁移输入（126 节点全量），是这次内容扩充的可审查底稿。
- 备份：`data/backups/migrate-0.5-<时间戳>/`（每次 `--apply` 前自动生成）。
- 修复 `backend/tests/test_phase2a.py` 里硬编码的 0.4 绝对路径（改按文件位置推导项目根），该套测试恢复 19/19。

### 已知取舍

- 局部网络视图仍使用共享坐标（同一张图的近景），因此跨域邻居会把视口拉得比较开。
- 分类树视图初始缩放上限 1.45 低于标签阈值 1.6，单域视图开局无文字，需滚轮放大一档 —— 这是既定交互（先看结构，再放大读名字）。
- 九域下 `domains_present` 与 `by_domain` 的旧 ID 只出现在迁移记录的「迁移前」一侧，用于留痕。
