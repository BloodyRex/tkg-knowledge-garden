# API 接口说明

基础地址：`http://127.0.0.1:8000/api`。交互式文档：`http://127.0.0.1:8000/docs`。

## 知识词条

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/nodes?domain=all` | 获取词条列表（可按领域过滤） |
| GET | `/knowledge/{id}` | 获取单个词条 |
| GET | `/knowledge/search?q=` | 搜索（标题/英文名/标签，中英文均支持） |
| POST | `/knowledge` | 新建词条（body 含 title/englishName/domainId/parentId/tags/relations/content） |
| PUT | `/knowledge/{id}` | 编辑词条（部分字段更新） |
| DELETE | `/knowledge/{id}` | 删除词条（子节点提升为根、清理关系引用） |

## 领域与图谱

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/domains` | 领域列表 |
| GET | `/graph/{domain_id}` | 某领域图谱（节点+边，服务端组装） |
| GET | `/health` | 健康检查（节点/领域/队列数量） |

## 队列（待整理 / 审核）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/queue` | 队列列表 |
| POST | `/queue` | 新增队列项（inbox / proposal） |
| POST | `/queue/{id}/approve` | 审核通过 → 生成词条 |
| POST | `/queue/{id}/reject` | 驳回 |

## 导入 / 导出 / 备份（本阶段新增）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/export` | 导出完整 JSON（domains + nodes + queue） |
| POST | `/import` | 导入 JSON（校验+修复，非法输入不改动现有数据） |
| POST | `/backup` | 创建备份快照，返回备份名 |
| GET | `/backups` | 备份列表（新→旧） |
| POST | `/backups/{name}/restore` | 从指定备份恢复 |

## 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/system/reset` | 恢复到本次启动时的快照 |

## 导出 / 导入格式

```json
{
  "app": "knowledge-garden",
  "version": 1,
  "exported_at": "2026-11-24T...",
  "domains": [{"id": "...", "label": "...", "color": "#..."}],
  "nodes": [{"id": "...", "title": "...", "englishName": "...", "domainId": "...", "parentId": "...", "stage": "...", "tags": [], "relations": [], "content": "..."}],
  "queue": [{"id": "...", "kind": "inbox", "title": "...", ...}]
}
```

## 错误返回

统一格式 `{"detail": "..."}`：
- `400`：参数/导入格式错误（如缺少 nodes、词条缺 id/title）。
- `404`：资源不存在（词条/队列/备份）。
- `500`：数据文件读写失败（`RepositoryError`，附具体文件与原因）。
