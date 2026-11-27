---
schema_version: 1
id: n-agent
title: Agent（智能体）
english_name: AI Agent
type: concept
domain: technology-engineering
parent_id: n-rag
related_ids:
- n-llm
- n-rag
- n-cognitive-bias
- n-robotics
tags:
- 工作流
- 工具调用
stage: 萌芽
created_at: '2026-11-25T12:34:43+08:00'
updated_at: '2026-11-25T12:34:43+08:00'
---

Agent（智能体）指能自主拆解目标、调用工具并多轮迭代完成任务的大模型应用形态。它通常由规划、记忆与工具调用三部分组成，反复执行「思考—行动—观察」直到目标达成。与单轮问答相比，它的难点从「生成」转移到「过程控制」：一次错误的调用会沿链条累积放大。
