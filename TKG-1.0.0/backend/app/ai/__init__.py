"""AI 辅助知识管理（Phase 4）。

分层：
    config.py    环境变量 → AISettings，含主流厂商预设
    schemas.py   请求/响应 + 模型原始输出的 Pydantic 模型
    prompts.py   Prompt 模板（独立文件、可版本化）
    provider.py  调用 OpenAI-compatible Chat Completions，错误分类
    service.py   构建有限上下文、校验模型输出、返回结构化建议（不写库）

硬边界：本包不导入 repository/store 的任何写方法；AI 只产出建议，落库仍由用户
点击保存走既有 CRUD。
"""
