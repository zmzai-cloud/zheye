# Only run on the disposable Windows VM from the manual packaging workflow.
# NSIS writes the current user's registry even with a custom install folder.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
if (!$IsWindows -or ![Environment]::Is64BitProcess -or $env:GITHUB_ACTIONS -ne 'true' -or
    $env:ZHEYE_RUNNER -ne 'github-hosted' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch') {
    throw 'This installation test requires a fresh GitHub-hosted Windows x64 runner.'
}

$baseline = '0.3.1'
$oldUrl = "https://github.com/zmzai-cloud/zheye/releases/download/v$baseline/Zheye-$baseline-Windows-x64-Setup.exe"
$oldHash = '86339f988f0348c3822cf8ac19f21e4eda1f6ea98db2982b80ca7af606c0f6ff'
# zheye.exe extracted from the pinned NSIS archive.
$oldExeHash = '8f3893119296c71c3b3e8c58908684d3e325219fc3db3b45e6bc27dd672cc964'
$version = $env:VERSION
$repo = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $repo "windows-artifacts/Zheye-$version-Windows-x64-Setup.exe"
$builtExe = Join-Path $repo "target/$env:TARGET/release/zheye.exe"
$report = Join-Path $env:RUNNER_TEMP 'zheye-windows-smoke.json'
$root = Join-Path $env:RUNNER_TEMP "折页验收-$([guid]::NewGuid().ToString('N'))"
$install = Join-Path $root '应用 程序'
$exe = Join-Path $install 'zheye.exe'
$uninstaller = Join-Path $install 'uninstall.exe'
$config = Join-Path $root '独立配置'
$space = Join-Path $root '我的 笔记'
$note = '中文 笔记.md'
$source = Join-Path $space $note
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\折页'
$evidence = [ordered]@{
    status = 'failed'
    stage = 'preflight'
    commit = $env:GITHUB_SHA
    runId = $env:GITHUB_RUN_ID
    target = $env:TARGET
    note = $note
    from = $baseline
    to = $version
    launches = @()
}

function Get-Sha256([string]$File) {
    (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Start-IsolatedProcess([string]$File, [string]$Arguments = '', [switch]$Legacy) {
    $info = [Diagnostics.ProcessStartInfo]::new($File, $Arguments)
    $info.UseShellExecute = $false
    $info.WorkingDirectory = $root
    $info.Environment['ZHEYE_HOME'] = $config
    $info.Environment['TOME_HOME'] = $config
    $info.Environment['TOME_LOCAL_AI'] = 'off'
    # 0.3.1 falls back to Credential Manager when the override is empty.
    $info.Environment['TOME_PAT'] = if ($Legacy) { 'rc-fixture' } else { '' }
    $info.Environment['TOME_AUTH_URL'] = 'http://127.0.0.1:1'
    $info.Environment['TOME_MEMORY_URL'] = 'http://127.0.0.1:1'
    $info.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $root '浏览器数据'
    [Diagnostics.Process]::Start($info)
}

function Invoke-Nsis([string]$File, [string]$Arguments) {
    $process = Start-IsolatedProcess $File $Arguments
    try {
        if (!$process.WaitForExit(150000)) {
            $process.Kill($true)
            throw "NSIS timed out during $($evidence.stage)"
        }
        if ($process.ExitCode -ne 0) {
            throw "NSIS exited with $($process.ExitCode) during $($evidence.stage)"
        }
    } finally {
        $process.Dispose()
    }
}

function Test-Installation([string]$Expected) {
    $entry = Get-ItemProperty -LiteralPath "HKCU:\$uninstallKey"
    $file = Get-Item -LiteralPath $exe
    if ($entry.DisplayVersion -ne $Expected -or $entry.InstallLocation.Trim('"') -ne $install -or
        $file.VersionInfo.ProductVersion -ne $Expected -or $file.VersionInfo.ProductName -cne '折页' -or
        !(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
        throw "Unexpected installation location or version for $Expected"
    }
    $hash = Get-Sha256 $exe
    $reference = if ($Expected -eq $baseline) { $oldExeHash } else { $evidence.buildSha256 }
    if ($hash -ne $reference) {
        throw "Installed $Expected executable SHA-256 mismatch (expected $reference, got $hash)"
    }
    if ((Get-Sha256 $source) -ne $evidence.noteSha256) { throw 'Installation modified the test note' }

    # Opening a page updates prefs after the WebView reads it through IPC.
    # Require a fresh timestamp on each launch, even when reusing the same profile.
    $evidence.stage = "open-note-$Expected"
    $prefs = Join-Path $config 'prefs.json'
    $start = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $app = Start-IsolatedProcess $exe -Legacy:($Expected -eq $baseline)
    try {
        while ($true) {
            if ($app.HasExited) { throw "The app exited early ($($app.ExitCode))" }
            if ($timer.Elapsed.TotalSeconds -gt 60) { throw 'The WebView did not reopen the test note' }
            if (Test-Path -LiteralPath $prefs -PathType Leaf) {
                $settings = Get-Content -LiteralPath $prefs -Raw | ConvertFrom-Json -AsHashtable
                $recent = @($settings['recentPages'])
                if ($recent.Count -gt 0 -and $null -ne $recent[0] -and $recent[0].spaceId -eq 'sp_rc' -and
                    $recent[0].path -ceq $note -and $recent[0].openedAtMs -ge $start) { break }
            }
            Start-Sleep -Milliseconds 400
        }
        if ($app.WaitForExit(1500)) { throw 'The app exited immediately after opening the note' }
        $closed = $app.CloseMainWindow() -and $app.WaitForExit(10000)
        if ($closed -and $app.ExitCode -ne 0) { throw "Abnormal exit code $($app.ExitCode)" }
    } finally {
        # Non-interactive desktops may not expose a window handle. Only stop our child.
        if (!$app.HasExited) {
            $app.Kill($true)
            if (!$app.WaitForExit(10000)) { throw 'The test process did not stop' }
        }
        $app.Dispose()
    }
    if ((Get-Sha256 $source) -ne $evidence.noteSha256) { throw 'Opening the test note changed its bytes' }
    $evidence.launches += [ordered]@{
        version = $Expected
        installedSha256 = $hash
        openedAtMs = $recent[0].openedAtMs
        closedViaWindow = $closed
    }
    Write-Host "Verified $Expected installation, note opening and source integrity"
}

try {
    if ($version -notmatch '^\d+\.\d+\.\d+$' -or [version]$version -le [version]$baseline) {
        throw 'Expected a release newer than the baseline'
    }
    foreach ($hive in 'HKCU:', 'HKLM:') {
        if ((Test-Path "$hive\$uninstallKey") -or (Test-Path "$hive\Software\zmzai\折页")) {
            throw 'Refusing to touch an existing installation'
        }
    }
    if ((Get-Process -Name zheye -ErrorAction SilentlyContinue) -or
        (Test-Path "$env:LOCALAPPDATA\折页") -or (Test-Path "$env:ProgramFiles\折页")) {
        throw 'Expected a clean Windows runner'
    }
    $evidence.buildSha256 = Get-Sha256 $builtExe
    $evidence.installerSha256 = Get-Sha256 $installer
    $null = New-Item -ItemType Directory -Path $root
    $null = New-Item -ItemType Directory -Path $config, $space
    Set-Content -LiteralPath $source -Value '# 原文保留 · 静默升级验收' -Encoding utf8NoBOM
    $evidence.noteSha256 = Get-Sha256 $source
    $entry = @{
        id = 'sp_rc'
        name = '验收空间'
        path = $space
        createdAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        layout = @{ activePaneId = 'main'; panes = @(@{ id = 'main'; path = $note; size = 1 }) }
    }
    @{ version = 1; activeSpaceId = $entry.id; spaces = @($entry) } |
        ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$config\spaces.json" -Encoding utf8NoBOM

    $evidence.stage = 'verify-baseline'
    $previous = Join-Path $root 'baseline.exe'
    Invoke-WebRequest -Uri $oldUrl -OutFile $previous -TimeoutSec 90 -MaximumRetryCount 2
    $evidence.baselineSha256 = Get-Sha256 $previous
    if ($evidence.baselineSha256 -ne $oldHash) { throw 'Unexpected baseline installer SHA-256' }

    # NSIS requires /D= to be last and unquoted, including paths with spaces.
    $evidence.stage = 'install'
    Invoke-Nsis $previous "/S /NS /D=$install"
    Test-Installation $baseline
    $evidence.stage = 'upgrade'
    Invoke-Nsis $installer "/S /NS /UPDATE /D=$install"
    Test-Installation $version

    $evidence.stage = 'uninstall'
    Invoke-Nsis $uninstaller '/S'
    # The uninstaller can relaunch a temporary copy to delete itself.
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ((Test-Path -LiteralPath $exe) -or (Test-Path -LiteralPath $uninstaller) -or
           (Test-Path -LiteralPath "HKCU:\$uninstallKey")) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Uninstall left files or an uninstall entry' }
        Start-Sleep -Milliseconds 500
    }
    $evidence.afterUninstallSha256 = Get-Sha256 $source
    if ($evidence.afterUninstallSha256 -ne $evidence.noteSha256) { throw 'Uninstall changed the test note' }
    $evidence.stage = 'uninstalled'
    $evidence.status = 'passed'
} finally {
    # The hosted VM disposes of the isolated profile, WebView cache and downloaded setup.
    $evidence | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $report -Encoding utf8NoBOM
}
