@echo off
cd /d "%~dp0"
rem open the page 3 s later, once the server is listening
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:4000"
node tools/app.mjs
pause
