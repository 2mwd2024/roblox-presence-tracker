@echo off
REM ---------------------------------------------------------------------------
REM  Easy button: generates the Roblox presence report for the last 24 hours.
REM  Double-click this file. If GITHUB_TOKEN is not set it simply opens the
REM  GitHub Actions page where you press "Run workflow".
REM ---------------------------------------------------------------------------
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)

node tools\trigger.mjs %1 %2
echo.
pause
