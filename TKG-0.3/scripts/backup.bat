@echo off
REM ============================================================
REM  Knowledge Garden 0.3 — 手动备份（文件级复制，无需运行程序）
REM  将 data 下的知识数据复制到 data/backups/manual-<时间戳>/
REM ============================================================
setlocal
cd /d "%~dp0.."

if not exist "data" (
    echo [错误] 未找到 data 目录
    pause
    exit /b 1
)

set TS=%date:~0,4%%date:~5,2%%date:~8,2%-%time:~0,2%%time:~3,2%%time:~6,2%
set TS=%TS: =0%
set TARGET=data\backups\manual-%TS%

if not exist "%TARGET%" mkdir "%TARGET%"
copy /Y "data\nodes.json" "%TARGET%\nodes.json" >nul
copy /Y "data\queue.json" "%TARGET%\queue.json" >nul
copy /Y "data\domains.json" "%TARGET%\domains.json" >nul

echo 已备份到 %TARGET%
pause
