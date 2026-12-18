@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "AI_PROVIDER=mock"
set "ENABLE_PAID_OPENAI=false"
set "BOT_TOKEN="
call npm run build || exit /b 1
call npm test || exit /b 1
node scripts/check-icons.mjs || exit /b 1
node dist/smoke.js
exit /b %errorlevel%
