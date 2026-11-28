# Create the release commit and the annotated version tag for this extension.
# Pushing the tag starts the GitHub Actions "Release" workflow, which verifies
# the version, runs the checks, builds the VSIX and publishes the GitHub Release.
#
# Usage (from anywhere in the repository):
#   ./scripts/ps1/release.ps1 -Version 0.2.0
#   ./scripts/ps1/release.ps1 -Version 0.2.0 -Message "Release 0.2.0" -Push
#   ./scripts/ps1/release.ps1 -Version 0.2.0 -Message "..." -Push -SkipChecks

param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$Message,

    [switch]$Push,

    [switch]$SkipChecks,

    [switch]$SkipVscodeTests
)

$ErrorActionPreference = "Stop"

# Native command output on stderr must not abort the script. Exit codes are
# checked explicitly in Run-Step instead.
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) {
    $PSNativeCommandUseErrorActionPreference = $false
}

function Run-Step {
    param(
        [string]$Title,
        [scriptblock]$Command
    )

    Write-Host ""
    Write-Host "==> $Title" -ForegroundColor Cyan

    $global:LASTEXITCODE = 0
    & $Command
    $ExitCode = $LASTEXITCODE

    if ($ExitCode -ne 0) {
        throw "Step failed: $Title (exit code $ExitCode)"
    }
}

$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..")).Path
$ManifestPath = Join-Path $RepoRoot "package.json"

Push-Location -LiteralPath $RepoRoot

try {
    if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
        throw "package.json was not found in the repository root: $RepoRoot"
    }

    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot ".git"))) {
        throw "Run this script from the repository: .git was not found in $RepoRoot"
    }

    if ([string]::IsNullOrWhiteSpace($Version)) {
        throw "Version must not be empty."
    }

    $Version = $Version.Trim()

    if ($Version.StartsWith("v", [System.StringComparison]::OrdinalIgnoreCase)) {
        $Version = $Version.Substring(1)
    }

    if ($Version -notmatch '^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$') {
        throw "Version must use the major.minor.patch form, for example 0.2.0."
    }

    $Tag = "v$Version"
    $TagMessage = "Release $Version"
    $VsixName = "cadcam-vscode-$Version.vsix"

    Write-Host ""
    Write-Host "==> Verify project version" -ForegroundColor Cyan

    $Manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    $ProjectVersion = $Manifest.version

    if ([string]::IsNullOrWhiteSpace($ProjectVersion)) {
        throw "package.json does not declare a version."
    }

    if ($ProjectVersion -ne $Version) {
        throw "Requested release $Version does not match package.json version $ProjectVersion. Update package.json first."
    }

    if ($SkipChecks) {
        Write-Host "Skipping format, lint, tests and packaging (-SkipChecks)." -ForegroundColor Yellow
    }
    else {
        Run-Step "Lint fixes" {
            & npm run lint:fix
        }

        Run-Step "Format sources" {
            & npm run format
        }

        Run-Step "Static checks" {
            & npm run check
        }

        Run-Step "Unit tests" {
            & npm test
        }

        if ($SkipVscodeTests) {
            Write-Host "Skipping VS Code extension host tests (-SkipVscodeTests)." -ForegroundColor Yellow
        }
        else {
            Run-Step "VS Code extension host tests" {
                & npm run test:vscode
            }
        }

        Run-Step "Package VSIX" {
            & npm run package
        }

        $VsixPath = Join-Path (Join-Path $RepoRoot "dist") $VsixName

        if (-not (Test-Path -LiteralPath $VsixPath -PathType Leaf)) {
            throw "Packaging did not produce $VsixPath"
        }
    }

    Run-Step "git diff --check" {
        $PreviousErrorActionPreference = $ErrorActionPreference

        try {
            $ErrorActionPreference = "Continue"

            git --no-pager diff --check 2>$null
            $GitDiffExitCode = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $PreviousErrorActionPreference
        }

        $global:LASTEXITCODE = $GitDiffExitCode
    }

    Write-Host ""
    Write-Host "==> Git status" -ForegroundColor Cyan
    git status --short

    $Branch = (git rev-parse --abbrev-ref HEAD | Out-String).Trim()

    if ($LASTEXITCODE -ne 0) {
        throw "Unable to determine the current branch."
    }

    if ($Branch -ne "main") {
        Write-Host "Warning: the release is created from branch '$Branch' instead of 'main'." -ForegroundColor Yellow
    }

    Write-Host ""
    Write-Host "==> Check release tag" -ForegroundColor Cyan

    $LocalTag = git tag --list $Tag

    $RemoteTagOutput = git ls-remote --tags origin "refs/tags/$Tag"
    $RemoteTagExitCode = $LASTEXITCODE

    if ($RemoteTagExitCode -ne 0) {
        throw "Unable to query tags on origin (git ls-remote exit code $RemoteTagExitCode)."
    }

    $RemoteTagExists = -not [string]::IsNullOrWhiteSpace(
        ($RemoteTagOutput | Out-String).Trim()
    )

    if ($RemoteTagExists) {
        throw "Tag $Tag already exists on origin. Refusing to overwrite a published release tag."
    }

    if ($LocalTag -eq $Tag) {
        Write-Host "Removing stale local tag $Tag." -ForegroundColor Yellow

        git tag -d $Tag

        if ($LASTEXITCODE -ne 0) {
            throw "Failed to remove stale local tag $Tag."
        }
    }

    Run-Step "Stage changes" {
        git add -A
    }

    git diff --cached --quiet
    $CachedDiffExitCode = $LASTEXITCODE

    if ($CachedDiffExitCode -eq 0) {
        Write-Host ""
        Write-Host "==> No new changes to commit" -ForegroundColor Yellow
        Write-Host "Using current HEAD as the release commit." -ForegroundColor Yellow

        $ReleaseCommit = (git rev-parse --short HEAD | Out-String).Trim()
        $ReleaseMessage = (git log -1 --pretty=%s | Out-String).Trim()

        Write-Host ""
        Write-Host "Version: $Version" -ForegroundColor Cyan
        Write-Host "Commit:  $ReleaseCommit" -ForegroundColor Cyan
        Write-Host "Message: $ReleaseMessage" -ForegroundColor Cyan
        Write-Host "Tag:     $Tag" -ForegroundColor Cyan
    }
    elseif ($CachedDiffExitCode -eq 1) {
        if ([string]::IsNullOrWhiteSpace($Message)) {
            throw "There are changes to commit, but no commit message was specified."
        }

        Write-Host ""
        Write-Host "Version:        $Version" -ForegroundColor Cyan
        Write-Host "Commit message: $Message" -ForegroundColor Cyan
        Write-Host "Tag:            $Tag" -ForegroundColor Cyan

        Run-Step "Create release commit" {
            git commit -m $Message
        }

        $ReleaseCommit = (git rev-parse --short HEAD | Out-String).Trim()
        $ReleaseMessage = $Message
    }
    else {
        throw "Unable to determine staged changes (git diff exit code $CachedDiffExitCode)."
    }

    Run-Step "Create annotated tag $Tag" {
        git tag -a $Tag -m $TagMessage
    }

    if ($Push) {
        Run-Step "Push commit" {
            git push
        }

        Run-Step "Push tag $Tag" {
            git push origin $Tag
        }

        Write-Host ""
        Write-Host "The Release workflow now verifies the tag, runs the checks, packages the VSIX and publishes the GitHub Release." -ForegroundColor Green
    }
    else {
        Write-Host ""
        Write-Host "Release commit and tag created locally." -ForegroundColor Green
        Write-Host "To push them:" -ForegroundColor Yellow
        Write-Host "  git push"
        Write-Host "  git push origin $Tag"
    }

    Write-Host ""
    Write-Host "Commit: $ReleaseCommit" -ForegroundColor Cyan
    Write-Host "Done:   $ReleaseMessage ($Tag)" -ForegroundColor Green
}
finally {
    Pop-Location
}
