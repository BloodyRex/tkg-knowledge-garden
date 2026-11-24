# Knowledge Garden — 项目审查包说明

> 本包用于让其他模型（或人工）审查此项目。请先读本文档，再按"审查重点"逐项检查代码。

## 1. 项目简介

Knowledge Garden 是一个**本地优先、AI 辅助整理、人工审核入库、图谱驱动探索**的个人知识管理系统（MVP）。

核心循环：用户输入词条 → AI 生成分类/关联/简介建议（Proposal）→ 人工审核 → 写入 Markdown 知识库 → 图谱自动更新。

## 2. 当前状态

- **Phase 0（勘察与设计冻结）**：已完成。产出环境报告、ADR、目录结构。
- **Phase 1（基础图谱）**：已完成并通过真实浏览器验收。React+Vite+Cytoscape 前端 + FastAPI 后端，三视图（知识宇宙/分类树/局部网络）、详情卡、搜索、添加/审核、双语、主题、真力导向物理 + 呼吸动画 + 拖动联动 + 标签渐进显现。
- **Phase 2–5 未开始**：Markdown 权威源、SQLite/FTS5、Watchdog、AI Provider、生产交付等。

版本文件夹约定：`TKG-0.1` = 早期单文件 HTML 原型（已冻结，仅作设计参考）；`TKG-0.2` = 正式架构（当前代码）。重大节点后新建 `TKG-0.3`。

## 3. 目录结构（本包内容）

```
KnowledgeGarden_ProjectKit/
  docs/KnowledgeGarden_Development_Guide.md   ★ 权威开发基线（架构决策/数据规范/阶段验收，必读）
  agent/Local_Agent_Execution_Prompt.md       执行提示词（约束与纪律）
TKG-0.1/                                       0.1 原型（设计/视觉参考，功能被 0.2 继承）
  KnowledgeGarden_v2.6_MultiPerspective.html   ★ 单文件 HTML 原型（力导向/呼吸/标签/布局的原始实现）
  KnowledgeGarden_V2.6_Design_Spec.md          设计规格
TKG-0.2/                                       当前项目
  README.md / TODO.md
  docs/
    Phase0_勘察报告.md                         环境、依赖、风险、方案
    Phase1_验收报告.md                         已完成项、验收结果、延后项
    ADR-001_前端架构迁移.md                     SVG→Cytoscape 迁移决策
    ADR-002_Phase1数据与节点模型.md             临时 JSON 数据层 + 节点类型推断
  backend/                                      FastAPI + Pydantic（uv 管理 venv，Python 3.12）
    app/{main,config,schemas,store,api}.py
    tests/smoke_api.py
  frontend/                                     React 18 + TS(strict) + Vite 5 + Tailwind 4 + Cytoscape + Zustand
    src/
      graph/graphEngine.ts                     ★ 纯业务层（无 Cytoscape）：可见性/三视图布局/边构建 → Graph DTO
      graph/GraphAdapter.ts                    ★ Cytoscape 唯一封装：样式/力导向物理/呼吸/拖拽/缩放/标签
      store.ts / api.ts / i18n.ts / types.ts
      components/{Header,ViewControls,GraphCanvas,DetailCard,AddEditModal,QueueDrawer,ListView,Toast,icons}.tsx
  data/                                         种子数据（6 领域 / 39 词条 / 2 队列项，由 0.1 提取）
  scripts/{extract_seed.mjs, start-dev.bat}
```

## 4. 架构要点

- 前端 React+TS+Vite+Tailwind+Cytoscape，后端 FastAPI+Pydantic；前后端通过 REST `/api/*` 通信（Vite dev 代理）。
- **Cytoscape 严格封装**：`graphEngine.ts`（纯函数，输出 Graph DTO）与 `GraphAdapter.ts`（唯一 `import cytoscape` 处）分离，业务层不接触 Cytoscape 内部对象。
- 图谱 = 结构布局（`graphEngine` 计算基准坐标）+ 力导向物理（`GraphAdapter` 内斥力/弹簧/领域引力/阻尼）+ 呼吸动画，三者叠加。
- 数据：Phase 1 用 `data/seed/*.json` 临时层（内存 + 原子写回）；Phase 2 迁移到 Markdown 权威源 + SQLite 索引。
- 仅绑定 127.0.0.1；API Key 不入前端；修改类操作走人工审核。

## 5. 审查重点（建议逐项对照）

1. **架构合规**：是否遵循《开发指南》的不可变决策（React+FastAPI+Cytoscape、Hybrid 图谱、Review 入库、Markdown 权威源、稳定 ID、Cytoscape 封装等）。任何偏离是否在 ADR 中记录。
2. **Cytoscape 封装边界**：业务层是否零依赖 Cytoscape；`GraphAdapter` 是否是唯一触碰 `cy.*` 的文件。
3. **力导向物理正确性**（`GraphAdapter.ts`）：斥力/弹簧/引力/阻尼是否稳定（不震荡、快速收敛）；拖拽时邻居实时跟随（`motionActive` 在 drag 期间保持 true）；拖拽位置持久化；空闲停算。
4. **呼吸动画**：恒定屏幕像素幅度（`amp/zoom`）、`prefers-reduced-motion` 支持、拖动期间暂停、rAF 隐藏标签页行为。
5. **标签渐进显现**：三视图各自的 `min-zoomed-font-size` 阈值、选中/邻接节点常显、标签 pill 样式。
6. **数据正确性**：节点稳定唯一 ID、父分类以 ID 表达、同名不同概念、删除时子节点提升与关系清理。
7. **安全**：路径解析约束、原子写入、删除确认、API Key 不落前端/日志（Phase 1 尚无 AI，重点看预留边界）。
8. **性能**：默认只加载当前领域、渐进加载、力模拟每帧的复杂度（当前 ~40 节点 O(n²) 斥力，量大时需空间索引）。
9. **代码质量**：TS strict 通过、Pydantic 校验、模块拆分、测试覆盖。

## 6. 运行方式（如需实测）

```bash
# 后端（需 uv + Python 3.12；国内网络加 UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple）
cd TKG-0.2/backend
uv venv --python 3.12 && uv pip install -r requirements.txt
.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 前端
cd TKG-0.2/frontend
npm install && npm run dev     # http://localhost:5173
```

后端冒烟测试：`python backend/tests/smoke_api.py`（需后端已启动）。

## 7. 已知限制（Phase 1 明确延后）

- 无 Markdown/SQLite/Watchdog（Phase 2）；无真实 AI（Phase 3）。
- 图谱节点标签 EN 模式仍显示中文（详情卡已双语）。
- hub 滚轮放大进入领域未实现（改为点击进入）。
- 前端大包 645KB 未做 code-split。
- 力模拟 O(n²) 斥力，数百节点后需空间哈希/四叉树。
