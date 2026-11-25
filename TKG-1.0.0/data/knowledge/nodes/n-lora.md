---
schema_version: 1
id: n-lora
title: LoRA
english_name: Low-Rank Adaptation
type: concept
domain: technology-engineering
parent_id: n-transformer
related_ids:
- n-llm
- n-transformer
- n-neural-network
tags:
- 参数高效微调
- LLM
stage: 成长
created_at: '2026-11-25T12:34:43+08:00'
updated_at: '2026-11-25T12:34:43+08:00'
---

LoRA（低秩适配）在原有权重旁插入一对低秩矩阵来微调模型，只训练这一小部分参数就能让大模型适配特定任务。冻结主干、只更新低秩增量，使微调所需的显存与存储大幅下降。多个 LoRA 可以在同一基座模型上切换加载，这让「一个模型多种用途」变得现实可行。
