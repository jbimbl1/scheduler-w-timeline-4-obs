@echo off
rem Scheduler w/ Timeline for OBS launcher for Windows. Double-click to start.
setlocal
cd /d "%~dp0"
title Scheduler w/ Timeline for OBS

rem Use the Node.js bundled with the release download, else one on PATH.
set "NODE=%~dp0runtime\node.exe"
if exist "%NODE%" goto haveNode
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Download the ready-made release zip from the project's GitHub Releases page,
  echo or install Node.js 18 or newer from https://nodejs.org and run this again.
  pause
  exit /b 1
)
set "NODE=node"

:haveNode
if not exist "node_modules\express" (
  echo First run: installing dependencies...
  call npm install --omit=dev
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

"%NODE%" server\index.js
if errorlevel 1 pause
