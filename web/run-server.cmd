@echo off
rem Chạy web server, ghi nhật ký (UTF-8) vào server.log. Dùng bởi autostart.ps1, cũng có thể bấm đúp để chạy tay.
cd /d "%~dp0"
node server.js >> server.log 2>&1
