# Deploy codigo control-gastos a OCI (sin sync de datos).
#   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-nube.ps1

param(
  [string]$SshKey = "A:\Descargas\ssh-key-2026-09-07.key",
  [string]$VmHost = "opc@163.192.146.143",
  [string]$RemoteDir = "~/control-gastos",
  [string]$PublicHealthUrl = "https://gastos.163.192.146.143.sslip.io/api/health"
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SshOpts = @("-i", $SshKey, "-o", "StrictHostKeyChecking=no", "-o", "BatchMode=yes")
$tar = Join-Path $env:TEMP "cg-deploy.tar"

function Bump-NgswPatch([string]$NgswPath) {
  if (-not (Test-Path $NgswPath)) { throw "Falta $NgswPath (versionado PWA)" }
  $raw = Get-Content -LiteralPath $NgswPath -Raw -Encoding UTF8
  if ($raw -notmatch '"version"\s*:\s*"(\d+)\.(\d+)\.(\d+)"') {
    throw "No se halló appData.version en $NgswPath"
  }
  $nueva = "$($Matches[1]).$($Matches[2]).$([int]$Matches[3] + 1)"
  $actualizado = [regex]::Replace($raw, '"version"\s*:\s*"\d+\.\d+\.\d+"', "`"version`": `"$nueva`"", 1)
  [System.IO.File]::WriteAllText($NgswPath, $actualizado)
  Write-Host "PWA version → $nueva" -ForegroundColor Green
}

Write-Host "== Deploy control-gastos (codigo) ==" -ForegroundColor Cyan
Push-Location $Root
Bump-NgswPatch (Join-Path $Root "frontend\ngsw-config.json")
# ngsw-config: versionado PWA; angular.json/package*: build en la VM.
tar -cf $tar backend/pom.xml backend/src frontend/src frontend/ngsw-config.json frontend/angular.json frontend/package.json frontend/package-lock.json docker-compose.cloud-atp.yml Dockerfile
Pop-Location
scp @SshOpts $tar "${VmHost}:~/cg-deploy.tar"

# Here-string literal (@' '@): PowerShell no expandirá $() ni variables de bash.
$remote = @'
set -e
cd __REMOTE_DIR__
tar -xf ~/cg-deploy.tar
rm -f ~/cg-deploy.tar
docker compose -f docker-compose.cloud-atp.yml --env-file .env.cloud up -d --build
docker network connect control-gastos_default productos-limpieza-caddy 2>/dev/null || true
# Spring+ATP suele tardar 50-70s; esperar hasta ~3 min el /health.
for i in {1..36}; do
  if docker exec control-gastos-api wget -qO- http://127.0.0.1:8081/api/health 2>/dev/null | grep -q UP; then
    echo HEALTH_OK_CONTAINER
    exit 0
  fi
  sleep 5
done
echo HEALTH_TIMEOUT_CONTAINER
echo '--- docker logs (ultimas 80 lineas) ---'
docker logs --tail 80 control-gastos-api 2>&1 || true
exit 1
'@
$remote = $remote.Replace('__REMOTE_DIR__', $RemoteDir)
# Sin BOM ni CRLF: un BOM hace fallar "set -e" en bash remoto.
$remote = ($remote -replace "`r`n", "`n" -replace "`r", "`n").TrimStart([char]0xFEFF)
$remoteBytes = [System.Text.UTF8Encoding]::new($false).GetBytes($remote)
$remoteB64 = [Convert]::ToBase64String($remoteBytes)
ssh @SshOpts $VmHost "echo $remoteB64 | base64 -d | bash -s"
if ($LASTEXITCODE -ne 0) {
  throw "Health check en contenedor fallo (la API no arranco o reinicia; revisa el log de arriba)"
}

Write-Host "Comprobando $PublicHealthUrl ..." -ForegroundColor Cyan
for ($i = 1; $i -le 8; $i++) {
  try {
    $r = Invoke-WebRequest -Uri $PublicHealthUrl -UseBasicParsing -TimeoutSec 15
    if ($r.Content -match "UP") {
      Write-Host "HEALTH_OK_PUBLIC" -ForegroundColor Green
      Write-Host "Listo." -ForegroundColor Green
      exit 0
    }
  } catch {
    Start-Sleep -Seconds 5
  }
}
Write-Host "Aviso: contenedor OK pero no respondio la URL publica (Caddy/DNS)." -ForegroundColor Yellow
Write-Host "Listo (solo contenedor)." -ForegroundColor Green
