@echo off
title Job Manager
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed yet.
  echo  Opening the download page. Install the "LTS" version, then double-click this file again.
  echo.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)

if not exist ".env.local" (
  > ".env.local" echo PM_LOCAL=1
)

if not exist "node_modules" (
  echo.
  echo  First run: installing. This takes a few minutes and only happens once.
  echo.
  call npm install
  if errorlevel 1 goto failed
)

echo.
echo  Getting Job Manager ready. Your browser opens by itself in about a minute.
echo  Keep this window open while you use the app. Close it to stop.
echo.
start "" /b cmd /c "timeout /t 60 >nul && start "" http://localhost:3000"
call npm run local
goto end

:failed
echo.
echo  Something went wrong. Copy the text above and send it to Claude.
pause

:end
