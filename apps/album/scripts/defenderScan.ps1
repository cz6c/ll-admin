# Windows Defender 自定义扫描：sidecar / ffmpeg / 安装包
# 职责：发版前确认本机 Defender 未把发布产物标成威胁
# 适用：cs:sidecar-build、cs:ffmpeg-fetch、cs:build；无 Defender 时跳过并提示
# @note 扫不到威胁不等于 360/火绒也不会拦；国产管家需另机实测

param(
  [string[]]$Path
)

$ErrorActionPreference = "Stop"

function Find-MpCmdRun {
  $candidates = @(
    (Join-Path $env:ProgramFiles "Windows Defender\MpCmdRun.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Windows Defender\MpCmdRun.exe")
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path $candidate)) {
      return $candidate
    }
  }
  return $null
}

$mp = Find-MpCmdRun
if (-not $mp) {
  Write-Host "[defender-scan] MpCmdRun.exe not found, skip" -ForegroundColor Yellow
  exit 0
}

$AlbumRoot = Split-Path $PSScriptRoot -Parent
$defaultTargets = @(
  (Join-Path $AlbumRoot "src-tauri\resources\icloud-sync-agent"),
  (Join-Path $AlbumRoot "src-tauri\resources\ffmpeg.exe")
)

$nsisDir = Join-Path $AlbumRoot "src-tauri\target\release\bundle\nsis"
if (Test-Path $nsisDir) {
  $defaultTargets += @(Get-ChildItem $nsisDir -Filter *.exe -File | ForEach-Object { $_.FullName })
}

$targets = if ($Path -and $Path.Count -gt 0) { $Path } else { $defaultTargets }
$failed = $false

foreach ($target in $targets) {
  if (-not (Test-Path $target)) {
    Write-Host "[defender-scan] skip missing: $target" -ForegroundColor Yellow
    continue
  }
  Write-Host "[defender-scan] $target" -ForegroundColor Cyan
  & $mp -Scan -ScanType 3 -File $target
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[defender-scan] threat or scan error: $target (exit $LASTEXITCODE)" -ForegroundColor Red
    $failed = $true
  }
}

if ($failed) {
  exit 2
}

Write-Host "[defender-scan] no threats" -ForegroundColor Green
