@echo off
setlocal
rem A completely separate DSH: new home, new sessions, new settings, new plugin data,
rem and its own Electron data dir so the already-running instance does not take the launch.
set "DSH_HOME=C:\d\SourceCode\2027\dsh-cuckoo\.dsh-home"
set "DSH_CUCKOO_DATA=C:\d\SourceCode\2027\dsh-cuckoo\.dsh-home\cuckoo"
set "APP=C:\d\DevelopmentTools\dsh\DeepSeek Harness.exe"

if not exist "%DSH_CUCKOO_DATA%" mkdir "%DSH_CUCKOO_DATA%"

start "" "%APP%" --user-data-dir="%DSH_HOME%\chromium"
endlocal
