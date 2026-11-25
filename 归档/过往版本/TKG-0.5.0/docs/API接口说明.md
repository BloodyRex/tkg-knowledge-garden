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


## AI 辅助（Phase 4）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/ai/status` | 是否已配置（不含密钥） |
| POST | `/api/ai/placement` | 领域/父节点/横向关联建议，返回前已对照真实候选校验 |
| POST | `/api/ai/fill` | 一键填充：`fields` 指定字段，一次返回领域/父级/关联/标签/英文名/简介 |
| POST | `/api/ai/describe` | `generate` / `expand` / `refine` 描述草稿 |

- 未配置或关闭 → `503`；鉴权失败/模型不存在/服务异常 → `502`；限流 → `429`；超时 → `504`。
- 请求体与响应字段见 `docs/Phase4_AI辅助交付报告.md`。
- 本组接口**不写库**：AI 只返回建议与草稿，写入仍走既有 `/api/knowledge` CRUD。

### 页面内配置（Phase 4 追加）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/ai/settings` | 读取配置；返回 `has_api_key` + 掩码 `api_key_hint`，**永不含完整密钥** |
| PUT | `/api/ai/settings` | 保存配置到 `<DATA_DIR>/config/ai.json`，**立即生效、无需重启** |
| GET | `/api/ai/models` | 拉取该服务商可用模型（`GET {base_url}/models`），供前端下拉点选 |
| POST | `/api/ai/test` | 连通性测试；可选请求体带表单值（不落盘）；恒返回 200 + `ok` 标志 |

`PUT` 语义：未提交字段保持不变；`api_key: ""` = 不修改；`clear_api_key: true` = 删除密钥。
优先级：**配置文件 > 环境变量 > 厂商预设**。
