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

rem Install on first run, and again whenever an update changes the package list.
fc /b "package-lock.json" "node_modules\.pm-installed-lock" >nul 2>&1
if errorlevel 1 (
  echo.
  echo  Installing. This takes a few minutes the first time and after an update.
  echo.
  call npm install
  if errorlevel 1 goto failed
  copy /y "package-lock.json" "node_modules\.pm-installed-lock" >nul
)

rem Back up your data to OneDrive before starting. One zip each start, last 40 kept.
if exist ".local-data" (
  echo.
  echo  Backing up your data...
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$dir = if ($env:OneDrive) { Join-Path $env:OneDrive 'Job Manager backups' } else { Join-Path $env:USERPROFILE 'Job Manager backups' };" ^
    "New-Item -ItemType Directory -Force -Path $dir | Out-Null;" ^
    "$zip = Join-Path $dir ('job-manager-' + (Get-Date -Format 'yyyy-MM-dd_HHmm') + '.zip');" ^
    "try { Compress-Archive -Path '.local-data\*' -DestinationPath $zip -Force -ErrorAction Stop; Write-Host ('  Saved to ' + $zip) }" ^
    "catch { Write-Host '  The backup did not finish. Your data is fine. Tell Claude: ' $_.Exception.Message };" ^
    "Get-ChildItem $dir -Filter 'job-manager-*.zip' | Sort-Object Name -Descending | Select-Object -Skip 40 | Remove-Item -Force"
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
