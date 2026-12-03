@echo off
rem Jadwal: one-click phone testing on Windows.
rem Starts the local server (needs Node.js) and opens the phone emulator in your browser.
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

rem Start the server in its own window unless it is already running on port 8000.
powershell -NoProfile -Command "try { Invoke-WebRequest http://localhost:8000/ -UseBasicParsing -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  start "Jadwal server (close to stop)" cmd /k node scripts\serve.js 8000
  timeout /t 2 /nobreak >nul
)

start "" "http://localhost:8000/emulator.html"
