param(
    [string]$Root = (Join-Path $PSScriptRoot '..')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$codeTypes = @('.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.scss', '.html', '.htm', '.ps1', '.sh', '.py', '.wat', '.c', '.cpp', '.h', '.hpp', '.rs')

Push-Location $Root
try {
    $gitRoot = git rev-parse --show-toplevel
    if ($LASTEXITCODE -ne 0) { throw "Not a git repository: $Root" }
    Set-Location $gitRoot

    $paths = @(git -c core.quotepath=false ls-files --cached --others --exclude-standard | Sort-Object -Unique)
    if ($LASTEXITCODE -ne 0) { throw 'git ls-files failed' }

    $code = @(foreach ($path in $paths) {
        if ($path -match '(^|/)(vendor|node_modules)/|^(resources/fonts|out|dist|tmp)/|\.d\.ts$') { continue }
        $type = [IO.Path]::GetExtension($path).ToLowerInvariant()
        if ($codeTypes -notcontains $type -or -not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }

        $file = Get-Item -LiteralPath $path
        $reader = [IO.StreamReader]::new($file.FullName, [Text.Encoding]::UTF8, $true)
        try {
            $lines = 0L
            while ($null -ne $reader.ReadLine()) { $lines++ }
        } finally { $reader.Dispose() }

        [pscustomobject]@{ Type = $type; Lines = $lines; Bytes = $file.Length }
    })

    $rows = foreach ($group in ($code | Group-Object Type | Sort-Object Name)) {
        [pscustomobject]@{
            Type = $group.Name
            Files = $group.Count
            Lines = ($group.Group | Measure-Object Lines -Sum).Sum
            Bytes = ($group.Group | Measure-Object Bytes -Sum).Sum
        }
    }

    Write-Host 'Project-owned code by format (including tests and scripts)'
    $rows | Format-Table -AutoSize | Out-Host
    $totalLines = ($code | Measure-Object Lines -Sum).Sum
    $totalBytes = ($code | Measure-Object Bytes -Sum).Sum
    Write-Host ('TOTAL: {0:N0} files | {1:N0} text lines | {2:N0} bytes' -f $code.Count, $totalLines, $totalBytes)
} finally { Pop-Location }
