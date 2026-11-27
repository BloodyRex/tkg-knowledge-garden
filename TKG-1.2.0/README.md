# Knowledge Garden 1.2.0 — 图谱力学与交互升级

本地优先、图谱驱动探索的个人知识管理系统。**1.2.0** 在 1.1.0 的研究笔记与 AI 扩展之上，重做了图谱力学（详见下方「1.2.0 说明」）。1.1.0 在 1.0.0 的九大领域图谱之上，加入三件事：每个词条可写带编号与超链接的**研究笔记**（默认挂维基百科条目）、详情页可用 **AI 知识扩展**从当前概念发散新节点并人工审批入图、以及可逐级下钻/搜索的**关联节点选择器**。同时修复了「刚新增的词条在下一次 AI 推荐里看不到」的候选池缺陷。

> 版本链：0.1（单文件原型，冻结）→ 0.2（React+Cytoscape+FastAPI）→ 0.3（JSON 持久化 MVP）→ 0.4（Markdown 权威源）→ 0.5.0（九大领域 + 图谱扩充）→ 1.0.0（Windows 桌面版 + 程序/知识库分离）→ 1.1.0（研究笔记 + AI 知识扩展）→ **1.2.0（图谱力学与交互升级）**。旧版本均完整保留。

## 1.2.0 说明（图谱力学）

1.2.0 只改图谱引擎，功能面与 1.1.0 一致（研究笔记、AI 扩展、选择器、右键连线全部保留）。

- 力学从适配器里抽出来，成为独立引擎：`frontend/src/graph/forceModel.ts`（纯力学、可在 Node 里跑基准）+ `frontend/src/graph/physicsConfig.ts`（所有常量唯一真源）。
- 效果：节点持续互相排斥并主动找位置；层级用**柔性层带**约束（不再硬钉在固定半径）；Hub 成为真正的结构锚点（拖动 = 整域刚性平移，零形变）；拖动后快速、柔和地回到稳态；新增节点只做局部重新布局。
- 悬停节点高亮「自身 + 直接关联 + 连线」，其余弱化（纯视觉）。
- 指标：`__kgAdapter.layoutMetrics()`；离线基准：`scripts/physics-bench.mts`（9 个场景，当前 9/9 通过）。
- 完整参数、实测数据与已知限制见 **`docs/图谱力学规范.md`**；显示层变化见 `docs/图谱显示规范.md` §十二。
>
> 迁移细节见 `docs/0.5_迁移报告.md`，1.1 设计见 `docs/Phase7_AI扩展与笔记.md` 与 `docs/Phase8_图谱右键与连线.md`，版本差异见 `CHANGELOG.md`。

## 一、核心能力

- **Markdown 权威存储**：`data/knowledge/nodes/<id>.md`，YAML Frontmatter + Markdown 正文，原子写入。
- **外部可编辑**：用任意编辑器改 `.md`，重启即生效；删文件即删节点；改标题不改 ID。
- **数据可靠**：迁移往返校验、导入校验、父级环校验、恢复前自动备份、备份唯一名。
- **九大领域**：自然科学 / 数学与逻辑 / 技术与工程 / 医学与健康 / 历史与文明 / 人文与艺术 / 社会与政治 / 经济与商业 / 生活与实践，各有专属色与 Hub。
- **图谱功能**：九宫格宇宙 / 分类树 / 局部网络、按层级加粗的连线、节点与 Hub 拖动、缩放平移、聚焦、布局持久化、中英切换。
- **研究笔记**：每个词条详情页固定显示按词条名匹配的维基百科链接；笔记支持编号列表、超链接、预览，随节点写入 Markdown（`notes` 字段，可外部编辑）。
- **AI 知识扩展**：以当前词条为种子提出图中没有的新概念（附理由/简介/领域/父级），勾选确认后一次性入图并建立双向关联；同一节点可反复发散多个分支。
- **可扩展的关联选择**：父级/关联节点改为「领域 → 根节点 → 子节点」逐级浏览 + 搜索直达，已选项以标签显示在框内，适配数百节点。
- **图谱右键操作**：节点右键可直接聚焦、新增子/同级/父/中间父节点、删除；连线右键可切换实线/虚线、删除连线（线型持久化到 Markdown）。
- **快速连线与自动聚焦**：Ctrl/⌘ + 点击两个节点立即建立实线关联（本地先出现、后台落库）；新建/搜索命中的节点自动进入以它为中心、限定同领域的局部网络。
- **单一全局入口**：顶部领域导航为「知识宇宙 + 九个具体领域」；局部网络不再允许“全部领域 + 跨领域毛线团”。
- **首次使用引导**：Welcome → Discover 示例图谱 → Connect（Ctrl 连线 + 右键改线型/删除）→ Create（表单自动演示填写）→ 创建第一个真实节点；示例数据完全隔离，可从「更多菜单 / 知识库设置 → 新手引导」重看。
- **AI 候选池修复**：本次会话新建/扩展的节点优先进入候选，且同领域叶子节点不再被截断；模型推荐的候选外真实节点也会保留。
- **导入 / 导出 / 备份**：JSON 作为交换格式；一键备份、二次确认恢复。

## 二、目录结构

```
TKG-1.2.0/
├── frontend/        React + TS + Vite + Tailwind + Cytoscape
│   └── src/components/  NodePicker（逐级选择）/ ExpandDialog（AI 扩展）/ MarkdownLite（笔记渲染）
├── backend/         FastAPI（uv，Python 3.12）
│   └── app/
│       ├── repository.py     Repository 抽象 + JsonRepository + MarkdownRepository
│       ├── frontmatter.py    YAML Frontmatter 解析/渲染 + 字段映射
│       ├── store.py          业务服务（CRUD/搜索/导入导出/备份/父级环校验）
│       └── ...
├── data/
│   ├── knowledge/nodes/      ★ Markdown 权威源（每个词条一个 .md）
│   ├── domains.json          领域配置
│   ├── nodes.json            旧 JSON（保留，非权威）
│   ├── queue.json            待整理队列（JSON，非权威状态）
│   └── backups/              备份快照
├── scripts/
│   ├── start.bat             一键启动
│   ├── backup.bat            文件级备份
│   └── migrate_to_markdown.py  JSON→Markdown 迁移（dry-run / --apply）
└── docs/                     架构与使用说明
```

## 三、首次准备（一次性）

```bash
cd backend && uv venv --python 3.12
set UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
uv pip install -r requirements.txt
cd ..\frontend && npm install
```

## 四、启动

双击 `scripts/start.bat`，或手动：

```bash
# 后端（127.0.0.1:8000）
cd backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# 前端（http://localhost:5173）
cd frontend && npm run dev
```

浏览器打开 **http://localhost:5173**。

## 五、文档

- `docs/Markdown_Frontmatter规范.md` — Frontmatter 字段规范。
- `docs/JSON到Markdown迁移说明.md` — 迁移命令与回滚。
- `docs/Repository架构说明.md` — 数据访问抽象。
- `docs/数据存储说明.md` — 存储机制。
- `docs/API接口说明.md` — REST 接口。
- `docs/测试报告.md` — 真实测试结果。
- `docs/已知问题.md` — 已知限制。
- `docs/图谱显示规范.md` — 标签显现阈值、间距、静态布局与折叠控件规范。
- `docs/Phase8_图谱右键与连线.md` — 节点/连线右键、线型持久化、跨领域门槛、Ctrl 连线与聚焦。
- `docs/ADR-003_Markdown权威源.md` — 架构决策记录。

## 六、本版本暂不实现（后续 Phase 2B/2C/2D）

SQLite + FTS5 索引、Watchdog 文件监听、SSE 通知、AI 自动写入与 Review 工作流、Electron/Tauri 封装。架构上已通过 `Repository` 抽象为这些能力预留接口。


## 桌面版（TKG 1.1 测试交付）

普通用户不需要 Python / Node。构建与验收：

```bash
backend/.venv/Scripts/python.exe scripts/build_release.py     # 生成 dist/TKG-1.2.0-windows-x64(.zip)
backend/.venv/Scripts/python.exe scripts/verify_package.py    # 打包产物 17 项
backend/.venv/Scripts/python.exe scripts/verify_clean_env.py  # 干净环境 20 项
```

双击 `TKG.exe` 启动：启动器选空闲端口起后端 → 轮询 `/readyz` → 用系统 Edge 的应用窗口打开界面。
用户数据在 `%LOCALAPPDATA%\KnowledgeGarden`（程序目录不含知识库）。

- 技术选型与 PoC：`docs/Phase5_技术选型与PoC.md`
- 交付报告：`docs/Phase5_交付报告.md`
- 面向用户的说明：`release_docs/`（快速开始 / AI 配置与费用 / 数据目录与备份 / 已知问题）


## TKG 1.2.0 目录约定

```
The_knowledge_garden├─ TKG-1.2.0\           程序 + 源码（dist\TKG-1.2.0-windows-x64\TKG.exe 可直接运行）
├─ TKG-知识库\           知识库（Markdown，与程序平行；可单独备份/搬迁）
└─ 归档\
   ├─ TKG-1.0.0\        上一版程序（完整保留，便于回退）
   └─ 过往版本\         更早版本 TKG-0.1 ~ TKG-0.5.0
```

启动器解析知识库位置的顺序：`TKG_DATA_DIR` > 用户 `config\paths.json` > 程序目录 `tkg.config.json`
> 向上 4 层自动查找 `TKG-知识库` > `%LOCALAPPDATA%\KnowledgeGarden\data`。

界面里「⋯ → 知识库设置」可查看/更改位置并做导入导出；详见 `release_docs/数据目录与备份.txt`
与 `docs/Phase6_真实使用验证.md`。
