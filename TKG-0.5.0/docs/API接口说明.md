# API 接口说明

基础地址：`http://127.0.0.1:8000/api`。交互式文档：`http://127.0.0.1:8000/docs`。
（0.4 的 API 接口与 0.3 完全一致，仅底层存储由 JSON 换为 Markdown。）

## 知识词条

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/nodes?domain=all` | 词条列表（可按领域过滤） |
| GET | `/knowledge/{id}` | 单个词条 |
| GET | `/knowledge/search?q=` | 搜索（标题/英文名/标签） |
| POST | `/knowledge` | 新建（title/englishName/domainId/parentId/tags/relations/content） |
| PUT | `/knowledge/{id}` | 编辑（部分字段；父级环校验，非法返回 400） |
| DELETE | `/knowledge/{id}` | 删除（子节点提升为根、清理关系） |

## 领域与图谱

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/domains` | 领域列表 |
| GET | `/graph/{domain_id}` | 领域图谱（节点+边） |
| GET | `/health` | 健康检查 |

## 队列

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/queue` | 队列列表 |
| POST | `/queue` | 新增队列项 |
| POST | `/queue/{id}/approve` | 审核通过 → 生成词条 |
| POST | `/queue/{id}/reject` | 驳回 |

## 导入 / 导出 / 备份

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/export` | 导出完整 JSON（交换格式） |
| POST | `/import` | 导入 JSON（校验+修复，非法不改数据） |
| POST | `/backup` | 创建备份（唯一名） |
| GET | `/backups` | 备份列表 |
| POST | `/backups/{name}/restore` | 恢复（自动先备份当前数据） |

## 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/system/reset` | 恢复到启动时快照 |

## 错误返回

统一 `{"detail": "..."}`：`400` 参数/导入/父级环错误，`404` 资源不存在，`500` 存储读写失败（`RepositoryError`）。
