# Phase 1 验收报告 — Knowledge Garden 0.2

**日期：** 2026-11-24
**范围：** 基础图谱（前端主布局、领域导航、搜索/添加入口、Cytoscape Adapter、三视图、详情卡、模拟数据、FastAPI 基础服务与前后端通信），并完整移植 0.1 功能。

---

## 1. 已完成

### 后端（backend/，FastAPI + Pydantic）
| 文件 | 内容 |
|---|---|
| `app/main.py` | FastAPI 应用，CORS（仅 127.0.0.1:5173 dev 来源），挂载路由 |
| `app/config.py` | 路径解析、host/port、dev 来源 |
| `app/schemas.py` | Pydantic 请求/响应 Schema（Domain/KnowledgeNode/GraphNode/GraphEdge/QueueItem…） |
| `app/store.py` | 内存 Store：JSON 原子读写、CRUD、搜索、队列 approve/reject、reset 快照 |
| `app/api.py` | REST 路由：domains/nodes/graph/knowledge(CRUD)/search/queue/system-reset |
| `tests/smoke_api.py` | API 冒烟测试脚本（urllib，UTF-8 安全） |

### 前端（frontend/，React + TS + Vite + Tailwind v4 + Cytoscape + Zustand）
| 文件 | 内容 |
|---|---|
| `graph/graphEngine.ts` | **纯业务层（无 Cytoscape）**：可见性过滤、三视图布局算法（移植 0.1）、边构建、Graph DTO 输出 |
| `graph/GraphAdapter.ts` | **Cytoscape 唯一封装**：样式、事件、拖拽、缩放、ResizeObserver，业务层只传 DTO |
| `store.ts` | Zustand 全局状态 + 数据动作（增删改/审核/收藏/主题/双语） |
| `components/` | Header、ViewControls、GraphCanvas、DetailCard、AddEditModal、QueueDrawer、ListView、Toast、icons |
| `api.ts` / `i18n.ts` / `types.ts` | fetch 客户端、中英文案、共享类型 |

### 数据
- `data/config/domains.json`（6 领域）、`data/seed/nodes.json`（39 词条）、`data/seed/queue.json`（2 项），由 `scripts/extract_seed.mjs` 从 0.1 原型提取生成（可重复执行重置）。

### 文档
- `docs/Phase0_勘察报告.md`、`ADR-001`、`ADR-002`、`README.md`、`scripts/start-dev.bat`。

## 2. 运行方式

```bash
# 后端
cd backend && .venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# 前端
cd frontend && npm run dev     # http://localhost:5173（/api 代理到 8000）
```
或双击 `scripts/start-dev.bat`。API 文档 http://127.0.0.1:8000/docs。

## 3. 测试结果

**后端 API 冒烟测试**（`tests/smoke_api.py`，真实 HTTP 请求）：
- health 200（39 nodes / 6 domains / 2 queue）✅
- 中文搜索「光合」→ [光合作用, 叶绿素]；「trans」→ 3 条 ✅
- POST 创建 201、DELETE 204、queue approve（q-1 → 新节点）200、reject 后队列更新 ✅

**前端生产构建**：`tsc --noEmit`（strict）+ `vite build` 通过，49 模块，产物 639KB（含 Cytoscape，可后续 code-split）。

**真实浏览器验收**（headless Chromium，连接真实前后端）：
| 验收项 | 结果 |
|---|---|
| 宇宙视图渲染（5 领域 hub + 39 节点） | ✅ 摘要「39 个知识节点」 |
| 领域切换（点「自然科学」→ 分类树） | ✅ 摘要「15 个知识节点」 |
| 精简列表 | ✅ 15 张卡片 |
| 点击卡片 → 右侧详情卡 | ✅ 标题「反式脂肪酸 (Trans fatty acids)」 |
| 局部网络模式 | ✅ 摘要「5 个知识节点」（反式脂肪酸 1 阶） |
| 节点仅文字 + Icon，无图片 | ✅ |

## 4. 人工验收步骤

1. 启动前后端，打开 http://localhost:5173。
2. 在「知识宇宙」看到 5 个彩色领域 hub 与环绕节点；点击 hub 或顶栏领域切换进入「分类树」。
3. 树视图中点击带 +/− 的节点控件展开/收缩分支；拖动节点、滚轮缩放、拖画布平移。
4. 点击任意节点，右侧详情卡显示简介/标签/关联节点；点「聚焦局部网络 →」进入局部网络，切换 1 阶/2 阶。
5. 「添加词条」新增一条 → 图谱出现新节点；「待整理」抽屉暂存 → 审核入库 → 节点写入。
6. 切换中/EN、深浅主题、搜索过滤、标签过滤、收藏。

## 5. 未完成事项（明确延后）

- hub 滚轮放大自动进入领域（改为点击进入，ADR-001 已记录）。
- 生产构建的 FastAPI 静态托管、Windows 一键启动（属 Phase 5）。
- 前端大包 code-splitting（639KB，含 Cytoscape）。
- shadcn/ui、TanStack Query（指南技术栈，延后到 Phase 3/4）。
- 后端 `/api/graph/{id}` 已实现但前端主要用 `/api/nodes` + 客户端计算（服务端懒加载属 Phase 4 性能优化）。
- 图节点标签在 EN 模式下仍显示中文（详情卡已双语，图谱节点标签双语延后）。

## 6. 风险与决策（需 Rex 确认）

1. **版本文件夹**（已按推荐默认执行）：Phase 0+1 落 `TKG-0.2`，`TKG-0.1` 冻结为设计参考。若需原地重构可告知。
2. **Phase 1 功能范围**（已按推荐默认执行）：完整移植 0.1 全部前端功能，而非仅指南最小范围。
3. **Git**：已 `git init`（.gitignore 就绪），**尚未提交**。是否提交、是否用 Git 历史配合文件夹版本，请指示。
4. **npm 安装慢**（6 分钟）+ 2 个依赖安全告警（transitive），暂未 `npm audit fix --force`（可能破坏版本），建议后续单独评估。

## 7. 下一阶段计划（Phase 2）

Markdown 权威源 + Frontmatter Schema + Markdown/YAML 解析校验 + SQLite/FTS5 索引 +
Watchdog 文件监听 + SSE 通知 + 外部增删改移处理 + 全量索引重建 + 自定义知识库路径。
`data/seed/*.json` 临时数据层届时迁移到 Markdown。不提前跳阶段。
