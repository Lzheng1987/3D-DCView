@echo off
setlocal enableextensions
cd /d "%~dp0"

rem  ------------------------------------------------------------------
rem   DCView launcher - starts the server in LAN mode ( phones / tablets ).
rem
rem   IMPORTANT: keep this file ASCII-only. The folder name contains a
rem   non-ASCII hyphen, so no literal path may be written here. Everything
rem   below is relative to the current directory.
rem
rem   Pass --fw to only install the firewall rule and exit (used after
rem   self-elevation).
rem  ------------------------------------------------------------------

if /i "%~1"=="--fw" goto addrule

netsh advfirewall firewall show rule name="DCView LAN Access (TCP)" >nul 2>&1
if not errorlevel 1 goto run

echo.
echo   First run: DCView needs administrator rights ONCE to allow incoming
echo   connections on TCP port 10009 so other devices can reach it.
echo.
echo   A UAC prompt will appear - please click "Yes".
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Start-Process -Verb RunAs -FilePath (Join-Path $PWD 'start-lan.bat') -ArgumentList '--fw' -Wait } catch { exit 2 }"
if errorlevel 1 echo   [Elevation was declined - starting anyway without the firewall rule.]

:run
echo Starting DCView in LAN mode... (close this window to stop the server)
echo.
DCView.exe -lan
echo.
echo DCView has stopped.
pause

goto :eof

:addrule
netsh advfirewall firewall add rule name="DCView LAN Access (TCP)" dir=in action=allow protocol=TCP localport=10009 profile=any enable=yes
exit /b 0
