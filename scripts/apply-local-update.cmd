@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0apply-local-update.ps1" %*
if errorlevel 1 (
  echo.
  echo Local update failed. Check the error above.
  pause
)
