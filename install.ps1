# Register antigravity-zh plugin in ~/.gemini/config/plugins.json and warm dictionary cache (Windows)
$ErrorActionPreference = "Stop"

$SrcDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Candidates = @(
  (Join-Path $env:APPDATA "Antigravity\bin\agy-node.exe"),
  (Join-Path $env:LOCALAPPDATA "Programs\Antigravity\resources\app\bin\agy-node.exe")
)

$NodeBin = $null
foreach ($c in $Candidates) {
  if ($c -and (Test-Path -LiteralPath $c)) {
    $NodeBin = $c
    break
  }
}

if (-not $NodeBin) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) {
    $NodeBin = $cmd.Source
  }
}

if (-not $NodeBin) {
  Write-Error "Neither Antigravity's bundled agy-node.exe nor system node (>=22) was found."
  exit 1
}

& $NodeBin (Join-Path $SrcDir "scripts\manage.mjs") install @args
exit $LASTEXITCODE
