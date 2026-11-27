@echo off
rem Chạy web server, ghi nhật ký (UTF-8) vào data\server.log. Dùng bởi autostart.ps1, cũng có thể bấm đúp để chạy tay.
cd /d "%~dp0.."
if not exist data mkdir data
node server.js >> data\server.log 2>&1
