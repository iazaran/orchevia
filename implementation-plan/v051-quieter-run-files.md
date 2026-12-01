# Orchevia 0.5.1

Feedback on 0.5.0: the run **Files** panel is great when a run makes something
to look at, but it also lists files nobody needs to see or download. On a real
PR-review run (Command and Agent steps in a Laravel repository), the panel
listed `docker/nginx/default.conf`: a tracked file a Docker step rewrote with
the same content. Runs in a repository also touch ignored logs and caches, and
"Copy the file in" steps put a copy of the user's own file in `inputs/`.

## Implementation and handoff

- [x] `outputs::listed(rel)` (Rust) and `isListedRunFile(relPath)` (TypeScript,
  used by the mock backend) decide by the path inside the run folder: nothing
  hidden or in a skipped folder, nothing under a top-level `inputs/`, no
  package-manager lock file, no scratch leftover (`tmp`, `temp`, `swp`, `swo`,
  `part`, `crdownload`, `pyc`, `pyo`; `*~`; `~$*`), no `Thumbs.db` or
  `desktop.ini`. Shared cases in `src/test/run-file-listing.json`.
- [x] `git::file_states(dir, files)` answers, per found file, `Changed`,
  `Ignored`, `Unchanged` or `Unknown`, asking only about those files in
  batches of 32 KB: `git cat-file --batch-check=%(objecttype)` on stdin
  (`:0:<path>`) for which the index holds; one `git --no-optional-locks status
  --porcelain=v1 -z --untracked-files=no --no-renames -- :(literal)<folder>`
  for which tracked files changed (the rest are unchanged); and
  `git ls-files -z --full-name --others --exclude-standard [--ignored] --
  :(literal)<path>…` for whether the others are new or ignored. Replies stay
  small in any repository, so the 256 KB output cap no longer switches
  filtering off.
- [x] `None` (no Git filtering) when the folder is outside a work tree or
  `git check-ignore` says a new file there (`orchevia-listing-probe`) would be
  ignored. That covers `out/`, `out/*` + `!out/.gitkeep`, Laravel's
  `storage/app/.gitignore` and folders under an ignored parent.
- [x] `outputs::kept_by_git`: `Changed` and `Unknown` stay, `Unchanged` goes,
  `Ignored` stays only for documents, media and reports (Markdown, PDF, office
  documents, images, audio, video; `csv`, `tsv`, `html`, `htm`, `srt`, `vtt`).
  Failures fail open: a batch Git does not answer, a name it spells
  differently (macOS NFC/NFD, non-UTF-8) and files in another repository
  inside the folder are `Unknown`. An ignored file wins over its staged
  removal; a staged edit counts as changed even when the file on disk matches
  the commit again.
- [x] A batch whose reply hits the 256 KB cap (one literal path can match a
  whole tracked folder) is asked again in halves, so only that path stays
  `Unknown`. The probe is passed as `./<path>` because `check-ignore` takes no
  `:(literal)`; the root keeps a trailing space in its name.
- [x] Scopes (Codex review): `list_run_files` scans the outermost folders but
  judges each file by the innermost step folder holding it
  (`outputs::scan_in`): that folder's top-level `inputs/` (the copy step's
  folder, as in the mock) and its own `file_states` call (its probe, its
  repository: a linked worktree inside a checkout answers for itself).
- [x] `outputs::scan` collects each folder's files and filters before the
  300-file cap, so noise never pushes real files out of the listing. A
  finished run whose listing is empty but cut short at the 50,000-entry walk
  still shows the panel and says why.
- [x] The mock's file-mention pattern now takes whole names, so `video.mp4.part`,
  `draft.md~` and `~$brief.docx` are no longer recorded as finished files.
- [x] Previews and Open keep their own checks; the new rules only shape the
  list.

## Decisions

- Files that match the last commit are left out even when the run itself made
  the commit: in a repository the commit or pull request is the record. Git is
  asked when the panel is shown, so committing later also empties an older
  run's list. Recording the commit at run start would avoid that but needs a
  new run field; not worth it for this patch.
- The mock backend has no Git; it applies the name rules only.

## Not done

- Files inside a Git submodule, or a repository cloned inside a workspace
  folder, are listed by name rules only.
- A whitelist-style `.gitignore` (`*`, `!*/`, `!*.py`) ignores the probe, so
  the whole repository is listed by name rules only (fails open).
- Files marked assume-unchanged or skip-worktree are absent from status and
  read as unchanged when a step edits them.
- The second Fable round measured the first per-file design at about 7 s for
  10,000 touched files in a 60,000-file repository (pathspec matching scales
  with the index). `file_states` now looks the found files up in the index
  with `cat-file --batch-check` on stdin, takes changed tracked files from one
  `status --untracked-files=no` of the step folder, and sorts the rest with
  `ls-files --others [--ignored]`: about 1.1 s for 6,050 found files there,
  walk included, tens of milliseconds for a usual run. The reply-cut-short
  split stays as a safety net; with these queries it is not reachable in
  practice, so it has no test.
- (Done after all, at the owner's request.) Tauri 2.13 is in this release:
  `tauri` 2.13, `tauri-build` 2.8, `tauri-plugin-dialog` 2.9, npm
  `@tauri-apps/api`/`cli` `~2.13.0` and `plugin-dialog` `^2.9.0` (the 0.5.0
  pin to 2.12 was for plugin-dialog 2.8, which could not resolve with 2.13).
  webkit2gtk-rs 3.0 still links `webkit2gtk-4.1`, `javascriptcoregtk-4.1`,
  `libsoup-3.0` and `gtk+-3.0`, and wry keeps the `v2_38` floor, so
  `scripts/install-linux-deps.sh` and the docs are unchanged. No source change
  was needed. The release `.deb` and AppImage were built locally and each
  started with an empty home and its own D-Bus session, opened its database
  and kept running; the `gtk_widget_get_scale_factor` assertion they print
  also comes from 0.4.1 on Tauri 2.12.

## Release follow-up

The first v0.5.1 release run failed at **Checksums**: Linux staging used
`find "$bundle" -name '*.AppImage' -print -quit`, and Tauri 2.13 keeps its
linuxdeploy tools in `bundle/appimage/tools/` (2.12 kept them in
`~/.cache/tauri`), so it staged `linuxdeploy-07333c6-x86_64.AppImage` with no
signature beside it, and the release had 6 files instead of 9. Staging now
takes exactly one `*.deb`, `*.AppImage` or `*.dmg` from the top of its own
bundle folder (`one` in the Stage artifacts step), and
`scripts/workflows.test.mjs` keeps a tool AppImage in the fixture. Tauri 2.13
also signs the `.deb` (`.deb.sig`); it is not staged, since the updater
manifest serves the AppImage.
