@echo off
rem Double-click this file to open the Vcloudrunner menu.
title Vcloudrunner
rem Windows reads this file line by line while it runs, and an update may replace it. The brackets
rem make Windows read all of it first. The pause is for the case that PowerShell itself could not
rem run. Everything else was explained in the window.
(
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Vcloudrunner.ps1" %*
if errorlevel 1 if not errorlevel 2 pause
call exit /b %%errorlevel%%
)
