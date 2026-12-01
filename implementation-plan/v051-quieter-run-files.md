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
  `Ignored`, `Unchanged` or `Unknown`. It asks only about those files, in
  batches of 32 KB of `:(literal)` pathspecs: `git --no-optional-locks status
  --porcelain=v1 -z --untracked-files=all --ignored=traditional --no-renames`
  and `git ls-files -z --full-name`. Absent from status but tracked means
  unchanged. Replies stay small in any repository, so the 256 KB output cap
  and the walk of a large untracked tree no longer switch filtering off.
- [x] `None` (no Git filtering) when the folder is outside a work tree or
  `git check-ignore` says a new file there (`orchevia-listing-probe`) would be
  ignored. That covers `out/`, `out/*` + `!out/.gitkeep`, Laravel's
  `storage/app/.gitignore` and folders under an ignored parent.
- [x] `outputs::kept_by_git`: `Changed` and `Unknown` stay, `Unchanged` goes,
  `Ignored` stays only for documents and media (Markdown, PDF, office
  documents, images, audio, video). Failures fail open: a batch Git does not
  answer, a name it spells differently (macOS NFC/NFD, non-UTF-8) and files in
  another repository inside the folder are `Unknown`.
- [x] `outputs::scan` collects each folder's files and filters before the
  300-file cap, so noise never pushes real files out of the listing.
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
- The Tauri 2.13 move (webkit2gtk 3.0) from `pnpm deps:update` was left for its
  own change; only npm updates within their ranges were taken.
