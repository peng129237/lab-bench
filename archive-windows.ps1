[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^v[0-9]+\.[0-9]+\.[0-9]+$')][string]$Version,
    [string]$ArchiveDir = (Join-Path $HOME 'Downloads\LabBench-版本包'),
    [string]$Python = 'python',
    [string]$TestedZip,
    [string]$WebViewInstaller,
    [string]$SigningThumbprint,
    [string]$SignTool = 'signtool.exe'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archiveRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ArchiveDir)
if ($TestedZip) { $package = (Resolve-Path -LiteralPath $TestedZip).Path }
$module = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release_update.py') -Raw
if ($module -notmatch '(?m)^VERSION = "([0-9]+\.[0-9]+\.[0-9]+)"\s*$' -or ('v'+$Matches[1]) -ne $Version) {
    throw "Update release_update.py to the requested version before archiving."
}
Push-Location $PSScriptRoot
try {
    if (!$TestedZip) {
        $build = @{Python=$Python; SignTool=$SignTool}
        if ($WebViewInstaller) { $build.WebViewInstaller=$WebViewInstaller }
        if ($SigningThumbprint) { $build.SigningThumbprint=$SigningThumbprint }
        & .\build-windows.ps1 @build
        $package = (Resolve-Path -LiteralPath '.\dist\LabBench-Windows-x64.zip').Path
    }
    $z = [IO.Compression.ZipFile]::OpenRead($package)
    try {
        $paths = @($z.Entries | ForEach-Object {$_.FullName.Replace('\','/')})
        foreach ($name in @('LabBench.exe','Uninstall.exe','LabBench.package.json','_internal/MicrosoftEdgeWebView2RuntimeInstallerX64.exe')) {
            if ($paths -cnotcontains ('LabBench/'+$name)) { throw "ZIP is missing $name." }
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
        [IO.File]::WriteAllText($sum, "$expected`r`n", [Text.UTF8Encoding]::new($false))
    }
    [pscustomobject]@{ Version=$Version; Zip=$out; SHA256=$hash; Checksum=$sum }
} finally {
    Pop-Location
}
