@echo off
setlocal
cd /d "%~dp0.."
echo.
echo ==========================================
echo TEST INSTAGRAM + THREADS CREDENTIALS
echo KHONG DANG BAI - KHONG ANH HUONG FACEBOOK
echo ==========================================
echo.
call npx.cmd tsx fbpost\test-social-credentials.ts
if errorlevel 1 (
  echo.
  echo [ERROR] Kiem tra credentials that bai. Xem loi phia tren.
  pause
  exit /b 1
)
echo.
echo [OK] Ca hai token doc duoc thong tin tai khoan.
pause
endlocal
