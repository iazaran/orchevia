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
- [x] `git::work_tree_changes(dir)`: `git --no-optional-locks status
  --porcelain=v1 -z --untracked-files=all --no-renames -- :(literal)<folder>`
  from the repository root, so a listing never takes the index lock while a
  step commits. It returns nothing to go by (and the folder is listed as
  before) outside a work tree, when Git fails, when the output was cut at the
  process limit, or when `git check-ignore` says the run folder itself is
  ignored. An untracked folder Git does not enter (another repository) keeps
  every file under it.
- [x] `outputs::scan` collects each folder's files, asks Git only when there is
  something to list, and filters before the 300-file cap, so noise never
  pushes real files out of the listing.
- [x] Previews and Open keep their own checks; the new rules only shape the
  list.

## Decisions

- Files that match the last commit are left out even when the run itself made
  the commit: in a repository the commit or pull request is the record, and
  the panel is for what is still on disk to look at.
- The mock backend has no Git; it applies the name rules only.

## Not done

- Files inside a Git submodule are left out when Git reports only the
  submodule.
- The Tauri 2.13 move (webkit2gtk 3.0) from `pnpm deps:update` was left for its
  own change; only npm updates within their ranges were taken.
