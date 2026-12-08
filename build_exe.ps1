# One-click build script for Windows standalone BossResumeSync.exe + Release ZIP
$ErrorActionPreference = "Stop"

Write-Host "==> 1. Checking PyInstaller..." -ForegroundColor Cyan
python -m PyInstaller --version 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "PyInstaller not found. Installing..." -ForegroundColor Yellow
    pip install pyinstaller
}

Write-Host "==> 2. Building BossResumeSync.exe..." -ForegroundColor Cyan
python -m PyInstaller `
    --noconfirm `
    --clean `
    --onefile `
    --name BossResumeSync `
    --hidden-import win32com.client `
    --hidden-import pythoncom `
    --hidden-import pywintypes `
    --hidden-import watchdog.observers.read_directory_changes `
    --hidden-import tkinter `
    --hidden-import tkinter.filedialog `
    server.py

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller build failed."
}

Write-Host "==> 3. Packaging release folder & zip..." -ForegroundColor Cyan
$releaseDir = Join-Path $PSScriptRoot "dist\BossResumeSync-Windows"
$zipPath = Join-Path $PSScriptRoot "dist\BossResumeSync-Windows.zip"

if (Test-Path $releaseDir) { Remove-Item -Recurse -Force $releaseDir }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

New-Item -ItemType Directory -Path $releaseDir | Out-Null
Copy-Item (Join-Path $PSScriptRoot "dist\BossResumeSync.exe") -Destination $releaseDir
Copy-Item -Recurse (Join-Path $PSScriptRoot "boss-resume-sync") -Destination (Join-Path $releaseDir "boss-resume-sync")
Copy-Item (Join-Path $PSScriptRoot "README.md") -Destination (Join-Path $releaseDir "使用说明.md")

Compress-Archive -Path (Join-Path $releaseDir "*") -DestinationPath $zipPath

Write-Host ""
Write-Host "Build succeeded!" -ForegroundColor Green
Write-Host "  EXE:     $PSScriptRoot\dist\BossResumeSync.exe"
Write-Host "  Package: $zipPath"
