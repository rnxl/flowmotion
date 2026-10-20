@echo off
cd /d "%~dp0"
set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 set "NODE_EXE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not "%NODE_EXE%"=="node" if not exist "%NODE_EXE%" (
  echo Node.js is required. Install the current LTS from https://nodejs.org
  pause
  exit /b 1
)
start "" http://127.0.0.1:8080
"%NODE_EXE%" server.mjs
pause
