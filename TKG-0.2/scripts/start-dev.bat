@echo off
REM Knowledge Garden 0.2 — dev startup (backend + frontend)
setlocal
cd /d "%~dp0.."

if not exist "backend\.venv\Scripts\python.exe" (
    echo [ERROR] backend\.venv not found. Run: cd backend ^&^& uv venv --python 3.12 ^&^& uv pip install -r requirements.txt
    pause
    exit /b 1
)
if not exist "frontend\node_modules" (
    echo [ERROR] frontend\node_modules not found. Run: cd frontend ^&^& npm install
    pause
    exit /b 1
)

echo Starting Knowledge Garden backend (127.0.0.1:8000)...
start "KnowledgeGarden Backend" cmd /k "cd /d %~dp0..\backend && .venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000"

echo Starting Knowledge Garden frontend (http://localhost:5173)...
cd /d "%~dp0..\frontend"
call npm run dev
