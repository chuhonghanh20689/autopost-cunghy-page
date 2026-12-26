@echo off
setlocal
cd /d "%~dp0.."
echo.
echo ==========================================
echo CUNG HY PHAT TAI - ALL CHANNELS
ECHO Facebook workflow is called unchanged.
echo ==========================================
echo.
call fbpost\run-daily-page.bat
if errorlevel 1 (
  echo.
  echo [ERROR] Existing Facebook workflow failed. Social channels were not started.
  exit /b 1
)
echo.
echo [NEXT] Publishing the same daily-batch content to Instagram and Threads...
call fbpost\run-social-post.bat
if errorlevel 1 (
  echo.
  echo [WARNING] Facebook completed, but Instagram/Threads needs attention.
  exit /b 1
)
echo.
echo [OK] All enabled channels finished.
endlocal
