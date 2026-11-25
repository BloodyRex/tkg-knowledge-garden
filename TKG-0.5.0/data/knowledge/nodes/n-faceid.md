---
schema_version: 1
id: n-faceid
title: 人脸身份一致性
english_name: Facial Identity Consistency
type: concept
domain: technology-engineering
parent_id: n-comfyui
related_ids:
- n-comfyui
- n-lora
- n-computer-vision
tags:
- 图像生成
- 身份保持
stage: 成长
created_at: '2026-11-25T12:34:43+08:00'
updated_at: '2026-11-25T12:34:43+08:00'
---

人脸身份一致性指生成图像时让同一人物在不同姿态、光照与场景下仍保持可辨识的同一张脸。常见做法包括训练人物专属的 LoRA、使用身份编码器注入特征，或在采样过程中约束面部区域。它需要在「像」与「自然」之间权衡：约束过强会产生僵硬、千篇一律的脸。
