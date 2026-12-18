@echo off
setlocal
cd /d "%~dp0" || exit /b 1
set "AI_PROVIDER=mock"
set "ENABLE_PAID_OPENAI=false"
set "DATABASE_PATH=./data/dev.sqlite"
set "LOG_LEVEL=debug"
call npm run build || exit /b 1
echo Development mode uses MockProvider and a separate SQLite database.
call npm start
exit /b %errorlevel%
