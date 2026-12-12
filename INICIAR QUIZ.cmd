@echo off
cd /d "%~dp0"
title Quiz ao vivo - mantenha esta janela aberta
echo Mantenha esta janela aberta durante o quiz.
echo Telao: http://localhost:3000/?mode=host
node server.js
if errorlevel 1 pause