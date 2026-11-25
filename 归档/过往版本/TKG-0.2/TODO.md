# Knowledge Garden — 开发 TODO

## 已完成
- [x] Phase 0：勘察报告、ADR-001/002、目录结构、Git init
- [x] Phase 1：React+Vite+Cytoscape 前端、FastAPI 后端、三视图、详情卡、搜索、添加入口、0.1 功能移植、种子数据、浏览器实测验收
- [x] **Phase 1.1**（2026-11-24）：RAF 事件驱动动画、关系线点击、键盘操作、折叠/选中冲突修复、力物理校准、宇宙动态聚类布局、圆形节点、V2.6 布局迁移、英文标签、Focus/Network 分离、100/300 节点性能测试。详见 `docs/Phase1.1_验收报告.md`

## 进行中 / 待决策
- [ ] Git 提交策略（已 init，是否用 Git 历史配合文件夹版本，待 Rex 确认）
- [ ] npm 依赖安全告警评估（2 个 transitive 告警）

## 后续阶段
- [ ] Phase 2：Markdown 权威源、Frontmatter Schema、SQLite+FTS5、Watchdog、SSE、索引重建
- [ ] Phase 3：AI Provider（OpenAI 兼容）、结构化输出、Proposal、Review UI、安全入库
- [ ] Phase 4：全文/别名搜索、编辑、分类移动、关系维护、Inbox、操作记录
- [ ] Phase 5：Windows 启动脚本、生产构建、静态托管、日志、备份、README/用户手册、测试

## 延后优化（非阻塞）
- [ ] hub 滚轮放大进入领域
- [ ] 前端 code-splitting（Cytoscape 大包）
- [ ] shadcn/ui、TanStack Query 引入
- [ ] O(n²) 斥力空间索引（>1000 节点需四叉树）
- [ ] 物理收敛命中时间上限（大节点量下约 2.5s 才完全静止，可调 IDLE_TIME_MS / idle 阈值）
