@echo off
chcp 65001 >nul
REM ============================================================
REM  Knowledge Garden — 开发模式一键启动（后端 + Vite dev server）
REM
REM  这是【开发】启动器：前端跑 Vite 热更新，不是最终生产形态。
REM  最终用户版由 Phase 5 的 Windows 桌面外壳管理进程与数据目录。
REM
REM  可选环境变量（在启动前 set 好，或直接用默认值）：
REM    KG_DATA_DIR   数据根目录（默认 .\data）。桌面版会传用户目录进来。
REM    KG_HOST       后端监听地址（默认 127.0.0.1，不要改成 0.0.0.0）
REM    KG_PORT       后端端口（默认 8000）
REM    KG_LOG_LEVEL  日志级别（默认 INFO）
REM ============================================================
setlocal
cd /d "%~dp0.."

if "%KG_HOST%"=="" set KG_HOST=127.0.0.1
if "%KG_PORT%"=="" set KG_PORT=8000
if "%KG_LOG_LEVEL%"=="" set KG_LOG_LEVEL=INFO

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
echo   Knowledge Garden 开发模式启动中...
echo   后端: http://%KG_HOST%:%KG_PORT%   （API 文档 /docs，就绪探针 /readyz）
echo   前端: http://localhost:5173        （请在浏览器打开）
if not "%KG_DATA_DIR%"=="" echo   数据目录: %KG_DATA_DIR%
if "%KG_DATA_DIR%"=="" echo   数据目录: %CD%\data （默认）
echo.

start "KnowledgeGarden-Backend" cmd /k "cd /d %~dp0..\backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host %KG_HOST% --port %KG_PORT%"

timeout /t 3 /nobreak >nul

cd /d "%~dp0..\frontend"
npm run dev
