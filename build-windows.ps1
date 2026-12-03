param([string]$Python = "python")
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Push-Location $PSScriptRoot
try {
    & $Python -c "import struct, sys; assert sys.platform == 'win32' and struct.calcsize('P') == 8; assert sys.prefix != sys.base_prefix, 'Use an isolated virtual environment'"
    if ($LASTEXITCODE -ne 0) { throw "A Windows x64 Python virtual environment is required." }
    $env:PYINSTALLER_CONFIG_DIR = Join-Path $PWD 'build\.cache'
    $static = (Resolve-Path 'static').Path
    $icon = (Resolve-Path 'static\app.ico').Path
    & $Python -m PyInstaller --noconfirm --onedir --windowed --noupx --name LabBench --icon $icon --add-data "${static}:static" --collect-all webview --hidden-import matplotlib.backends.backend_agg --exclude-module tkinter --distpath dist --workpath build --specpath build desktop_launcher.py
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed." }
    $out = Join-Path $PWD 'dist\LabBench'
    Copy-Item -LiteralPath 'PORTABLE-README.txt' -Destination (Join-Path $out '说明.txt')
    Copy-Item -LiteralPath 'UNINSTALL-WINDOWS.md' -Destination (Join-Path $out '卸载说明.txt')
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
            $rel = [IO.Path]::GetRelativePath($pkg.FullName, $file.FullName)
            $dest = Join-Path $target $rel
            New-Item -ItemType Directory -Path (Split-Path -Parent $dest) -Force | Out-Null
            Copy-Item -LiteralPath $file.FullName -Destination $dest
        }
    }
    $archive = Join-Path $PWD "dist\LabBench-Windows-x64.zip"
    Compress-Archive -LiteralPath $out -DestinationPath $archive -Force -CompressionLevel Optimal
    Get-FileHash -LiteralPath $archive -Algorithm SHA256 | Format-List
} finally {
    Pop-Location
}
