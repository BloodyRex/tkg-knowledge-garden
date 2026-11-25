@echo off
chcp 65001 >nul
REM ============================================================
REM  Knowledge Garden 0.5.0 — 一键启动（后端 + 前端）
REM  双击本文件即可启动。首次使用请先完成初始化（见 README.md）。
REM ============================================================
setlocal
cd /d "%~dp0.."

if not exist "backend\.venv\Scripts\python.exe" (
    echo [错误] 未找到后端环境 backend\.venv。
    echo 请先初始化（见 README.md 或运行 setup.bat）：
    echo   cd backend
    echo   uv venv --python 3.12
    echo   uv pip install -r requirements.txt
    echo.
    pause
    exit /b 1
)
if not exist "frontend\node_modules" (
    echo [错误] 未找到前端依赖 frontend\node_modules。
    echo 请先初始化（见 README.md 或运行 setup.bat）：
    echo   cd frontend
    echo   npm install
    echo.
    pause
    exit /b 1
)

echo.
echo   Knowledge Garden 正在启动...
echo   后端: http://127.0.0.1:8000   （API 文档 /docs）
echo   前端: http://localhost:5173  （请在浏览器打开）
echo   后端异常时，其独立窗口会保留错误信息，请查看。
echo.

start "KnowledgeGarden-Backend" cmd /k "cd /d %~dp0..\backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000"

timeout /t 3 /nobreak >nul

cd /d "%~dp0..\frontend"
npm run dev
