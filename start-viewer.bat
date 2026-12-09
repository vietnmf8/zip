@echo off
title Drive Story Viewer (Local Server)
cd /d "%~dp0"
echo Starting Drive Story Viewer at http://127.0.0.1:4173/ ...
node scripts\serve-viewer.mjs
pause
