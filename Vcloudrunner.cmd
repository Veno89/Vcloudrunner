@echo off
rem Double-click this file to open the Vcloudrunner menu.
title Vcloudrunner
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Vcloudrunner.ps1" %*
rem Only when PowerShell itself could not run. Everything else was explained in the window.
if errorlevel 1 if not errorlevel 2 pause
