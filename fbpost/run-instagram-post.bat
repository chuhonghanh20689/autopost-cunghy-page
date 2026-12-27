@echo off
setlocal
cd /d "%~dp0.."
echo.
echo ==========================================
echo CUNG HY - INSTAGRAM ONLY (PLAYWRIGHT)
echo ==========================================
echo.
call npx.cmd tsx fbpost\post-social.ts instagram
if errorlevel 1 (
  echo.
  echo [ERROR] Instagram publisher failed. Threads state was not touched.
  exit /b 1
)
echo.
echo [OK] Instagram publisher finished.
endlocal
