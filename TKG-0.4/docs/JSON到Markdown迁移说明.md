# JSON → Markdown 迁移说明

## 何时需要

一次性从 TKG-0.3 的 JSON 数据迁移到 TKG-0.4 的 Markdown 权威源。已随 0.4 交付执行完毕，此处记录以便日后重建或迁移新数据。

## 命令

在项目根目录，用后端 venv 运行：

```bash
# 1. 预览（dry-run，不写文件）
backend\.venv\Scripts\python.exe scripts\migrate_to_markdown.py

# 2. 正式迁移
backend\.venv\Scripts\python.exe scripts\migrate_to_markdown.py --apply
```

## 流程（脚本内部）

1. 读取 `data/nodes.json`（版本化格式，兼容旧纯数组）。
2. **往返校验**：每个节点 `render` 成 Markdown → 再 `parse` 回来 → 逐字段比对（数量、ID、标题、英文名、领域、父级、关联、标签、阶段、正文）。不一致立即中止。
3. **自动备份**：`--apply` 前把 `nodes.json`/`queue.json`/`domains.json` 复制到 `data/backups/pre-migrate-<时间戳>/`。
4. **写入**：生成 `data/knowledge/nodes/<id>.md`（文件名 = ID）。
5. **磁盘重扫校验**：重新从磁盘读取全部 `.md` 再比对一次。
6. 全部一致才算成功；**任何一步不一致都中止，原始 JSON 永不删除**。

## 幂等性

文件名是稳定 ID，重复执行 `--apply` 会覆盖同名文件、不产生重复节点。原始 JSON 始终保留。

## 回滚

- **回退存储**：把 `backend/app/api.py` 中 `_store()` 的 `MarkdownRepository(...)` 换回 `JsonRepository(NODES_FILE, QUEUE_FILE)`。
- **数据回退**：从 `data/backups/pre-migrate-*/` 恢复 JSON，或重新运行迁移脚本从 JSON 重建 Markdown。
