@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where node >nul 2>nul || (echo Install Node.js 22 LTS, then run setup.bat again.& exit /b 1)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a===22&&b>=18||a===24?0:1)" || (echo Node.js 22.18+ or 24 LTS is required.& exit /b 1)
where npm >nul 2>nul || (echo npm is required.& exit /b 1)
call npm ci || exit /b 1
call npx --no-install playwright install chromium || exit /b 1
call npm run build || exit /b 1
if not exist ".env" copy ".env.example" ".env" >nul || exit /b 1
echo Setup complete. Fill BOT_TOKEN and OWNER_TELEGRAM_ID in .env.
