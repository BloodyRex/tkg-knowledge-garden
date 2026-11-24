# Knowledge Garden — 项目审查包说明

> 本包用于让其他模型（或人工）审查此项目。请先读本文档，再按「审查重点」逐项检查代码。

## 1. 项目简介

Knowledge Garden 是一个**本地优先、图谱驱动探索、Markdown 权威源**的个人知识管理系统（MVP）。

核心循环：用户整理词条 → 图谱自动更新 → Markdown 文件落盘（未来 AI 生成 Proposal → 人工审核 → 写入 Markdown 知识库）。

## 2. 当前状态

- **TKG-0.2 = Phase 0 / 1 / 1.1**：环境勘察、ADR、React+Vite+Cytoscape 前端 + FastAPI 后端、三视图（知识宇宙/分类树/局部网络）、真力导向物理 + 呼吸 + 拖动联动、事件驱动 RAF、标签渐进显现、折叠/选中冲突修复、宇宙动态聚类、100/300 节点性能验证。详见 `TKG-0.2/docs/Phase1.1_验收报告.md`。
- **TKG-0.3 = Phase 2A（本地 MVP）**：JSON 持久化、Repository 抽象、导入导出、备份恢复、一键启动。详见 `TKG-0.3/docs/测试报告.md`。
- **TKG-0.4 = Phase 2A（Markdown 权威源）★ 当前版本**：每个知识节点一个 `.md`（YAML Frontmatter + Markdown 正文），JSON→Markdown 迁移脚本（往返校验 + 自动备份 + 幂等），父级环校验，备份唯一名 + 恢复前自动备份 + 二次确认。详见 `TKG-0.4/docs/测试报告.md`。

版本文件夹约定：`TKG-0.1` = 早期单文件 HTML 原型（冻结，设计/视觉参考）；`TKG-0.2` = 正式 React 架构（冻结）；`TKG-0.3` = JSON 持久化 MVP（冻结）；**`TKG-0.4` = 当前版本（Markdown 权威源）**。重大节点后新建 `TKG-0.5`，不覆盖旧版本。

## 3. 目录结构（本包内容）

```
KnowledgeGarden_ProjectKit/
  docs/KnowledgeGarden_Development_Guide.md   ★ 权威开发基线（架构决策/阶段验收，必读）
  agent/Local_Agent_Execution_Prompt.md       执行提示词
TKG-0.1/                                       0.1 原型（设计/视觉参考）
  KnowledgeGarden_v2.6_MultiPerspective.html   ★ 单文件 HTML 原型（力导向/呼吸/标签/布局原始实现）
TKG-0.2/                                       0.2 正式架构（Phase 0/1/1.1）
TKG-0.3/                                       0.3 本地 MVP（JSON 持久化）
TKG-0.4/                                       ★ 当前版本（Markdown 权威源）
  README.md
  docs/
    ADR-003_Markdown权威源.md                  ★ Markdown 权威源架构决策
    Markdown_Frontmatter规范.md                ★ Frontmatter 字段规范
    JSON到Markdown迁移说明.md                  迁移命令 + 回滚
    Repository架构说明.md                      ★ 数据访问抽象
    数据存储说明.md / API接口说明.md / 测试报告.md / 已知问题.md
  backend/
    app/frontmatter.py                        ★ YAML 解析/渲染 + 字段映射（往返保真）
    app/repository.py                         ★ Repository + JsonRepository + MarkdownRepository
    app/store.py                              CRUD/搜索/导入导出/备份/父级环校验
    app/{main,config,schemas,api}.py
    tests/{smoke_api,acceptance_test,test_phase2a}.py
  frontend/                                     React+TS(strict)+Vite+Tailwind+Cytoscape+Zustand
    src/graph/graphEngine.ts                   ★ 纯业务层（无 Cytoscape）
    src/graph/GraphAdapter.ts                  ★ Cytoscape 唯一封装（物理/呼吸/标签/控件）
  data/knowledge/nodes/*.md                    ★ Markdown 权威源（39 词条，每词条一个 .md）
  scripts/{start.bat, backup.bat, migrate_to_markdown.py}
```

## 4. 架构要点

- 前端 React+TS+Vite+Tailwind+Cytoscape，后端 FastAPI+Pydantic；REST `/api/*` 通信。
- **Cytoscape 严格封装**：`graphEngine.ts`（纯函数 → Graph DTO）与 `GraphAdapter.ts`（唯一 `import cytoscape`）分离。
- **Repository 抽象**：`store.py`/前端只依赖四方法接口（load/save nodes、load/save queue）；`JsonRepository` 与 `MarkdownRepository` 可互换，前端零改动。
- **Markdown 唯一权威源**：每词条一个 `.md`，文件名 = 永久 ID，改标题不改 ID；JSON 仅作交换格式；运行期无 Markdown/JSON 双写。
- **数据安全**：原子写（tmp + `os.replace`）、导入校验（非法不改数据）、父级环校验、备份唯一名、恢复前自动备份。
- 仅绑定 127.0.0.1；API Key 不入前端（Phase 3 预留）。

## 5. 审查重点（建议逐项对照）

1. **架构合规**：是否遵循《开发指南》不可变决策（React+FastAPI+Cytoscape、Hybrid 图谱、Review 入库、Markdown 权威源、稳定 ID、Cytoscape 封装）。偏离是否在 ADR 记录。
2. **MarkdownRepository**（`repository.py`）：全量同步语义（写全部 + 删已移除）是否正确；每文件原子写；队列保持 JSON 的理由是否成立。
3. **Frontmatter 往返保真**（`frontmatter.py`）：render→parse 是否字段级一致（迁移脚本校验）；YAML 1.1 布尔陷阱处理；坏 YAML 是否明确报错而非静默清空。
4. **迁移脚本**（`migrate_to_markdown.py`）：dry-run/--apply、往返+磁盘重扫双校验、自动备份、幂等、原始 JSON 不删除。
5. **父级环校验**（`store.py` `_check_parent_cycle`）：自身/后代为父级是否被拒；后端是最终校验（前端下拉排除后代仅 UX）。
6. **备份/恢复安全**：备份唯一名（防同秒覆盖）、恢复前自动备份、前端二次确认。
7. **力导向物理 + 呼吸**（`GraphAdapter.ts`）：事件驱动 RAF 状态机、稳定后停 rAF、呼吸独立定时器持续、`prefers-reduced-motion`。
8. **数据正确性**：稳定 ID、父分类以 ID 表达、同名不同概念、删除时子节点提升与关系清理、导入修复悬空引用。
9. **安全**：原子写入、删除确认、路径约束（Markdown 文件名 = ID，无路径穿越面）、API Key 不入前端。
10. **代码质量**：TS strict 通过、Pydantic 校验、模块拆分、测试覆盖（`test_phase2a.py` 19/19）。

## 6. 运行方式（如需实测）

```bash
# 后端（需 uv + Python 3.12；国内网络加 UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple）
cd TKG-0.4/backend
uv venv --python 3.12 && uv pip install -r requirements.txt
.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 前端
cd TKG-0.4/frontend
npm install && npm run dev     # http://localhost:5173
```

一键启动：`TKG-0.4/scripts/start.bat`。后端测试：`TKG-0.4/backend/tests/test_phase2a.py`（需后端已启动）。

## 7. 已知限制（Phase 2A 明确延后）

- 全量写 O(n)：每次保存重写全部 `.md`，节点数大时需增量写（Phase 2B）。
- 全库写非事务：每文件原子，多文件写途中崩溃会留部分更新（文件本身不损坏）。
- 单文件坏 YAML 即加载中止（明确报错但不优雅，跳过并报告留 Phase 2B）。
- SQLite/FTS5、Watchdog、SSE、AI Provider、Electron/Tauri 均未实现（Phase 2B/2C/3/5）。
- 恢复仅支持最近备份；导入会修复悬空引用（非严格无损）。
- 力模拟 O(n²) 斥力，数百节点后需空间索引。
