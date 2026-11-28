param(
    [string]$OutputDirectory = '',
    [switch]$Full
)

$ErrorActionPreference = 'Stop'

function Fail {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Message
    )

    Write-Host ""
    Write-Host "ERROR: $Message" -ForegroundColor Red
    exit 1
}

function Ensure-Directory {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )

    if (-not (Test-Path -LiteralPath $Path)) {
        New-Item -ItemType Directory -Path $Path -Force | Out-Null
    }
}

function Remove-ExportTempDirectory {
    param([string]$Path, [string]$TempRoot)

    if (Test-Path -LiteralPath $Path -PathType Container) {
        $Directory = Get-Item -LiteralPath $Path -Force
        $Separators = [char[]]@([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
        if ($Directory.Parent.FullName.TrimEnd($Separators) -ne $TempRoot.TrimEnd($Separators) -or
            $Directory.Name -notmatch '^export-git-(meta|stage)-[0-9a-f]{32}$' -or
            ($Directory.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
            throw "Unexpected export temporary directory: $Path"
        }
        Remove-Item -LiteralPath $Directory.FullName -Recurse -Force
    }
}

try {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Fail "Git is not installed or is not available in PATH."
    }

    # This script lives in scripts/ps1 of cadcam-vscode.
    $ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
    $ProjectName = Split-Path $ProjectRoot -Leaf
    $GitPath = Join-Path $ProjectRoot '.git'
    if ($Full -and -not (Test-Path -LiteralPath $GitPath)) {
        throw "-Full requested, but .git was not found in: $ProjectRoot"
    }

    # By default the archive is created next to the project directory.
    # This prevents old ZIP files from becoming part of later exports.
    if (-not $OutputDirectory) {
        $OutputDirectory = Split-Path $ProjectRoot -Parent
    }

    Ensure-Directory -Path $OutputDirectory
    $OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path

    $Timestamp = Get-Date -Format 'dd-MM-yyyy-HH-mm-ss'
    $ArchivePath = Join-Path $OutputDirectory "$ProjectName-$Timestamp.zip"

    if (Test-Path -LiteralPath $ArchivePath) {
        Fail "Archive already exists: $ArchivePath"
    }

    # No real .git directory is required.
    #
    # Git is used only as the parser for .gitignore rules.
    # Temporary Git metadata is created in %TEMP%, so the project itself
    # is not initialized, modified, staged or committed.
    $TempRoot = (Get-Item -LiteralPath ([System.IO.Path]::GetTempPath())).FullName
    $TempGitDir = Join-Path $TempRoot ("export-git-meta-" + [guid]::NewGuid().ToString('N'))
    $StagingDir = Join-Path $TempRoot ("export-git-stage-" + [guid]::NewGuid().ToString('N'))

    try {
        Ensure-Directory -Path $TempGitDir
        Ensure-Directory -Path $StagingDir

        & git `
            -C $ProjectRoot `
            "--git-dir=$TempGitDir" `
            "--work-tree=$ProjectRoot" `
            init `
            --quiet

        if ($LASTEXITCODE -ne 0) {
            Fail "Temporary git init failed with exit code $LASTEXITCODE."
        }

        $Utf8 = New-Object System.Text.UTF8Encoding($false)
        $OldConsoleOutputEncoding = [Console]::OutputEncoding
        $OldOutputEncoding = $OutputEncoding

        try {
            [Console]::OutputEncoding = $Utf8
            $OutputEncoding = $Utf8

            # List every file that is NOT ignored by Git rules.
            #
            # This respects:
            #   - root .gitignore
            #   - nested .gitignore files
            #   - negation rules (!file)
            #   - directory rules
            #   - wildcard rules
            #
            # The real .git directory, if present, is always excluded.
            # Exclude earlier exports even if an output directory is inside the project.
            $Files = & git `
                -C $ProjectRoot `
                -c core.quotepath=false `
                "--git-dir=$TempGitDir" `
                "--work-tree=$ProjectRoot" `
                ls-files `
                --others `
                --exclude-standard `
                '--exclude=.git/' `
                "--exclude=$ProjectName-??-??-????-??-??-??.zip"

            $GitExitCode = $LASTEXITCODE
        }
        finally {
            [Console]::OutputEncoding = $OldConsoleOutputEncoding
            $OutputEncoding = $OldOutputEncoding
        }

        if ($GitExitCode -ne 0) {
            Fail "git ls-files failed with exit code $GitExitCode."
        }

        $CopiedCount = 0

        foreach ($RelativePath in $Files) {
            if ([string]::IsNullOrWhiteSpace($RelativePath)) {
                continue
            }

            $SourcePath = Join-Path $ProjectRoot $RelativePath

            if (-not (Test-Path -LiteralPath $SourcePath -PathType Leaf)) {
                continue
            }

            $DestinationPath = Join-Path $StagingDir $RelativePath
            $DestinationDirectory = Split-Path $DestinationPath -Parent

            Ensure-Directory -Path $DestinationDirectory

            Copy-Item `
                -LiteralPath $SourcePath `
                -Destination $DestinationPath `
                -Force

            if ($DestinationPath.EndsWith('.sh', [System.StringComparison]::OrdinalIgnoreCase)) {
                $Content = [System.IO.File]::ReadAllText($DestinationPath)
                $Content = $Content.Replace("`r`n", "`n")
                [System.IO.File]::WriteAllText(
                    $DestinationPath,
                    $Content,
                    (New-Object System.Text.UTF8Encoding($false))
                )
            }

            $CopiedCount++
        }

        if ($Full) {
            $GitDestination = Join-Path $StagingDir '.git'
            Copy-Item `
                -LiteralPath $GitPath `
                -Destination $GitDestination `
                -Recurse `
                -Force

            if (Test-Path -LiteralPath $GitDestination -PathType Container) {
                $CopiedCount += @(
                    Get-ChildItem -LiteralPath $GitDestination -Recurse -File -Force
                ).Count
            }
            else {
                $CopiedCount++
            }
        }

        if ($CopiedCount -eq 0) {
            Fail "No files found to archive in: $ProjectRoot"
        }

        Add-Type -AssemblyName System.IO.Compression
        Add-Type -AssemblyName System.IO.Compression.FileSystem

        $ArchiveStream = [System.IO.File]::Open(
            $ArchivePath,
            [System.IO.FileMode]::CreateNew
        )
        try {
            $Archive = [System.IO.Compression.ZipArchive]::new(
                $ArchiveStream,
                [System.IO.Compression.ZipArchiveMode]::Create
            )
            try {
                foreach ($File in Get-ChildItem -LiteralPath $StagingDir -Recurse -File -Force) {
                    $EntryName = $File.FullName.Substring($StagingDir.Length + 1).Replace('\', '/')
                    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                        $Archive,
                        $File.FullName,
                        $EntryName,
                        [System.IO.Compression.CompressionLevel]::Optimal
                    ) | Out-Null
                }
            }
            finally {
                $Archive.Dispose()
            }
        }
        finally {
            $ArchiveStream.Dispose()
        }

        Write-Host ""
        Write-Host "Project : $ProjectRoot"
        Write-Host "Files   : $CopiedCount"
        Write-Host "ZIP     : $ArchivePath" -ForegroundColor Green
    }
    finally {
        Remove-ExportTempDirectory -Path $StagingDir -TempRoot $TempRoot
        Remove-ExportTempDirectory -Path $TempGitDir -TempRoot $TempRoot
    }
}
catch {
    Fail $_.Exception.Message
}
