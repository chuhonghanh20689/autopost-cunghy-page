@echo off
setlocal

REM ============================================================
REM CUNG HY - PERSONAL PROFILE + INSTAGRAM + THREADS
REM Uses the same shared campaign calendar and shared 25-caption set
REM as run-daily-page.bat. Never calls generate-captions.ts directly.
REM ============================================================

REM Move to project root so .env and shared path configuration are loaded.
cd /d "%~dp0.."

echo.
echo ==========================================
echo CUNG HY - PERSONAL PROFILE + SOCIAL
echo ==========================================
echo.

echo [0/3] Selecting campaign from shared monthly calendar...
call npx.cmd tsx fbpost\select-campaign.ts
if errorlevel 1 (
    echo.
    echo [ERROR] Could not select campaign from shared calendar.
    echo Check campaign-calendar.json and campaign-cutoff.json.
    exit /b 1
)

echo.
echo [1/3] Checking shared captions...
call npx.cmd tsx fbpost\ensure-shared-captions.ts
if errorlevel 1 (
    echo.
    echo [ERROR] Shared caption set is not ready.
    echo Check Cung Hy GEMINI_API_KEY and shared autopost\campaigns.
    exit /b 1
)
echo [OK] Shared caption set is ready.

echo.
echo [2/3] Posting ONE personal-profile post...
call npx.cmd tsx fbpost\post-personal-profile.ts
if errorlevel 1 (
    echo.
    echo [ERROR] post-personal-profile.ts failed.
    exit /b 1
)

echo.
echo [3/3] Posting the same campaign to Instagram + Threads...
call fbpost\run-social-post.bat
set SOCIAL_EXIT=%ERRORLEVEL%

if not "%SOCIAL_EXIT%"=="0" (
    echo.
    echo [WARNING] Instagram/Threads had an error. Facebook personal-profile post was already completed.
    echo Check the social publisher log and retry with fbpost\run-social-post.bat.
) else (
    echo.
    echo [OK] Instagram + Threads publisher finished.
)

echo.
echo ==========================================
echo PERSONAL PROFILE + SOCIAL - FINISHED
echo ==========================================
echo Facebook personal profile: completed
echo Instagram + Threads: exit code %SOCIAL_EXIT%
echo ==========================================

endlocal & exit /b 0
