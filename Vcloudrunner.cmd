@echo off
rem Double-click this file to open the Vcloudrunner menu.
title Vcloudrunner
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\Vcloudrunner.ps1" %*
if errorlevel 1 pause
