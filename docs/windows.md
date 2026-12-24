# Windows preview

Orchevia runs on Windows 11 with an Intel or AMD processor (x86_64). It is a preview:
GitHub's Windows computers build it, test it, install it and start it, but it is hardly
tried on real computers yet. Please
[report what does not work](https://github.com/iazaran/orchevia/issues/new/choose).

## Install

1. Open the [latest release](https://github.com/iazaran/orchevia/releases/latest) and
   download `Orchevia-windows-x86_64-setup.exe` under **Assets**. A release without
   this file has no Windows preview: take the newest one that has it. The app itself
   tells you about an update only when it has this file.
2. Open the file. It installs Orchevia for you only and needs no administrator.
3. Windows may show **Windows protected your PC**, because the installer is not signed with
   a certificate. The release notes tell you when a release is signed. Check the download
   first, as below. If you trust it, choose **More info**, then **Run anyway**.
4. Install [Git for Windows](https://gitforwindows.org). Git steps need it, and
   so do steps that call `bash`, `sh` or tools such as `grep`. Many templates have one.

To check the download, get `Orchevia-windows-x86_64-setup.exe.sha256` from the same
release, open PowerShell in that folder and run both lines. They must show the same
long number. Capital letters make no difference.

```powershell
(Get-FileHash .\Orchevia-windows-x86_64-setup.exe).Hash
Get-Content .\Orchevia-windows-x86_64-setup.exe.sha256
```

Orchevia shows its window with Microsoft Edge WebView2. Windows 11 has it. If it is
missing, the installer downloads it from Microsoft.

**Update:** Orchevia tells you about a new version. From 1.2.0 it can install it too: choose
**Install and restart** under **Settings → General → Updates**. Orchevia downloads the
installer, checks its signature, closes, and opens again when the installer is done. The
button is there when the release has a signed update for Windows. Otherwise, and in older
versions, quit Orchevia and open the new installer. Your workflows and runs stay in both
cases. A run that works must finish first. A run that waits for you still waits afterwards.

**Remove:** use **Settings → Apps → Installed apps** in Windows. Your workflows and runs
stay in `%APPDATA%\dev.orchevia.app`, unless you choose **Delete the application data** in
the window that removes the app.

When something goes wrong, read [Install and recover](./install-and-recover.md).

## What you can use

Nearly everything is there. [The list at the end](#what-was-not-tested) names the parts
that nobody has tried on a real computer yet.

- Workflows with every kind of step, schedules, watchers, templates and memory.
- AI tools that have a Windows version. Orchevia looks in your `PATH` and in the usual
  folders of npm, pnpm, Volta, Bun, Cargo, Scoop, winget, Chocolatey and the AI tools
  themselves. It starts the small `.cmd` files that npm makes without a console window.
- Cancel, time limits and quitting stop a step with every program it started.
- Notifications, the tray icon, start at sign-in and keeping the computer awake.
- Connected devices. The keys are in the Windows Credential Manager.
- `orchevia run`, `list` and `status` in a terminal, see below.

## What differs from Linux and macOS

- **Shell scripts.** `bash` and `sh` always mean the ones of Git for Windows, never
  the Linux system (WSL) that `C:\Windows\System32\bash.exe` starts. So a workflow does
  the same here as on the other systems. Without Git for Windows the step fails and says
  what to install. A script file that starts with `#!` runs with the program named there.
- **PowerShell scripts.** Windows does not run `.ps1` files until you allow it, and the
  step then says that running scripts is disabled. Microsoft explains
  [how to allow it](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_execution_policies).
- **Paths.** You can type `C:\work\notes` or `C:/work/notes`. An input for a file, for several files or for a folder
  reaches a workflow as `C:/work/notes`, because a shell reads `\` in another way. A
  workflow that names a folder of another system, such as `/home/me/project`, cannot run
  until you choose a folder of this computer. A path without its drive, such as
  `\work`, or without its first `\`, such as `C:work`, is refused: it would mean
  another folder each time. The same counts for a program such as `/opt/tool`. Only
  `/bin` and `/usr/bin` work: they mean the tools of Git for Windows.
- **Stopping a step.** On Linux and macOS a program gets two seconds to finish its work.
  On Windows it stops at once.
- **Long prompts.** Windows limits the length of a command. A tool that takes its
  prompt as an argument gets at most 28 KiB, instead of 120 KiB. Claude Code and Codex
  read the prompt another way and have no such limit.
- **Batch files.** Windows cannot pass a line break to a `.cmd` or `.bat` file. The step
  then fails and says so. Most tools that npm installed do not have this limit, because
  Orchevia starts the program behind their `.cmd` file. Muse Code has it, so it does not
  work with Orchevia on Windows yet.
  A batch file from outside your project finds other programs only in your `PATH`, not
  in the project folder. One inside the working folder of the step also finds the
  programs that are in that folder.
- **Private files.** Only you and Windows itself can open a backup or a saved copy of a
  result, also in a shared folder. A drive that cannot keep a file private, such as many
  USB sticks, is refused. Save the file in one of your own folders and copy it from there.
- **Results.** A file that Windows marks as hidden is not shown as a result.
- **Sleep.** On battery, some laptops go to sleep although Orchevia asks Windows not to.

## Use it in a terminal

The installer does not change your `PATH`. Call the command by its place:

```powershell
& "$env:LOCALAPPDATA\Orchevia\bin\orchevia.cmd" list
```

For a short name in PowerShell, open your profile with `notepad $PROFILE` and add:

```powershell
Set-Alias orchevia "$env:LOCALAPPDATA\Orchevia\bin\orchevia.cmd"
```

PowerShell reads that file only when scripts are allowed, and on a new Windows they are
not. Without them, add `%LOCALAPPDATA%\Orchevia\bin` to **Path** in your account's
environment variables and open a new terminal: `orchevia list` then works everywhere. For
the same reason, `npm` and `codex` can fail in PowerShell with "running scripts is
disabled". Type `npm.cmd` and `codex.cmd` there, or use Command Prompt.

Use the file in `bin`, not `orchevia.exe`: a terminal does not wait for a program with
windows, so the output would come too late. After Ctrl+C, Windows may ask **Terminate
batch job (Y/N)?** The run is cancelled with both answers. The
[commands and exit codes](./command-line.md) are the same on every system.

## When a tool is not found

- Open a new terminal and type the name of the tool. If that works, choose **Refresh
  detection** in **Settings → AI agents**. Orchevia reads your `PATH` again.
- Windows without Python has short links named `python` that only open the Microsoft
  Store. Orchevia skips them. Install Python from
  [python.org](https://www.python.org/downloads/) or from the Store.
- Tools inside WSL are not found. Install the Windows version.
- Otherwise set the full path of the program in the AI profile or in the step.

## What was not tested

The [Windows workflow](https://github.com/iazaran/orchevia/actions/workflows/windows.yml)
runs the tests of Orchevia, installs the package, starts the app, opens every page, runs
a workflow, approves its step, starts the app again, runs a sample from a terminal and
removes the app. Nobody has checked these by hand yet:

- a real AI tool, its sign-in and its permissions
- real connected apps, a connected phone, and alerts to other services
- how notifications, the tray icon and start at sign-in look and behave
- **Install and restart** from one published version to the next: 1.2.0 is the first version
  that has it. The Windows workflow only runs the installer the way the app starts it
- sleep, a laptop on battery, several screens and a screen reader
- computers with an antivirus program that blocks new programs

Windows 10 and Windows on ARM are not supported.
