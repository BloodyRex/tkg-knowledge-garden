# Knowledge Garden 0.5.0 — 九大知识领域

本地优先、图谱驱动探索的个人知识管理系统。本版本把一级分类重建为 **九大知识领域**，知识图谱从 39 个词条扩充到 **126 个**，总览改为 **3×3 九宫格**，连线按离中心的远近分级加粗。存储仍是 **Markdown 唯一权威源**：每个知识节点一个 `.md` 文件，人类可读、可 diff、可用任何编辑器修改。

> 版本链：0.1（单文件原型，冻结）→ 0.2（React+Cytoscape+FastAPI）→ 0.3（JSON 持久化 MVP）→ 0.4（Markdown 权威源）→ **0.5.0（九大领域 + 图谱扩充）**。旧版本均完整保留。
>
> 迁移细节见 `docs/0.5_迁移报告.md`，版本差异见 `CHANGELOG.md`。

## 一、核心能力

- **Markdown 权威存储**：`data/knowledge/nodes/<id>.md`，YAML Frontmatter + Markdown 正文，原子写入。
- **外部可编辑**：用任意编辑器改 `.md`，重启即生效；删文件即删节点；改标题不改 ID。
- **数据可靠**：迁移往返校验、导入校验、父级环校验、恢复前自动备份、备份唯一名。
- **九大领域**：自然科学 / 数学与逻辑 / 技术与工程 / 医学与健康 / 历史与文明 / 人文与艺术 / 社会与政治 / 经济与商业 / 生活与实践，各有专属色与 Hub。
- **图谱功能**：九宫格宇宙 / 分类树 / 局部网络、按层级加粗的连线、节点与 Hub 拖动、缩放平移、聚焦、布局持久化、中英切换。
- **导入 / 导出 / 备份**：JSON 作为交换格式；一键备份、二次确认恢复。

## 二、目录结构

```
TKG-0.5.0/
├── frontend/        React + TS + Vite + Tailwind + Cytoscape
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
- `docs/ADR-003_Markdown权威源.md` — 架构决策记录。

## 六、本版本暂不实现（后续 Phase 2B/2C/2D）

SQLite + FTS5 索引、Watchdog 文件监听、SSE 通知、AI 自动写入与 Review 工作流、Electron/Tauri 封装。架构上已通过 `Repository` 抽象为这些能力预留接口。


## 桌面版（TKG 1.0 测试交付）

普通用户不需要 Python / Node。构建与验收：

```bash
backend/.venv/Scripts/python.exe scripts/build_release.py     # 生成 dist/TKG-1.0.0-windows-x64(.zip)
backend/.venv/Scripts/python.exe scripts/verify_package.py    # 打包产物 17 项
backend/.venv/Scripts/python.exe scripts/verify_clean_env.py  # 干净环境 20 项
```

双击 `TKG.exe` 启动：启动器选空闲端口起后端 → 轮询 `/readyz` → 用系统 Edge 的应用窗口打开界面。
用户数据在 `%LOCALAPPDATA%\KnowledgeGarden`（程序目录不含知识库）。

- 技术选型与 PoC：`docs/Phase5_技术选型与PoC.md`
- 交付报告：`docs/Phase5_交付报告.md`
- 面向用户的说明：`release_docs/`（快速开始 / AI 配置与费用 / 数据目录与备份 / 已知问题）


## TKG 1.0.0 目录约定（Phase 6）

```
The_knowledge_garden├─ TKG-1.0.0\           程序 + 源码（dist\TKG-1.0.0-windows-x64\TKG.exe 可直接运行）
├─ TKG-知识库\           知识库（Markdown，与程序平行；可单独备份/搬迁）
└─ 归档\过往版本\        历史版本 TKG-0.1 ~ TKG-0.5.0
```

启动器解析知识库位置的顺序：`TKG_DATA_DIR` > 用户 `config\paths.json` > 程序目录 `tkg.config.json`
> 向上 4 层自动查找 `TKG-知识库` > `%LOCALAPPDATA%\KnowledgeGarden\data`。

界面里「⋯ → 知识库设置」可查看/更改位置并做导入导出；详见 `release_docs/数据目录与备份.txt`
与 `docs/Phase6_真实使用验证.md`。
