param(
 [string]$Python = 'python',
 [string]$WebViewInstaller,
 [ValidatePattern('^[a-fA-F0-9]{40}$')][string]$SigningThumbprint,
 [string]$SignTool = 'signtool.exe'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem
Push-Location $PSScriptRoot
try {
    & $Python -c "import struct, sys; assert sys.platform == 'win32' and struct.calcsize('P') == 8; assert sys.prefix != sys.base_prefix, 'Use an isolated virtual environment'"
    if ($LASTEXITCODE -ne 0) { throw "A Windows x64 Python virtual environment is required." }
    if (!$WebViewInstaller) {
        $WebViewInstaller = Join-Path $PWD 'build\prerequisites\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
        & .\get-webview2-runtime.ps1 -Destination $WebViewInstaller
    }
    $runtime = (Resolve-Path -LiteralPath $WebViewInstaller).Path
    if ((Split-Path -Leaf $runtime) -cne 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe') { throw 'Incorrect WebView2 payload name.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $runtime
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN=Microsoft Corporation(?:,|$)') {
        throw 'WebView2 standalone installer must have a valid Microsoft signature.'
    }
    & $Python -c "from pathlib import Path; import sys; from webview_runtime import verify_payload; verify_payload(Path(sys.argv[1]))" $runtime
    if ($LASTEXITCODE -ne 0) { throw 'WebView2 payload does not match the release pin.' }
    $env:PYINSTALLER_CONFIG_DIR = Join-Path $PWD 'build\.cache'
    $static = (Resolve-Path 'static').Path
    $icon = (Resolve-Path 'static\app.ico').Path
    & $Python -m PyInstaller --noconfirm --onedir --windowed --noupx --name LabBench --icon $icon --add-data "${static}:static" --add-data "${runtime}:." --collect-all webview --hidden-import matplotlib.backends.backend_agg --exclude-module tkinter --distpath dist --workpath build --specpath build desktop_launcher.py
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed." }
    $out = Join-Path $PWD 'dist\LabBench'
    Copy-Item -LiteralPath 'PORTABLE-README.txt' -Destination (Join-Path $out '说明.txt')
    & $Python -m PyInstaller --noconfirm --onefile --windowed --noupx --name Uninstall --icon $icon --distpath (Join-Path $PWD 'dist\Uninstall') --workpath build --specpath build uninstall_windows.py
    if ($LASTEXITCODE -ne 0) { throw 'Uninstall.exe build failed.' }
    Copy-Item -LiteralPath 'dist\Uninstall\Uninstall.exe' -Destination (Join-Path $out 'Uninstall.exe')
    if ($SigningThumbprint) {
        foreach ($name in @('LabBench.exe','Uninstall.exe')) {
            $exe = Join-Path $out $name
            & $SignTool sign /sha1 $SigningThumbprint /fd SHA256 /tr https://timestamp.digicert.com /td SHA256 $exe
            if ($LASTEXITCODE -ne 0) { throw "Signing failed: $name" }
            & $SignTool verify /pa /v $exe
            if ($LASTEXITCODE -ne 0) { throw "Signature verification failed: $name" }
            $signature = Get-AuthenticodeSignature -LiteralPath $exe
            if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or $signature.SignerCertificate.Thumbprint -ne $SigningThumbprint) {
                throw "A valid, timestamped publisher signature was not recorded on $name."
            }
        }
    }
    $license = Join-Path $out '第三方许可'
    New-Item -Path $license -ItemType Directory -Force | Out-Null
    $base = & $Python -c "import sys; print(sys.base_prefix)"
    $pyLicense = Join-Path $base 'LICENSE.txt'
    if (!(Test-Path -LiteralPath $pyLicense)) { throw 'Missing bundled CPython license.' }
    Copy-Item -LiteralPath $pyLicense -Destination (Join-Path $license 'Python-LICENSE.txt')
    $sp = & $Python -c "import sysconfig; print(sysconfig.get_path('purelib'))"
    foreach ($pkg in (Get-ChildItem -LiteralPath $sp -Directory -Filter '*.dist-info')) {
        $files = @(Get-ChildItem -LiteralPath $pkg.FullName -Recurse -File | Where-Object { $_.Name -match '^(licen[sc]e|copying|notice|copyright|third.party)' -or $_.FullName -match '\\licenses\\' })
        if ($files.Count -eq 0) { continue }
        $target = Join-Path $license $pkg.Name
        foreach ($file in $files) {
            $rel = $file.FullName.Substring($pkg.FullName.Length).TrimStart('\', '/')
            $dest = Join-Path $target $rel
            New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $dest
        }
    }
    [IO.File]::WriteAllText((Join-Path $license 'Microsoft-WebView2.txt'), @(
        'Microsoft Edge WebView2 Evergreen Runtime x64 installer is distributed unmodified.',
        'https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution'
    ) -join "`r`n", [Text.UTF8Encoding]::new($false))
    & $Python uninstall_windows.py --make-manifest $out
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the uninstall manifest.' }
    $archive = Join-Path $PWD 'dist\LabBench-Windows-x64.zip'
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
    [IO.Compression.ZipFile]::CreateFromDirectory($out,$archive,[IO.Compression.CompressionLevel]::Optimal,$true)
    Get-FileHash -LiteralPath $archive -Algorithm SHA256 | Format-List
} finally {
    Pop-Location
}
