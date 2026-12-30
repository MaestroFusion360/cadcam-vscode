$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$manifest = Get-Content -LiteralPath (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json
$vsix = Join-Path $RepoRoot "dist/$($manifest.name)-$($manifest.version).vsix"

if (-not (Test-Path $vsix)) {
    throw "VSIX file not found: $vsix"
}

code --install-extension "$vsix" --force

if ($LASTEXITCODE -ne 0) {
    throw "Extension installation failed."
}

node (Join-Path $RepoRoot "scripts/clean-stale-catalogs.cjs")

if ($LASTEXITCODE -ne 0) {
    throw "Stale technology database cleanup failed."
}
