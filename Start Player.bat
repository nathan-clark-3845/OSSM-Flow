@echo off
setlocal
set "PYTHONDONTWRITEBYTECODE=1"
title OSSM Flow - close this window to stop
echo OSSM Flow
echo Keep this window open while using the player.
echo Close this window or press Ctrl+C to stop the server.
echo.
set "playerPython=%USERPROFILE%\.platformio\penv\Scripts\python.exe"
if exist "%playerPython%" (
  "%playerPython%" -u "%~dp0local-player\bootstrap.py" %*
) else (
  py -3 -u "%~dp0local-player\bootstrap.py" %*
)
if errorlevel 1 (
  echo.
  echo The player could not start. See the message above.
  pause
)
endlocal
