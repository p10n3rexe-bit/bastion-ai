@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not exist "dist\index.js" (echo Run setup.bat first.& exit /b 1)
if not exist ".env" (echo Run setup.bat and configure .env first.& exit /b 1)
call npm start
exit /b %errorlevel%
