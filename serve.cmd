@echo off
rem Starts the SLB server BestClient talks to (bc_music_player_slb_url).
cd /d "%~dp0"
node slb.js serve
pause
