$ErrorActionPreference = "Stop"

$vsix = Join-Path $PSScriptRoot "dist/cadcam-vscode-0.1.0.vsix"

if (-not (Test-Path $vsix)) {
    throw "VSIX file not found: $vsix"
}

code --install-extension "$vsix" --force

if ($LASTEXITCODE -ne 0) {
    throw "Extension installation failed."
}