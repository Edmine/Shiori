param(
  [switch]$Build
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ElectronDir = Join-Path $RepoRoot "apps\electron"
$DistSrc = Join-Path $ElectronDir "dist"
$PkgSrc = Join-Path $ElectronDir "package.json"
$PiServerSrc = Join-Path $RepoRoot "packages\pi-agent-server\dist\index.js"

$InstallRoot = Join-Path $env:LOCALAPPDATA "Programs\Shiori"
$AppDir = Join-Path $InstallRoot "resources\app"
$ShioriExe = Join-Path $InstallRoot "Shiori.exe"

if (-not (Test-Path $AppDir)) {
  Write-Error "Shiori install directory not found: $AppDir"
  exit 1
}

if ($Build -or -not (Test-Path (Join-Path $DistSrc "main.cjs"))) {
  Write-Host "[1/4] Building Shiori locally..." -ForegroundColor Cyan
  $prevTemp = $env:TEMP
  $prevTmp = $env:TMP
  $prevNodeOpts = $env:NODE_OPTIONS
  Push-Location $RepoRoot
  try {
    $tmpDir = Join-Path $RepoRoot ".cache\tmp"
    New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
    $env:TEMP = $tmpDir
    $env:TMP = $tmpDir
    $env:NODE_OPTIONS = "--max-old-space-size=6144"
    & bun run electron:build
    if ($LASTEXITCODE -ne 0) { throw "electron:build failed (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
    if ($null -ne $prevTemp) { $env:TEMP = $prevTemp } else { Remove-Item Env:TEMP -ErrorAction SilentlyContinue }
    if ($null -ne $prevTmp) { $env:TMP = $prevTmp } else { Remove-Item Env:TMP -ErrorAction SilentlyContinue }
    if ($null -ne $prevNodeOpts) { $env:NODE_OPTIONS = $prevNodeOpts } else { Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue }
    Remove-Item -Recurse -Force (Join-Path $RepoRoot ".cache\tmp") -ErrorAction SilentlyContinue
  }
} else {
  Write-Host "[1/4] Using existing local dist artifacts..." -ForegroundColor Cyan
}

# Ensure packaged Electron never inherits NODE_OPTIONS
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue

Write-Host "[2/4] Stopping running Shiori processes..." -ForegroundColor Yellow
Get-Process -Name "Shiori" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 1200

Write-Host "[3/4] Syncing dist / pi-agent-server / package.json..." -ForegroundColor Cyan
$DistDst = Join-Path $AppDir "dist"
& robocopy $DistSrc $DistDst /MIR /R:3 /W:1 /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -gt 7) {
  throw "robocopy dist sync failed (exit $LASTEXITCODE)"
}

Copy-Item -Force $PkgSrc (Join-Path $AppDir "package.json")

$PiServerDstDir = Join-Path $AppDir "resources\pi-agent-server"
if (Test-Path $PiServerSrc) {
  New-Item -ItemType Directory -Force -Path $PiServerDstDir | Out-Null
  Copy-Item -Force $PiServerSrc (Join-Path $PiServerDstDir "index.js")
}

$Ver = (Get-Content $PkgSrc -Raw | ConvertFrom-Json).version
Write-Host "[4/4] Updated to Shiori v$Ver. Launching..." -ForegroundColor Green
Start-Process -FilePath $ShioriExe
