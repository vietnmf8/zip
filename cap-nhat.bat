@echo off
chcp 65001 >nul
title Cap nhat Drive Story Viewer Extension
setlocal

echo ========================================================
echo   Cap nhat Drive Story Viewer Extension tu GitHub
echo ========================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;" ^
  "$root = (Resolve-Path '%~dp0').Path;" ^
  "$targetExt = Join-Path $root 'extension';" ^
  "if (-not (Test-Path $targetExt) -and (Test-Path (Join-Path $root 'manifest.json'))) { $targetExt = $root };" ^
  "$oldVer = 'chua cai';" ^
  "$oldManifest = Join-Path $targetExt 'manifest.json';" ^
  "if (Test-Path $oldManifest) { try { $oldVer = (Get-Content $oldManifest -Raw | ConvertFrom-Json).version } catch {} };" ^
  "$tmp = Join-Path $env:TEMP ('dsv_update_' + [guid]::NewGuid().ToString('N'));" ^
  "New-Item -ItemType Directory -Path $tmp -Force | Out-Null;" ^
  "try {" ^
  "  $zipFile = Join-Path $tmp 'repo.zip';" ^
  "  Write-Host 'Dang tai ban moi nhat tu GitHub (vietnmf8/zip)...' -ForegroundColor Cyan;" ^
  "  Invoke-WebRequest -Uri 'https://github.com/vietnmf8/zip/archive/refs/heads/main.zip' -OutFile $zipFile -UseBasicParsing;" ^
  "  Write-Host 'Dang giai nen...' -ForegroundColor Cyan;" ^
  "  Expand-Archive -Path $zipFile -DestinationPath $tmp -Force;" ^
  "  $srcExt = Join-Path $tmp 'zip-main\extension';" ^
  "  if (-not (Test-Path (Join-Path $srcExt 'manifest.json'))) { throw 'Khong tim thay thu muc extension trong ban tai ve.' };" ^
  "  $newVer = (Get-Content (Join-Path $srcExt 'manifest.json') -Raw | ConvertFrom-Json).version;" ^
  "  if (-not (Test-Path $targetExt)) { New-Item -ItemType Directory -Path $targetExt -Force | Out-Null };" ^
  "  Write-Host ('Dang cap nhat thu muc: ' + $targetExt) -ForegroundColor Cyan;" ^
  "  Copy-Item -Path (Join-Path $srcExt '*') -Destination $targetExt -Recurse -Force;" ^
  "  $srcBat = Join-Path $tmp 'zip-main\cap-nhat.bat';" ^
  "  if ((Test-Path $srcBat) -and ($targetExt -ne $root)) { Copy-Item -Path $srcBat -Destination (Join-Path $root 'cap-nhat.bat') -Force -ErrorAction SilentlyContinue };" ^
  "  Write-Host '';" ^
  "  Write-Host ('THANH CONG! Da cap nhat Extension: v' + $oldVer + ' -> v' + $newVer) -ForegroundColor Green;" ^
  "  Write-Host '';" ^
  "  Write-Host 'Buoc cuoi: Mo Chrome -> chrome://extensions/ -> bam nut Tai lai (vong tron) tren Drive Story Viewer, sau do F5 lai tab Google Drive.' -ForegroundColor Yellow;" ^
  "} finally {" ^
  "  Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "}"

if errorlevel 1 (
  echo.
  echo [LOI] Khong the cap nhat. Hay kiem tra ket noi mang roi thu lai.
)

echo.
pause
