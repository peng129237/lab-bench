param([Parameter(Mandatory=$true)][string]$Zip)
$ErrorActionPreference = 'Stop'
$zipPath = (Resolve-Path -LiteralPath $Zip).Path
$test = Join-Path ([IO.Path]::GetTempPath()) ('实验登记本 验收 ' + [guid]::NewGuid().ToString('N'))
Expand-Archive -LiteralPath $zipPath -DestinationPath $test
$appDir = Join-Path $test 'LabBench'
$exe = Join-Path $appDir 'LabBench.exe'
$isolated = Join-Path $test 'qa-localappdata'
$data = Join-Path $isolated 'LabBench\data'
$log = Join-Path $data 'window.log'
if (!(Test-Path -LiteralPath $exe)) { throw 'Release EXE not found.' }
foreach ($f in @('Uninstall.exe','LabBench.package.json','_internal\MicrosoftEdgeWebView2RuntimeInstallerX64.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $appDir $f) -PathType Leaf)) { throw "Missing packaged file: $f" }
}
if (Test-Path -LiteralPath (Join-Path $appDir 'data')) { throw 'ZIP unexpectedly contains experiment records.' }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LabBenchQANative {
    private delegate bool Callback(IntPtr hwnd, IntPtr lp);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Callback cb, IntPtr lp);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder str, int max);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp);
    public static IntPtr FindWindow(int pid, string expected) {
        IntPtr found=IntPtr.Zero;
        EnumWindows((h, unused) => {
            uint p;
            GetWindowThreadProcessId(h, out p);
            if (p != (uint)pid) return true;
            var name=new StringBuilder(300);
            GetWindowText(h, name, name.Capacity);
            if (name.ToString() != expected) return true;
            found=h;
            return false;
        }, IntPtr.Zero);
        return found;
    }
}
'@
$oldPath = $env:PATH
$oldLocal = $env:LOCALAPPDATA
$oldSetup = $env:LABBENCH_TEST_SETUP
$env:LOCALAPPDATA = $isolated
$env:LABBENCH_TEST_SETUP = $null
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
function Start-TestApp {
    $script:app = Start-Process -FilePath $exe -WorkingDirectory $test -WindowStyle Hidden -PassThru
    for ($i = 0; $i -lt 120; $i++) {
        $script:app.Refresh()
        if ($script:app.HasExited) { break }
        if (Test-Path -LiteralPath $log) {
            $content = Get-Content -LiteralPath $log -Raw
            if (($content -match 'listening at (http://127\.0\.0\.1:\d+)') -and ([LabBenchQANative]::FindWindow($script:app.Id, '实验登记本') -ne [IntPtr]::Zero)) {
                $candidate = $Matches[1]
                $port = ([uri]$candidate).Port
                $listen = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Where-Object OwningProcess -eq $script:app.Id
                if ($listen) { $script:url = $candidate; return }
            }
        }
        Start-Sleep -Milliseconds 250
    }
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 25 | Write-Host }
    throw 'The packaged desktop window did not open.'
}
function Close-TestApp {
    if ($script:app) {
        $script:app.Refresh()
        if (!$script:app.HasExited) {
            $handle = [LabBenchQANative]::FindWindow($script:app.Id, '实验登记本')
            if ($handle -eq [IntPtr]::Zero -or ![LabBenchQANative]::PostMessage($handle, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) -or !$script:app.WaitForExit(8000)) {
                Stop-Process -InputObject $script:app -ErrorAction SilentlyContinue
                throw 'The tested app did not close normally.'
            }
        }
    }
}
function HttpStatus($uri, $method, $body) {
    try {
        return [int](Invoke-WebRequest -Uri $uri -Method $method -ContentType 'application/json' -Body $body -UseBasicParsing).StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        throw
    }
}
function Rest($path, $body, $method = "Post") {
    $u = "$script:url/api/$path"
    if ($null -eq $body) { return Invoke-RestMethod -Uri $u }
    return Invoke-RestMethod -Uri $u -Method $method -ContentType 'application/json; charset=utf-8' -Body (ConvertTo-Json -Depth 12 -InputObject $body -Compress)
}
try {
    Start-TestApp
    $first = $script:app.Id
    $fresh = Rest 'bootstrap' $null
    if (@($fresh.projects).Count -ne 0 -or !(Test-Path -LiteralPath (Join-Path $data 'lab.sqlite'))) { throw 'Fresh EXE did not start with a new empty notebook in fixed storage.' }
    'PASS: no startup prompt or test override; blank notebook created in the fixed user directory.'
    foreach ($endpoint in @('boxes','sops','lots/unboxed')) {
        $raw = Invoke-WebRequest -Uri "$script:url/api/$endpoint" -UseBasicParsing
        if ($raw.Content.Trim() -cne '[]') { throw "Empty collection $endpoint must be returned as a JSON array." }
    }
    'PASS: freezer boxes, unplaced lots and SOP empty states retain JSON array types.'
    $versionCheck = Rest 'update-check' $null
    if ($versionCheck.version -notmatch '^v\d+\.\d+\.\d+$' -or !$versionCheck.enabled) { throw 'Missing packaged release checker.' }
    $toggle = Rest 'update-settings' @{ enabled = $false } 'Put'
    if ($toggle.enabled) { throw 'Could not disable automatic checks.' }
    $html = (Invoke-WebRequest -Uri "$script:url/" -UseBasicParsing).Content
    if ($html -notlike '*<title>实验登记本</title>*') { throw 'Wrong page served.' }
    $js = (Invoke-WebRequest -Uri "$script:url/app.js" -UseBasicParsing).Content
    if ($js -notlike '*save-analysis*') { throw 'App resources missing.' }
    $project = (Rest 'demo' @{}).project_id
    $groupsJs = (Invoke-WebRequest -Uri "$script:url/js/groups.js" -UseBasicParsing).Content
    if ($groupsJs -notlike '*LabGroups*' -or $html -notlike '*js/groups.js*') { throw 'Missing grouped picker.' }
    $pool = @(Rest 'lots/unboxed' $null)
    if (!$pool.Count -or !$pool[0].group_id -or !$pool[0].project_id) { throw 'Unplaced stock missing group or project.' }
    'PASS: grouped picker and unplaced stock metadata available.'
    $wf = (Rest "projects/$project" $null).workflows[0]
    $plate = $wf.runs | Where-Object step -eq qpcr | Select-Object -First 1
    if ($js -notlike '*irc-placement*' -or $js -notlike '*move-irc*') { throw 'Missing IRC controls in the installed UI.' }
    $pooled = Rest 'layout' @{orientation='sample_row';replicates=1;sample_lines=@(
        @{lot_id=$plate.wells[0].lot_id;sample_id=$plate.wells[0].sample_id;label='QA-sample';dilution='10倍'},
        @{label='IRC · QA pool';role='irc';dilution='10倍'}
    );gene_lines=@(@{gene='GAPDH'})}
    $real = @($pooled.wells | Where-Object {!$_.empty})
    if ($real.Count -ne 2 -or $real[0].role -eq 'irc' -or $real[1].role -ne 'irc') {throw 'Pooled IRC was not placed after ordinary sample.'}
    $real[1].row='H'; $real[1].col=12
    $ircBody=@{title='QA-IRC fixture';orientation='sample_row';replicates=1;wells=$real}
    $ircId=(Rest "workflows/$($wf.id)/plate" $ircBody).id
    $ircSaved=((Rest "projects/$project" $null).workflows[0].runs | Where-Object id -eq $ircId).wells | Where-Object role -eq irc
    if ($ircSaved.row_letter -ne 'H' -or $ircSaved.col_num -ne 12 -or $ircSaved.lot_id -or $ircSaved.sample_id -or $ircSaved.label -ne 'IRC · QA pool') {throw 'Saving pooled IRC changed its label, position, or independent identity.'}
    'PASS: pooled IRC is independent and preserves the manually chosen end well H12.'
    $rows = @('Well,Cq')
    foreach ($well in $plate.wells) {
        $value = if ($well.gene -eq 'GAPDH') {20} else {23}
        $rows += ('{0}{1:00},{2}' -f $well.row_letter, ([int]$well.col_num), $value)
    }
    $payload = @{
        run_date='2026-12-03'; title='QA-Synthetic'; note='synthetic'
        references=@('GAPDH'); control_group='C'; dilution=$plate.wells[0].dilution
        plates=@(@{run_id=$plate.id;filename='synthetic.csv';content_base64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($rows -join [char]10)))})
    }
    $preview = Rest "workflows/$($wf.id)/analysis" $payload
    if ($preview.plates[0].matched -ne 32 -or $preview.expression.Count -ne 12 -or !$preview.plot_png) { throw 'Analysis did not match the synthetic inputs.' }
    $firstWell = $rows[1].Split(',')[0]
    $secondWell = $rows[2].Split(',')[0]
    $extra = @('H12','A12','H01','G12') | Where-Object { $_ -notin ($rows | ForEach-Object { $_.Split(',')[0] }) } | Select-Object -First 1
    if (!$extra) { throw 'Fixture has no unused well for Cq import test.' }
    $experiment = $payload.Clone()
    $experiment.title = 'QA-Cq exclusions'
    $noisyRows = $rows.Clone()
    $noisyRows[1] = "$firstWell,NA"
    $noisyRows += "$extra,18"
    $experiment.plates = @(@{run_id=$plate.id;filename='noisy.csv';excluded_wells=$secondWell;content_base64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($noisyRows -join [char]10)))})
    $cq = Rest "workflows/$($wf.id)/analysis" $experiment
    if ($cq.plates[0].unmatched -ne 1 -or $cq.plates[0].unmatched_wells[0] -ne $extra -or !$cq.plot_png -or !$cq.sample_counts) { throw 'Missing Cq or off-design wells did not survive preview correctly.' }
    $na = $cq.well_qc | Where-Object well_id -eq $firstWell | Select-Object -First 1
    $manual = $cq.well_qc | Where-Object well_id -eq $secondWell | Select-Object -First 1
    if ($na.status -ne 'missing' -or $na.cq_raw -ne 'NA' -or $manual.status -ne 'manual_excluded') { throw 'Cq exclusions and raw values did not persist in the result.' }
    $experiment.save = $true
    $cqSaved = Rest "workflows/$($wf.id)/analysis" $experiment
    $cqExport = Rest "runs/$($cqSaved.id)/export-analysis" @{}
    if (!$cqExport.qc_csv -or !(Test-Path -LiteralPath (Join-Path $cqExport.folder $cqExport.qc_csv))) { throw 'Cq well audit did not export.' }
    if (!$cqExport.xlsx -or !(Test-Path -LiteralPath (Join-Path $cqExport.folder $cqExport.xlsx))) { throw 'Analysis Excel workbook did not export.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $workbook = [IO.Compression.ZipFile]::OpenRead((Join-Path $cqExport.folder $cqExport.xlsx))
    try {
        foreach ($part in @('xl/workbook.xml','xl/worksheets/sheet2.xml','xl/worksheets/sheet4.xml')) {
            if (!$workbook.GetEntry($part)) { throw "Excel export did not contain $part." }
        }
    } finally {
        $workbook.Dispose()
    }
    $payload.save = $true
    $saved = Rest "workflows/$($wf.id)/analysis" $payload
    $expectedDefault = Join-Path $isolated 'LabBench\导出'
    $default = Rest 'export-settings' $null
    if (!$default.is_default -or $default.directory -ne $expectedDefault) { throw 'Wrong first-run export default.' }
    $defaultExport = Rest "runs/$($saved.id)/export-analysis" @{}
    if ($defaultExport.folder -ne $expectedDefault) { throw 'Default export folder was not used.' }
    $custom = Join-Path $test '外部导出 测试'
    New-Item -ItemType Directory -Path $custom | Out-Null
    $opts = Join-Path $data 'options.json'
    $optionsHash = (Get-FileHash -LiteralPath $opts).Hash
    $changed = Rest 'export-settings' @{ export_directory = $custom } 'Put'
    if ($changed.is_default -or $changed.directory -ne $custom) { throw 'Custom folder did not save.' }
    if ((Get-FileHash -LiteralPath $opts).Hash -ne $optionsHash) { throw 'Shared options changed.' }
    $invalidCode = HttpStatus "$script:url/api/export-settings" 'Put' '{"export_directory":"relative\\no"}'
    if ($invalidCode -ne 400) { throw 'Invalid path was accepted.' }
    $export = Rest "runs/$($saved.id)/export-analysis" @{}
    if ($export.folder -ne $custom) { throw 'The PNG/CSV pair did not use the custom folder.' }
    $before = (Get-FileHash -LiteralPath (Join-Path $custom $export.png)).Hash
    $again = Rest "runs/$($saved.id)/export-analysis" @{}
    if ($again.png -eq $export.png -or $again.csv -eq $export.csv -or (Get-FileHash -LiteralPath (Join-Path $custom $export.png)).Hash -ne $before) { throw 'PNG or CSV was overwritten.' }
    $pdfBody = @{ html = '<h1>只含模拟数据</h1><p>PDF smoke test.</p>'; name='设置测试'; orientation='landscape' }
    $pdf = Rest 'export-pdf' $pdfBody
    if ($pdf.folder -ne $custom -or (Get-Item -LiteralPath $pdf.path).Length -lt 800) { throw 'PDF did not use the custom folder.' }
    if ([Text.Encoding]::ASCII.GetString(([IO.File]::ReadAllBytes($pdf.path))[0..4]) -ne '%PDF-') {throw 'Invalid PDF output.'}
    $pdfAgain = Rest 'export-pdf' $pdfBody
    if ($pdfAgain.path -eq $pdf.path) { throw 'PDF was overwritten.' }
    "Verified default/custom outputs, duplicate naming and input validation."
    foreach ($name in @($export.png,$export.csv)) {
        if ((Get-Item -LiteralPath (Join-Path $export.folder $name)).Length -lt 10) { throw 'Invalid export.' }
    }
    Close-TestApp
    if (Get-NetTCPConnection -State Listen -OwningProcess $first -ErrorAction SilentlyContinue) { throw 'Listener left running on close.' }
    $secondRoot = Join-Path $test '新版 解压目录'
    Expand-Archive -LiteralPath $zipPath -DestinationPath $secondRoot
    $secondApp = Join-Path $secondRoot 'LabBench'
    $exe = Join-Path $secondApp 'LabBench.exe'
    $env:LABBENCH_TEST_SETUP = $null
    Start-TestApp
    if ($first -eq $script:app.Id -or (Test-Path -LiteralPath (Join-Path $secondApp 'data'))) { throw 'The new extraction did not reuse fixed data.' }
    if ((Rest 'update-check' $null).enabled) { throw 'Release opt-out did not persist across extraction folders.' }
    $found = (Rest "projects/$project" $null).workflows[0].runs | Where-Object id -eq $saved.id
    if ($found.title -ne 'QA-Synthetic' -or $found.calc.files[0].points.Count -ne 32 -or $found.calc.expression.Count -ne 12) { throw 'Saved record did not survive restart.' }
    $reopened = (Rest "projects/$project" $null).workflows[0].runs | Where-Object id -eq $cqSaved.id
    if ($reopened.calc.files[0].excluded_wells[0] -ne $secondWell -or $reopened.calc.files[0].points.Count -ne 33 -or !$reopened.calc.sample_counts) { throw 'Cq results or per-analysis exclusions did not survive reopen.' }
    $stored = $experiment.Clone()
    $stored.plates = @($reopened.calc.files[0])
    $stored.save = $false
    $recalculated = Rest "workflows/$($wf.id)/analysis" $stored
    if ($recalculated.plates[0].unmatched_wells[0] -ne $extra -or !($recalculated.well_qc | Where-Object { $_.well_id -eq $firstWell -and $_.cq_raw -eq 'NA' })) { throw 'Saved Cq data did not round trip through preview.' }
    "PASS: packaged analysis preview, NA audit, automatic extra-well exclusion, per-analysis manual exclusion, CSV export, save/reopen and replay."
    if (!(Test-Path -LiteralPath (Join-Path $data 'lab.sqlite'))) { throw 'Database not in fixed user folder.' }
    if ((Rest 'export-settings' $null).directory -ne $custom) { throw 'Custom path did not persist after restart.' }
    $missingLater = Join-Path $test '之后不可用'
    New-Item -ItemType Directory -Path $missingLater | Out-Null
    [void](Rest 'export-settings' @{ export_directory = $missingLater } 'Put')
    Rename-Item -LiteralPath $missingLater -NewName '已经移走'
    $missingCode = HttpStatus "$script:url/api/runs/$($saved.id)/export-analysis" 'Post' '{}'
    if ($missingCode -ne 400 -or (Test-Path -LiteralPath $missingLater)) { throw 'Missing custom folder failed silently or got recreated.' }
    $reset = Rest 'export-settings' @{ export_directory = $null } 'Put'
    if (!$reset.is_default -or $reset.directory -ne $expectedDefault) {throw 'Reset to default failed.'}
    $afterReset = Rest "runs/$($saved.id)/export-analysis" @{}
    if ($afterReset.folder -ne $expectedDefault) { throw 'Reset did not route exports to default.' }
    [void](Rest 'export-settings' @{ export_directory = $custom } 'Put')
    Close-TestApp
    $portable = Join-Path $secondApp 'data'
    New-Item -Path $portable -ItemType Directory | Out-Null
    foreach($name in @('lab.sqlite','options.json','export-settings.json')){
        Copy-Item -LiteralPath (Join-Path $data $name) -Destination (Join-Path $portable $name)
    }
    $sourceHash = (Get-FileHash -LiteralPath (Join-Path $portable 'lab.sqlite')).Hash
    $env:LOCALAPPDATA = Join-Path $test 'other-isolated-user'
    $data = Join-Path $env:LOCALAPPDATA 'LabBench\data'
    $log = Join-Path $data 'window.log'
    Start-TestApp
    $migrated = (Rest "projects/$project" $null).workflows[0].runs | Where-Object id -eq $saved.id
    if ($migrated.title -ne 'QA-Synthetic' -or (Rest 'export-settings' $null).directory -ne $custom) { throw 'One-time adjacent-data migration lost records or settings.' }
    if ((Get-FileHash -LiteralPath (Join-Path $portable 'lab.sqlite')).Hash -ne $sourceHash) { throw 'Migration changed the legacy copy.' }
    "PASS: isolated fixed store, second extraction reused records and settings, v1.1 adjacent store imported without overwriting the original."
    "PASS: packaged native window with no Python on PATH; Unicode extraction; 32 Cq and 12 expression results persisted; custom/default/reset destinations; PDF, PNG, CSV and duplicate-file safety."
} finally {
    $env:PATH = $oldPath
    $env:LOCALAPPDATA = $oldLocal
    $env:LABBENCH_TEST_SETUP = $oldSetup
    if ($script:app -and !$script:app.HasExited) {
        try { Close-TestApp } catch {
            Stop-Process -InputObject $script:app -ErrorAction SilentlyContinue
            Write-Warning $_.Exception.Message
        }
    }
}
