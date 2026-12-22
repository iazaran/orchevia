# Orchevia desktop 1.3.0

Checks by hand. Use a separate home folder, never your own data.

- First start with a signed-in Claude Code, then again with only Codex: the first
  screen names the tool. **Choose a folder and run** opens the folder picker.
  Closing the picker runs nothing. After choosing a project, the result shows on
  the same screen in about two minutes, and `git status` in the project is
  unchanged.
- The same with an AI tool that is signed out: the sample runs without AI unless you
  choose the tool. If you do, the failure is explained, and **Use a sample without
  AI** works.
- First start without an AI tool: a Git project gives **What Changed in a Project**,
  a new project without commits and any other folder give **Check This Computer**.
  Both reports are readable on Linux and on macOS.
- **Change this workflow** opens the sample in the editor. Change a step and run it.
- **Skip**, then **Answer setup questions** under **Get set up** on Home. After setup
  is finished or skipped, that entry is gone. Restart: neither screen opens again.
- Use the first screen with the keyboard only and with a screen reader, in a narrow
  window and in dark mode.
- Open a home folder that already finished setup with 1.1.0: no new screen, and Home
  looks the same.
- After the Pages deployment, on a fresh Debian 13 and a fresh Ubuntu 24.04 system:
  run the three install script commands from the README, start Orchevia, run the
  script again, then remove everything with the commands at the top of the script.
- On both systems, install the downloaded `.deb` with the README command first and run
  the script afterwards: apt keeps one `orchevia` package.
- On Fedora or another system without apt, the script stops and changes nothing.
