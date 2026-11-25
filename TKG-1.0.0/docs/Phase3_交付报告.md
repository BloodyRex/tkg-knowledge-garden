# Phase 3 交付报告｜必要缺陷修复与桌面化准备

日期：2026-11-25
基线：TKG-0.5.0（含 0.5.1 二级分支、0.5.2 层级径向带）
范围：`开发路线总计划_最终调整版.md` §4；未做计划外重构。

## 一、修改文件清单

### 后端
| 文件 | 改动 |
|---|---|
| `backend/app/config.py` | `KG_DATA_DIR` / `KG_HOST` / `KG_PORT` / `KG_LOG_LEVEL` 环境变量；所有数据路径由同一 `DATA_DIR` 派生 |
| `backend/app/store.py` | 新增业务校验 `_validate_node`；写操作改为「先落盘再提交内存」；approve 增加跨文件补偿；备份纳入 Markdown + manifest；restore 优先读 Markdown |
| `backend/app/api.py` | Store 改由 `app.state` 取用；更新接口用 `model_fields_set` 构造 patch（显式 null 生效）；写入类接口统一 `ValueError → 400` |
| `backend/app/main.py` | lifespan 初始化 Store；标准 logging；`/readyz`；未处理异常兜底 |
| `backend/app/frontmatter.py` | 写盘增加 `schema_version: 1`；读取对缺失字段保持兼容 |

### 前端
| 文件 | 改动 |
|---|---|
| `components/AddEditModal.tsx` | pending 状态 + 防重复提交；错误条（`role="alert"`）；失败保留输入、不关闭；标题/简介 trim 校验；提交中禁用按钮与关闭 |
| `components/QueueDrawer.tsx` | 单条队列项 pending 锁；快速收集 pending + 最小校验；失败保留输入与队列项；错误条 |
| `components/DetailCard.tsx` | 移除「Agent 整理关联」假操作，改为明确禁用的「AI 辅助（下一阶段接入）」 |
| `i18n.ts` | 新增上述文案的英文条目 |

### 脚本 / 工程
| 文件 | 改动 |
|---|---|
| `scripts/backup.py`（新增） | 复用 `Store.backup()`，不再另写一套备份逻辑 |
| `scripts/backup.bat` | 改为调用 `backup.py`；支持传入数据目录 |
| `scripts/start.bat` | 明确「开发启动器」定位；透传 `KG_HOST/KG_PORT/KG_DATA_DIR/KG_LOG_LEVEL`；打印数据目录 |
| `backend/requirements.lock`（新增） | 从已验证 venv 导出 19 个包的精确版本 |
| `.github/workflows/ci.yml`（新增） | 后端 Phase 3 测试 + `/readyz` 启动探针；前端 `npm ci` + `npm run build` |
| `backend/tests/test_phase3_store.py`（新增） | 33 项进程内测试（校验/清空/回滚/批准/备份/schema） |
| `backend/tests/test_phase3_api.py`（新增） | 19 项 API 测试（隔离数据目录） |
| `backend/tests/{acceptance_test,smoke_api,test_phase2a}.py` | 支持 `KG_TEST_BASE` / `KG_TEST_DATA`，可在临时数据目录运行 |

## 二、已完成项

| 编号 | 项目 | 状态 | 说明 |
|---|---|---|---|
| P0-1 | 父级/领域/关系后端强校验 | ✅ | 创建与更新都按「写入后的最终状态」校验：领域存在、父级存在、同领域、无自引用/环、关联节点存在且非自身 |
| P0-2 | 显式清空 parentId | ✅ | API 用 `model_fields_set`；Store 用「键存在即设置」语义。实测 PUT `{"parentId": null}` → 响应 null → 重新加载 Markdown 仍为 `parent_id: null` |
| P0-3 | 写入失败回滚 | ✅ | create/update/delete/queue 全部「先构造候选 → 落盘成功才提交内存」；approve 在队列写入失败时把节点写回原状，杜绝「节点已入库、队列还在」的重复创建 |
| P0-4 | 表单交互可靠性 | ✅ | pending + 防重复 + 错误反馈 + 保留输入 + 成功才关闭 |
| P0-5 | 队列交互可靠性 | ✅ | 每条独立 pending 锁；快速收集失败不清空输入 |
| P0-6 | 移除假 Agent 演示 | ✅ | 改为禁用占位，不再弹出「演示记录已生成」 |
| P0-7 | 完整备份 | ✅ | 备份包含 `knowledge/nodes/*.md` + domains + queue + nodes.json + manifest.json；`backup.bat` 复用后端实现 |
| P0-8 | 数据目录环境化 | ✅ | `KG_DATA_DIR` 决定 data 根；开发默认仍用仓库内 `data/` |
| P0-9 | 启动流程准备 | ✅ | `start.bat` 明确开发边界并透传 host/port/data-dir；健康检查走 `/readyz` |
| P1-1 | Store 生命周期 | ✅ | lifespan 创建，`app.state.store`；仍在单进程模型内 |
| P1-2 | `/readyz` | ✅ | Store 就绪返回 200，否则 503；`/api/health` 保留 |
| P1-3 | 基础日志 | ✅ | 启动、数据目录、节点增删改、备份、未处理异常；不记录密钥 |
| P1-4 | schema_version | ✅ | 写 1、读时容错；旧文件不需要迁移 |
| P1-5 | 依赖锁定 | ✅ | `requirements.lock`（19 包，精确版本）。项目后端虚拟环境由 uv 创建，但仓库无 `pyproject.toml`，因此用「已验证环境的精确 freeze」而非 `uv.lock` |
| P1-6 | 轻量 CI + 前端测试 | ⚠️ 部分 | CI 已加（后端测试 + 启动探针 + 前端 `npm ci`+`build`）。**未加前端单元测试框架**：Vite 项目引入 vitest 需要新增依赖与联网安装，本阶段按「成本较低时才做」暂缓，改为靠 `tsc --noEmit` + 生产构建 + 手工冒烟覆盖 |

## 三、测试命令与结果

| 测试 | 命令 | 结果 |
|---|---|---|
| Phase 3 Store（33 项） | `.venv\Scripts\python.exe tests\test_phase3_store.py` | **33 通过 / 0 失败** |
| Phase 3 API（19 项，隔离目录） | `KG_TEST_BASE=…8011 KG_TEST_DATA=… python tests\test_phase3_api.py` | **19 通过 / 0 失败** |
| 既有验收 | `KG_TEST_BASE=…8012 python tests\acceptance_test.py` | **11 通过 / 0 失败** |
| 既有冒烟 | `KG_TEST_BASE=…8012 python tests\smoke_api.py` | 全流程通过（create/queue/approve/delete 均 200） |
| Phase 2A | `KG_TEST_BASE=…8012 KG_TEST_DATA=… python tests\test_phase2a.py` | **19 通过 / 0 失败** |
| 前端类型 + 构建 | `npm run build`（内含 `tsc --noEmit`） | 通过（667 kB / gzip 215 kB） |
| 就绪探针 | `curl /readyz` | `{"status":"ready","nodes":166}` |
| 应用冒烟 | 浏览器打开 5173 | 图谱 166 节点 / 9 Hub 正常；新增弹窗可开；队列抽屉可开 |

所有后端测试均在 `KG_DATA_DIR` / `KG_TEST_DATA` 指向的临时目录中运行，**未写入正式知识库**；调试用的临时目录已删除。

## 四、已知问题

| 问题 | 影响 | 是否阻塞 |
|---|---|---|
| 前端暂无单元测试框架 | 表单/队列交互靠类型检查 + 手工冒烟 | 不阻塞（计划允许"成本低时才做"） |
| approve 的跨文件一致是手工补偿，不是事务 | 极端情况下（两次连续写失败）仍可能不一致，会记 error 日志 | 不阻塞，已记录 |
| `requirements.lock` 是环境快照而非解析锁 | 换平台（如 Linux CI）时按 requirements.txt 解析 | 不阻塞 |
| 标题为空时依赖浏览器原生 `required` 提示 | 自定义错误条只在 trim 后为空（如纯空格）时出现 | 不阻塞 |

## 五、数据格式 / 配置 / 迁移影响

- **Markdown frontmatter**：新增 `schema_version: 1`。旧文件无需迁移，读取时缺失即视为兼容。
- **备份目录结构**：新备份多了 `knowledge/nodes/*.md` 与 `manifest.json`；旧备份（只有 JSON）仍可恢复（回退到 nodes.json）。
- **环境变量**：`KG_DATA_DIR`（可选）、`KG_HOST`、`KG_PORT`、`KG_LOG_LEVEL`。不设置时行为与之前一致。
- **API**：路径与响应结构未变；仅新增 `/readyz`。写入类错误现在返回 400 且带明确中文消息。
- **节点数据**：本次未改动任何节点内容或层级（仅测试临时目录中的测试节点）。

## 六、Phase 4 的前置能力已就绪

- AI 需要「候选 ID 必须真实存在」的校验：`Store._validate_node` 可直接复用。
- AI 建议写入前必须经过人工确认：现有表单已具备 pending + 错误反馈，Phase 4 只需把建议填进表单。
- 密钥不落前端：`config.py` 已预留环境变量入口，Phase 4 的 AI 配置继续走环境变量/用户配置目录。
- 桌面版数据目录：`KG_DATA_DIR` 已打通，Phase 5 启动器直接传入即可。

**结论：Phase 3 完成，可进入 Phase 4。**
