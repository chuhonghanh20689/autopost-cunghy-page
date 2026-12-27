@echo off
setlocal
cd /d "%~dp0.."
echo ==========================================
echo CUNG HY - LOGIN THREADS RIENG
echo ==========================================
call npx.cmd tsx fbpost\login-social.ts threads
if errorlevel 1 echo [ERROR] Threads profile chua duoc xac nhan. Hay chay lai login-threads.bat.
pause
endlocal
