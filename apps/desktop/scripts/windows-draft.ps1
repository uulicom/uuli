param([Parameter(Mandatory)][ValidateSet('bundle','verify')][string]$Step)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:VERSION -notmatch '^\d+\.\d+\.\d+$' -or $env:CPU -notin 'arm64','x64') { throw 'Invalid Windows target' }
$installer = "Uuli_$($env:VERSION)_$($env:CPU)-setup.exe"
function Test-UuliSignature([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
      $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne $env:WINDOWS_PUBLISHER) {
    throw "Expected a valid, timestamped $env:WINDOWS_PUBLISHER signature on $Path"
  }
  # The shell also checks the organization when Azure rotates the signing certificate.
  $flags = [System.Security.Cryptography.X509Certificates.X500DistinguishedNameFlags]
  $subject = $signature.SignerCertificate.SubjectName.Decode($flags::UseNewLines -bor $flags::DoNotUseQuotes)
  if (($subject -split '\r?\n') -cnotcontains "O=$env:WINDOWS_PUBLISHER") {
    throw "Wrong signing organization on $Path"
  }
  Write-Host "Verified $Path ($($signature.SignerCertificate.Subject))"
}

if ($Step -eq 'verify') {
  # Use a disposable, credential-free runner to exercise the exact signed installer.
  $setup = (Resolve-Path "installers\$installer").Path
  Test-UuliSignature $setup
  $install = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
  if ($install.ExitCode -ne 0) { throw "NSIS install failed: $($install.ExitCode)" }
  $app = Join-Path $env:LOCALAPPDATA 'Uuli'
  Test-UuliSignature "$app\uuli.exe"
  Test-UuliSignature "$app\uninstall.exe"
  if ((Get-Item "$app\uuli.exe").VersionInfo.ProductVersion -ne $env:VERSION) { throw 'Wrong installed Uuli version' }
  node apps/desktop/scripts/check-bundle.ts --windows --server "$app\server"
  exit 0
}

# The x64 Windows signing runner can bundle either precompiled target.
$env:UULI_SIGNTOOL = (Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\signtool.exe" |
  Sort-Object FullName -Descending | Select-Object -First 1).FullName
if (!$env:UULI_SIGNTOOL) { throw 'Windows SDK SignTool missing' }
$client = Join-Path $env:RUNNER_TEMP 'artifact-signing'
$archive = "$client.zip"
Invoke-WebRequest 'https://api.nuget.org/v3-flatcontainer/microsoft.artifactsigning.client/1.0.151/microsoft.artifactsigning.client.1.0.151.nupkg' -OutFile $archive
if ((Get-FileHash $archive).Hash -ne '35375a4bc4e1102da729fc3d8d9925f774c3baae6b8b7ff6398d948ca9ab0d8a') { throw 'Wrong Microsoft signing client digest' }
Expand-Archive $archive $client
$env:UULI_DLIB = Join-Path $client 'bin\x64\Azure.CodeSigning.Dlib.dll'
$env:UULI_METADATA = Join-Path $client 'metadata.json'
@{
  Endpoint = $env:AZURE_SIGNING_ENDPOINT
  CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT
  CertificateProfileName = $env:AZURE_SIGNING_PROFILE
  CorrelationId = "uuli-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT-$env:CPU"
} | ConvertTo-Json | Set-Content $env:UULI_METADATA
$hook = (Resolve-Path 'apps/desktop/scripts/windows-sign.ps1').Path
$config = Join-Path $client 'sign.conf.json'
@{ bundle = @{windows = @{signCommand = @{cmd = 'pwsh'; args = @('-NoProfile','-NonInteractive','-File',$hook,'%1')}}} } |
  ConvertTo-Json -Depth 6 | Set-Content $config
Set-Location apps/desktop
node ../../node_modules/@tauri-apps/cli/tauri.js bundle --target $env:TRIPLE --bundles nsis --config src-tauri/tauri.bundle.conf.json --config src-tauri/tauri.nsis.conf.json --config $config
$setup = "src-tauri\target\$env:TRIPLE\release\bundle\nsis\$installer"
Test-UuliSignature $setup
New-Item -ItemType Directory -Path ../../installers | Out-Null
Copy-Item $setup ../../installers
