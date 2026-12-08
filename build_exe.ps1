# One-click build script for Windows standalone BossResumeSync.exe + Release ZIP
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

Write-Host "==> 1. Checking PyInstaller..." -ForegroundColor Cyan
python -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('PyInstaller') else 1)"
if ($LASTEXITCODE -ne 0) {
    Write-Host "PyInstaller not found. Installing..." -ForegroundColor Yellow
    pip install pyinstaller
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install PyInstaller."
    }
}

Write-Host "==> 2. Building BossResumeSync.exe..." -ForegroundColor Cyan
$excludes = @(
    "PyQt5", "PyQt6", "PySide2", "PySide6", "qtpy", "shiboken6",
    "matplotlib", "numpy", "scipy", "pandas", "PIL", "cv2", "torch",
    "IPython", "jupyter", "notebook", "nbformat", "nbconvert", "ipykernel", "zmq", "tornado",
    "sphinx", "docutils", "babel", "black", "yapf", "pytest",
    "cryptography", "bcrypt", "lxml", "sqlalchemy", "sqlite3"
)
$pyInstallerArgs = @(
    "-m", "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onefile",
    "--name", "BossResumeSync",
    "--hidden-import", "win32com.client",
    "--hidden-import", "pythoncom",
    "--hidden-import", "pywintypes",
    "--hidden-import", "watchdog.observers.read_directory_changes",
    "--hidden-import", "tkinter",
    "--hidden-import", "tkinter.filedialog"
)
foreach ($mod in $excludes) {
    $pyInstallerArgs += @("--exclude-module", $mod)
}
$pyInstallerArgs += "server.py"

$prevErrPref = $ErrorActionPreference
$ErrorActionPreference = "Continue"
python @pyInstallerArgs
$buildExitCode = $LASTEXITCODE
$ErrorActionPreference = $prevErrPref

if ($buildExitCode -ne 0) {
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
