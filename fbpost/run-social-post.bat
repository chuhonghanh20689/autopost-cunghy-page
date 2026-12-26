@echo off
setlocal
cd /d "%~dp0.."
echo.
echo ==========================================
echo CUNG HY PHAT TAI - INSTAGRAM + THREADS
echo ==========================================
echo.
call npx.cmd tsx fbpost\post-social.ts
if errorlevel 1 (
  echo.
  echo [ERROR] Instagram/Threads publisher failed. Facebook files were not changed.
  exit /b 1
)
echo.
echo [OK] Social publisher finished.
endlocal
