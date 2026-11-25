# Phase 4 交付报告｜AI 辅助知识管理

日期：2026-11-25
基线：TKG-0.5.0 + Phase 3 修复
定位：**嵌入人工录入流程的建议助手**，不是自主 Agent。

## 一、新增 API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/ai/status` | 返回 `enabled / configured / provider / model / base_url_host / message`，**不含密钥** |
| POST | `/api/ai/placement` | 领域 / 父节点 / 横向关联建议（已对照真实候选校验） |
| POST | `/api/ai/describe` | 描述 `generate / expand / refine`，返回 summary + content + notes |

错误语义：未配置或关闭 → `503`；鉴权失败 / 模型不存在 / 服务异常 → `502`；限流 → `429`；超时 → `504`。
所有错误信息为中文、可理解、**不含密钥**。

请求/响应示例：

```jsonc
// POST /api/ai/placement
{ "name": "线粒体", "englishName": "Mitochondrion", "description": "细胞里的能量工厂",
  "domainId": "natural-science" }

// 响应（已过滤虚构 ID）
{ "domainId": "natural-science", "domainLabel": "自然科学", "domainReason": "...",
  "parentId": "n-cell", "parentTitle": "细胞", "parentReason": "...",
  "alternatives": [{ "id": "n-bio", "title": "生物学", "domainId": "natural-science", "reason": "..." }],
  "relations":   [{ "id": "n-dna", "title": "DNA", "domainId": "natural-science", "reason": "..." }],
  "directions": ["细胞呼吸"], "uncertainty": ["不同教材对内膜描述略有差异"],
  "warnings": ["1 条关联建议引用了候选之外的节点，已过滤"],
  "provider": "deepseek", "model": "deepseek-chat" }

// POST /api/ai/describe
{ "operation": "refine", "name": "线粒体", "existingContent": "旧描述", "tags": ["细胞"] }
// 响应
{ "operation": "refine", "summary": "...", "content": "...", "notes": ["需核实数字"],
  "warnings": [], "provider": "...", "model": "..." }
```

## 二、配置字段（全部环境变量，密钥只在后端）

| 变量 | 默认 | 说明 |
|---|---|---|
| `KG_AI_ENABLED` | `1` | `0` = 关闭，`/api/ai/*` 全返回 503 |
| `KG_AI_PROVIDER` | `openai` | `openai` / `deepseek` / `grok` / `openrouter` / `anthropic` / `custom` |
| `KG_AI_BASE_URL` | 预设 | 覆盖预设；自定义端点必填（带不带 `/v1` 都可以） |
| `KG_AI_MODEL` | 预设 | 覆盖预设模型名 |
| `KG_AI_API_KEY` | 空 | 必填；只在后端读取 |
| `KG_AI_TIMEOUT_S` | `30` | 连接/读取超时 |
| `KG_AI_MAX_OUTPUT_TOKENS` | `1200` | 输出上限 |
| `KG_AI_MAX_CONTEXT_CHARS` | `6000` | 用户消息字符上限（防误发过多内容） |

模板见 `.env.example`（仓库根 `.gitignore` 已忽略 `.env`，只提交示例）。

**厂商预设**（起点，模型名可随时改）：

| provider | base_url | 默认模型 |
|---|---|---|
| openai | `https://api.openai.com/v1` | `gpt-4o-mini` |
| deepseek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| grok | `https://api.x.ai/v1` | `grok-3-mini` |
| openrouter | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` |
| anthropic | `https://api.anthropic.com/v1` | `claude-3-5-sonnet-latest`（走 Anthropic 的 OpenAI 兼容层） |
| custom | 自行填写 | 自行填写 |

## 三、Provider 结构

```
backend/app/ai/
├── config.py    环境变量 → AISettings；厂商预设；chat_completions_url
├── schemas.py   请求/响应 + 模型原始输出（Raw*，不可信）+ 已校验输出
├── prompts.py   PLACEMENT_SYSTEM / DESCRIBE_SYSTEM + 模板（PROMPT_VERSION 可版本化）
├── provider.py  Chat Completions 调用、JSON 提取、错误分类
└── service.py   有限上下文 → 调模型 → 对照真实数据校验 → 返回建议（不写库）
```

**关于 httpx**：计划优先 `httpx.AsyncClient`，但本机当前**无法安装新依赖**（无网络，代理未启动）。
因此 `provider._post_json` 用标准库 `urllib.request` 实现，外层用 `asyncio.to_thread` 包装成
真正的异步接口（不阻塞事件循环）。换回 httpx 只需替换这一个函数，调用方无感知。

## 四、有限上下文策略（不整库外发）

- 领域：全部 10 个领域（id + 中文名）。
- 候选节点：`store.search(名称)` → `store.search(英文名)` → 同领域节点 → 命中节点的父级，**去重后最多 40 个**；每个只带 `id | 标题 | 领域 | 父级id | 简介前 60 字`。
- 描述辅助：客户端指定的 `contextNodeIds`（最多 6 个，必须是真实节点）+ 名称匹配节点。
- 用户消息整体截断到 `KG_AI_MAX_CONTEXT_CHARS`。
- 不使用 Embedding / 向量库 / RAG。

## 五、模型输出的服务端校验（关键）

| 字段 | 规则 | 违规处理 |
|---|---|---|
| `domainId` | 必须存在于真实领域 | 丢弃 + warning；若表单已选领域则回退到该领域 |
| `parentId` | 必须存在、在本次候选内、**同领域** | 置 null + 具体 warning（跨领域明确提示"只能作为横向关联"） |
| `alternatives` | 同上，且不能等于 parent | 过滤，最多 2 条 |
| `relations` | 必须在候选内、不能等于 parent、去重 | 过滤，最多 4 条，重复/越界计数写进 warnings |
| `directions` / `uncertainty` | 各自最多 3 条 | 截断 |
| `summary` / `content` | 240 / 4000 字上限 | 截断 + warning |

AI 层**不导入任何写方法**：`service.py` 只有 `store.get_node / get_nodes / search / domains` 读取调用，
测试里也断言「调用前后节点数与 Markdown 文件数不变」。

## 六、UI 操作说明（AddEditModal 内嵌 AI 面板）

1. 点「添加词条」→ 填名称（可选英文名、领域、初始描述）。
2. **AI 分析归属** → 显示：领域建议（采用）、父节点建议（采用 / 设为无父级）、备选父节点、横向关联（勾选后批量采用，明确标注"不是父子"）、子节点发展方向、不确定性/warnings。
3. **描述辅助**：生成初稿 / 补充 / 优化 → 结果进入可编辑 textarea（含摘要与 notes）→「填入核心简介」或「放弃」。若表单已有正文，填入前会二次确认；AI 永不静默覆盖。
4. 一切修改都只改表单 state，**仍由用户点「确认保存入库」**才走既有 CRUD。
5. 状态区分：未配置（灰标签 + 指引）、空闲、请求中（按钮变"分析中…/请求中…"并禁用）、成功、有警告（黄色 ⚠）、失败（红色错误行）。
6. AI 面板不阻断普通保存：未配置时仅显示提示，手动流程完全可用。

## 七、测试结果

| 测试 | 命令 | 结果 |
|---|---|---|
| AI 层（mock 模型，32 项） | `.venv\Scripts\python.exe tests\test_phase4_ai.py` | **32 / 0** |
| Phase 3 Store（回归） | `.venv\Scripts\python.exe tests\test_phase3_store.py` | **33 / 0** |
| Phase 3 API（回归） | 临时目录起服务后 `tests/test_phase3_api.py` | **19 / 0** |
| 前端类型 + 构建 | `npm run build` | 通过 |
| 未配置时的 API | `POST /api/ai/placement` | `503 AI 尚未配置：请设置 KG_AI_API_KEY` |
| 手动 CRUD | `GET /api/health` | `{"status":"ok","nodes":166,...}` |

覆盖到的 8 类场景：未配置/关闭、正常解析、非法 JSON、schema 错误、provider 超时/鉴权/限流/网络
（错误码与文案）、虚构 ID、跨领域父级、自引用与重复关联、长度截断、AI 不写库、密钥不外泄。

## 八、密钥保护检查

- 只在后端 `os.getenv("KG_AI_API_KEY")` 读取；`AISettings.api_key` 标记 `repr=False`。
- `GET /api/ai/status` 只返回 `base_url_host`，不含 key、不含完整 URL 路径。
- 错误信息统一为用户文案，不回显请求头或响应体中的密钥。
- `.env` 已被仓库根 `.gitignore` 忽略，只提交 `.env.example`（示例 key 为 `sk-replace-me`）。
- 前端 bundle 中不含任何 key（前端只调用后端接口）。

## 九、真实 API 手动联调步骤（报告不含密钥）

1. 准备 key（DeepSeek 示例）：`export KG_AI_PROVIDER=deepseek`、`export KG_AI_API_KEY=sk-...`。
2. 启动后端：`cd backend && .venv/Scripts/python.exe -m uvicorn app.main:app --port 8000`。
3. `curl http://127.0.0.1:8000/api/ai/status` → 应看到 `"configured": true` 与所选模型。
4. 前端打开「添加词条」，填名称「线粒体」，点「AI 分析归属」，确认返回的领域/父节点都能在知识库里对上。
5. 点「优化」生成描述 → 编辑 → 填入 → 保存 → 确认 `.md` 已写入且 `schema_version: 1`。

## 九·五、页面内模型配置（追加实现）

不再要求用户改 `.env` 重启后端：

1. 顶栏 **「AI 配置」** 按钮（`AISettingsDialog`）→ 选服务商（自动带出预设 base_url/model，可手改）→ 填 API Key → **测试连接** → **保存并生效**。
2. 保存写入 `<DATA_DIR>/config/ai.json`（已 gitignore，不进安装目录）；后端每次请求重新读取 → **立即生效**。
3. 密钥只单向提交；读回来只有 `••••后四位`；面板顶部有 `已就绪 / 未配置` 状态。
4. 「测试连接」发一次极小的真实请求：成功显示模型返回与延迟，失败显示分类错误码
   （`auth_failed` / `model_not_found` / `rate_limited` / `timeout` / `network` / `invalid_json` / `server_error`）。
   表单里还没保存的值也会参与测试，**不会**因为「忘了先保存」而误报未配置。
5. 保存后表单里的 AI 面板立刻从「未配置」变成可用（`aiVersion` 触发重新拉取状态），无需刷新页面。

实测记录（真实请求，不含密钥）：provider=deepseek、base_url=`https://api.deepseek.com/v1`、
模型 `deepseek-chat`、测试密钥 → 返回 `[auth_failed] AI 鉴权失败，请检查 API Key 是否正确/有权限`；
保存后状态变为「已就绪」，填完词条名称后「AI 分析归属」按钮由禁用变为可点。**链路已端到端跑通，只差你的真 Key。**

## 九·六、依赖状态复核

见 `docs/依赖与运行环境.md`。要点：顶层依赖 4 个（fastapi / pydantic / uvicorn[standard] / pyyaml）已全部声明；
`requirements.lock`（19 包）由**只装 requirements.txt 的全新 venv** 导出；
全新环境实测 33/32/33 全通过、应用可导入、服务可启动；`uv.lock` 因离线无法解析，联网后 `uv lock` 一条命令即可补。

## 九·七、常见失败与自诊断（实测沉淀）

「测试连接」在鉴权失败时会自动追加一条**诊断**，区分「Key 无效」与「Key 类型不对」：

| 现象 | 上游返回 | 面板显示 |
|---|---|---|
| Key 填错/已撤销 | `401` + 上游 error.message | `AI 鉴权失败（HTTP 401 · ...）｜诊断：密钥校验接口返回 HTTP 401…` |
| **OpenRouter 管理/配置密钥**（provisioning key） | `/chat/completions` → `401 {"error":{"message":"User not found.","code":401}}`；但 `/api/v1/key` → `200`，`is_management_key/is_provisioning_key: true` | `…｜诊断：该 Key 是 OpenRouter 的「管理/配置密钥（provisioning key）」，只能创建和管理其他密钥，不能调用推理接口。请到 openrouter.ai/settings/keys 新建一个普通 API Key…` |
| Key 有效但余额/额度/地区/策略受限 | `401/403`，`/key` → 200 且为普通 key | `…｜诊断：Key 本身有效，但推理请求被拒绝：可能是余额不足、免费额度用尽、地区限制或内容策略限制。` |
| 模型名不存在 | `404` 或 `400 model not found` | 提示检查模型名，并带上游原文 |
| 自定义端点没有 `/chat/completions` | 404 | `model_not_found` 提示；`chat_completions_url` 兼容 base_url 带不带 `/v1`、是否已含 `/chat/completions` |

诊断只对 `openrouter.ai` 端点启用（`provider.diagnose_auth`），其他厂商不产生额外请求。
**诊断过程不读取、不回显密钥**，只带上游 `error.message`（单行、截断 120 字）。

> 真实案例：使用 OpenRouter 的 `sk-or-v1-…` 管理密钥（`is_provisioning_key: true`）调用推理接口，
> 上游固定返回 `401 User not found.`——这类密钥只能在 `/api/v1/keys` 下管理密钥，必须换普通 API Key。

## 九·八、模型名下拉选择（免手敲）

- 后端 `GET /api/ai/models`：走各家 OpenAI 兼容的 `GET {base_url}/models`，统一成 `{id, name, context, free}`，
  去重、去空白、按 id 排序；OpenRouter 的 `pricing.prompt/completion = 0` 与 `:free` 后缀都识别为免费。
- 前端「模型名」输入框挂了 `datalist`：**点输入框就出候选，输入关键字自动筛选**；
  右上角「获取可用模型」按钮（成功后变「刷新列表（N）」）；「测试连接」成功后会自动拉一次列表。
- 「只看免费模型」勾选框显示免费数量（OpenRouter 实测 437 个模型 / 14 个免费）。
- 拉取失败（无 Key、服务商无此接口、限流、超时）只显示一行错误，**不影响手动输入**。

实测（OpenRouter）：`count=437`，`nvidia/nemotron-3.5-lightning:free` 在列表中且 `free=true / context=1000000`；
勾选免费过滤后剩 14 个，全部带「免费」标识。

## 九·九、AI 面板重做：按字段一键填充（追加实现）

### 每个按钮固定一件事，点完直接写进表单

| 字段（表单里的项） | 按钮 | 一次请求填什么 |
|---|---|---|
| 全部 | **⚡ 一键补全** | 领域 + 父级 + 关联 + 标签 + 英文名 + 简介，一次请求全给 |
| 英文名 | 生成 | 通用英文术语（只接受 ASCII，否则丢弃并提示） |
| 标签 | 推荐 | 2-5 个短词，自动去重、限长 20 字 |
| 领域 / 父级 / 关联 | 定归属 | 领域必须在真实领域内；父级必须存在且同领域；关联去重、排除父级 |
| 核心简介 | 生成 / 补充 / 优化 | 80-160 字中文（上限 240 字自动截断） |

- 每次点击只发**一次** `POST /api/ai/fill`，字段越少给的 token 上限越小（700/1000/1400）→ 更快。
- 结果**直接写入表单**（英文名/标签/归属/简介），同时出现「撤销」按钮，恢复到点击前的内容。
- 仍然不落库：写入只发生在前端表单 state，保存还是用户点原来的保存按钮。

### 空内容的根因与修复（重要）

| 问题 | 根因 | 修复 |
|---|---|---|
| 点按钮返回空内容 | 模型是**推理型**：`max_tokens` 全被 reasoning 吃掉，`content` 为空 | OpenRouter 端点默认加 `reasoning: {"enabled": false}`；实测同一模型 **8.1s/空内容 → 1.4s/正常内容**；同时识别 `finish_reason=length` 与 `reasoning` 字段给出可执行提示 |
| 结构校验失败 | 模型返回 `relations: ["n-bio"]` 或 `tags: "a, b"` | `RawFill` 加容错校验：字符串/字典/逗号串都能吃下 |
| 父级总给不出来 | 新词条还没选领域时候选窗口为空 | 候选补充「分支节点」（已有子节点的），按子节点数排序；父级只要求「真实存在 + 同领域」 |
| 默认额度偏小 | 默认 1200 token | 默认上调到 2400，并在「AI 配置」增加「最大输出」输入框 |

实测（OpenRouter `nvidia/nemotron-3.5-lightning:free`）：
- 定归属 3.0s → 领域 自然科学 / 父级 细胞 / 关联 +2
- 推荐标签 3.5s → 细胞器、能量转换
- 生成英文名 2.5s → Mitochondrion
- 生成简介 2.5s → 79 字准确内容
- **一键补全 3.0s** → 领域 自然科学 / 父级 光合作用 / 标签 2 个 / 英文名 Chloroplast / 简介 77 字（全部一次填好，可撤销）

## 九·十、按名称检索 + 一键清空（追加实现）

### 1. 候选改为「按名称检索」

原来候选是「子节点数最多的分支节点」→ 与用户输入的名称无关，模型只能瞎猜。现在分四步：

1. `store.search(name)` 直接命中；
2. **名称相关性打分**（覆盖全库，不限领域）：标题完全一致 +100、标题包含 +40、
   中文 2 字滑窗命中标题 +12 / 英文名 +10 / 标签 +8 / 正文 +3，取前 24 个；
3. 命中节点所属领域的分支节点（父级候选更靠谱）；
4. 其余分支节点补足到 40 个。

实例：`叶绿体` → 叶绿素/光合作用/生物学；`丝绸之路` → 汉朝/古代文明；`复利` → 宏观经济学。

### 2. 提示词改为「名称是唯一依据」

- 明确写「界面默认领域只是默认值，**不是命令**」，与名称不符时按名称改，并在 `why` 里说明；
- 给 9 个领域各加一句**范围说明**（这样「抗体该进医学还是生物学」有依据可判）；
- 加 9 组**边界判例**：疾病/人体/免疫/药理→医学健康；基础研究对象→自然科学；
  电影手法/绘画/文学/哲学/设计→人文艺术；古代王朝/考古/文物→历史文明；现行制度/法律→社会政治 …

### 3. 准确率实测（故意把表单领域设成 natural-science，验证「名称优先」）

| 名称 | 应归领域 | 结果 | 父级 | 耗时 |
|---|---|---|---|---|
| 抗体 | 医学与健康 | ✅ 医学与健康 | 免疫与微生物 | 3.3s |
| 疫苗 | 医学与健康 | ✅ 医学与健康 | 免疫系统 | 4.0s |
| 蒙太奇 | 人文与艺术 | ✅ 人文与艺术 | 实践美学 | 5.9s |
| 敦煌壁画 | 历史与文明 | ✅ 历史与文明 | 古代文明 | 1.6s |
| 通货膨胀 | 经济与商业 | ✅ 经济与商业 | 宏观经济学 | 3.7s |
| 科举制 | 历史与文明 | ✅ 历史与文明 | 古代文明 | 3.2s |
| 包豪斯 | 人文与艺术 | ✅ 人文与艺术 | 实践美学 | 9.8s |
| 黑洞蒸发 | 自然科学 | ✅ 自然科学 | 天文学 | 3.5s |
| 贝叶斯定理 | 数学与逻辑 | ✅ 数学与逻辑 | 概率论 | 8.2s |
| 光刻机 | 技术与工程 | ✅ 技术与工程 | 人工智能* | 2.2s |

加判例前同组数据为 **4/8**，加判例后 **10/10**。
（*父级「人工智能」不够贴切，属知识库缺少「半导体」分支，可在候选里手动改。）

### 4. 一键清空

AI 面板头部新增「一键清空」：清掉英文名、标签、关联、父级、简介，**保留名称与领域**，
清空后同样给「撤销」；没有可清内容时按钮置灰。

### 5. 不再无限等待

`urllib` 的 timeout 只管单次 socket 操作，免费模型排队时能拖 45 秒以上。现在加整体闸门
`asyncio.wait_for(timeout_s + 3s)`，超时返回明确提示；按钮同时显示「AI 处理中… 12s」，让人知道还活着。

## 十、已知限制

| 限制 | 说明 | 是否阻塞 |
|---|---|---|
| 未用 httpx | 环境无法安装依赖，改用 stdlib + `to_thread`；接口已隔离，可一处替换 | 不阻塞 |
| 候选窗口 40 个 | 名称无匹配时只有同领域节点，跨领域关系建议可能偏少（会给出 warning） | 不阻塞，可调 `MAX_CANDIDATES` |
| 模型名预设会过期 | 各厂商模型名更新频繁，`KG_AI_MODEL` 永远可覆盖 | 不阻塞 |
| AI 面板文案仅中文 | 现有 EN 模式下该面板仍显示中文 | 不阻塞 |
| 无 Token 成本统计 | 计划明确不做 | — |

**结论：Phase 4 完成，可进入 Phase 5。**
