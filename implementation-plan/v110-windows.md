# Desktop 1.1.0: the Windows preview

What changed, and what to check by hand on a real computer.

## Windows preview

The workflow **Windows** builds and tests the app and its installer on GitHub's
computers. These checks need a person with a Windows 11 computer (Intel or AMD). Get
the installer from the last run of that workflow, under **Artifacts**, or from a
release. [Windows preview](../docs/windows.md) says what should work.

### Install and start

- Download the installer with Edge and open it. Windows may show **Windows protected
  your PC**: **More info → Run anyway** must install Orchevia without asking for an
  administrator. The window must open from the Start menu, with the right icon.
- Follow the checksum steps of the docs page. Both numbers must be the same.
- Install an older preview, then the new one over it. Workflows, runs and settings must
  still be there.
- Uninstall it in **Settings → Apps**. The app must not start at the next sign-in, and
  `%APPDATA%\dev.orchevia.app` must still be there.

### Runs

- Without Git for Windows, run **First Workflow** and a workflow with a `bash` step. The
  message must name Git for Windows. Install it, choose **Re-detect** in **Settings →
  Tools & folders**, and run again without restarting Orchevia.
- Install Claude Code with the command that setup shows, sign in, and use **Check
  again** and **Check setup**. Do the same with Codex from npm. Then run **Explain a
  Project** and **Ticket to Draft PR** for a test repository.
- No console window may flash at any time: at the start, while tools are looked for,
  during a run and while a watcher checks GitHub.
- Cancel a run while an AI tool and an MCP server work. In Task Manager, everything
  they started must be gone. Do the same by quitting Orchevia during a run.
- Use project folders with a space, with a letter such as `é`, on another drive and in
  OneDrive. The steps must work there, and **Files** must list and open the results.
- Give each run its own worktree, in a project with long file names.
- Run a step with a `.ps1` script file and an input as its argument, before and after
  you allow scripts in PowerShell. Before, the step must fail with the message of Windows.
  After, an input such as `; calc` must reach the script as text.
- Let a step print `Output: report.pdf` for a file called `Report.pdf`. **Files** must
  show it once. Mark it as hidden in its properties: it must be gone from **Files**.
- Change a file of the project after a run ended. It must not be in the **Other changes**
  of that run.
- Open the PDF, image and HTML results of a run in Orchevia, then with **Open** and
  **Open folder**.

### Around the app

- Save a backup and a copy of a result in a folder that everybody may read, such as
  `C:\Users\Public\Documents`. In **Properties → Security**, only you and SYSTEM may be
  listed. Then save one on a USB stick with exFAT: the message must say what to do.
- Connect the phone, then change the permissions of its browser a few times. It must
  stay connected. After **Disconnect**, the Credential Manager must have no entry with
  the id of this connection.
- Turn on notifications and let a run wait for approval. The notification must say
  Orchevia, and a click must show the window.
- Turn on background mode and close the window. The icon must be near the clock, and its
  menu must open the window and quit the app.
- Turn on the start at sign-in, sign out and in again. Orchevia must start in the
  background. Switch it off in Task Manager: Settings must show that it is off.
- Set **Keep awake** to runs and let a long run work past the sleep time of the
  computer, once on power and once on battery. The display may turn off.
- Connect a phone, restart Orchevia, and check that it is still connected. The Windows
  Credential Manager must have entries for `dev.orchevia.app`.
- In PowerShell, Command Prompt and Git Bash, run `orchevia list` and `orchevia run` as
  the docs page shows. The output must come before the next prompt, `> notes.md` must
  hold only the result, and Ctrl+C must cancel the run.

### Interface

- Use the app at 125% and 200% scale, in light and dark mode, and with a high contrast
  theme. Nothing may be cut off.
- Work through a run with the keyboard only, and once with Narrator.
- Pair a browser on Linux or macOS with this computer. Setup and the folder fields there
  must show Windows paths and commands too.
- Setup must show Windows paths, PowerShell commands and Ctrl instead of ⌘.
