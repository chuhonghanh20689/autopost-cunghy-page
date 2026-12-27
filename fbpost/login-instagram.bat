@echo off
setlocal
cd /d "%~dp0.."
echo ==========================================
echo CUNG HY - LOGIN INSTAGRAM RIENG
echo ==========================================
call npx.cmd tsx fbpost\login-social.ts instagram
if errorlevel 1 echo [ERROR] Instagram profile chua duoc xac nhan. Hay chay lai login-instagram.bat.
pause
endlocal
