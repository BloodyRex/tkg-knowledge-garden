# Phase 0 勘察报告 — Knowledge Garden

**日期：** 2026-11-24
**范围：** 在 TKG-0.1（V2.6 HTML 原型）基础上，规划 React + FastAPI + Cytoscape 架构迁移，冻结 Phase 0 设计，落地 Phase 1 基础图谱。

---

## 1. 当前环境与依赖版本

| 项 | 现状 | 备注 |
|---|---|---|
| 操作系统 | Windows 11 | bash (git-bash/MSYS) 作为执行 shell |
| Node.js | v24.13.1 | 满足 Vite 要求 |
| npm | 11.8.0 | registry `registry.npmjs.org` 可达（PONG 1627ms） |
| pnpm | 10.32.1 | 备用 |
| Python | 3.12.9（D:\Python）、3.11.15（uv 托管）、3.14.9（hermes 内置） | 指南要求 3.11+，全部满足 |
| uv | 0.12.18 | 用于后端 venv 管理与依赖锁定 |
| git | 2.56.1 | 当前项目**尚未初始化 git 仓库** |
| 磁盘 | E: 389G 可用；C: 32G 可用 | 项目在 E:，node_modules/venv 落 E:，无压力 |
| 端口 | 3000/5173/8000/8080/4173 均空闲 | 前端 5173 + 后端 8000 无冲突 |

**Python 选择：** 后端 venv 用 `uv` + **Python 3.12.9**（D:\Python 已装，指南要求 3.11+，3.12 是 FastAPI/Pydantic v2/Watchdog 兼容性最佳且已就绪的版本）。

**包管理器选择：** 前端用 **npm**（11.8.0，兼容性最稳）；后端用 **uv**（创建 venv + 生成 lockfile，解决 pip 多版本混乱问题）。

---

## 2. 项目目录现状

```
E:\Desktop\The_knowledge_garden\
├── IDEA.md                          # MVP 定稿理念
├── KnowledgeGarden_ProjectKit\
│   ├── README.md
│   ├── agent\Local_Agent_Execution_Prompt.md   # 本地 Agent 执行提示词
│   └── docs\KnowledgeGarden_Development_Guide.md # 长期开发基线（649 行，权威）
└── TKG-0.1\                         # 现有 V2.6 单文件 HTML 原型
    ├── KnowledgeGarden_V2.6_ChangeLog.md
    ├── KnowledgeGarden_V2.6_Design_Spec.md
    ├── KnowledgeGarden_V2.6_Test_Report.md
    └── KnowledgeGarden_v2.6_MultiPerspective.html  # 1891 行 / 124KB
```

**TKG-0.1 原型盘点（完整读完后）：**
- 技术形态：单文件 HTML + 自定义 SVG 图谱渲染 + Tailwind CDN + Google Fonts + localStorage 持久化。
- 数据模型：`node {id, title, englishName, domainId, parentId, stage, tags[], relations[](未类型化), content}`；6 个领域（all + 5 实际领域）。
- 数据规模：39 个种子词条 + 5 个领域。
- 功能清单：知识宇宙 / 分类树 / 局部网络（1-2 阶）三视图；领域导航（桌面+移动）；搜索（`/` 快捷键）；右侧详情抽屉（标题/英文名/领域/阶段/简介/标签/关联跳转/收藏/编辑/移除/Agent 整理/局部聚焦）；添加/编辑模态框；待整理队列（Inbox + AI Review，通过/驳回）；收藏；精简列表；标签过滤；Agent 日志；双语切换（中/EN）；深浅主题；节点拖拽+缩放+平移+物理动画；跨领域关联开关；聚焦开关；键盘可达性；布局持久化（含 V2.5 迁移）。

这些是**必须保留的功能资产**，迁移到新架构时逐项保留。

---

## 3. 计划采用的依赖及版本

### 前端（frontend/）
| 依赖 | 用途 | 计划版本 |
|---|---|---|
| React | UI 框架 | 18.x（稳定 LTS） |
| TypeScript | 严格类型（strict: true） | 5.x |
| Vite | 构建/开发服务器 | 6.x |
| Tailwind CSS | 样式 | 4.x（@tailwindcss/vite 插件） |
| Cytoscape.js | 图谱引擎（替代 0.1 自定义 SVG） | 3.x |
| cytoscape-dagre | 树状层级布局 | 最新 |
| Zustand | 全局状态管理 | 5.x |
| lucide-react | 图标（节点 Icon + UI） | 最新 |

> **暂缓引入**（指南技术栈中列出，但 Phase 1 非必需）：shadcn/ui（Phase 3 审核/设置界面再引入）、TanStack Query（Phase 4 搜索缓存再引入）。当前用轻量 fetch + Zustand 即可，避免过度工程。此非架构偏离，仅排期后移。

### 后端（backend/）
| 依赖 | 用途 | 计划版本 |
|---|---|---|
| fastapi | Web 框架 | 0.115+ |
| uvicorn[standard] | ASGI 服务器 | 最新 |
| pydantic | 请求/响应 Schema（v2，随 fastapi） | 2.x |

> **Phase 1 不引入** watchdog / PyYAML / SQLite FTS5（属 Phase 2），保持 Phase 1 精简。venv 由 uv 创建，生成 `requirements.txt` + lock。

---

## 4. 前后端启动方案

- **后端**：`backend/` 内 `uv venv` + `uv pip install -r requirements.txt`，`uvicorn main:app --host 127.0.0.1 --port 8000 --reload`。仅绑定 127.0.0.1（指南强制）。
- **前端**：`frontend/` 内 `npm install`，`npm run dev` → Vite 默认 5173。开发期通过 Vite proxy 将 `/api` 转发到 `http://127.0.0.1:8000`，避免 CORS。
- **生产/预览**：`npm run build` 产物 + FastAPI 静态托管（Phase 5 才正式做，Phase 1 以 dev 模式验收）。

---

## 5. 数据库与知识库路径方案

- **Phase 1**：无 SQLite、无 Markdown（属 Phase 2）。模拟数据由后端从 `data/seed/domains.json` + `data/seed/nodes.json` 加载（数据已从 0.1 种子节点移植），前端增删改通过 REST 写回内存并原子写回 seed JSON（临时方案，重启后保留），明确标记为「Phase 2 将迁移到 Markdown 权威源 + SQLite 索引」。
- **路径约定**：项目根 `data/`（config/、seed/、pending/、inbox/、index/、logs/），与指南 §5 结构一致。知识库路径可配置（Phase 2 落地 `.env` 的 `KG_DATA_DIR`）。

---

## 6. 主要风险

| 风险 | 等级 | 应对 |
|---|---|---|
| **0.1 视觉/交互细节无法 1:1 用 Cytoscape 复刻**（自定义 SVG 物理动画、hub 放大进入、渐进标签） | 中 | 保留视觉身份（领域色、节点形状、hub 概念、三视图），交互语义等价；差异写入 ADR-001 并知会 |
| **Tailwind v4 + Vite 首次搭建的配置踩坑** | 低 | 用官方 @tailwindcss/vite 插件，最简配置 |
| **cytoscape-dagre 树布局与 0.1 手写树布局观感差异** | 低 | 树视图优先用 dagre；若观感差异大，移植 0.1 的 `computeLayout` 算法为 TS 模块 + preset 布局 |
| **npm 安装慢/被墙** | 低 | registry 已验证可达；失败时切 pnpm 或淘宝镜像 |
| **范围蔓延**：试图一次搬完全部 0.1 功能 | 中 | 用待决策事项 2 明确 Phase 1 边界，超界功能显式延后 |

---

## 7. 分阶段任务与验收方式

| 阶段 | 任务 | 验收方式 |
|---|---|---|
| **Phase 0（本次）** | 环境勘察、架构图、数据模型、API 草案、ADR、目录结构 | 本报告 + ADR 齐备，与指南一致，偏离已记录 |
| **Phase 1（本次）** | React/Vite 项目；FastAPI 服务；领域导航；Cytoscape Adapter；三视图（宇宙/树/局部网络）；详情卡；搜索；添加入口；模拟数据 | 实际启动前后端，验证领域切换、展开/收缩、局部网络往返、详情卡、节点视觉（仅文字+Icon） |
| Phase 2 | Frontmatter Schema、MD 解析/读写、SQLite+FTS5、Watchdog、SSE、重建索引 | 外部编辑器改 MD，页面免重启同步 |
| Phase 3 | AI Provider、结构化输出、Proposal、Review UI、安全入库 | 输入词条→Proposal→批准→MD→图谱更新 |
| Phase 4 | 全文/别名搜索、编辑、分类移动、关系维护、Inbox、操作记录 | 可查/编/移/维护，跨领域关系不失效 |
| Phase 5 | Windows 启动脚本、生产构建、静态托管、日志、备份、README、测试 | 干净环境按文档可启动，知识库可独立迁移 |

---

## 8. 待决策事项（需 Rex 确认）

见正文对话中的 3 个问题：
1. **版本文件夹策略**：Phase 0+1 成果放新建 `TKG-0.2`，还是原地重构 `TKG-0.1`？
2. **Phase 1 功能保留范围**：0.1 的额外功能（收藏/列表/标签过滤/审核队列/Agent 日志等）本次全搬，还是按指南延后到 Phase 3/4？
3. **是否初始化 Git**：文件夹版本之外是否再加 Git 历史辅助长期维护。

---

## 9. 架构图（简）

```
┌───────────────────────────────────────────────┐
│  React + TS + Vite 前端 (5173)                  │
│  Header(领域导航/搜索/添加入口/主题/双语)        │
│  ┌─ GraphCanvas ─┐  ┌─ DetailCard ─┐           │
│  │ GraphAdapter  │  │  词条详情     │           │
│  │ (封装 Cytoscape)│  │  关联/收藏/编辑│          │
│  └───────┬───────┘  └──────────────┘           │
│        Zustand store (GraphDTO, 不依赖 cytoscape)│
└──────────┼────────────────────────────────────┘
           │ REST /api/*  (Vite proxy → 8000)
┌──────────▼────────────────────────────────────┐
│  FastAPI 后端 (127.0.0.1:8000)                  │
│  /api/domains  /api/graph/{domain}             │
│  /api/graph/node/{id}  /api/knowledge/*        │
│  服务层(内存) ← data/seed/*.json (Phase1 临时)  │
└───────────────────────────────────────────────┘
```

（Phase 2 起：Markdown 为权威源，Watchdog 监听，SQLite 为可重建索引。）
