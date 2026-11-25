# Markdown 存储迁移建议（Phase 2）

当前（0.3）数据存于 `data/nodes.json`（版本化 JSON），经 `Repository` 抽象访问。下一阶段切换到「Markdown 权威源 + SQLite 索引」时，建议如下，**前端与业务层无需改动**。

## 1. 新增 MarkdownRepository

实现 `backend/app/repository.py` 的 `Repository` 接口，把四个方法改为读写 Markdown 文件：

- `load_nodes()`：扫描知识库目录，解析每个 `.md` 的 Frontmatter + 正文，合并为 node dict 列表。
- `save_nodes()`：全量写入模式可先做「每次变更写单个 MD」；更稳妥是先按 ID 定位文件、原子替换该文件，其余不变。
- 队列（pending/proposal）同理映射到 `pending/*.md` 或独立 JSON，按接口返回。

## 2. 目录结构（参考开发指南 §5）

```
data/
├── domains.json            # 领域（保持不变）
├── knowledge/              # Markdown 权威源（新）
│   ├── natural-science/
│   │   ├── _category.md
│   │   └── trans-fatty-acids.md
│   └── ...
├── pending/                # AI 待审核 Proposal
├── inbox/                  # 快速收集
└── index/knowledge.db      # SQLite + FTS5（可重建）
```

## 3. Frontmatter 与现有字段映射

现有 node 字段 → Frontmatter（参考开发指南 §4.4）：

| node 字段 | Frontmatter |
|---|---|
| id | `id`（保持稳定，绝不改） |
| title / englishName | `name` / `english_name` |
| domainId | `domain_id` |
| parentId | `parent_id` |
| tags | `tags` |
| relations | `relations`（target_id + type） |
| content | 正文 |
| stage | 可丢弃或作为 tag |

## 4. 迁移步骤（一次性脚本）

1. 备份 `data/nodes.json`（或直接读它作为源）。
2. 脚本把每个 node 转成 `.md`（Frontmatter + 正文），文件名用 slug，ID 写入 Frontmatter。
3. 保留 `data/nodes.json` 作为回退，验证 Markdown 解析与图谱一致后删除。
4. 切换 `api.py` 中 `_store()` 的 `JsonRepository` → `MarkdownRepository`。

## 5. 索引与监听（后续）

- SQLite + FTS5 从 Markdown 全量重建，仅作可重建缓存。
- Watchdog 监听知识库目录，防抖 + 合并事件 + 过滤编辑器临时文件，变更后重建索引并广播（SSE/WebSocket）。
- 解析失败保留最后一次有效索引并报告错误，不静默丢数据。

## 6. 现在即可受益的设计

- 业务层（store.py）已与存储解耦，只依赖 `Repository` 的四个方法。
- 数据文件已带版本号（`{"version":1,...}`），未来格式升级可据此迁移。
- 词条 ID 稳定唯一（`n-` + uuid），移动/重命名文件不破坏关系。
