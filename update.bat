@echo off
cd /d "%~dp0"
echo === Pulling latest fb-poster-mcp from GitHub ===
git pull
if errorlevel 1 (
  echo [ERROR] git pull failed!
  pause
  exit /b 1
)
echo === Installing dependencies ===
call npm install
if errorlevel 1 (
  echo [ERROR] npm install failed!
  pause
  exit /b 1
)
echo === Building MCP server ===
call npm run build
if errorlevel 1 (
  echo [ERROR] npm run build failed!
  pause
  exit /b 1
)
echo.
echo [OK] Update thanh cong!
echo - Neu co sua code Extension: vao chrome://extensions/ bam Reload.
echo - Neu chi sua code MCP: tat/bat lai fb-poster trong OpenMausBot.
pause
