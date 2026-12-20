@echo off
rem  Double-click this to start Telly on this PC.
rem  First time: it sets itself up and asks you for a username and password.
rem  After that: it just starts, and shows the address for your phone and TV.
title Telly
setlocal
cd /d "%~dp0server"

where node >nul 2>nul
if errorlevel 1 goto nonode

node -e "process.exit(Number(process.versions.node.split('.')[0])>=20?0:1)"
if errorlevel 1 goto oldnode

set NEED=
if not exist "node_modules\fastify\package.json" set NEED=1
if not exist "node_modules\better-sqlite3\package.json" set NEED=1
if not exist "node_modules\@fastify\cors\package.json" set NEED=1
if not exist "node_modules\@fastify\rate-limit\package.json" set NEED=1
if defined NEED (
  echo.
  echo   Setting Telly up. This only happens the first time and takes a minute or two...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 goto npmfail
)

node bin\launch.js
echo.
echo   Telly has stopped.
pause
exit /b 0

:nonode
echo.
echo   Telly needs a free program called Node.js, and it is not on this PC yet.
echo.
where winget >nul 2>nul
if errorlevel 1 goto manualnode
choice /c YN /m "  Install Node.js now"
if errorlevel 2 goto manualnode
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
echo.
echo   Node.js is installed. Close this window, then double-click "Start Telly" again.
pause
exit /b 0

:manualnode
echo   Opening the Node.js download page. Install the "LTS" version with the
echo   normal options, then double-click "Start Telly" again.
start "" "https://nodejs.org/en/download"
pause
exit /b 1

:oldnode
echo.
echo   This PC has an old version of Node.js. Telly needs version 20 or newer.
echo   Opening the download page: install the "LTS" version, then double-click
echo   "Start Telly" again.
start "" "https://nodejs.org/en/download"
pause
exit /b 1

:npmfail
echo.
echo   Setting up did not finish. Check the PC is on the internet, then
echo   double-click "Start Telly" again. If it keeps failing, the message
echo   above says why.
pause
exit /b 1
