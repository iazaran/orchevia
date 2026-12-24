# Package the app that is already built in target/release, with a signature on
# the app, the uninstaller and the installer: see scripts/sign-windows.ps1.
# The counterpart of package-macos.sh --notarize-built-app.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path 'target/release/orchevia.exe')) { throw 'Build the app before you package it.' }
# An installer of an earlier build must not pass for this one.
Remove-Item 'target/release/bundle/nsis' -Recurse -Force -ErrorAction SilentlyContinue

# %1 is the file to sign. The uninstaller is signed from another folder, so the
# place of the script is complete.
$command = @{
  cmd  = 'pwsh'
  args = @('-NoProfile', '-NonInteractive', '-File', (Join-Path $PSScriptRoot 'sign-windows.ps1'), '%1')
}
$config = Join-Path ([System.IO.Path]::GetTempPath()) 'orchevia-signing.json'
@{ bundle = @{ windows = @{ signCommand = $command } } } | ConvertTo-Json -Depth 9 | Set-Content $config
pnpm tauri bundle --ci --bundles nsis --config $config
if ($LASTEXITCODE -ne 0) { throw "Packaging failed (exit code $LASTEXITCODE)." }
