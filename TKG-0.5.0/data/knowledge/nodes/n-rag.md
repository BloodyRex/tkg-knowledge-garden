---
schema_version: 1
id: n-rag
title: RAG
english_name: Retrieval-Augmented Generation
type: concept
domain: technology-engineering
parent_id: n-llm
related_ids:
- n-llm
- n-agent
- n-knowledge-graph
- n-information-theory
tags:
- 知识检索
- LLM
stage: 成长
created_at: '2026-11-25T12:34:43+08:00'
updated_at: '2026-11-25T12:34:43+08:00'
---

RAG（检索增强生成）在生成之前先从外部知识库检索相关片段，把检索结果作为上下文送入模型。它让模型可以使用训练数据之外、且能随时更新的资料，并让答案带有可追溯的来源。效果上限主要由检索质量与文档切分策略决定：检索错了，生成得再流畅也没有意义。
