@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "PLAN_USAGE_ENABLED=false"
set "DATABASE_PATH=./data/dev.sqlite"
set "LOG_LEVEL=debug"
call npm run build || exit /b 1
echo Development mode uses a separate SQLite database with ChatGPT disabled.
call npm start
exit /b %errorlevel%
