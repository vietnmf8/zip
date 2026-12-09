@echo off
chcp 65001 >nul
title Cap nhat Drive Story Viewer
setlocal
set "DSV_ROOT=%~dp0"

echo ========================================================
echo   CAP NHAT DRIVE STORY VIEWER EXTENSION
echo ========================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;" ^
  "$root = $env:DSV_ROOT.TrimEnd('\');" ^
  "$targetExt = Join-Path $root 'extension';" ^
  "if (-not (Test-Path $targetExt) -and (Test-Path (Join-Path $root 'manifest.json'))) { $targetExt = $root };" ^
  "$oldVer = 'chua cai';" ^
  "$oldManifest = Join-Path $targetExt 'manifest.json';" ^
  "if (Test-Path $oldManifest) { try { $oldVer = (Get-Content $oldManifest -Raw | ConvertFrom-Json).version } catch {} };" ^
  "$tmp = Join-Path $env:TEMP ('dsv_update_' + [guid]::NewGuid().ToString('N'));" ^
  "New-Item -ItemType Directory -Path $tmp -Force | Out-Null;" ^
  "try {" ^
  "  $zipFile = Join-Path $tmp 'pack.zip';" ^
  "  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds();" ^
  "  Write-Host '[1/3] Dang tai ban moi nhat...' -ForegroundColor Cyan;" ^
  "  $downloaded = $false;" ^
  "  $u1 = 'https://vietnmf8.github.io/zip/DriveStoryViewer-Team.zip?t=' + $ts;" ^
  "  $u2 = 'https://github.com/vietnmf8/zip/archive/refs/heads/main.zip';" ^
  "  foreach ($uri in @($u1, $u2)) {" ^
  "    try { Invoke-WebRequest -Uri $uri -OutFile $zipFile -UseBasicParsing; $downloaded = $true; break } catch {}" ^
  "  };" ^
  "  if (-not $downloaded) { throw 'Khong the tai ban cap nhat tu may chu.' };" ^
  "  Write-Host '[2/3] Dang cap nhat thu muc extension...' -ForegroundColor Cyan;" ^
  "  Expand-Archive -Path $zipFile -DestinationPath $tmp -Force;" ^
  "  $srcExt = $null;" ^
  "  foreach ($cand in @((Join-Path $tmp 'extension'), (Join-Path $tmp 'DriveStoryViewer\extension'), (Join-Path $tmp 'zip-main\extension'))) {" ^
  "    if (Test-Path (Join-Path $cand 'manifest.json')) { $srcExt = $cand; break }" ^
  "  };" ^
  "  if (-not $srcExt) { throw 'Khong tim thay thu muc extension trong goi cap nhat.' };" ^
  "  $newVer = (Get-Content (Join-Path $srcExt 'manifest.json') -Raw | ConvertFrom-Json).version;" ^
  "  if (-not (Test-Path $targetExt)) { New-Item -ItemType Directory -Path $targetExt -Force | Out-Null };" ^
  "  Copy-Item -Path (Join-Path $srcExt '*') -Destination $targetExt -Recurse -Force;" ^
  "  Write-Host '';" ^
  "  Write-Host ('[3/3] HOAN TAT! Da cap nhat: v' + $oldVer + ' -> v' + $newVer) -ForegroundColor Green;" ^
  "  Write-Host '';" ^
  "  Write-Host 'Buoc cuoi: Bam bieu tuong Drive Story Viewer tren thanh Chrome' -ForegroundColor Yellow;" ^
  "  Write-Host '           -> bam nut [Tai lai Extension] trong khung vang la xong!' -ForegroundColor Yellow;" ^
  "} finally {" ^
  "  Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "}"

if errorlevel 1 (
  echo.
  echo [LOI] Khong the cap nhat. Hay kiem tra ket noi mang roi thu lai.
)

echo.
pause
