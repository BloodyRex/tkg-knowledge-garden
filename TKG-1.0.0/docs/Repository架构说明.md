# Repository 架构说明

## 定位

Repository 是**数据访问抽象**，隔离存储实现与业务逻辑。`store.py`（CRUD/搜索/导入导出/备份）和前端只依赖 Repository 接口，不关心底层是 JSON 还是 Markdown。

## 接口（四个方法）

```python
class Repository(ABC):
    def load_nodes(self) -> list[dict]        # 读全部知识节点
    def save_nodes(self, nodes: list[dict]) -> None   # 写全部知识节点
    def load_queue(self) -> list[dict]        # 读待整理/审核队列
    def save_queue(self, queue: list[dict]) -> None   # 写队列
```

## 两个实现

| 实现 | 节点存储 | 队列存储 | 用途 |
|---|---|---|---|
| `JsonRepository` | `data/nodes.json`（版本化） | `data/queue.json` | 旧数据、回退 |
| `MarkdownRepository` | `data/knowledge/nodes/*.md`（权威源） | `data/queue.json`（JSON，非权威的待办状态） | **当前默认** |

## 关键设计

- **原子写**：共享 `_atomic_write`（临时文件 + `os.replace`），失败抛 `RepositoryError`，由 FastAPI 全局异常处理器转为 HTTP 500，前端显示明确错误，**不静默丢数据**。
- **Markdown 全量同步**：`save_nodes` 原子写每个节点的 `.md`，并删除不在列表中的 `.md`（即被删除的节点）。每文件原子，全库非事务（Phase 2B 用 SQLite 索引 + 增量写优化）。
- **解析失败即报错**：非法 YAML 抛带文件名的 `RepositoryError`，加载中止，**绝不静默清空**。
- **队列仍是 JSON**：队列是待办工作流状态，不是权威知识，保持 JSON 不影响「Markdown 是知识权威源」的架构原则。

## 未来扩展

- Phase 2B：SQLite + FTS5 作为可重建索引（读 Markdown 全量重建，不改权威源）。
- Phase 2C：Watchdog 监听 `data/knowledge/` 变化，防抖合并事件，变更后重建索引并 SSE 通知。
- 替换存储只需新增一个实现四方法的 Repository，`store.py` 与前端零改动。
