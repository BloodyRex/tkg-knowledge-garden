@echo off
chcp 65001 >nul
REM ============================================================
REM  Knowledge Garden — 完整备份
REM  复用后端 Store.backup()，备份内容：
REM    data\backups\<时间戳>\
REM      knowledge\nodes\*.md    ← Markdown 权威知识文件（之前漏掉的就是它）
REM      domains.json / queue.json / nodes.json / manifest.json
REM  不会覆盖或删除任何现有数据。
REM ============================================================
setlocal
cd /d "%~dp0.."

if not exist "backend\.venv\Scripts\python.exe" (
    echo [错误] 未找到后端环境 backend\.venv，请先按 README 初始化。
    pause
    exit /b 1
)

if "%~1"=="" (
    backend\.venv\Scripts\python.exe scripts\backup.py
) else (
    backend\.venv\Scripts\python.exe scripts\backup.py --data-dir "%~1"
)

echo.
pause
