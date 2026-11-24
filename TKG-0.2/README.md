# Knowledge Garden 0.2 — Phase 0 & Phase 1

本地优先、AI 辅助整理、图谱驱动探索的个人知识管理系统（MVP）。

本目录是 **TKG-0.2**：从 TKG-0.1（单文件 HTML 原型）迁移到
**React + TypeScript + Vite + Cytoscape.js（前端）+ FastAPI（后端）** 的正式架构。
TKG-0.1 的设计与功能已逐项保留（详见 `docs/ADR-001_前端架构迁移.md`）。

## 目录结构

```
TKG-0.2/
├── frontend/          React + TS + Vite + Tailwind + Cytoscape 前端
├── backend/           FastAPI 后端（uv 管理 venv）
├── data/              数据目录
│   ├── config/domains.json   领域定义
│   └── seed/nodes.json       种子词条（由 0.1 移植，39 条）
│   └── seed/queue.json       待审核/收集箱种子
├── scripts/           extract_seed.mjs（从 0.1 重新生成种子）、start-dev.bat
└── docs/              Phase 报告、ADR
```

## 快速启动

### 首次准备（本仓库已就绪，可跳过）

```bash
# 后端（需 uv，Python 3.12）
cd backend
uv venv --python 3.12
uv pip install -r requirements.txt   # 国内网络加：UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple

# 前端
cd frontend
npm install
```

### 启动开发环境

双击 `scripts/start-dev.bat`，或手动：

```bash
# 终端 1 — 后端（127.0.0.1:8000）
cd backend
.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 终端 2 — 前端（http://localhost:5173，/api 自动代理到 8000）
cd frontend
npm run dev
```

浏览器打开 **http://localhost:5173**。后端 API 文档：http://127.0.0.1:8000/docs。

### 生产构建

```bash
cd frontend && npm run build   # 产物在 frontend/dist/
```

## 当前阶段（Phase 0 + Phase 1）已实现

- 多知识领域导航与切换（6 领域）。
- Hybrid 图谱三视图：**知识宇宙 / 分类树 / 局部网络**（Cytoscape.js）。
- 树状展开/收缩（节点右上 +/− 控件）、节点拖动、缩放、平移。
- 右侧词条详情卡片（标题/英文名/领域/阶段/简介/标签/关联跳转/收藏/编辑/移除/局部聚焦）。
- 顶部搜索（实时过滤）、添加入口、双语切换（中/EN）、深浅主题。
- 待整理队列（Inbox 快速收集 + AI Review 模拟，通过/驳回入库）。
- 收藏、精简列表视图、标签过滤、恢复默认示例图谱。
- FastAPI 基础服务与前后端通信（REST，Vite 代理）。

## 阶段验收结果

详见 `docs/Phase1_验收报告.md`。核心交互已在真实浏览器中实测通过：
领域切换、展开/收缩、局部网络往返、详情卡片、节点视觉（纯文字 + Icon）。

## 下一阶段（Phase 2）

Markdown 权威源、Frontmatter Schema、SQLite + FTS5 索引、Watchdog 文件监听、
WebSocket/SSE 通知、索引重建。当前 `data/seed/*.json` 为临时数据层，届时迁移。

## 已知限制 / 延后项

见 `docs/Phase1_验收报告.md` 第 5 节。
