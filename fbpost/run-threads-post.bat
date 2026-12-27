@echo off
setlocal
cd /d "%~dp0.."
echo.
echo ==========================================
echo CUNG HY - THREADS ONLY (PLAYWRIGHT)
echo ==========================================
echo.
call npx.cmd tsx fbpost\post-social.ts threads
if errorlevel 1 (
  echo.
  echo [ERROR] Threads publisher failed. Instagram state was not touched.
  exit /b 1
)
echo.
echo [OK] Threads publisher finished.
endlocal
