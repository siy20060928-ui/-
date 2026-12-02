@echo off
chcp 65001 >nul
cd /d "%~dp0"
for %%F in (server/launch.mjs server/main.mjs web/index.html web/boot.js web/style.css) do if not exist "%%F" goto incomplete
where node >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 22.9 或更新版本，再重新启动。
  if /i "%~1"=="--check" exit /b 1
  pause
  exit /b 1
)
if /i "%~1"=="--check" (
  echo 启动检查通过，程序文件完整。
  exit /b 0
)
echo 听着呢：正在启动，浏览器会自动打开。
echo 保持此窗口打开。停止时按 Ctrl+C。
node --env-file-if-exists=.env server/launch.mjs
pause
exit /b
:incomplete
echo Please extract the entire ZIP first. Do not run this file inside the ZIP.
echo Open the extracted tingzheni folder, then run this launcher.
if /i "%~1"=="--check" exit /b 1
pause
exit /b 1
