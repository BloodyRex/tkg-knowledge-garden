# Phase 3 执行提示词｜必要缺陷修复与桌面化准备

你正在接手 TKG（万物知识图谱）。请先阅读项目根目录、`docs/` 中的开发指南、ADR、Markdown Frontmatter、Repository、数据存储和 API 规范，并以**当前工作区代码**为最终事实依据。整体范围遵循 `开发路线总计划\_最终调整版.md`。

## 0\. 本阶段目标

将 Phase 3 合并为一次性修复：只处理已确认的数据一致性缺陷、基础交互可靠性问题，以及 Phase 4/Phase 5 明确依赖的轻量工程准备。完成后停止扩展，进入 Phase 4。

**不要把本提示词当作全面重构任务。先核对代码，再最小化实施。** 如果当前代码已修复某项，提供证据并跳过，不要重复改写。

## 1\. 先核对基线

1. 检查 Git 状态和未提交改动，不覆盖用户工作。
2. 核对实际目录/函数签名，尤其 `backend/app/api.py`、`store.py`、`repository.py`、`schemas.py`、`config.py`，以及 `frontend/src/components/AddEditModal.tsx`、`QueueDrawer.tsx`、`DetailCard.tsx`、`frontend/src/store.ts`。
3. 已确认前端 `tsconfig.json` 有 `strict: true`、`package-lock.json` 存在、`npm run build` 已配置。不得把这些误报成待办；不要重做前端依赖锁定。
4. 后端已有 smoke / acceptance / Phase 2A 测试；不应声称项目完全没有测试。
5. 如当前代码与以下描述不一致，以当前代码为准，记录差异后继续完成仍然适用的任务。

## 2\. P0 必须完成

### 2.1 父节点与领域约束（后端强校验）

重点检查 `Store.create\_node()`、`Store.update\_node()` 和对应 API。

* 创建节点：领域必须存在；`parentId` 非空时，父节点必须存在且与子节点同领域。
* 更新节点：按更新后的最终状态验证领域、父节点存在性、同领域关系及父级环。
* 更新领域但保留旧父级造成跨领域时，拒绝写入并返回清晰的 400 错误。
* `relations` 引用节点必须存在，不能指向自身。若现有数据包含合法特殊约定，先报告并兼容，不得静默清洗。
* 校验逻辑放在 Store/业务层，不能只依赖前端。

### 2.2 修复显式清空 parentId

当前审查发现 API 使用 `model\_dump(exclude\_none=True)`，Store 更新又忽略 None，可能导致 `parentId: null` 被当作未提交字段。

* 区分字段未提交与显式传 null。
* 使用 `model\_fields\_set`、`exclude\_unset=True` 或等价机制。
* 仅当 parentId 被明确提交为 null 时清除父级；不要意外清空其他可空字段。
* 增加 API 测试：先建立父子节点，再 PUT `{"parentId": null}`；验证响应、Store 状态及重新加载 Markdown 后 parentId 均为空。

### 2.3 写入失败时保持内存与磁盘一致

检查 create/update/delete 及队列操作的修改顺序。

* Repository 持久化失败时，操作前内存状态必须保持不变。
* 优先构造候选状态，持久化成功后再提交内存状态；或使用可靠快照回滚。
* 至少覆盖 create、update、delete 的失败场景，使用可注入失败的 Repository 或 monkeypatch。
* 重点检查队列 approve：不能出现“节点创建已落盘，但队列删除失败，队列仍保留，用户重试又创建重复节点”的不一致。尽可能将相关写入设计成可恢复的一致流程；不要宣称跨多个文件已具备数据库事务，除非确实实现。
* 不重写整个 Repository，不引入 SQLite。

### 2.4 新增/编辑表单可靠性

在 `AddEditModal.tsx` 检查新增、编辑和送审：

* 增加 pending 状态和重复提交保护。
* API 失败要显示明确、可理解的错误信息；失败时保留用户输入且不关闭弹窗。
* 成功后才关闭弹窗。
* 请求期间禁用会造成重复请求的按钮；明确处理提交中关闭弹窗的行为。
* 对标题等必填字段做 trim 和校验；正文是否必填按现有数据约定，不擅自改变模型。

### 2.5 待整理队列操作可靠性

在 `QueueDrawer.tsx` 与相关 store action 检查快速收集、批准、驳回：

* 对单条队列项增加 pending 锁，防止同一条目重复操作。
* 快速收集具备最小输入校验和提交中状态。
* 失败时展示错误，不提前移除队列项、不清空用户输入。
* 成功后维持现有交互，不扩建 Review 中心。

### 2.6 移除虚假的 Agent 演示行为

检查 `DetailCard.tsx` 中只显示“演示记录已生成”之类假操作的入口。Phase 3 不实现 AI；应隐藏该入口或明确禁用并标注尚未开放。不得误导用户认为真实 Agent 已运行。

### 2.7 完整备份

检查 `scripts/backup.bat` 和后端备份能力。

* 备份必须包含 Markdown 权威知识文件（如 `data/knowledge/`）、领域数据、队列数据和必要元数据。
* 优先调用/复用后端现有备份机制，避免 JSON 与 Markdown 两套备份逻辑。
* 在临时数据目录中验证备份包内容及恢复可用性；不得覆盖正式用户数据。

### 2.8 数据目录环境化

检查 `backend/app/config.py`。

* 增加明确的数据目录环境变量，建议 `KG\_DATA\_DIR`。
* 开发环境默认行为保持兼容（可继续使用项目内 data 目录）。
* 路径解析必须可靠，确保 Markdown、领域、队列、备份均使用同一数据根目录。
* 为生产桌面版预留由启动器传入用户数据目录的能力。
* 不在本阶段实现桌面安装目录迁移 UI。

### 2.9 启动流程的必要准备

检查 `scripts/start.bat`。

* 保持本地开发启动简单可用，不要误把 Vite dev server 用作最终生产启动方式。
* 明确后端可接收 host/port/data-dir 等启动配置；生产桌面版后续由 Phase 5 管理进程。
* 不在 Phase 3 实现完整 Tauri/Electron 启动器。

## 3\. P1 轻量工程准备

### 3.1 FastAPI Store 生命周期

如当前仍使用 `api.py` 的全局惰性 `\_STORE`，迁移为 FastAPI lifespan 初始化并存入 `app.state.store`，路由通过依赖或 request.app.state 访问。保持现有单进程本地应用模型，不做多 worker 共享状态架构。

### 3.2 就绪检查

增加简单 `/readyz`：Store 和必要数据初始化成功后返回成功；尚未就绪或初始化失败时返回非成功状态。保留现有 `/api/health`。`/livez` 不是本阶段必做。

### 3.3 基础日志

增加标准 Python logging，至少覆盖应用启动、数据目录、关键存储错误和未处理异常。禁止记录 API Key 或完整敏感请求内容。不引入 Sentry、structlog、复杂日志轮转。

### 3.4 Markdown schema version

在 frontmatter 兼容性允许时增加 `schema\_version: 1`。旧文件缺失字段必须继续读取；只有 schema 真实变化时才需要迁移。不要建立复杂迁移框架，也不要无理由重写全部 Markdown 文件。

### 3.5 Python 依赖锁定

项目若采用 uv，生成并提交 `uv.lock`，并验证 `uv sync --frozen`；若实际工具链不是 uv，选择与现有环境匹配的锁定方式并说明。前端继续使用已有 `package-lock.json` 和 `npm ci`。

### 3.6 轻量 CI 与前端关键测试

* 新增轻量 GitHub Actions：安装 Python 依赖并运行相关后端测试；Node 使用 `npm ci`，执行 `npm run build`。
* 只在成本较低时补充表单/队列关键交互单元测试；不要引入大型 E2E 框架。
* 若仓库没有 `.github/workflows`，再新增；若已有则扩展而不是重复创建。

## 4\. 明确禁止

* 不修改图谱力学、共享坐标、径向层级距离、节点间距、布局和视觉表现。
* 不拆分 `GraphAdapter.ts` / `graphEngine.ts`，不全面重构 Zustand。
* 不引入 SQLite、FTS5、Watchdog、SSE、Redis、向量数据库。
* 不合并 `migrate\_to\_markdown.py` 与 `build\_0.5.py`，它们职责不同。
* 不把 `strict: true`、现有 package-lock 或现有 npm build 当作缺失项。
* 不进行全量历史测试重跑，不污染正式知识库。

## 5\. 执行与测试

先输出简短实施清单，然后直接执行，不等待逐项批准。每项先确认是否仍存在，再修改。

使用隔离临时数据目录。至少执行：

1. 后端父级存在/同领域/环/关系引用校验测试；
2. 显式清空 parentId API + Markdown reload 测试；
3. create/update/delete 持久化失败回滚测试；
4. 队列 approve/reject/quick-add 成功与失败路径测试；
5. 新增/编辑失败保留输入、重复提交锁的验证；
6. 备份包含 Markdown 权威文件的验证；
7. `/readyz` 与 `KG\_DATA\_DIR` 路径验证（如实施）；
8. 后端相关 pytest；
9. 前端 `npm run build`；
10. 应用启动、图谱加载的最小冒烟。

只重跑受本次修改影响的测试。报告命令、结果和未执行项目，不得虚报通过。

## 6\. 完成报告

报告：修改文件清单、每项缺陷的修复方式、测试命令与实际结果、数据格式/迁移影响、已知未修复问题、Git commit（若适用）。明确给出“Phase 3 完成，可进入 Phase 4”或列出具体阻塞项。完成后停止，不要自行开展图谱深度优化。

