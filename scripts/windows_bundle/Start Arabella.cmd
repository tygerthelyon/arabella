@echo off
title Arabella
cd /d "%~dp0"
if not exist "runtime\python.exe" goto :not_extracted
"runtime\python.exe" update.py
echo Starting Arabella. It opens in its own window.
echo Leave this window open while you play. Close it to quit.
echo.
"runtime\python.exe" drill_server.py --open || pause
exit /b

:not_extracted
echo Arabella has to run from the extracted folder, not from inside the ZIP.
echo.
echo Right-click Arabella-Windows.zip, choose Extract All, open the Arabella folder,
echo then double-click Start Arabella again.
echo.
pause
