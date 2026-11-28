@echo off
REM ---------------------------------------------------------------------------
REM  Switch the account that is being logged.
REM
REM  Drag and drop this file onto nothing, or run it from a terminal with a
REM  user id or a profile link:
REM
REM      switch-account.cmd 10217466533
REM      switch-account.cmd https://www.roblox.com/users/10217466533/profile
REM
REM  With GITHUB_TOKEN set the workflow is triggered right away, otherwise the
REM  Actions page opens with the value to paste into the "account" field.
REM ---------------------------------------------------------------------------
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)

if "%~1"=="" (
  echo Usage:
  echo    switch-account.cmd 10217466533
  echo    switch-account.cmd https://www.roblox.com/users/10217466533/profile
  echo.
  set /p ACCOUNT=Roblox user id or profile link: 
) else (
  set ACCOUNT=%~1
)

node tools\trigger.mjs switch "%ACCOUNT%"
echo.
pause
