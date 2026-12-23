# Tauri calls this for every executable resource, including third-party tools.
param([Parameter(Mandatory)][string]$File)
$ErrorActionPreference = 'Stop'
$path = (Get-Item -LiteralPath $File).FullName
$root = Join-Path $env:GITHUB_WORKSPACE 'apps\desktop'
$release = Join-Path $root "src-tauri\target\$env:TRIPLE\release"
$installer = Join-Path $release "bundle\nsis\Uuli_$($env:VERSION)_$($env:CPU)-setup.exe"
if ($path.StartsWith("$root\stage\", [StringComparison]::OrdinalIgnoreCase) -or
    $path.StartsWith("$root\src-tauri\binaries\", [StringComparison]::OrdinalIgnoreCase) -or
    $path.EndsWith('.dll', [StringComparison]::OrdinalIgnoreCase)) {
  Write-Host "Keeping upstream bytes for $(Split-Path $path -Leaf)"
  exit 0
}
# NSIS writes its uninstaller to a temporary file at !uninstfinalize.
if ($path -ne (Join-Path $release 'uuli.exe') -and $path -ne $installer -and
    !$path.StartsWith([IO.Path]::GetTempPath(), [StringComparison]::OrdinalIgnoreCase)) {
  throw "Unexpected signing target $path"
}
& $env:UULI_SIGNTOOL sign /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 /d Uuli /dlib $env:UULI_DLIB /dmdf $env:UULI_METADATA $path
if ($LASTEXITCODE -ne 0) { throw 'Azure signing failed' }
& $env:UULI_SIGNTOOL verify /pa /tw $path
if ($LASTEXITCODE -ne 0) { throw 'Missing or invalid Authenticode signature or timestamp' }
