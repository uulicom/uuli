@echo off
setlocal DisableDelayedExpansion
title Uuli - Garden club sample
set "NODE_OPTIONS="
set "NODE_PATH="
if not exist "%LOCALAPPDATA%\Uuli\node.exe" (
  echo Install the Windows preview of Uuli first.
  pause
  exit /b 1
)
"%LOCALAPPDATA%\Uuli\node.exe" --disable-sigusr1 "%~dp0windows-sample.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
