[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^v[0-9]+\.[0-9]+\.[0-9]+$')][string]$Version,
    [string]$ArchiveDir = (Join-Path $HOME 'Downloads\LabBench-版本包'),
    [string]$Python = 'python',
    [string]$TestedZip
)
$ErrorActionPreference = 'Stop'
$archiveRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ArchiveDir)
if ($TestedZip) { $package = (Resolve-Path -LiteralPath $TestedZip).Path }
$module = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release_update.py') -Raw
if ($module -notmatch '(?m)^VERSION = "([0-9]+\.[0-9]+\.[0-9]+)"\s*$' -or ('v'+$Matches[1]) -ne $Version) {
    throw "Update release_update.py to the requested version before archiving."
}
Push-Location $PSScriptRoot
try {
    if (!$TestedZip) {
        & .\build-windows.ps1 -Python $Python
        $package = (Resolve-Path -LiteralPath '.\dist\LabBench-Windows-x64.zip').Path
    }
    $z = [IO.Compression.ZipFile]::OpenRead($package)
    try {
        if (!($z.Entries | Where-Object FullName -Match '^LabBench[/\\]LabBench\.exe$')) {
            throw 'ZIP does not contain the Windows EXE.'
        }
        if ($z.Entries | Where-Object FullName -Match '^LabBench[/\\](data|导出|打印)([/\\]|$)|(^|[/\\])(lab\.sqlite|export-settings\.json|window\.log)([/\\]|$)') {
            throw 'Do not distribute a ZIP that contains experiment data, personal export settings or outputs.'
        }
    } finally {
        $z.Dispose()
    }
    if (!$TestedZip) { & .\test-windows.ps1 -Zip $package }
    $hash = (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant()
    New-Item -ItemType Directory -Path $archiveRoot -Force | Out-Null
    $name = "LabBench-$Version-Windows-x64.zip"
    $out = Join-Path $archiveRoot $name
    $sum = "$out.sha256"
    if (Test-Path -LiteralPath $out) {
        if ((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) {
            throw "This version is already archived with different bytes. Use a new version number."
        }
    } else {
        [IO.File]::Copy($package, $out, $false)
    }
    if ((Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) { throw 'Archive copy checksum differs.' }
    $expected = "$hash  $name"
    if (Test-Path -LiteralPath $sum) {
        if ((Get-Content -LiteralPath $sum -Raw).TrimEnd() -cne $expected) { throw "Existing SHA-256 record for $Version differs." }
    } else {
        $expected | Set-Content -LiteralPath $sum -Encoding utf8NoBOM
    }
    [pscustomobject]@{ Version=$Version; Zip=$out; SHA256=$hash; Checksum=$sum }
} finally {
    Pop-Location
}
