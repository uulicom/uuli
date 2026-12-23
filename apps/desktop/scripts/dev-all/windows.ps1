# Run as the signed-in Windows user. The coordinator verifies the incoming snapshot,
# switches src and checks the new window after launch. Nothing here stops a process.
param(
    [Parameter(Mandatory)][ValidateSet('preflight', 'prepare', 'launch')][string]$Action,
    [ValidatePattern('^[a-f0-9]+-[a-f0-9]+$')][string]$Id,
    [ValidateSet('native', 'core')][string]$Kind = 'native',
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = Join-Path $env:USERPROFILE '.uuli-dev-all'
$tools = Join-Path $env:USERPROFILE 'UuliWindows\node-v24.22.2-win-arm64'
$node = Join-Path $tools 'node.exe'
$npm = Join-Path $tools 'npm.cmd'
$env:Path = "$tools;$env:Path"

function Test-Desktop {
    $session = (Get-Process -Id $PID).SessionId
    if (!$session -or $session -notin (Get-Process -Name explorer).SessionId) {
        throw 'Sign in to the Windows desktop and run the helper as that user.'
    }
    if ($env:PROCESSOR_ARCHITECTURE -ne 'ARM64') {
        throw 'Uuli Dev needs native ARM64 PowerShell in Windows 11.'
    }
}

function Test-BuildTools {
    $free = (Get-PSDrive -Name ([IO.Path]::GetPathRoot($root)[0])).Free
    if ($free -lt 6GB) { throw 'Free at least 6 GiB on the Windows profile drive.' }
    if ((& $node -p 'process.version') -ne 'v24.22.2' -or (& $node -p 'process.arch') -ne 'arm64' -or
        (& $npm --version) -ne '11.19.1') {
        throw "Expected Node 24.22.2 ARM64 and npm 11.19.1 in $tools."
    }
    $rust = rustc -vV
    if ('host: aarch64-pc-windows-msvc' -notin $rust -or 'release: 1.99.1' -notin $rust -or
        (cargo --version) -notlike 'cargo 1.99.1 *') {
        throw 'Install Rust and Cargo 1.99.1 for aarch64-pc-windows-msvc.'
    }
    $programs = [Environment]::GetFolderPath('ProgramFilesX86')
    if (!(Test-Path "$programs\Microsoft Visual Studio\2022\*\VC\Tools\MSVC\*\bin\Hostarm64\arm64\cl.exe") -or
        !(Test-Path "$programs\Windows Kits\10\bin\*\arm64\rc.exe")) {
        throw 'Install Visual Studio 2022 Build Tools for ARM64 C++ and the Windows SDK.'
    }
    if (!(Test-Path "$programs\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe")) {
        throw 'Install the Microsoft Edge WebView2 runtime.'
    }
    Write-Output "Windows ARM64, Node 24.22.2, npm 11.19.1, Rust 1.99.1, $([math]::Floor($free / 1GB)) GiB free"
}

function Test-Binaries([string]$bin) {
    if ((Get-Item -LiteralPath "$bin\uuli.exe").VersionInfo.ProductName -ne 'Uuli Dev') {
        throw 'The prepared executable is not Uuli Dev.'
    }
    $hashes = Get-Content -LiteralPath "$bin\sha256.json" -Raw | ConvertFrom-Json
    foreach ($name in 'node.exe', 'uuli.exe') {
        if ((Get-FileHash -LiteralPath "$bin\$name").Hash -ne $hashes.$name) {
            throw "The prepared $name did not pass verification."
        }
    }
}

function Build-Dev {
    Set-Location -LiteralPath "$root\incoming\$Id"
    # The coordinator compares every package manifest before reusing src dependencies.
    if ($SkipInstall) {
        Push-Location -LiteralPath "$root\src"
    } elseif (!(Test-Path -LiteralPath $receipt -PathType Leaf) -or !(Test-Path node_modules\vite)) {
        & $npm ci --ignore-scripts --prefer-offline --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw 'Windows npm ci failed.' }
    }
    & $node -e "Promise.all(['vite','@tailwindcss/vite','koffi','onnxruntime-node'].map(name => import(name)))"
    if ($LASTEXITCODE -ne 0) { throw 'Windows Dev dependencies could not load.' }
    if ($SkipInstall) { Pop-Location }
    if ($Kind -eq 'core') { return }

    # An earlier attempt for this snapshot might already be running.
    if (Test-Path -LiteralPath $bin) {
        Test-Binaries -bin $bin
        return
    }
    $env:TAURI_CONFIG = '{"identifier":"ai.uuli.desktop.dev","productName":"Uuli Dev"}'
    $env:CARGO_TARGET_DIR = "$root\target"
    $env:CARGO_PROFILE_DEV_DEBUG = '0'
    cargo build --locked --jobs 4 --manifest-path apps\desktop\src-tauri\Cargo.toml
    if ($LASTEXITCODE -ne 0) { throw 'Windows native Dev build failed.' }

    # Publish a complete pair atomically. Keep previous snapshots for rollback.
    $shell = "$root\target\debug\uuli.exe"
    $stage = New-Item -ItemType Directory -Path "$root\bin\pending-$([guid]::NewGuid())"
    Copy-Item -LiteralPath $shell, $node -Destination $stage.FullName
    @{
        'uuli.exe' = (Get-FileHash -LiteralPath $shell).Hash
        'node.exe' = (Get-FileHash -LiteralPath $node).Hash
    } | ConvertTo-Json | Set-Content -LiteralPath "$stage\sha256.json" -Encoding ASCII
    Test-Binaries -bin $stage.FullName
    [IO.Directory]::Move($stage.FullName, $bin)
}

# Firewall approvals follow the executable path. Keep the first Dev copy of
# each Node build, including the active one when upgrading older launchers.
function Get-NodeSnapshot {
    $hash = (Get-FileHash -LiteralPath "$bin\node.exe").Hash
    $pin = "$root\node-$hash.id"
    if (Test-Path -LiteralPath $pin) {
        $candidate = (Get-Content -LiteralPath $pin -Raw).Trim()
    } elseif (Test-Path -LiteralPath "$root\active.json") {
        $candidate = (Get-Content -LiteralPath "$root\active.json" -Raw | ConvertFrom-Json).binary
    }
    $selected = $Id
    if ($candidate -cmatch '^[a-f0-9]{8}-[a-f0-9]{10}$') {
        $path = "$root\bin\$candidate\node.exe"
        if ((Test-Path -LiteralPath $path -PathType Leaf) -and
            !((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) -and
            (Get-FileHash -LiteralPath $path).Hash -eq $hash) {
            $selected = $candidate
        }
    }
    if ($selected -ne $candidate -or !(Test-Path -LiteralPath $pin)) {
        Set-Content -LiteralPath $pin -Value $selected -Encoding ASCII
    }
    return $selected
}

function Start-Dev {
    Test-Binaries -bin $bin
    if (!(Test-Path -LiteralPath "$root\src\apps\desktop\scripts\dev-server.mjs" -PathType Leaf)) {
        throw 'The Windows Dev source has not been activated.'
    }
    # Parallels waits for its whole process tree. Start in the current desktop
    # through local WMI with DETACHED_PROCESS so the debug shell has no console.
    $variables = Get-ChildItem Env: | Where-Object {
        $_.Name -notmatch '^(UULI_|VITE_UULI_|WEBVIEW2_|NODE_OPTIONS$|NODE_PATH$)'
    } | ForEach-Object { "$($_.Name)=$($_.Value)" }
    $variables += "UULI_DEV_NODE_ID=$(Get-NodeSnapshot)"
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
        CreateFlags = [uint32]8
        EnvironmentVariables = [string[]]$variables
    }
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = '"' + "$bin\uuli.exe" + '"'
        CurrentDirectory = $bin
        ProcessStartupInformation = $startup
    }
    if ($result.ReturnValue -ne 0) { throw "Windows could not start Uuli Dev ($($result.ReturnValue))." }
    Start-Sleep -Milliseconds 500
    $process = Get-Process -Id $result.ProcessId
    if ($process.SessionId -ne (Get-Process -Id $PID).SessionId -or $process.Path -ne "$bin\uuli.exe") {
        throw 'Uuli Dev did not start on the current desktop.'
    }
    Write-Output "Launched Windows Dev process $($process.Id)"
}

Test-Desktop
if ($Action -eq 'preflight') {
    Test-BuildTools
    exit 0
}
if (!$Id) { throw 'Choose a snapshot ID.' }
$bin = Join-Path $root "bin\$Id"
if ($Action -eq 'prepare') {
    # A long Parallels command can lose its reply even after a successful build.
    $receipt = "$root\incoming\$Id\.uuli-prepared.json"
    Build-Dev
    $temp = "$receipt.$([guid]::NewGuid())"
    @{ id = $Id; kind = $Kind } | ConvertTo-Json -Compress | Set-Content -LiteralPath $temp -Encoding ASCII
    if (Test-Path -LiteralPath $receipt) {
        [IO.File]::Replace($temp, $receipt, [NullString]::Value)
    } else {
        [IO.File]::Move($temp, $receipt)
    }
} else {
    Start-Dev
}
