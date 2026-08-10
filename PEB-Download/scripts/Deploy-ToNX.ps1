[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$NXAddInRoot     = "C:\Users\sen8bue\PEB\NX\NXPLMInterface",
    [string]$UdlistTarget    = "C:\Users\sen8bue\PEB\NX\udlist.dat",
    [string]$Configuration   = "Release",
    [string]$TargetFramework = "net48",
    # Ueberspringt 'dotnet restore' – sinnvoll wenn Pakete bereits im NuGet-Cache
    # liegen und kein Internetzugang verfuegbar ist.
    [switch]$SkipRestore
)

Clear-Host
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$ScriptDir   = $PSScriptRoot
$RepoRoot    = Resolve-Path (Join-Path $ScriptDir "..")
$ProjectDir  = Join-Path $RepoRoot "NXPLMInterface"
$ProjectFile = Join-Path $ProjectDir "NXPLMInterface.csproj"
$PublishDir  = Join-Path $ProjectDir "publish\$Configuration\$TargetFramework"
$DeployDir   = Join-Path $RepoRoot "deploy"
$StartupDest = Join-Path $NXAddInRoot "startup"
$AppDest     = Join-Path $NXAddInRoot "application"
$MenusDest   = Join-Path $NXAddInRoot "menus"
$WwwDest     = Join-Path $StartupDest "wwwroot"

function Write-Step([string]$Message) { Write-Host "`n>>> $Message" -ForegroundColor Cyan }
function Write-OK([string]$Message)   { Write-Host "    [OK] $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "    [!!] $Message" -ForegroundColor Yellow }
function Assert-Path([string]$Path, [string]$Description) {
    if (-not (Test-Path $Path)) { throw "$Description nicht gefunden: $Path" }
}

Write-Step "Vorbedingungen pruefen"
Assert-Path $ProjectFile "Projektdatei"
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw ".NET SDK nicht gefunden. Bitte .NET 8 SDK installieren."
}
Write-OK ".NET SDK gefunden: $(dotnet --version)"

Write-Step "NuGet Restore"
if ($SkipRestore) {
    Write-Warn "Restore uebersprungen (-SkipRestore). Pakete muessen im lokalen Cache vorhanden sein."
} else {
    $restoreArgs = @("restore", $ProjectFile, "-p:Platform=x64")
    dotnet @restoreArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Warn "dotnet restore fehlgeschlagen (NU1301 / kein Internetzugang?)."
        Write-Warn "Versuche Build mit --no-restore (funktioniert nur wenn Pakete bereits im Cache liegen)."
        Write-Host ""
        Write-Host "  Tipp: Fuehre einmalig mit Internetzugang aus:" -ForegroundColor Yellow
        Write-Host "    dotnet restore `"$ProjectFile`"" -ForegroundColor Yellow
        Write-Host "  Danach: .\Deploy-ToNX.ps1 -SkipRestore" -ForegroundColor Yellow
        Write-Host ""
    } else {
        Write-OK "Pakete erfolgreich wiederhergestellt."
    }
}

Write-Step "Publish: $Configuration | x64 | $TargetFramework"
# dotnet publish sammelt ALLE Laufzeit-Abhaengigkeiten (NuGet-Pakete, BCL-Shims)
# in einen einzigen Ordner. 'dotnet build' kopiert sie NICHT automatisch.
$publishArgs = @(
    "publish", $ProjectFile,
    "--configuration",    $Configuration,
    "--framework",        $TargetFramework,
    "-p:Platform=x64",
    "--output",           $PublishDir,
    "--no-restore",
    "--no-self-contained",
    "--verbosity",        "minimal"
)
dotnet @publishArgs
if ($LASTEXITCODE -ne 0) { throw "Publish fehlgeschlagen (Exit code: $LASTEXITCODE)." }
Assert-Path $PublishDir "Publish-Ausgabe"
Write-OK "Publish erfolgreich: $PublishDir"

Write-Step "Deployment-Ordner vorbereiten"
foreach ($dir in @($StartupDest, $AppDest, $MenusDest, $WwwDest)) {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null; Write-OK "Erstellt: $dir" }
    else { Write-OK "Vorhanden: $dir" }
}

Write-Step "Alle Dateien aus Publish-Output in startup\ kopieren"
# Ausschliessen: NXOpen*.dll (werden von NX selbst bereitgestellt),
# *.pdb (Debug-Symbole), *.xml (IntelliSense-Doku)
$exclude = @("NXOpen*.dll", "*.pdb", "*.xml")
Get-ChildItem $PublishDir -File | Where-Object {
    $name = $_.Name
    -not ($exclude | Where-Object { $name -like $_ })
} | ForEach-Object {
    Copy-Item $_.FullName $StartupDest -Force
    Write-OK $_.Name
}

Write-Step "Frontend (wwwroot\) kopieren"
$wwwSrc = Join-Path $ProjectDir "wwwroot"
Assert-Path $wwwSrc "wwwroot-Quellordner"
Copy-Item -Path (Join-Path $wwwSrc "*") -Destination $WwwDest -Recurse -Force
Write-OK "wwwroot\ -> $WwwDest"

Write-Step "Menuedateien deployen"
# startup\ – RTB/GRB (Ribbon-Layout) + MEN (Button-Aktionen) werden von NX beim Start geladen.
# Das MEN-File MUSS in startup\ liegen, nicht application\, da RegisterAddOn keinen
# Application-Context-Switch auslöst und application\*.men daher nie geladen werden.
$menSrc = Join-Path $DeployDir "NXPLMInterface\startup\plm_interface.men"
$grbSrc = Join-Path $DeployDir "NXPLMInterface\startup\plm_interface.grb"
$rtbSrc = Join-Path $DeployDir "NXPLMInterface\startup\plm_interface.rtb"
if (Test-Path $menSrc) { Copy-Item $menSrc $StartupDest -Force; Write-OK "plm_interface.men -> startup\" }
else { Write-Warn "startup\plm_interface.men nicht gefunden." }
if (Test-Path $rtbSrc) { Copy-Item $rtbSrc $StartupDest -Force; Write-OK "plm_interface.rtb -> startup\" }
if (Test-Path $grbSrc) { Copy-Item $grbSrc $StartupDest -Force; Write-OK "plm_interface.grb -> startup\" }

Write-Step "udlist.dat kopieren"
$udlistSrc = Join-Path $DeployDir "udlist.dat"
Assert-Path $udlistSrc "udlist.dat"
$udlistDir = Split-Path $UdlistTarget -Parent
if (-not (Test-Path $udlistDir)) { New-Item -ItemType Directory -Path $udlistDir -Force | Out-Null }
$udlistContent = Get-Content $udlistSrc -Raw -Encoding UTF8
$udlistContent = $udlistContent -replace [regex]::Escape("C:\NX_Addins\NXPLMInterface"), $NXAddInRoot
$udlistContent | Set-Content $UdlistTarget -Encoding UTF8
Write-OK "udlist.dat -> $UdlistTarget  (Pfad: $NXAddInRoot)"

Write-Host ""
Write-Host ("=" * 70) -ForegroundColor Cyan
Write-Host "  Deployment erfolgreich abgeschlossen!" -ForegroundColor Green
Write-Host ("=" * 70) -ForegroundColor Cyan
Write-Host ""
Write-Host "  Naechste Schritte:" -ForegroundColor White
Write-Host "  1. Setze UGII_CUSTOM_DIRECTORY_FILE=$UdlistTarget"
Write-Host "  2. Starte NX neu."
Write-Host "  3. Das PLM Interface oeffnet sich automatisch beim NX-Start."
Write-Host ""
