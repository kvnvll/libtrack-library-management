@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 22 LTS or newer, then open this file again.
  pause
  exit /b 1
)
if not exist "node_modules\@electric-sql\pglite\package.json" (
  call npm.cmd ci --include=dev
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
if exist ".env.local-demo" (
  node --env-file=.env.local-demo scripts\preview.mjs
) else (
  node scripts\preview.mjs
)
set "result=%errorlevel%"
pause
exit /b %result%
