# Fetch the exact Microsoft-signed Evergreen x64 offline payload for the current build.
# To update: verify a new Standalone x64 download from Microsoft's WebView2 page,
# then update the CDN URL, SHA-256 below, and INSTALLER_SHA256 in webview_runtime.py.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Destination
)

$ErrorActionPreference = 'Stop'
$url = 'https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/58f85fae-b5f5-4443-9b8d-6d4cf627d6f6/MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
$sha256 = '45769D66809A9652050F8A91AB5329881B65CC4123FE7C733841DEEFBEF91BF6'
$target = [IO.Path]::GetFullPath($Destination)
if ([IO.Path]::GetFileName($target) -ine 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe') {
    throw 'Destination must be the full path ending in MicrosoftEdgeWebView2RuntimeInstallerX64.exe.'
}
$null = New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force

function Assert-MicrosoftInstaller([string]$Path) {
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $sha256) {
        throw "WebView2 installer does not match the pinned SHA-256: $Path"
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
        $signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) -cne 'Microsoft Corporation') {
        throw "WebView2 installer does not have a valid Microsoft Corporation signature: $Path"
    }
}

if (Test-Path -LiteralPath $target) {
    Assert-MicrosoftInstaller $target
} else {
    $temporary = Join-Path ([IO.Path]::GetDirectoryName($target)) (([guid]::NewGuid().ToString('N')) + '.exe')
    try {
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -Uri $url -OutFile $temporary -MaximumRedirection 0 -UseBasicParsing
        Assert-MicrosoftInstaller $temporary
        Move-Item -LiteralPath $temporary -Destination $target
    } finally {
        if (Test-Path -LiteralPath $temporary) {
            Remove-Item -LiteralPath $temporary -Force
        }
    }
}
Write-Output $target
