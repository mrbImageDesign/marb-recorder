@echo off
cd /d "%~dp0"
echo Iniciando MRB Recorder...
start "" http://localhost:3000
npm run dev
