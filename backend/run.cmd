@echo off
rem Launch the backend via run.ps1 using an explicit PowerShell invocation.
rem This exists because .ps1 has no file association on this machine:
rem double-clicking (or running) run.ps1 outside PowerShell just opens
rem Notepad instead of executing it. run.cmd works from cmd.exe,
rem PowerShell (.\run.cmd), and Explorer double-click.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
if errorlevel 1 pause
