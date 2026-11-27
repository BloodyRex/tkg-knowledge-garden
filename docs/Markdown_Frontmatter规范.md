# Markdown Frontmatter 规范

每个知识节点是一个独立 Markdown 文件：`data/knowledge/nodes/<id>.md`。**文件名 = 永久 ID**（改标题不改 ID）。

## 示例

```markdown
---
id: n-photosynthesis
title: 光合作用
english_name: Photosynthesis
type: concept
domain: natural-science
parent_id: null
related_ids:
- n-carbon-cycle
- n-chemosynthesis
tags:
- 生物学
- 能量代谢
stage: 常青
notes: |-
  1. 维基百科：[光合作用](https://zh.wikipedia.org/wiki/光合作用)
  2. 关键问题：暗反应与光反应如何耦合？
link_styles:
  n-quantum-mechanics: solid
created_at: '2026-11-25T01:00:12+08:00'
updated_at: '2026-11-25T01:00:12+08:00'
---

绿色植物与部分微生物利用光能将二氧化碳和水转化为有机物并释放氧气的核心生化过程。
```

## 字段规范（Frontmatter snake_case ↔ 内部 camelCase）

| Frontmatter | 内部字段 | 类型 | 说明 |
|---|---|---|---|
| `id` | `id` | string | 永久唯一 ID（= 文件名），不可因改标题而变 |
| `title` | `title` | string | 中文名称（必填） |
| `english_name` | `englishName` | string | 英文名（可空） |
| `type` | `type` | string | 节点类型，默认 `concept` |
| `domain` | `domainId` | string | 所属领域 ID |
| `parent_id` | `parentId` | string/null | 父级节点 ID（可空） |
| `related_ids` | `relations` | string[] | 关联节点 ID 数组 |
| `tags` | `tags` | string[] | 标签 |
| `stage` | `stage` | string | 常青 / 成长 / 萌芽 |
| `notes` | `notes` | string | 用户研究笔记（Markdown：编号列表/链接/引用），可空 |
| `link_styles` | `linkStyles` | map | 手动连线样式：`{对端 id: solid/dashed}`，可空 |
| `created_at` | `createdAt` | string | 创建时间（ISO 8601） |
| `updated_at` | `updatedAt` | string | 更新时间（ISO 8601） |
| （正文） | `content` | string | Markdown 正文 |

## 规则

- **永久 ID**：`id` 由后端生成（`n-` + uuid 前缀），与名称、路径无关；文件名与 `id` 一致。
- **YAML 解析失败明确报错**：非法 frontmatter 会抛出带文件名的明确错误，**绝不静默丢弃数据**。
- **布尔陷阱**：加载器把 YAML 1.1 布尔（`yes`/`on`/`true`）按字符串处理，标题为「yes」时不会变成 `True`。
- **往返保真**：`render` → `parse` 必须字段级一致（迁移脚本校验）；正文去掉首尾换行。
- **笔记格式**：`notes` 为空时不写入 frontmatter；非空时去掉行尾空白，多行内容写成 YAML 字面块（`|` / `|-`），便于在任意编辑器里直接改。旧文件没有该字段也能正常加载。
- **连线样式**：`link_styles` 只接受 `solid` / `dashed`；空映射不落盘。关系线覆盖存 id 较小的一端，层级线覆盖存子节点（key 为父节点 id）。
- **原子写**：写入临时文件 + `os.replace` 原子替换，避免程序中断损坏原文件。
