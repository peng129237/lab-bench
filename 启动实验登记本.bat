@echo off
cd /d "%~dp0"
where pythonw >nul 2>nul
if %errorlevel%==0 (
  start "" pythonw "%~dp0启动实验登记本.pyw"
) else (
  start "" python "%~dp0启动实验登记本.pyw"
)
