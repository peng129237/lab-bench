@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo 这台电脑还没有可用的 Python。
  echo.
  echo 1. 打开 https://www.python.org/downloads/
  echo 2. 安装 Python 3，安装界面最下方勾选 Add python.exe to PATH
  echo 3. 安装完成后关掉这个窗口，再双击一次「安装并启动.bat」
  pause
  exit /b 1
)
echo 正在安装实验登记本需要的组件，第一次需要联网。
python -m pip install -r "%~dp0requirements.txt"
if errorlevel 1 (
  echo.
  echo 组件没有装上。可以把上面的英文报错留存。
  echo 也可以双击「启动预览.bat」，看服务能不能单独打开。
  pause
  exit /b 1
)
where pythonw >nul 2>nul
if errorlevel 1 (
  start "" python "%~dp0启动实验登记本.pyw"
) else (
  start "" pythonw "%~dp0启动实验登记本.pyw"
)
echo 实验登记本正在打开。以后直接双击「启动实验登记本.bat」即可。
timeout /t 4 >nul
