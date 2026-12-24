# PyInstaller onedir build — icloud-sync-agent/ → src-tauri/resources/
# Maintainer flow: see README.md; invoked by `pnpm run cs:sidecar-build` from apps/album.
# onedir 避免 onefile 运行时解压到临时目录，降低杀软启发式误报。

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$Root = $PSScriptRoot
$Dist = Join-Path $Root "dist"
$AgentName = "icloud-sync-agent"
$ExeName = "icloud-sync-agent.exe"
$AgentPy = Join-Path $Root "agent.py"
$ProtocolPy = Join-Path $Root "protocol.py"
$Requirements = Join-Path $Root "requirements.txt"
$VenvDir = Join-Path $Root ".venv"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$ResourcesDir = Join-Path $Root "..\..\src-tauri\resources"
$ResourceDir = Join-Path $ResourcesDir $AgentName
$ResourceExe = Join-Path $ResourceDir $ExeName
$LegacyResourceExe = Join-Path $ResourcesDir $ExeName
$ScanScript = Join-Path $Root "..\..\scripts\defenderScan.ps1"

Write-Host "[icloud-sync] build.ps1 — PyInstaller onedir build" -ForegroundColor Cyan

foreach ($path in @($AgentPy, $ProtocolPy, $Requirements)) {
    if (-not (Test-Path $path)) {
        throw "Missing prerequisite: $path"
    }
}

if (-not (Test-Path $VenvPython)) {
    Write-Host "Creating venv at $VenvDir ..." -ForegroundColor Yellow
    & py -3 -m venv $VenvDir
    if (-not (Test-Path $VenvPython)) {
        throw "Failed to create venv. Install Python 3.11+ and ensure 'py -3' works."
    }
}

$VendorRoot = Join-Path $Root "vendor"
$VendorZip = Join-Path $VendorRoot "icloudpd-v1.32.3.zip"
$VendorExtract = Join-Path $VendorRoot "icloud_photos_downloader-1.32.3"
$VendorSrc = Join-Path $VendorExtract "src"

if (-not (Test-Path $VendorSrc)) {
    Write-Host "Fetching icloudpd v1.32.3 vendor (pyicloud_ipd) ..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force $VendorRoot | Out-Null
    if (-not (Test-Path $VendorZip)) {
        Invoke-WebRequest -Uri "https://github.com/icloud-photos-downloader/icloud_photos_downloader/archive/refs/tags/v1.32.3.zip" -OutFile $VendorZip
    }
    Expand-Archive -Force -Path $VendorZip -DestinationPath $VendorRoot
    if (-not (Test-Path $VendorSrc)) {
        throw "Vendor extract failed: $VendorSrc missing"
    }
}

Write-Host "Installing/updating sidecar dependencies + PyInstaller ..." -ForegroundColor Yellow
& $VenvPython -m pip install -q -r $Requirements pyinstaller

# 入口点 pyinstaller.exe 可能静默崩溃（退出码非零但无输出），改走 python -m 更稳；
# 原生命令不受 $ErrorActionPreference 约束，必须显式检查 $LASTEXITCODE，避免失败后误用旧产物
# --noconfirm：COLLECT 发现已有 dist 目录时默认询问是否删除，打包不能停在交互确认
& $VenvPython -m PyInstaller `
    --onedir `
    --name icloud-sync-agent `
    --clean `
    --noconfirm `
    --distpath $Dist `
    --workpath (Join-Path $Root "build") `
    --specpath $Root `
    --paths $VendorSrc `
    --collect-submodules pyicloud_ipd `
    --collect-submodules foundation `
    --hidden-import pyicloud_ipd.base `
    --hidden-import keyring `
    --collect-submodules keyring.backends `
    --collect-data certifi `
    --noconsole `
    $AgentPy

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller failed with exit code $LASTEXITCODE"
}

$BuiltDir = Join-Path $Dist $AgentName
$BuiltExe = Join-Path $BuiltDir $ExeName
if (-not (Test-Path $BuiltExe)) {
    throw "Build failed: $BuiltExe missing"
}

New-Item -ItemType Directory -Force $ResourcesDir | Out-Null
if (Test-Path $ResourceDir) {
    Remove-Item -Recurse -Force $ResourceDir
}
Copy-Item -Recurse $BuiltDir $ResourceDir
# 旧 onefile 单文件若残留，启动器可能仍命中，构建后清掉
if (Test-Path $LegacyResourceExe) {
    Remove-Item -Force $LegacyResourceExe
}

$SizeMb = [math]::Round(((Get-ChildItem $ResourceDir -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB, 1)
Write-Host "Built: $ResourceDir ($SizeMb MB)" -ForegroundColor Green

Write-Host "Smoke: version handshake ..." -ForegroundColor Yellow
$versionOut = ('{"cmd":"version"}' | & $ResourceExe | Out-String).Trim()
Write-Host $versionOut

try {
    $versionJson = $versionOut | ConvertFrom-Json
} catch {
    throw "Version handshake failed: invalid JSON output: $versionOut"
}

if ($versionJson.type -ne "version" -or [int]$versionJson.protocol -ne 1) {
    throw "Version handshake failed: expected type=version protocol=1, got: $versionOut"
}

Write-Host "Smoke OK: type=version protocol=1" -ForegroundColor Green

Write-Host "Smoke: vendor_probe (pyicloud_ipd in frozen exe) ..." -ForegroundColor Yellow
$probeOut = ('{"cmd":"vendor_probe"}' | & $ResourceExe | Out-String).Trim()
Write-Host $probeOut

try {
    $probeJson = $probeOut | ConvertFrom-Json
} catch {
    throw "vendor_probe failed: invalid JSON output: $probeOut"
}

if ($probeJson.type -ne "vendor_probe" -or -not $probeJson.ok) {
    throw "vendor_probe failed: expected type=vendor_probe ok=true, got: $probeOut"
}

Write-Host "Smoke OK: vendor_probe" -ForegroundColor Green

if (Test-Path $ScanScript) {
    Write-Host "Defender scan: sidecar onedir ..." -ForegroundColor Yellow
    & $ScanScript -Path $ResourceDir
    if ($LASTEXITCODE -ne 0) {
        throw "Defender scan failed for $ResourceDir (exit $LASTEXITCODE)"
    }
}
