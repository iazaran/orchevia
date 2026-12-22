# Orchevia desktop 1.2.0

Checks by hand. Use a separate home folder, never your own data.

- Command line without a display (SSH, `env -u DISPLAY -u WAYLAND_DISPLAY`):
  `orchevia --help`, `list`, `run`, `status`. An unknown word gives exit code 2 and
  no window. Test the installed `.deb`, the AppImage and the macOS app.
- Ctrl+C on a run with a long step: the step and its children are gone, the run is
  cancelled and the code is 130. The same for a closed terminal. With `nohup` the run
  goes on. Ctrl+C in the first second, also with a slow login shell: no run at all.
- `--timeout` with the app open and suspended (`kill -STOP`): after 15 seconds code 1
  and the id of the run that still works.
- `--json` with a wrong option, a failed run and Ctrl+C: one object on stdout each time.
- Open the installed 1.1.0, start a long run, then use `orchevia list`, `status` and
  `run` of 1.2.0: the run of the older app goes on.
- `orchevia /some/file` and `orchevia https://example.com` open the app and run nothing.
- An approval: the command ends with code 3 and says where to continue. Open
  Orchevia, approve it in **Runs** and check that the run ends there.
- Open the app while a command works: the run stays **Running** in Runs and ends
  as usual. **Cancel** in the app stops it. Kill the command with `kill -9`: within
  half a minute the run is marked failed.
- With the app open, `orchevia run` shows the run in Runs. Ctrl+C leaves it alone.
  Kill the app: the command reports a failed run.
- Turn on **Start when you sign in** and background mode, then sign in again: no
  window opens.
- Project folder: save a workflow to a Git repository, commit it and open it on a
  second computer or home folder. Change it on both sides and try **Use newer
  version** and **Keep mine as a copy**. Save again: `git diff` shows only the change.
- Project folder, with a second person who edits the file at the wrong moment: change it
  between the list and **Open**, between **Review** and **Use newer version**, and while
  the save preview is open. Nothing is linked, replaced or copied, and the dialog shows
  the new version. Change the workflow in a paired browser while the save preview is
  open: **Save file** refuses and shows the new preview.
- `orchevia run --file`: refused with a list of steps and a code, then run with
  `--trust=<code>`, then without it. Change the file: it is refused again, also with the
  old code. Try it with the app open too.
- A paired browser has no **project folder** entries in **More**.
- **Share report link** on a finished run: without a connected computer it says how to
  connect. With one, create a link for 1 day and open it on a phone and in a private
  window, in light and dark, and print it. Change one character after `#`: one clear
  sentence. Delete the link and reload: the report is gone. Create another link and
  disconnect the computer: that link stops working too.
- Scan the QR code in **Connected devices** with a real phone, compare the numbers,
  choose **Run and approve** and confirm. The phone opens the workspace at once.
- Sign in with a second browser: both screens show the same code. Approve it as
  **View only**. It has no Run or Approve buttons. Change its level while its page is
  open. Decline another one. The Inbox entry is gone after an answer.
- On Android, and on an iPhone from the Home Screen: turn on alerts, send the sample,
  close the page, start a workflow with an approval and tap the alert. Approve it there.
  Revoke the phone: no more alerts.
- **Sign out everywhere** on the web ends the session of every browser. After a new
  sign-in, an approved browser with the same storage works without a new approval.
