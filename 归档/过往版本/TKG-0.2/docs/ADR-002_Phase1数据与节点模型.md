# ADR-002：Phase 1 数据存储与节点类型模型

**状态：** 提议（待批准）
**日期：** 2026-11-24

## 决策 1：Phase 1 数据存储为「后端内存 + seed JSON」，Markdown/SQLite 延后

- Phase 1 无 Markdown、无 SQLite、无 Watchdog（指南 Phase 2 交付）。
- 模拟数据存 `data/seed/domains.json` + `data/seed/nodes.json`（由 0.1 种子节点移植）。
- 后端启动时加载进内存，通过 REST 对外提供；前端增删改经后端，原子写回 seed JSON 以在重启后保留（临时方案）。
- **明确标注**：此 JSON 不是权威源，Phase 2 将迁移到「Markdown 权威源 + SQLite 可重建索引」，届时 seed JSON 废弃或转为初始化样例。

## 决策 2：节点类型在加载时推断，不重写种子数据

- 0.1 节点无显式 category/concept 区分，只有 `domainId` + `parentId` 层级。
- 指南要求 `node_type ∈ {domain, category, concept}`。
- Phase 1 在加载时**推断**（不修改种子数据）：
  - 领域 hub → `domain`
  - 有子节点的词条 → `category`
  - 叶子词条 → `concept`
- Phase 2 Frontmatter 落地时，`type` 字段进入 Markdown，推断逻辑废弃。
- 分类父子关系仍由 `parentId` 表达；`relations[]` 仍为未类型化关联（0.1 语义），Phase 4 再迁移为带类型的 `KnowledgeRelation`。

## 收益 / 风险

- **收益：** 不改动 0.1 已定稿的数据结构，直接复用其种子数据，最大化「保留 0.1 功能」；type 推断与指南模型对齐。
- **风险：** 推断出的 category/concept 边界可能与用户心智有出入（如「光合作用」既有子节点又是概念）。Phase 2 以显式 Frontmatter 字段取代，Phase 1 仅用于渲染视觉层级。
