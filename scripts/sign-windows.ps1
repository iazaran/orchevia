# Sign one Windows program file for a release. Tauri runs this for the app, the
# uninstaller, the parts of the installer and the installer itself.
#
#   pwsh scripts/sign-windows.ps1 <file>
#
# The key never leaves its service. The sign-in of azure/login is used, so there
# is no password here. Which service signs follows from the variables, see
# docs/windows-signing.md. Another service only needs another command here.
param([Parameter(Mandatory)] [string] $File)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'windows-signature.ps1')

$folder = Join-Path ([System.IO.Path]::GetTempPath()) "orchevia-sign-$([guid]::NewGuid())"
New-Item -ItemType Directory $folder | Out-Null
try {
  # The uninstaller arrives as a .tmp file, and signing tools go by the ending.
  $ending = if ($File -like '*.dll') { '.dll' } else { '.exe' }
  $name = "orchevia$ending"
  $copy = Join-Path $folder $name
  Copy-Item -LiteralPath $File $copy

  if ($env:WINDOWS_SIGN_TEST_CERTIFICATE) {
    # The Windows workflow proves these steps with a certificate made on the spot.
    if ($env:GITHUB_REF_TYPE -eq 'tag') { throw 'A release is never signed with a test certificate.' }
    $certificate = Get-Item "Cert:\CurrentUser\My\$env:WINDOWS_SIGN_TEST_CERTIFICATE"
    # PowerShell asks for a timestamp in the old way, which Microsoft's server does not know.
    Set-AuthenticodeSignature $copy $certificate -HashAlgorithm SHA256 -TimestampServer 'http://timestamp.digicert.com' | Out-Null
  }
  else {
    $service = if ($env:WINDOWS_SIGN_KEY_VAULT_URL) {
      @('azure-key-vault',
        '--azure-key-vault-url', $env:WINDOWS_SIGN_KEY_VAULT_URL,
        '--azure-key-vault-certificate', $env:WINDOWS_SIGN_KEY_VAULT_CERTIFICATE)
    }
    else {
      @('artifact-signing',
        '--artifact-signing-endpoint', $env:WINDOWS_SIGN_ENDPOINT,
        '--artifact-signing-account', $env:WINDOWS_SIGN_ACCOUNT,
        '--artifact-signing-certificate-profile', $env:WINDOWS_SIGN_PROFILE)
    }
    & $env:WINDOWS_SIGN_TOOL code @service $name --base-directory $folder `
      --azure-credential-type azure-cli --file-digest SHA256 `
      --timestamp-url 'http://timestamp.acs.microsoft.com' --timestamp-digest SHA256 `
      --description Orchevia --description-url 'https://github.com/iazaran/orchevia' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "The signing service refused $File (exit code $LASTEXITCODE)." }
  }

  # The file is only replaced by a copy with the right signature.
  $problem = Get-SignatureProblem $copy $env:WINDOWS_SIGN_PUBLISHER
  if ($problem) { throw "$File $problem" }
  Copy-Item -LiteralPath $copy $File -Force
  Write-Host "Signed $File"
}
finally {
  Remove-Item $folder -Recurse -Force -ErrorAction SilentlyContinue
}
