@echo off
title Karaoke QR - Servidor
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalalo desde https://nodejs.org y vuelve a intentar.
  pause
  exit /b 1
)
start "" http://localhost:8080/pantalla
node server.js
pause
