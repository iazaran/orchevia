# Install, update and recover

For everybody who uses Orchevia on a computer. You need no technical knowledge, only the part
for your system.

[Install](#install) · [Check a download](#check-a-download) · [Update](#update) ·
[Go back to the version before](#go-back-to-the-version-before) ·
[Back up and restore](#back-up-and-restore) · [Orchevia does not start](#orchevia-does-not-start) ·
[My runs are missing](#my-workflows-or-runs-are-missing) · [Remove](#remove-orchevia) ·
[Where your data is](#where-your-data-is) · [What was tested](#what-was-tested)

## Install

Take the file for your computer from the [download table](../README.md#download).

| System                   | What to do                                                                                  | A warning that you can see                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Debian, Ubuntu and alike | Open a terminal in the folder with the file: `sudo apt install ./Orchevia-linux-x86_64.deb` | `Depends: libc6 (>= 2.38)`: your system is older than 2024 and cannot run Orchevia. Debian 12 and Ubuntu 22.04 are too old. |
| Other Linux              | Allow the AppImage to run as a program in its properties, then open it                      | A message about FUSE or `fusermount`: start it in a terminal with `--appimage-extract-and-run` behind its name              |
| Mac                      | Open the DMG file and drag Orchevia to Applications                                         | macOS **cannot verify** the app, because Apple has not checked it. [What to do](../README.md#first-start-on-a-mac)          |
| Windows 11 (**preview**) | Open the installer. It needs no administrator                                               | **Windows protected your PC**, because the installer is not signed. [What to do](./windows.md#install)                      |

The warnings of a Mac and of Windows do not say that the file is bad. They say that nobody has
confirmed who made it.
[Check the download](#check-a-download) before you go on. The notes of a release tell you when
its Mac or Windows files are signed.

## Check a download

This shows that you have the file that Orchevia's release published. Download both files from
the [same release](https://github.com/iazaran/orchevia/releases/latest) into one folder and do
not rename them.

- **Linux:** `sha256sum -c SHA256SUMS --ignore-missing` has to say `OK`.
- **Mac:** `shasum -a 256 -c SHA256SUMS --ignore-missing` has to say `OK`.
- **Windows:** [compare the two long numbers](./windows.md#install).

If it does not say `OK`, delete the file and download it again. Do not open it.

The apt repository and **Install and restart** in the app check a signature by themselves, and
refuse a file that is not from Orchevia.

## Update

Orchevia tells you about a new version. **Settings → General → Updates** shows the way that fits
your copy:

- **AppImage, Mac, and Windows from 1.2.0:** choose **Install and restart**.
- **Debian and Ubuntu with the [package repository](../README.md#debian-and-ubuntu):**
  `sudo apt update && sudo apt upgrade`. Then quit Orchevia and open it again. If `apt` says that
  `orchevia` was kept back, run `sudo apt install orchevia`.
- **A `.deb` file, or an older Windows version:** quit Orchevia, download the new file and install
  it like the first time.

Your workflows, runs and settings stay. A workflow that runs has to finish first. A run that
waits for your approval still waits afterwards. Before a new version touches your data, Orchevia
makes [a copy of it](#back-up-and-restore).

## Go back to the version before

You can install an older version over a newer one. Your data stays.

1. Quit Orchevia. Open [all releases](https://github.com/iazaran/orchevia/releases) and download the
   file of the older version.
2. Install it:
   - **Debian and Ubuntu:** `sudo apt install --allow-downgrades ./Orchevia-linux-x86_64.deb`. With
     the package repository, run `sudo apt-mark hold orchevia` too, or the next upgrade brings the
     new version back. `sudo apt-mark unhold orchevia` ends that.
   - **AppImage:** open the older file.
   - **Mac:** drag the older app to Applications and replace the newer one.
   - **Windows:** open the older installer.
3. Open Orchevia and look at your workflows.

An older version does not show a workflow that uses a kind of step it does not know. The workflow
is not lost. You see it again after the next update.

If something is wrong, choose **Restore an automatic copy** in **Settings → General → Backup**. The
file that starts with `before-update` holds everything as it was before the update. What you did
after the update is not in it.

## Back up and restore

**Settings → General → Backup → Save a backup** writes one file with your workflows, runs,
schedules, templates, memories and settings. Keep it private: it also holds your prompts and
results. Keep it on another disk too.

Not in the file:

- **Keys and passwords.** They stay in the password store of your computer. On a new computer, add
  the keys again under **Settings → Keys**. Orchevia remembers their names.
- **Files that runs made.** They are in your [workspace folder](#where-your-data-is). Copy it too.
- **The connection to the web workspace.** Connect the new computer again.

**Restore a backup** shows what the file holds before anything changes. It works on another computer
and on another system. Schedules and watchers come back switched off, so that two computers never do
the same work. Turn on the ones you need. A backup from a newer version needs that version.

Orchevia makes a copy by itself before each update and before each restore, and keeps the last two of
each. More: [Backing up workflows and run history](./execution.md#backing-up-workflows-and-run-history).

## Orchevia does not start

**A window says “Orchevia could not open your data”** (from 1.2.0). It names the reason:

- **The file is damaged.** Go back to one of the copies in the window, or choose a backup that you
  saved. Without any copy, choose **Start without your workflows**. Orchevia keeps the damaged file
  in the folder `backups`, because somebody may still be able to read a part of it.
- **The disk is full.** Free up some space and choose **Try again**.
- **Orchevia may not read or change the folder.** Look at the owner of the
  [data folder](#where-your-data-is). On Linux this happens when somebody once started Orchevia with
  `sudo`. Give the folder back to your account:
  `sudo chown -R "$USER": ~/.local/share/dev.orchevia.app`.
- **Another program is using the file.** Close other copies of Orchevia or restart the computer.

**Nothing opens.**

1. Look for Orchevia in the tray or the menu bar. With background mode on, it may run already. Open it
   from your list of apps once more, and its window comes back.
2. **A message says that Orchevia is already open in another session:** somebody signed in to this
   account a second time, for example over the network. Quit Orchevia there.
3. Restart the computer. Then install the same version again. Your data stays.
4. On Linux and Mac, start it in a terminal and read what it says: `orchevia` on Debian and Ubuntu,
   `/Applications/Orchevia.app/Contents/MacOS/orchevia` on a Mac.
5. Still nothing? [Report it](https://github.com/iazaran/orchevia/issues/new/choose) with your system,
   the version and the words from the terminal. Take out private names first.

**Before 1.2.0** Orchevia ended without a word when it could not open your data. Install the newest
version to see the reason, or do it by hand: quit Orchevia, open the
[data folder](#where-your-data-is), and move `orchevia.db`, `orchevia.db-wal` and `orchevia.db-shm`
to another place. Copy a file from the folder `backups` there and name it `orchevia.db`.

**A run says that Orchevia closed while a step was in progress.** The computer or Orchevia stopped
then. The step is marked as failed and is not done again by itself, because it may have done half of
its work. Look at what it did, then go on with the run from its card. A run that waited for your
approval still waits.

## My workflows or runs are missing

1. Is it the same account of the computer? Each account has its own data.
2. **Runs** may show only a part. Clear the search and the filters.
3. Did you install an older version? It hides workflows with
   [steps it does not know](#go-back-to-the-version-before).
4. Did you restore a backup? Work that is newer than the backup is in the copy that starts with
   `before-restore`. Choose **Settings → General → Backup → Restore an automatic copy**.
5. Did you delete runs? Deleted runs come back only with a backup.

Before you try anything else, save a backup of what is there now.

## Remove Orchevia

First turn off **Start when you sign in** in the app, if it is on. Then:

- **Debian and Ubuntu:** `sudo apt remove orchevia`. If you added the repository:
  `sudo rm /etc/apt/sources.list.d/orchevia.list /usr/share/keyrings/orchevia-archive-keyring.gpg`.
- **AppImage:** delete the file.
- **Mac:** drag Orchevia from Applications to the Trash.
- **Windows:** **Settings → Apps → Installed apps**.

**Your data stays**, so you can install Orchevia again later. To delete it too, save a backup if you
may want it back, then delete the [data folder](#where-your-data-is). This cannot be undone. On
Windows you can choose **Delete the application data** while you remove the app. The keys are in the
password store of your computer, with names that start with `dev.orchevia.app`: before you remove
the app, delete them under **Settings → Keys** and disconnect your accounts under
**Settings → Apps**.

## Where your data is

| System  | Folder                                                                    |
| ------- | ------------------------------------------------------------------------- |
| Linux   | `~/.local/share/dev.orchevia.app` (or in `$XDG_DATA_HOME`, if you set it) |
| Mac     | `~/Library/Application Support/dev.orchevia.app`                          |
| Windows | `%APPDATA%\dev.orchevia.app`                                              |

`orchevia.db` holds everything, together with the files `orchevia.db-wal` and `orchevia.db-shm` while
Orchevia is open. Do not copy or change them while it runs. Use **Save a backup** instead. The folder
`backups` holds the automatic copies.

After you delete many runs, `orchevia.db` becomes smaller at the next start of Orchevia.

Files that runs made are in the workspace folder. **Settings → Tools & folders → Workspace** shows it.
Copies of projects that runs left there are in **What runs left behind** on the same page, where you
can [remove them](./integrations.md#what-runs-left-behind-v130).

## What was tested

Only what somebody or a computer really did is in this table. **By hand** means a person on a real
computer.

| What                                                                                                                              | Where                                                                                          | How                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Install the `.deb`, open it, remove it, install it again. The data stays                                                          | Debian 13, Ubuntu 24.04 and Ubuntu 26.04, each a new container without a real screen           | [Script](../scripts/verify-linux-install.sh), on 24 December 2026 with a package of 1.2.0. Each release does it again from 1.2.0 on              |
| The install script, the update from 1.1.1 with `apt`, back to 1.1.1, and the update again. The data stays                         | The same systems, with a copy of the package repository                                        | The same script                                                                                                                                  |
| Debian 12 refuses the package and names `libc6`                                                                                   | A new container                                                                                | The same script                                                                                                                                  |
| Open the AppImage                                                                                                                 | The same three systems, with the AppImage of 1.1.1. Each release opens its own on Ubuntu 24.04 | The same script, and the release                                                                                                                 |
| A damaged database: the window, and going back to an automatic copy                                                               | Ubuntu 24.04 in a container                                                                    | The real app, used with the keyboard, on 24 December 2026                                                                                        |
| Databases and backups of 1.0.2, 1.1.0 and 1.1.1, a first start that stops half way, a killed app, a day of sleep, a changed clock | Linux                                                                                          | Tests of the program, for each change                                                                                                            |
| The Mac app opens from the DMG, and its signature is whole. This signature names nobody                                           | GitHub's Macs, for Apple silicon and (translated) for Intel                                    | Each release, last 1.1.1 on 23 December 2026                                                                                                     |
| The Windows app installs, opens, runs a workflow and is removed. The data stays                                                   | GitHub's Windows Server, and Windows 11 on an ARM computer                                     | [Windows workflow](https://github.com/iazaran/orchevia/actions/workflows/windows.yml), for 1.1.1 and an early build of 1.2.0 on 23 December 2026 |
| Installing and using 1.1.0                                                                                                        | A Linux computer                                                                               | By hand, on 22 December 2026                                                                                                                     |

**Not tested yet:** **Install and restart** on Windows from one release to the next, a Mac or Windows
file with a real certificate, the warnings of a real Mac or Windows computer for 1.2.0, restoring a
backup on another system by hand, and a computer that really sleeps for a day. If you try one of
these, please [tell us](https://github.com/iazaran/orchevia/issues/new/choose).
