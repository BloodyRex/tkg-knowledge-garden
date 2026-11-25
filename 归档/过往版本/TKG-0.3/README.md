# Knowledge Garden 0.3 — 本地可用 MVP

本地优先、图谱驱动探索的个人知识管理系统。本版本（TKG-0.3）把项目从一个功能原型升级为**可在 Windows 本地长期使用的知识图谱 MVP**：数据真实落盘、重启不丢、支持导入导出与备份。

> 上一版本 `TKG-0.2`（Phase 1 + 1.1）完整保留未动。本版本在其基础上**新增数据层抽象与持久化能力**，未重写已工作的图谱功能。

## 一、核心能力

- **本地 JSON 持久化**：新建/编辑/删除词条后真实写入磁盘，重启自动加载。
- **安全写入**：临时文件 + 原子替换，写入失败向界面返回明确错误，不静默丢数据。
- **词条管理**：新建/编辑/删除、中英文名、所属领域、父级节点、标签、正文、关联关系。
- **图谱功能**：宇宙 / 分类树 / 局部网络三视图、详情卡、节点与 Hub 拖动、缩放平移、聚焦模式、布局偏移保存、中英切换。
- **导入 / 导出 / 备份**：完整 JSON 导出、带校验的导入、一键备份、从最近备份恢复。

## 二、目录结构

```
TKG-0.3/
├── frontend/        React + TS + Vite + Tailwind + Cytoscape 前端
├── backend/         FastAPI 后端（uv 管理 venv，Python 3.12）
│   └── app/
│       ├── repository.py   数据访问抽象（Repository + JsonRepository，可换 Markdown）
│       ├── store.py        业务服务（CRUD/搜索/导入导出/备份，经 Repository 持久化）
│       ├── api.py          REST 路由
│       └── ...
├── data/            JSON 数据文件
│   ├── domains.json  领域定义（配置）
│   ├── nodes.json    知识词条（权威数据，版本化格式）
│   ├── queue.json    待整理/审核队列
│   └── backups/      备份快照（时间戳子目录）
├── scripts/
│   ├── start.bat      一键启动
│   └── backup.bat     文件级手动备份
└── docs/            架构与使用说明
```

## 三、首次准备（一次性）

需要 Node.js、npm、以及 `uv`（Python 包管理器）。

```bash
# 后端
cd backend
uv venv --python 3.12
# 国内网络加速：
set UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
uv pip install -r requirements.txt

# 前端
cd frontend
npm install
```

## 四、启动（一条命令）

双击 `scripts/start.bat`，或手动：

```bash
# 终端 1 — 后端（127.0.0.1:8000，仅本机）
cd backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 终端 2 — 前端（http://localhost:5173，/api 自动代理到 8000）
cd frontend && npm run dev
```

浏览器打开 **http://localhost:5173**。后端异常时其独立窗口会保留错误信息。

## 五、数据说明

- 知识数据在 `data/nodes.json`、队列在 `data/queue.json`、领域在 `data/domains.json`。
- 数据文件采用版本化 JSON（`{"version":1,"items":[...]}`），为未来迁移预留。
- 所有写入走 `Repository` 抽象 + 原子替换；详见 `docs/数据存储说明.md`。
- 导入/导出/备份在界面右上角「···」菜单 →「数据管理」。

## 六、测试与文档

- `docs/API接口说明.md` — 全部 REST 接口。
- `docs/测试报告.md` — 真实验收结果。
- `docs/已知问题.md` — 已知限制。
- `docs/Markdown迁移建议.md` — 下一阶段 Markdown 权威源迁移方案。
- `backend/tests/smoke_api.py` — 后端冒烟测试脚本。

## 七、本版本暂不实现（留到后续）

Markdown 权威源、SQLite、Watchdog 文件监听、外部 MD 同步、冲突解决、AI 自动生成、AI Review 工作流、Electron/Tauri 封装。架构上已通过 `Repository` 抽象为这些能力预留接口。
