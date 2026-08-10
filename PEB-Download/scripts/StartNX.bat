@echo off
REM ============================================================
REM  StartNX.bat  –  NX mit PLM Interface Add-In starten
REM
REM  DREI Mechanismen werden gesetzt (einer reicht):
REM
REM  1. UGII_CUSTOM_DIRECTORY_FILE  – zeigt auf udlist.dat
REM     NX liest darin die Add-In-Ordner und laedt DLLs aus
REM     <ordner>\startup\ automatisch.
REM
REM  2. UGII_USER_DIR  – zeigt direkt auf den Add-In-Ordner
REM     NX laedt automatisch alle DLLs aus <UGII_USER_DIR>\startup\
REM
REM  3. USER_STARTUP  – zeigt DIREKT auf die DLL (kein Unterordner)
REM     Robustester Weg laut NX Open Programmer's Guide.
REM     Funktioniert auch wenn UGII_USER_DIR durch TC ueberschrieben wird.
REM ============================================================

set ADDIN_DIR=C:\Users\sen8bue\PEB\NX\NXPLMInterface

REM -- Mechanismus 1 -------------------------------------------
set UGII_CUSTOM_DIRECTORY_FILE=%ADDIN_DIR%\..\udlist.dat

REM -- Mechanismus 2 -------------------------------------------
set UGII_USER_DIR=%ADDIN_DIR%
set UGII_STARTUP_DIR=%UGII_USER_DIR%

REM -- Mechanismus 3 (direkte DLL-Angabe, NX Open Programmer's Guide) --
set USER_STARTUP=%ADDIN_DIR%\startup\NXPLMInterface.dll

REM -- Diagnose ------------------------------------------------
echo UGII_CUSTOM_DIRECTORY_FILE = %UGII_CUSTOM_DIRECTORY_FILE%
echo UGII_USER_DIR              = %UGII_USER_DIR%
echo USER_STARTUP               = %USER_STARTUP%

if not exist "%UGII_CUSTOM_DIRECTORY_FILE%" (
    echo WARNUNG: udlist.dat nicht gefunden: %UGII_CUSTOM_DIRECTORY_FILE%
) else (
    echo udlist.dat : OK
)

if not exist "%UGII_USER_DIR%\startup\NXPLMInterface.dll" (
    echo FEHLER: NXPLMInterface.dll nicht gefunden in %UGII_USER_DIR%\startup\
    pause
    exit /b 1
)
echo DLL        : OK

REM -- NX starten ----------------------------------------------
echo.
echo Starte NX...
"C:\Program Files\TCNX\NX2412\UGII\ugraf.exe"

REM -- Nach NX-Ende: Logfile und Syslog anzeigen ---------------
echo.
echo === NX beendet. Pruefe Logfiles: ===


if exist "%LOGFILE%" (
    echo.
    echo --- NXPLMInterface.log ---
    echo "%LOGFILE%"

) else (
    echo KEIN Logfile gefunden: "%LOGFILE%"
    echo Startup() wurde nie aufgerufen.

)

echo.
echo --- NX Syslog (letzte 30 Zeilen) ---
set SYSLOG=%TEMP%\nxsyslog%USERNAME%.txt
if not exist "%SYSLOG%" set SYSLOG=%TEMP%\nxsyslog.txt
if exist "%SYSLOG%" (
    powershell -NoProfile -Command "Get-Content '%SYSLOG%' -Tail 30"
) else (
    echo Kein Syslog gefunden unter: %SYSLOG%
)

pause
