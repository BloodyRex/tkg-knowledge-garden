# ADR-003：Markdown 作为唯一权威数据源

- **状态**：已批准（Phase 2A 实施）
- **日期**：2026-11-25

## 背景

TKG-0.3 采用 JSON 文件（`data/nodes.json`）存储知识词条，通过 `Repository` 抽象访问。Phase 2 开发指南要求「Markdown 是唯一权威知识数据源」，本 ADR 记录这一决策及其边界。

## 决策

1. **Markdown 文件是知识的唯一权威数据源**。每个知识节点对应一个独立 `.md` 文件（`data/knowledge/nodes/<id>.md`），YAML Frontmatter 承载全部元数据，Markdown 正文承载内容。
2. **JSON 仅作为数据交换格式**（导出/导入），不作为权威库；迁移是**一次性**的，运行期不做 Markdown/JSON 双写。
3. **SQLite 只能是可重建索引/缓存**（Phase 2B），不作为权威源。

## 理由

- **人类可读、可 diff、可外部编辑**：Markdown 天然适合用任何编辑器查看/修改/版本控制，符合「个人知识管理」的长期维护场景。
- **工具生态成熟**：YAML Frontmatter 是 Obsidian/Hugo/Jekyll 等事实标准，迁移成本低。
- **单一事实源**：避免 JSON 与 Markdown 双写导致的不一致和同步 bug。
- **稳定 ID**：文件名 = 永久 ID，改标题不改变 ID，关系不因重命名而断裂。

## 替代方案

| 方案 | 放弃原因 |
|---|---|
| 继续用 JSON 为权威源 | 不可 diff、外部编辑器不友好、长期维护差 |
| JSON + Markdown 双写 | 双源同步复杂，易不一致（本阶段明确禁止） |
| SQLite 为权威源 | 二进制不可 diff，违背「可重建索引」原则 |
| 数据库 + Markdown 混合权威 | 过度设计，MVP 不需要 |

## 收益 / 风险 / 迁移影响

- **收益**：外部可编辑、可版本控制、结构透明、未来 Watchdog 监听 Markdown 变化的自然载体。
- **风险**：全量 `save_nodes` 每次重写全部文件（O(n)），节点数很大时需优化为增量写（Phase 2B）；跨文件写非原子（每文件原子，全库非事务）。
- **迁移影响**：一次性迁移脚本 `scripts/migrate_to_markdown.py`（含 dry-run、往返校验、自动备份），原始 JSON 保留不删除。
