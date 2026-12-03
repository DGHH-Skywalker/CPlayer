@echo off
setlocal
chcp 65001 >nul
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0app\Cplayer.exe" "%~dp0tools\runner.mjs" %*
set "result=%errorlevel%"
echo.
pause
exit /b %result%
