@echo off
setlocal

REM ============================================================
REM CUNG HY PHAT TAI - DAILY AUTOMATION
REM Project root:
REM C:\Users\ADMIN\OneDrive\Desktop\auto post playwright - page
REM
REM DAILY FLOW:
REM   0) Select campaign from the shared monthly calendar + shared cutoff.
REM   1) Reuse the shared 25-caption set, or generate it with Cung Hy's own generator if needed.
REM   2) prepare-daily-batch.ts
REM   3) post-daily.ts
REM All projects share autopost\captions\current.json; each project keeps and uses its own generator.
REM ============================================================

REM This BAT lives in fbpost\
REM Move to project root so the root .env is available.
cd /d "%~dp0.."

if not exist "fbpost\logs" mkdir "fbpost\logs"

echo.
echo [0/3] Selecting campaign from shared monthly calendar...
call npx.cmd tsx fbpost\select-campaign.ts
if errorlevel 1 (
    echo.
    echo [ERROR] Could not select campaign from shared campaign-calendar.json.
    echo Check campaign-calendar.json and campaign-cutoff.json in the shared autopost folder.
    exit /b 1
)

echo.
echo [1/3] Checking shared captions (Cung Hy generates with its own generator if needed)...
call npx.cmd tsx fbpost\ensure-shared-captions.ts
if errorlevel 1 (
    echo.
    echo [ERROR] Shared caption set is not ready.
    echo Check Cung Hy GEMINI_API_KEY and shared autopost\campaigns if generation failed.
    exit /b 1
)

echo [OK] Shared caption set is ready.

set LOG_FILE=fbpost\logs\daily-%date:~10,4%-%date:~4,2%-%date:~7,2%.log

echo.
echo ============================================================
echo START DAILY AUTOMATION
echo %date% %time%
echo ============================================================
echo.

echo [2/3] Preparing today's 25-group batch...
call npx.cmd tsx fbpost\prepare-daily-batch.ts >> "%LOG_FILE%" 2>&1

if errorlevel 1 (
    echo.
    echo [ERROR] prepare-daily-batch.ts failed.
    echo See: %LOG_FILE%
    echo.
    exit /b 1
)

echo.
echo [OK] Daily batch prepared.
echo.

echo [3/3] Starting Facebook posting...
call npx.cmd tsx fbpost\post-daily.ts >> "%LOG_FILE%" 2>&1

if errorlevel 1 (
    echo.
    echo [ERROR] post-daily.ts failed.
    echo See: %LOG_FILE%
    echo.
    exit /b 1
)

echo.
echo ============================================================
echo DAILY AUTOMATION FINISHED
echo %date% %time%
echo ============================================================
echo.
echo Log: %LOG_FILE%

endlocal
