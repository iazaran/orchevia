# Refuse a Windows installer whose app does not start: the counterpart of
# verify-linux-app.sh and verify-macos-app.sh.
#
#   pwsh scripts/verify-windows-app.ps1 <bundle-dir> [-Publisher <name>] [-Update]
#     [-Screenshot <file.png>] [-Walk <folder>]
#
# <bundle-dir> is Tauri's target/release/bundle. The installer runs silently for
# the current user, the app has to open its database and show its window, the
# terminal command has to answer, and the uninstaller has to leave only the data.
# -Publisher refuses an installer, app or uninstaller without a valid signature of
# that name. -Update also runs the installer over the installed copy the way the app
# does when it updates itself.
# -Walk also clicks through the app like a person (scripts/app-walk) and keeps a
# picture of every page in that folder.
# It changes the account it runs in, so it runs on GitHub's own computers only.
param(
  [Parameter(Mandatory)] [string] $Bundle,
  [string] $Publisher,
  [switch] $Update,
  [string] $Screenshot,
  [string] $Walk
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This installs and removes Orchevia. Run it on a GitHub runner only.' }

. (Join-Path $PSScriptRoot 'windows-signature.ps1')
# An empty name must not turn the check off.
$signed = $PSBoundParameters.ContainsKey('Publisher')
function Assert-Signed([string] $File) {
  if (-not $signed) { return }
  $problem = Get-SignatureProblem $File $Publisher
  if ($problem) { throw "Wrong: $File $problem" }
  Write-Host "ok - $File is signed by $Publisher"
}

# The identifier in tauri.conf.json names the data folder and the Start menu entry.
$identifier = 'dev.orchevia.app'
$database = Join-Path $env:APPDATA "$identifier\orchevia.db"
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Orchevia'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

# Keep runner diagnostics usable when a later step (including cleanup) stalls.
# Report resource use and process names only, never arguments or environment.
function Show-RunnerState([string] $Stage) {
  try {
    $os = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 5
    $free = [Math]::Round($os.FreePhysicalMemory / 1024)
    $disks = Get-PSDrive -PSProvider FileSystem | ForEach-Object { "$($_.Name):$([Math]::Round($_.Free / 1MB))" }
    Write-Host "[$Stage] $free MiB RAM free, disk MiB free $disks"
    $all = @(Get-Process)
    $largest = @($all | Sort-Object WorkingSet64 -Descending | Select-Object -First 8)
    $related = @($all | Where-Object ProcessName -Match '^(orchevia|msedgewebview2|node|uninstall|Un_|Au_|setup|pwsh|Runner\.)')
    $summary = @($largest + $related) | Sort-Object Id -Unique | ForEach-Object {
      "$($_.ProcessName)#$($_.Id)=$([Math]::Round($_.WorkingSet64 / 1MB))"
    }
    Write-Host "[$Stage] $($all.Count) processes, working sets in MiB: $summary"
  }
  catch { Write-Warning "Could not read runner usage at $Stage" }
}

function Wait-Until([string] $What, [int] $Seconds, [scriptblock] $Check) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) {
    $answer = & $Check
    if ($answer) { return $answer }
    Start-Sleep -Milliseconds 500
  }
  throw "Not within $Seconds seconds: $What"
}
function Get-App { Get-Process -Name orchevia -ErrorAction SilentlyContinue }
function Assert([bool] $Holds, [string] $What) {
  if (-not $Holds) { throw "Wrong: $What" }
  Write-Host "ok - $What"
}
# Go on after a problem that does not get in the way of the next checks.
$problems = [System.Collections.Generic.List[string]]::new()
function Check([bool] $Holds, [string] $What, $Seen = '', $Code = $null) {
  if ($Holds) { Write-Host "ok - $What"; return }
  if ($null -eq $Code) { $Code = $LASTEXITCODE }
  Write-Host "WRONG - $What`n  exit code $Code, output: $Seen"
  $problems.Add($What)
}

$setup = @(Get-ChildItem (Join-Path $Bundle 'nsis') -Filter '*-setup.exe' -File)
Assert ($setup.Count -eq 1) 'one installer was built'
Assert-Signed $setup[0].FullName

# Install, without administrator rights and without questions.
$installer = Start-Process $setup[0].FullName -ArgumentList '/S' -Wait -PassThru
Assert ($installer.ExitCode -eq 0) 'the installer ends well'
$folder = (Get-ItemProperty $uninstallKey).InstallLocation.Trim('"')
$app = Join-Path $folder 'orchevia.exe'
$command = Join-Path $folder 'bin\orchevia.cmd'
Assert ($folder.StartsWith($env:LOCALAPPDATA)) "it installs for this person only: $folder"
Assert (Test-Path $app) 'the program is there'
Assert (Test-Path $command) 'the terminal command is there'
Assert-Signed $app
Assert-Signed (Join-Path $folder 'uninstall.exe')
$entry = Wait-Until 'the entry in the Start menu' 30 { Get-StartApps | Where-Object AppID -EQ $identifier }
Assert ($entry.Name -eq 'Orchevia') 'the Start menu names the app, which notifications need'

try {
  # The terminal command alone, before the app ever ran.
  $output = & $command --help
  Check ($LASTEXITCODE -eq 0 -and "$output" -match 'orchevia run') 'orchevia --help answers' $output
  $output = & $command no-such-word 2>&1
  Check ($LASTEXITCODE -eq 2 -and "$output" -match 'no-such-word') 'a wrong word gives exit code 2 and says why' $output

  # The app opens its database, shows its window and keeps running.
  $process = Start-Process $app -PassThru
  Wait-Until 'the database' 60 { Test-Path $database } | Out-Null
  Wait-Until 'the window' 60 { $process.Refresh(); $process.MainWindowHandle -ne 0 } | Out-Null
  Start-Sleep -Seconds 10
  $process.Refresh()
  Assert (-not $process.HasExited) 'the app keeps running'
  Check ($process.MainWindowTitle -eq 'Orchevia') 'its window has its name' $process.MainWindowTitle

  # A second start shows the open window and ends.
  $second = Start-Process $app -PassThru
  Check ($second.WaitForExit(20000)) 'a second start ends by itself'
  Check (@(Get-App).Count -eq 1) 'one copy is open' (@(Get-App).Id)

  # The terminal command beside the open app, which has a sample workflow.
  $output = & $command list
  Check ($LASTEXITCODE -eq 0 -and "$output" -ne '') 'orchevia list answers beside the app' $output
  $output = & $command list --json
  Assert ("$output" -match '"name"') "orchevia list --json names a workflow: $output"
  # Others may wait for a person, and the walk makes one of them.
  $sample = (("$output" | ConvertFrom-Json).workflows | Where-Object id -EQ 'wf-sample').name
  Assert ("$sample" -ne '') 'the sample workflow is there'
  $output = & $command run $sample 2>&1
  Check ($LASTEXITCODE -eq 0) "the app runs '$sample' for a terminal" $output

  # The same in a console window, where nothing is redirected.
  $screenText = Join-Path $env:RUNNER_TEMP 'console.txt'
  $inConsole = @"
& '$command' list
`$raw = `$Host.UI.RawUI
`$all = [System.Management.Automation.Host.Rectangle]::new(0, 0, `$raw.BufferSize.Width - 1, `$raw.CursorPosition.Y)
`$cells = `$raw.GetBufferContents(`$all)
-join (`$cells | ForEach-Object { `$_.Character }) | Set-Content '$screenText'
"@
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($inConsole))
  Start-Process conhost.exe -ArgumentList "powershell.exe -NoProfile -EncodedCommand $encoded" -Wait
  $text = if (Test-Path $screenText) { Get-Content $screenText -Raw } else { 'nothing was written' }
  Check ("$text".Contains($sample)) 'orchevia list writes to a console window' $text

  # What a person sees by now: the search for AI tools has to be over.
  if ($Screenshot) {
    Add-Type -AssemblyName System.Drawing, System.Windows.Forms
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $image = [System.Drawing.Bitmap]::new($screen.Width, $screen.Height)
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen(0, 0, 0, 0, $image.Size)
    $image.Save($Screenshot)
  }

  # Closing the window ends the app.
  $process.Refresh()
  $process.CloseMainWindow() | Out-Null
  Check ($process.WaitForExit(30000)) 'closing the window ends the app'
  Get-App | Stop-Process -Force
  Wait-Until 'no copy is left' 20 { -not (Get-App) } | Out-Null

  # An update as the app starts it: the installer works without questions, keeps
  # the data and opens the app again.
  if ($Update) {
    $updater = Start-Process $setup[0].FullName -ArgumentList '/P /UPDATE /R /ARGS' -PassThru
    Assert ($updater.WaitForExit(120000)) 'the update ends by itself'
    Check ($updater.ExitCode -eq 0) 'the update ends well' $updater.ExitCode
    Wait-Until 'the app opens again after the update' 60 { Get-App } | Out-Null
    $output = & $command list
    Check ("$output".Contains($sample)) 'the workflows are still there after the update' $output
    Assert-Signed $app
    Get-App | Stop-Process -Force
    Wait-Until 'no copy is left after the update' 20 { -not (Get-App) } | Out-Null
  }

  # The terminal command without the app.
  $output = & $command run $sample 2>&1
  Check ($LASTEXITCODE -eq 0) "a terminal runs '$sample' without the app" $output

  # Then like somebody new: from the first start to a restart, without the old data.
  if ($Walk) {
    Show-RunnerState 'before walk'
    Wait-Until 'the old data is gone' 30 {
      foreach ($place in $env:APPDATA, $env:LOCALAPPDATA) {
        Remove-Item (Join-Path $place $identifier) -Recurse -Force -ErrorAction SilentlyContinue
      }
      -not (Test-Path $database)
    } | Out-Null
    # WebView2 ignores the environment of an administrator, but not this policy.
    $policy = 'HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
    # Other programs may have a value there, so only the one of the app changes.
    if (-not (Test-Path $policy)) { New-Item $policy -Force | Out-Null }
    $before = Get-ItemProperty $policy -Name orchevia.exe -ErrorAction SilentlyContinue
    try {
      Set-ItemProperty $policy -Name orchevia.exe -Value '--remote-debugging-port=9333'
      $script = Join-Path $PSScriptRoot 'app-walk/walk.mjs'
      $walkProcess = Start-Process node -NoNewWindow -PassThru -ArgumentList ('"{0}" "{1}" "{2}"' -f $script, $app, $Walk.TrimEnd('\'))
      $deadline = (Get-Date).AddMinutes(5)
      $sampleMs = 3000
      while (-not $walkProcess.WaitForExit($sampleMs)) {
        $sampleMs = 15000
        Show-RunnerState 'during walk'
        if ((Get-Date) -gt $deadline) {
          if (-not $walkProcess.HasExited) { $walkProcess.Kill($true) }
          throw 'The app walk did not finish in five minutes'
        }
      }
      Check ($walkProcess.ExitCode -eq 0) 'a person can use it, from the first start to a restart' 'see above' $walkProcess.ExitCode
      Show-RunnerState 'after walk'
    }
    finally {
      if ($before) { Set-ItemProperty $policy -Name orchevia.exe -Value $before.'orchevia.exe' }
      else { Remove-ItemProperty $policy -Name orchevia.exe -ErrorAction SilentlyContinue }
    }
  }
}
catch {
  Get-App | Format-List Id, MainWindowTitle, StartTime, Path | Out-Host
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2; StartTime = (Get-Date).AddMinutes(-10) } -ErrorAction SilentlyContinue |
    Select-Object -First 5 | Format-List TimeCreated, ProviderName, Message | Out-Host
  throw
}
finally {
  Get-App | Stop-Process -Force
}

# The uninstaller removes the program and the start at sign-in, not the data.
# A fresh Windows user can have no Run key yet. Keep any other entries.
if (-not (Test-Path $runKey)) {
  Write-Host 'Creating the missing start-at-sign-in key for this test user.'
  New-Item -Path $runKey | Out-Null
}
Set-ItemProperty $runKey -Name Orchevia -Value "`"$app`" --background"
Assert ((Get-ItemPropertyValue $runKey -Name Orchevia) -eq "`"$app`" --background") 'the start at sign-in is present before uninstall'
Show-RunnerState 'before uninstall'
# NSIS starts a temporary copy to remove itself. Wait for the launcher and
# then check actual removal below, without waiting for every child process.
$uninstaller = Start-Process (Join-Path $folder 'uninstall.exe') -ArgumentList '/S' -PassThru
Write-Host "Uninstaller started, process $($uninstaller.Id)"
if (-not $uninstaller.WaitForExit(60000)) {
  Show-RunnerState 'uninstall timeout'
  if (-not $uninstaller.HasExited) { $uninstaller.Kill($true) }
  throw 'The uninstaller did not exit within 60 seconds'
}
Assert ($uninstaller.ExitCode -eq 0) "the uninstaller ends well (exit $($uninstaller.ExitCode))"
Show-RunnerState 'after uninstall launcher'
Wait-Until 'the program is gone' 60 { -not (Test-Path $app) } | Out-Null
Wait-Until 'the uninstall entry is gone' 30 { -not (Test-Path $uninstallKey) } | Out-Null
Wait-Until 'nothing starts at sign-in any more' 30 {
  -not (Get-ItemProperty $runKey -Name Orchevia -ErrorAction SilentlyContinue)
} | Out-Null
# The NSIS worker runs from a temporary directory after its launcher exits.
Wait-Until 'the temporary uninstaller has exited' 60 {
  -not (Get-Process -Name 'Un_*', 'Au_' -ErrorAction SilentlyContinue)
} | Out-Null
Check (Test-Path $database) 'the data stays'
Show-RunnerState 'after uninstall'
if ($problems.Count -gt 0) { throw "Wrong: $($problems -join '; ')" }
Write-Host 'Installed, started, used from a terminal and uninstalled Orchevia.'
