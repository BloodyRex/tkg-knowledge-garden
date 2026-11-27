# Phase 6 交付报告｜真实使用验证（TKG-1.0.0）

日期：2026-11-25
目标：把程序与知识彻底分开、知识库放在与项目平行的独立文件夹，并支持在界面里改位置与导入导出；
从新目录启动验证能自动读取平行知识库。完成后即进入日常使用。

---

## 一、目录结构（本次整理后）

```
E:\Desktop\The_knowledge_garden\
├─ TKG-1.0.0\                     ← 当前版本（源码 + 可运行包）
│  ├─ backend\  frontend\  launcher\  scripts\  docs\  release_docs\
│  ├─ data\                        （开发/种子数据）
│  └─ dist\
│     ├─ TKG-1.0.0-windows-x64\    ← 双击 TKG.exe 运行（41.2MB）
│     │  ├─ TKG.exe  server\  seed\  docs\  tkg.config.json  version.json
│     └─ TKG-1.0.0-windows-x64.zip （24.9MB）
├─ TKG-知识库\                     ← 知识库（与程序平行，独立备份/搬迁）
│  ├─ knowledge\nodes\*.md  （167 个词条）
│  ├─ domains.json  queue.json
├─ 归档\过往版本\                   ← 历史版本归位
│  ├─ TKG-0.1  TKG-0.2  TKG-0.3  TKG-0.4  TKG-0.5.0
├─ 项目开发指引\  KnowledgeGarden_ProjectKit\  IDEA.md  REVIEW_README.md
```

整理说明：
- 旧版本用 `git mv` 搬入 `归档\过往版本\`，保持 git 历史连续；`TKG-0.5.0` 因当时仍有进程占用（Vite dev server 的
  `node.exe` 把 `frontend\` 锁住、被当成工作目录），改为逐项搬运后删除空壳，最终同样归位。
- 顶层现在只剩「当前版本 + 知识库 + 归档 + 指引」，不再有 5 个并列版本目录。

---

## 二、程序与知识分离的实现

### 1. 知识库位置解析（启动器）

优先级（命中即用，日志与自检都会写明来源）：

| 顺序 | 来源 | 说明 |
|---|---|---|
| 1 | `TKG_DATA_DIR` 环境变量 | 临时指定，最高优先级 |
| 2 | `<用户目录>\config\paths.json` | 界面「更改位置」写的就是这个 |
| 3 | `<程序目录>\tkg.config.json` | 随包附带，默认 `dataDir: "../../../TKG-知识库"`（相对路径，可整体搬动） |
| 4 | 从程序目录向上 4 层自动找 `TKG-知识库` | 兼容「程序放在 dist/子目录」这类布局 |
| 5 | `%LOCALAPPDATA%\KnowledgeGarden\data` | 兜底默认 |

启动器把解析结果通过 `KG_DATA_DIR` 传给后端，同时写 `logs\launcher.log`、`runtime.json`，并把
`TKG_DATA_SOURCE`（人读的来源说明）传给后端，界面上能直接看到。

### 2. 界面入口

右上「⋯」→「知识库设置（位置 / 导入 / 导出）」：

- 当前路径、节点数、备份数、可写性、来源
- 更改位置（绝对路径校验 + 可写探测，写用户配置，**重启生效**）
- 导出到文件夹（默认填 `<知识库上级>\TKG-知识库-导出-YYYYMMDD`）
- 从文件夹导入（接受知识库根目录或 `knowledge\nodes`，只补缺、不覆盖、先备份）

### 3. 新增接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/system/paths` | 当前位置/节点数/备份数/可写/来源/用户配置文件路径 |
| PUT | `/api/system/paths` | 记录新位置（拒绝相对路径、拒绝不可写目录），返回 `restartRequired` 语义 |
| POST | `/api/system/export` | 复制到目标目录，返回 `copied` |
| POST | `/api/system/import` | 只补缺失 ID，返回 `copied / skipped / backup`，完成后热加载 |

导入实现要点：先 `store.backup()` 再复制；`src.stem` 作为节点 ID 判重；复制完重建 `Store`
并挂回 `app.state.store`，所以**不需要重启**就能看到新节点。

---

## 三、验证结果

### A. 接口层（`scripts/smoke_phase6.py`，18/18）

| 项 | 结果 |
|---|---|
| `GET /api/system/paths` 指向平行知识库、节点数与磁盘一致、来源透传、可写 | ✅ |
| 导出：`copied=167`，目标目录 md 数量一致，`domains.json`/`queue.json` 一并导出 | ✅ |
| 导出后再导入：`copied=0 / skipped=167`（已存在不覆盖），且自动备份 | ✅ |
| 导入外部 2 个新节点：`copied=2`，磁盘 167→169，`/api/health` 立刻变 169 | ✅ |
| `PUT /api/system/paths`：写用户配置、目录建好 `nodes`、相对路径被 400 拒绝 | ✅ |

（测试期间写入平行知识库的 2 个测试节点与测试备份已删除，库回到 167。）

### B. 打包产物 + 从新目录启动（真实 exe）

| 场景 | 结果 |
|---|---|
| 有 `tkg.config.json` | `data dir: ...\TKG-知识库 \| 来源: 安装配置（tkg.config.json） \| 节点: 167`，`/readyz` ready，首页 200 |
| 删掉 `tkg.config.json` | `来源: 自动找到的平行知识库（...\TKG-知识库） \| 节点: 167` |
| 用户配置存在时 | `来源: 用户配置（paths.json）`，且空目录首次启动自动灌入 167 个种子节点 |
| 用户目录 | 只有 `backups / config / logs`，**没有 data/**（知识确实不在用户目录里） |

### C. 写入路径（关键：数据落在平行知识库）

在生产模式打包服务上：

```
创建节点 → 201 n-afedbab34ccf
TKG-知识库\knowledge\nodes 文件数: 167 → 168
程序目录下是否新增 md: False          ← 确认没有写进程序目录
GET /api/knowledge/{id} → 200「Phase6 写入验证」
DELETE → 204，文件数回到 167
```

### D. 界面

打包产物的生产前端加载正常（标题 TKG 万物知识图谱、图谱渲染、167 节点九大领域）；
「⋯ → 知识库设置」打开后显示
`E:\Desktop\The_knowledge_garden\TKG-知识库`、`167 个节点 · 0 个备份 · 可写`、
来源「平行知识库（TKG-知识库）」，四个操作按钮与「打开 AI 模型配置」均在位。

---

## 四、使用建议（日常使用前的两件事）

1. **AI 配置**：右上「AI 配置」填 key 并「测试连接」，成功后「保存并生效」。未配置也不影响手动录入。
2. **备份习惯**：每周点一次「备份」（或改完一批就点一次）。备份在 `TKG-知识库\backups\`，
   可以连同 `TKG-知识库` 一起放进网盘/移动硬盘。

---

## 五、已知限制（延续 Phase 5，未变）

- 窗口由系统 Edge 应用窗口承载，无自定义图标/托盘；界面文案以中文为主。
- 「更改位置」只改指向、不搬数据（这是刻意的：搬数据属于导入导出，需要用户确认目标）。
- 浏览器里没有原生文件夹选择器，路径需手动输入（示例值已预填）。
- 未做代码签名，首次运行可能触发 SmartScreen 提示。

---

## 六、结论

程序与知识已彻底分离：知识库位于与 `TKG-1.0.0` 平行的 `TKG-知识库` 文件夹，
从新目录启动能自动识别并读取（三条解析路径均实测），界面内可改位置、可导入导出，
写入一律落在知识库目录。**Phase 6 完成，可进入日常使用。**
