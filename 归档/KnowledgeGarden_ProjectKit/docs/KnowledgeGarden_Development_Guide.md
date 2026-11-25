# Knowledge Garden --- 项目开发指南

**版本：** 1.0\
**状态：** MVP 开发基线\
**产品定位：** 本地优先、AI
辅助整理、人工审核入库、图谱驱动探索的个人知识管理系统。

------------------------------------------------------------------------

## 1. 项目目标与不可变原则

Knowledge Garden
将用户日常遇到的跨学科关键词条整理为可持续生长的个人知识图谱。用户输入词条后，AI
分析词条、提出分类与关联建议、生成简介和参考来源；用户审核通过后，内容才进入正式知识库。

### 1.1 已确认的产品选择

  项目          决策
  ------------- ------------------------------------------------------
  图谱布局      Hybrid：默认树状分类，支持局部网络关系探索
  AI 写入方式   Review：AI 生成建议，人工审核后入库
  词条详情      Card：点击节点后在右侧展示详情卡片
  数据存储      Markdown 文件是唯一权威数据源
  本地索引      SQLite，仅作缓存、搜索和查询索引，可从 Markdown 重建
  本地服务      React + TypeScript 前端，Python FastAPI 后端
  图谱引擎      Cytoscape.js
  AI 接入       OpenAI 兼容 API，Provider 可扩展
  节点视觉      纯文字和简单 Icon，不使用图片
  分类结构      多领域、多层级，不设人为层级上限
  知识关系      主分类树 + 跨分类/跨领域关联网络

### 1.2 必须长期遵守的原则

1.  **知识库是中心，AI 是辅助工具。**
2.  Markdown 是知识内容的唯一权威来源；SQLite、JSON 索引均可重建。
3.  正式知识库与 `pending/` 待审核区严格隔离。
4.  AI 不得绕过人工审核直接写入正式知识库。
5.  节点 ID 永久稳定，不得使用名称或文件路径作为主键。
6.  文件夹路径不等于知识关系；分类移动不得破坏交叉关联。
7.  一个概念原则上只保留一个正式词条；别名和跨领域视角通过元数据及关系表达。
8.  默认渐进加载，不一次性渲染整个知识库。
9.  所有外部文件修改都应可被检测、校验和同步。
10. 所有数据写入、移动、删除和审核操作都必须有错误处理与恢复策略。

------------------------------------------------------------------------

## 2. MVP 范围

### 2.1 MVP 必须实现

-   多知识领域导航与切换。
-   Hybrid 图谱：树状展开/收缩、局部网络探索。
-   节点拖动、缩放、平移、搜索定位和高亮。
-   右侧知识详情卡片。
-   词条快速输入。
-   AI 分析：重复候选、领域、父分类、简介、别名、关联、参考来源候选。
-   人工审核：编辑、通过、驳回。
-   Markdown 文件读取、写入和解析。
-   Watchdog 文件监听：新增、修改、删除、移动/重命名。
-   SQLite 索引与 FTS5 全文搜索。
-   WebSocket/SSE 通知前端刷新。
-   AI Provider 设置：Base URL、API Key、模型名称、超时等。
-   自定义知识库目录。
-   全量重建索引。
-   基础日志、异常提示、备份说明和 Windows 启动脚本。

### 2.2 建议纳入 MVP 的轻量功能

**Knowledge Inbox（知识收集箱）** - 快速收集：只保存词条名称，不立即调用
AI。 - 立即分析：直接进入 AI 分析和审核流程。 -
支持逐条处理；批量分析可作为 MVP 后段功能。 - Inbox
内容不属于正式图谱节点。

### 2.3 暂不纳入 MVP

-   云端同步和多人协作。
-   完整 RAG 问答系统。
-   自动大规模网页爬取。
-   图片、音频、视频节点。
-   账号体系和云端数据库。
-   自动知识推理和复杂评分。
-   向量数据库及语义搜索（预留扩展接口即可）。

------------------------------------------------------------------------

## 3. 总体技术架构

### 3.1 前端

-   React
-   TypeScript
-   Vite
-   Tailwind CSS
-   shadcn/ui
-   Cytoscape.js
-   Zustand
-   TanStack Query
-   Lucide Icons

前端职责： - 页面布局、领域导航、图谱交互。 -
详情卡片、搜索、Inbox、审核界面和设置页面。 - 通过 REST API
获取数据，通过 WebSocket/SSE 接收变更事件。 -
不直接访问本地文件系统，不保存 API Key。

Cytoscape.js 必须封装在独立 Graph Adapter/组件中。业务层使用项目自己的
Graph DTO，不直接依赖 Cytoscape 内部对象，以便未来替换图谱渲染引擎。

### 3.2 后端

-   Python 3.11+
-   FastAPI
-   Pydantic
-   Watchdog
-   PyYAML
-   Markdown parser
-   SQLite + FTS5
-   WebSocket 或 SSE

后端职责： - 本地文件读写、Markdown/YAML 解析与校验。 -
图谱数据组装、搜索和索引维护。 - 文件监听和变更事件广播。 - AI Provider
调用与结构化输出校验。 - 审核、入库、备份和恢复。 - API Key 安全保存。

### 3.3 数据流

``` text
用户输入词条
    ↓
后端查重与上下文检索
    ↓
AI 分析并返回结构化 Proposal
    ↓
Pydantic 校验 + 业务规则校验
    ↓
保存到 pending/
    ↓
用户在 Review UI 修改/确认
    ↓
二次校验 + 冲突检测
    ↓
原子写入正式 Markdown
    ↓
更新 SQLite 索引
    ↓
WebSocket/SSE 通知前端
    ↓
图谱更新
```

外部修改 Markdown 的路径：

``` text
外部编辑器修改文件
    ↓
Watchdog 事件防抖
    ↓
解析文件 + 校验
    ↓
更新索引/记录错误
    ↓
广播事件
    ↓
前端局部刷新
```

------------------------------------------------------------------------

## 4. 知识模型与数据规范

### 4.1 节点类型

-   `domain`：顶层知识领域。
-   `category`：任意深度的分类节点。
-   `concept`：具体知识词条。

### 4.2 KnowledgeNode

建议字段：

``` typescript
interface KnowledgeNode {
  id: string;                 // 永久唯一 ID
  name: string;
  english_name?: string;
  aliases: string[];
  node_type: "domain" | "category" | "concept";
  domain_id: string;
  parent_id: string | null;
  description: string;
  tags: string[];
  file_path?: string;
  created_at: string;
  updated_at: string;
}
```

### 4.3 KnowledgeRelation

``` typescript
interface KnowledgeRelation {
  id: string;
  source_id: string;
  target_id: string;
  relation_type:
    | "related_to"
    | "contrast"
    | "influences"
    | "applied_in"
    | "prerequisite";
  description?: string;
  created_at: string;
}
```

分类父子关系由 `parent_id`
表达，不在关系表中重复保存。跨分类关联独立保存。关系方向必须明确；例如
`influences` 有方向性，`related_to` 通常按无向语义处理。

### 4.4 Frontmatter 规范

``` yaml
---
id: "稳定唯一 ID"
type: concept
name: "反式脂肪酸"
english_name: "Trans fatty acids"
domain_id: "natural-science"
parent_id: "unsaturated-fatty-acids"
aliases:
  - "反式脂肪"
  - "Trans fats"
tags:
  - 化学
  - 营养科学
relations:
  - target_id: "cis-fatty-acids"
    type: "contrast"
    description: "构型差异"
references:
  - title: "WHO"
    url: "https://www.who.int/"
    status: "unverified"
created_at: "2026-11-24T10:00:00+08:00"
updated_at: "2026-11-24T10:00:00+08:00"
---
```

参考来源状态至少区分： - `verified`：实际核验过页面与内容。 -
`unverified`：AI 或用户提供、尚未核验。

禁止将模型生成但未验证的链接标记为 `verified`。

### 4.5 分类文件

分类目录内使用 `_category.md` 保存分类元数据。顶层领域由 `domains.json`
管理。分类可以任意深度，但必须有稳定 ID 和有效父节点。

### 4.6 ID 与文件路径

-   使用 UUID/UUIDv7 或等价稳定 ID。
-   文件名采用 slug，不能作为唯一标识。
-   重命名或移动文件不得改变节点 ID。
-   文件路径可变更，索引必须根据文件内容中的 ID 重新映射。
-   对同名不同概念，允许不同 ID，并要求简介/领域等信息辅助区分。

### 4.7 重复词条规则

-   明确重复：提示已有词条，不创建新节点。
-   可能重复：列出候选，由用户决定复用、合并或新建。
-   新知识：进入正常审核。
-   不能仅凭名称相似自动合并。
-   别名应纳入搜索索引。

------------------------------------------------------------------------

## 5. 文件与目录结构

建议项目代码与用户知识库分离。知识库路径必须可配置，不得硬编码在安装目录。

``` text
KnowledgeGarden/
├── README.md
├── .env.example
├── .gitignore
├── frontend/
│   └── src/
│       ├── components/
│       │   ├── layout/
│       │   ├── graph/
│       │   ├── knowledge/
│       │   ├── review/
│       │   ├── inbox/
│       │   └── settings/
│       ├── stores/
│       ├── services/
│       ├── hooks/
│       ├── types/
│       └── styles/
├── backend/
│   ├── main.py
│   ├── api/
│   ├── core/
│   ├── models/
│   ├── services/
│   ├── ai/
│   │   ├── providers/
│   │   ├── prompts/
│   │   └── schemas/
│   └── tests/
├── data/
│   ├── config/
│   │   └── domains.json
│   ├── pending/
│   ├── index/
│   │   └── knowledge.db
│   ├── logs/
│   └── inbox/
├── scripts/
│   ├── start.bat
│   ├── start.ps1
│   └── rebuild_index.py
└── docs/
```

用户知识库示例：

``` text
KnowledgeBase/
├── natural-science/
│   ├── biology/
│   │   ├── _category.md
│   │   └── zoology/
│   │       ├── _category.md
│   │       └── octopus.md
│   └── chemistry/
│       └── fatty-acids/
│           ├── _category.md
│           └── trans-fatty-acids.md
├── technology/
├── history/
├── economics/
├── humanities/
└── general/
```

目录只是文件组织方式，真实父子关系以 Frontmatter 的 ID 字段为准。

------------------------------------------------------------------------

## 6. AI 引擎与审核

### 6.1 Provider 抽象

实现统一接口，例如：

``` python
class BaseAIProvider:
    async def generate(self, messages, response_schema=None):
        raise NotImplementedError

    async def test_connection(self):
        raise NotImplementedError
```

第一版实现 OpenAI Compatible
Provider。Provider、模型配置和提示词应分离，避免把某家服务商写死在业务逻辑中。

API Key： - 只保存在后端本地配置或系统安全存储中。 - 不得进入前端
bundle、浏览器 localStorage、Markdown、日志或 Git。 -
设置接口读取时只返回是否已配置及脱敏信息，不返回完整密钥。

### 6.2 AI 分析步骤

1.  规范化用户输入。
2.  查询正式知识库和 Inbox。
3.  检测精确重复及相似候选。
4.  读取相关领域和分类上下文。
5.  推荐主领域和父分类。
6.  如确有必要，提出新分类建议。
7.  生成简洁简介、别名和标签。
8.  推荐与已有词条的关系。
9.  给出参考来源候选及核验状态。
10. 返回结构化 JSON。
11. Pydantic 和业务规则校验。
12. 保存待审核 Proposal。

AI
应优先复用现有分类。低置信度、分类冲突、可能重复、来源异常时，必须显著提示用户。

### 6.3 Review 流程

Proposal 状态： - `pending` - `approved` - `rejected`

用户可编辑名称、英文名、简介、领域、父分类、别名、标签、关系和来源。

批准时： 1. 检查 Proposal 状态。 2. 检查目标文件是否已被外部修改。 3.
检查 ID、父节点、关系目标和重复项。 4. 校验 Markdown/YAML。 5.
以临时文件写入并原子替换。 6. 更新 SQLite 索引。 7.
记录审核结果和操作日志。 8. 广播更新事件。

任何一步失败，都必须给出明确错误，并允许重试或恢复。不得静默丢失
Proposal。

------------------------------------------------------------------------

## 7. 图谱交互与视觉规范

### 7.1 页面布局

-   顶部：项目名称、搜索、添加词条、设置。
-   左侧：领域导航、领域统计、收藏入口。
-   中央：图谱画布。
-   右侧：详情卡片。

### 7.2 Tree Mode

-   默认模式。
-   展示领域和分类层级。
-   支持展开/收缩、拖动、缩放、平移。
-   初始只展示有限层级。
-   展开节点时按需请求子节点。
-   支持搜索定位、路径高亮。

### 7.3 Local Network Mode

-   从当前节点出发展示局部关联。
-   默认展示一到两层邻接关系。
-   分类边与关联边使用不同线型/视觉编码。
-   支持返回树状视图。
-   不默认展示整个库的全部关联边。

### 7.4 节点视觉

-   Domain：较明显的节点样式。
-   Category：中等视觉权重。
-   Concept：较轻量节点。
-   节点只显示简单 Icon 和名称，必要时显示子节点数量。
-   不使用图片、缩略图或复杂装饰。
-   颜色用于区分节点类型/领域，不用于暗示知识正确性或重要性。
-   必须考虑深色与浅色主题的可读性。

### 7.5 性能

-   默认只加载当前领域。
-   渐进加载和局部渲染。
-   搜索结果直接定位，不强制加载全图。
-   图谱引擎与业务数据模型解耦。
-   需要针对数百、数千节点进行性能测试。

------------------------------------------------------------------------

## 8. 文件监听与索引一致性

Watchdog 监听知识库目录，覆盖新增、修改、删除、移动和重命名。

必须实现： - 事件防抖。 - 同一文件连续事件合并。 -
内容哈希或版本检查。 - 临时文件/编辑器交换文件过滤。 - 无效 Frontmatter
错误记录。 - 失效父节点和关系目标检测。 - 文件删除后的索引清理。 -
移动后通过稳定 ID 更新路径。 - 全量索引重建。 -
索引重建前备份或可恢复策略。

文件系统与 SQLite 不具备跨资源原子事务。实现时应采用可恢复流程：Markdown
是最终事实；索引更新失败时记录错误并允许重建，不能反向修改或删除有效
Markdown 来"迁就"索引。

外部 MD
文件格式错误时，不应静默删除旧索引。应保留最后一次有效索引并将该文件标记为解析错误，提示用户修复。

------------------------------------------------------------------------

## 9. API 设计

至少提供：

  Method     Endpoint                              用途
  ---------- ------------------------------------- -----------------------
  GET        `/api/domains`                        获取领域
  GET        `/api/graph/{domain_id}`              获取领域图谱/首屏数据
  GET        `/api/graph/node/{node_id}`           获取节点局部图谱
  GET        `/api/knowledge/{node_id}`            获取详情
  GET        `/api/knowledge/search`               搜索
  PUT        `/api/knowledge/{node_id}`            编辑词条
  POST       `/api/ai/analyze`                     AI 分析
  GET        `/api/review/pending`                 待审核列表
  GET        `/api/review/{proposal_id}`           审核详情
  POST       `/api/review/{proposal_id}/approve`   审核通过
  POST       `/api/review/{proposal_id}/reject`    驳回
  GET/PUT    `/api/settings/ai`                    AI 设置
  POST       `/api/system/rebuild-index`           重建索引
  GET/POST   `/api/inbox`                          收集箱读写

WebSocket：`/ws/events`

事件至少包括： - `knowledge.created` - `knowledge.updated` -
`knowledge.deleted` - `graph.updated` - `review.created` -
`index.rebuilt` - `index.error`

所有 API 输入必须校验；错误返回结构统一；耗时 AI
调用需要超时、取消和错误提示。

------------------------------------------------------------------------

## 10. 安全、备份与可靠性

-   默认仅绑定 `127.0.0.1`，不向局域网暴露服务。
-   对修改类 API 做 Origin/Host 校验或本地会话保护，降低 DNS
    rebinding/跨站请求风险。
-   API Key 不进入前端、不写入日志。
-   对 Markdown 文件路径做根目录约束，防止路径穿越。
-   文件写入使用安全路径解析和原子写入。
-   用户确认删除；默认不永久删除，可先移入回收/归档目录。
-   提供知识库备份与恢复说明。
-   SQLite 索引可重建。
-   关键操作记录日志，但不得记录密钥或敏感正文。
-   文件冲突时提示用户，不得静默覆盖。

------------------------------------------------------------------------

## 11. 分阶段开发与验收

### Phase 0：工程勘察与设计冻结

交付： - 检查 Node/Python 环境。 - 确认依赖版本和启动方式。 -
输出架构图、数据模型、API 草案。 - 创建 ADR（Architecture Decision
Records）记录重要决策。 - 确认知识库目录与配置方案。

验收：开发计划与本指南一致；任何偏离先提交理由和影响，不得自行改变核心决策。

### Phase 1：基础界面与模拟图谱

交付： - React/Vite 项目。 - FastAPI 基础服务。 - 领域导航。 - Cytoscape
Adapter。 - Tree Mode 和 Local Network Mode。 - 右侧详情卡片。 -
搜索定位（可先使用模拟数据）。

验收： - 可以切换多个领域。 - 可以展开/收缩分类。 -
可以进入局部网络并返回。 - 点击节点显示详情卡片。 - 节点仅文字和
Icon。 - 无需 AI 即可运行演示。

### Phase 2：Markdown 知识库与自动同步

交付： - Frontmatter Schema。 - Markdown 解析和写入。 - SQLite 索引与
FTS5。 - Watchdog。 - WebSocket/SSE 更新。 - 索引重建工具。 -
自定义知识库路径。

验收： - 新建/修改/删除/移动 MD 后索引正确更新。 -
页面无需重启即可刷新。 - 无效 MD 不造成静默数据丢失。 -
重建索引后图谱结果一致。

### Phase 3：AI 分析与人工审核

交付： - Provider 接口。 - OpenAI Compatible Provider。 - AI
设置页面。 - 结构化输出与 Pydantic 校验。 - 查重与分类上下文。 -
Proposal 存储。 - Review UI。 - 安全批准入库流程。

验收： - 输入词条后生成审核 Proposal。 - AI 不能直接写正式知识库。 -
用户可以编辑分类和关系。 - 批准后生成正确 MD 并更新图谱。 -
驳回不会污染正式知识库。 - API 失败时 Proposal 不丢失。

### Phase 4：搜索与知识管理

交付： - 全文搜索和别名搜索。 - 词条编辑。 - 分类移动。 - 关系编辑。 -
失效关系检测。 - Inbox 快速收集。 - 变更记录。

验收：可以查找、编辑、移动和维护知识；跨领域关系不因分类移动而失效。

### Phase 5：稳定性与本地交付

交付： - Windows 启动脚本。 - 前端生产构建和 FastAPI 静态托管。 -
配置初始化。 - 日志和异常提示。 - 备份/恢复说明。 - README
和用户手册。 - 自动化测试。

验收：在干净的本地环境中按文档可启动；不依赖云端数据库；知识库可独立迁移。

------------------------------------------------------------------------

## 12. 测试清单

至少覆盖：

1.  多领域切换。
2.  多层级树状展开。
3.  局部网络关系展示。
4.  详情卡片显示。
5.  精确重复词条。
6.  可能重复词条。
7.  同名不同概念。
8.  分类新增和移动。
9.  跨领域关联。
10. 外部 MD 新增/修改/删除/移动。
11. 无效 YAML 和无效关系。
12. 索引重建。
13. AI API 超时和错误。
14. 结构化输出不合规。
15. Review 通过和驳回。
16. 批准时文件冲突。
17. API Key 不泄露。
18. 大量节点的渐进加载。
19. 重启后数据一致。
20. 备份恢复。

------------------------------------------------------------------------

## 13. 示例知识库

使用少量真实、可验证的示例词条，不要只用随机节点。

建议初始领域： - 自然科学 - 技术与人工智能 - 历史与文化 - 经济与金融 -
人文与社会 - 综合探索

示例词条： - 自然科学：反式脂肪酸、章鱼、光合作用、黑洞、进化论。 -
技术与人工智能：LLM、Transformer、LoRA、RAG、Agent。 -
历史文化：古希腊、丝绸之路、山海经、文艺复兴。 -
经济金融：美联储、国债、期权、通货膨胀。 -
人文社会：认知偏差、行为心理学、语言习得。

示例之间建立少量有事实依据的交叉关联，并明确来源状态。示例数据用于测试结构，不应伪装成经过全面学术审核的百科内容。

------------------------------------------------------------------------

## 14. Agent 工作纪律与变更控制

1.  开始前先阅读本指南，并检查现有项目目录；不得未经检查覆盖已有文件。
2.  先输出 Phase 0 计划，再开始编码。
3.  严格按阶段实施，不跳阶段。
4.  每阶段完成后运行测试、启动应用并记录结果。
5.  不得把"代码已生成"描述为"功能已验证"。
6.  不得擅自更换技术栈、存储原则、Hybrid 交互或 Review 流程。
7.  如果认为必须改变既定设计，先提交
    ADR：说明问题、备选方案、收益、风险和迁移成本，等待用户批准。
8.  每阶段更新 README、开发日志和 TODO。
9.  优先修复数据一致性、安全和可靠性问题，再做视觉微调。
10. 不得把 API
    Key、个人文件或真实用户知识上传到未经用户明确授权的外部服务。
11. 任何自动化操作不得静默覆盖用户文件。
12. 交付时提供实际运行命令、测试结果、已知限制和未完成事项。

------------------------------------------------------------------------

## 15. 最终交付标准

项目必须交付： - 完整可运行源代码。 - Windows 本地启动脚本。 -
`.env.example` 或安全配置初始化说明。 - 示例知识库。 - Markdown Schema
和模板。 - AI Provider 配置。 - Review 审核流程。 -
自动索引与文件监听。 - 测试代码及测试结果。 -
README、用户手册和故障排查指南。 - 备份、恢复和索引重建方法。

**最终产品标准：** 用户能够在本地输入一个关键词，获得 AI
生成的分类、简介和关联建议；人工审核后将其保存为
Markdown；图谱自动更新；用户也可以在外部编辑
Markdown，页面自动同步。整个系统不依赖云端数据库，知识始终由用户以普通文件形式掌控。
