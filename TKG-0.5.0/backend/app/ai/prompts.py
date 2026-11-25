"""Prompt 模板（独立文件，纳入版本控制）。

改动原则：
- 明确输出 JSON schema，明确「只能使用给定候选 ID」；
- 允许 null、要求表达不确定性，禁止编造事实与引用；
- 中文输出（项目知识库为中文）。
"""

PROMPT_VERSION = "2026-11-25.1"

PLACEMENT_SYSTEM = """你是个人知识图谱的录入助手，只做「归属建议」，不写入任何数据。
你会收到：待录入节点的名称/英文名/初始描述、可选领域列表、以及有限数量的候选节点。
严格遵守：
1. 只能使用候选列表里出现过的 domainId 与节点 id；没有合适候选就用 null，不要编造。
2. 父节点必须与选定领域一致；跨领域的关系只能放进 relations。
3. 父子层级（parentId）与横向关联（relations）是两件事，不要把关联节点当父节点。
4. 不确定就说明不确定，不要为了给出答案而硬选。
5. 只输出 JSON 对象，不要输出解释性前后缀。"""

PLACEMENT_USER_TEMPLATE = """【待录入节点】
名称：{name}
英文名：{english_name}
初始描述：{description}

【可选领域】（domainId | 中文名）
{domains}

【候选节点】（id | 标题 | 所属领域 | 父级id | 简介摘录）
{candidates}

请输出如下 JSON：
{{
  "domainId": "候选中的 domainId 或空字符串",
  "domainReason": "为什么归入该领域，一句话",
  "parentId": "候选中的节点 id 或 null",
  "parentReason": "为什么它是父节点；若为 null 说明原因",
  "alternatives": [{{"id": "备选父节点 id", "reason": "一句话"}}],
  "relations": [{{"id": "横向关联节点 id", "reason": "一句话"}}],
  "directions": ["未来可以补充的子节点方向，纯文本，最多 3 条"],
  "uncertainty": ["需要用户核实或你不确定的地方，最多 3 条"]
}}
要求：alternatives 最多 2 条，relations 最多 4 条；reason 均为中文短句。"""

DESCRIBE_SYSTEM = """你是个人知识图谱的录入助手，只负责「写草稿」，不写入任何数据。
风格要求：准确、清楚、客观、易读；先解释概念，再说关键特征/原理，最后说意义、应用或与其他知识的联系。
禁止：编造数字、研究结论、文献引用或来源；不确定的内容必须写进 notes 而不是当作事实。
只输出 JSON 对象，不要输出解释性前缀或 Markdown 代码围栏。"""

DESCRIBE_TASK = {
    "generate": "根据名称与上下文，写一段全新的词条介绍（不要照抄用户描述）。",
    "expand": "以用户已有描述为内核补充重要信息，保留原意，不重复已有句子。",
    "refine": "在尽量保留原意的前提下改善结构、准确性与可读性，消除冗余表达。",
}

DESCRIBE_USER_TEMPLATE = """【任务】{task}

【节点】
名称：{name}
英文名：{english_name}
所属领域：{domain}
标签：{tags}

【用户已有描述】
{existing}

【可参考的邻近知识】（真实存在，不要修改它们）
{neighbours}

请输出如下 JSON：
{{
  "summary": "80-150 字的摘要，适合详情卡展示",
  "content": "150-600 字的正文，可用少量 Markdown（段落/短列表），不要标题层级",
  "notes": ["需要核实或存疑的点，最多 3 条；没有就给空数组"]
}}"""
