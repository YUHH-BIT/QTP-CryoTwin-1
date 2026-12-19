@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem =============================================================
rem  Cryo-floods launcher: run.bat -> run.ps1 -> scripts\start.py
rem  This file is intentionally ASCII-only. cmd.exe misparses
rem  multibyte lines right after chcp (see .gitattributes note),
rem  so every Chinese message comes from run.ps1 / start.py.
rem  Works with spaces, special chars (incl. U+2011) and UNC paths.
rem =============================================================

rem --- 1. UTF-8 console + Python I/O, so downstream output is readable
chcp 65001 >nul 2>&1
set "PYTHONIOENCODING=utf-8"
set "PYTHONUTF8=1"

title Cryo-floods

rem --- 2. Enter project root; UNC paths cannot be used by cd /d
cd /d "%~dp0" 2>nul
if errorlevel 1 (
    pushd "%~dp0" 2>nul || goto :no_cwd
)

rem --- 3. Locate Windows PowerShell by absolute path first:
rem        a broken PATH must not silently break the launcher
set "PS="
if exist "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not defined PS if exist "%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe" set "PS=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
if not defined PS for %%I in (powershell.exe) do if not "%%~$PATH:I"=="" set "PS=%%~$PATH:I"
if not defined PS for %%I in (pwsh.exe) do if not "%%~$PATH:I"=="" set "PS=%%~$PATH:I"
if not defined PS goto :no_powershell

if not exist "%~dp0run.ps1" goto :no_ps1

rem --- 4. Hand over to run.ps1 (all real logic stays in scripts\start.py)
rem     QTP_LAUNCHER_CHILD: run.ps1 must not pause on failure, this file does it
set "QTP_LAUNCHER_CHILD=1"
"%PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" goto :failed
exit /b 0

:failed
echo.
echo   [x] Launcher exited with code %RC%.
echo.
echo       Port already in use?  pick another one, e.g.
echo           run.bat -Port 5001
echo.
echo       Missing Python packages?  install, then retry:
echo           .runtime\python\python.exe -m pip install -r requirements.lock.txt
echo.
echo       The messages above are the full log. This window stays open.
call :hold
exit /b %RC%

:no_cwd
echo.
echo   [x] Cannot enter the project folder:
echo       %~dp0
echo       If it lives on a network share, map it to a drive letter and retry.
call :hold
exit /b 1

:no_powershell
echo.
echo   [x] Windows PowerShell was not found.
echo       Expected at: %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe
echo       Install/enable PowerShell, then run this file again.
call :hold
exit /b 1

:no_ps1
echo.
echo   [x] run.ps1 is missing next to run.bat:
echo       %~dp0run.ps1
echo       Restore it from git:  git checkout -- run.ps1
call :hold
exit /b 1

rem --- keep the window open only for interactive launches, so CI/scripts
rem     that call run.bat do not hang
:hold
if defined QTP_NO_PAUSE exit /b 0
if not "%CI%"=="" exit /b 0
echo.
echo   Press any key to close this window . . .
pause >nul
exit /b 0
