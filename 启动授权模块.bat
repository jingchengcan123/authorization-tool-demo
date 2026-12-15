@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 授权工具（独立运行）

rem ---- 找 Python：优先系统 python，其次 py 启动器 ----
set PY=
where python >nul 2>nul && set PY=python
if not defined PY (where py >nul 2>nul && set PY=py -3)
if not defined PY (
    echo 没有找到 Python，请先安装 Python 3 并勾选 Add to PATH。
    pause
    exit /b 1
)

echo ============================================
echo   授权工具（独立运行）
echo   本机访问   http://127.0.0.1:5010
echo   局域网访问 http://本机IP:5010
echo   启动后会自动打开浏览器，关闭窗口即停止服务
echo ============================================
echo.

%PY% -c "import flask" >nul 2>nul || (
    echo 正在安装依赖，请稍候...
    %PY% -m pip install -r requirements.txt
    echo.
)

%PY% app.py --port 5010
echo.
echo 服务已退出。
pause

