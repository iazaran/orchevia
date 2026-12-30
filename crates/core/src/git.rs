//! First-class Git adapter (Milestone 4), separate from GitHub.
//!
//! All operations invoke the local `git` binary with argv (no shell) in an
//! explicit repository directory. Read-only inspection never modifies the
//! repo; mutating operations refuse dirty/lossy states instead of forcing:
//! no silent discards, no `--force`, no `reset --hard`, no `clean -fd`.

use crate::process::{run_command, run_observed, run_prepared};
use crate::process::{CommandObserver, CommandSpec, ProcessResult};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// The project's own checks run before a commit, often its whole test suite.
const COMMIT_SECS: u64 = 600;
/// A commit without such checks still ends well after Stop. Others are ended.
const AFTER_STOP: Duration = Duration::from_secs(if cfg!(test) { 5 } else { 10 });
/// Files of a large repository take a while to write, and to look at.
const FILES_SECS: u64 = 900;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    /// Porcelain XY status, e.g. "M ", "??", "UU".
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub root: String,
    pub branch: String,
    pub clean: bool,
    pub changed_files: Vec<ChangedFile>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummary {
    pub files_changed: u32,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub bare: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub url: String,
}

/// Run git with argv in `dir`. Short timeout; errors carry stderr. A very long
/// answer is cut, see [`git_all`].
pub(crate) fn git(dir: &str, args: &[&str], timeout_secs: u64) -> Result<String, String> {
    let spec = spec_of(dir, args)?;
    let result = run_command(&spec, Some(Duration::from_secs(timeout_secs)))
        .map_err(|e| format!("Failed to run git: {e}"))?;
    answer(result, timeout_secs)
}

/// The same with the whole answer, for a list that must not miss anything.
pub(crate) fn git_all(dir: &str, args: &[&str], timeout_secs: u64) -> Result<String, String> {
    let failed = |e: &dyn std::fmt::Display| format!("Failed to run git: {e}");
    let spec = spec_of(dir, args)?;
    let (mut pipe, end) = std::io::pipe().map_err(|e| failed(&e))?;
    let reading = std::thread::spawn(move || {
        let mut all = Vec::new();
        pipe.read_to_end(&mut all).map(|_| all)
    });
    let limit = Some(Duration::from_secs(timeout_secs));
    let result = run_prepared(&spec, limit, None, |command| {
        command.stdout(end);
    })
    .map_err(|e| failed(&e))?;
    answer(result, timeout_secs)?;
    match reading.join() {
        Ok(Ok(all)) => Ok(String::from_utf8_lossy(&all).into_owned()),
        Ok(Err(error)) => Err(failed(&error)),
        Err(_) => Err(failed(&"its answer could not be read")),
    }
}

fn spec_of(dir: &str, args: &[&str]) -> Result<CommandSpec, String> {
    if !crate::paths::is_folder(dir) {
        return Err(format!("Directory does not exist: {dir}"));
    }
    Ok(CommandSpec {
        executable: "git".to_string(),
        // The folder of a run's worktree is long, and Git for Windows stops at
        // 260 characters unless told otherwise. Looking at a repository never
        // writes to it, so it also keeps nobody else from working there.
        args: (if cfg!(windows) {
            &["--no-optional-locks", "-c", "core.longpaths=true"][..]
        } else {
            &["--no-optional-locks"]
        })
        .iter()
        .chain(args)
        .map(|s| (*s).to_string())
        .collect(),
        working_dir: Some(dir.to_string()),
        stdin: None,
    })
}

fn answer(result: ProcessResult, timeout_secs: u64) -> Result<String, String> {
    if result.exit_code == Some(0) {
        return Ok(result.stdout);
    }
    let said = result.stderr.trim();
    if result.timed_out {
        let why = format!("Git was stopped after {timeout_secs} s, before it finished.");
        return Err(format!("{why}\n{said}").trim_end().to_string());
    }
    Err(said.to_string())
}

/// Find the repository root for `dir` (empty when not in a repo).
/// Whether `dir` or a folder above it holds a `.git` entry (a repository or
/// a worktree). Reads the file system only; no Git process runs.
pub fn inside_repository(dir: &std::path::Path) -> bool {
    // Where the folder really is: a link from inside a repository to a folder
    // outside one starts Codex outside the repository.
    let resolved = crate::paths::real(dir).unwrap_or_else(|_| dir.to_path_buf());
    resolved
        .ancestors()
        .any(|folder| folder.join(".git").exists())
}

/// The commit the folder's checkout is on.
pub fn head_sha(dir: &str) -> Result<String, String> {
    git(dir, &["rev-parse", "HEAD"], 10).map(|s| s.trim().to_string())
}

/// The commit that a branch or another name stands for.
pub(crate) fn commit_of(dir: &str, name: &str) -> Result<String, String> {
    let name = format!("{}^{{commit}}", name.trim());
    let args = [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        &name,
    ];
    git(dir, &args, 10).map(|s| s.trim().to_string())
}

/// Whether a run made every commit between two. `known` are those whose names
/// its steps got back. `at_work` says when they worked in a copy of the project
/// that only the run has, and is empty for a folder that others use too: the
/// name of the person on a commit does not say who made it.
pub(crate) fn made_here(
    dir: &str,
    (from, to): (&str, &str),
    known: &HashSet<String>,
    at_work: &[(chrono::DateTime<chrono::Utc>, chrono::DateTime<chrono::Utc>)],
) -> bool {
    let is_id = |id: &str| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !is_id(from) || !is_id(to) {
        return false;
    }
    let range = format!("{from}..{to}");
    let Ok(all) = git(dir, &["rev-list", &range, "--"], 10) else {
        return false;
    };
    let mut own = known.clone();
    if !at_work.is_empty() {
        // What was fetched is of somebody else, so only what Git itself calls a
        // commit counts. It keeps no parts of a second.
        let log = [
            "log",
            "-g",
            "--date=unix",
            "--format=%H %gd %gs",
            "HEAD",
            "--",
        ];
        let log = git(dir, &log, 10).unwrap_or_default();
        own.extend(log.lines().filter_map(|line| {
            let (id, rest) = line.split_once(" HEAD@{")?;
            let (at, did) = rest.split_once("} ")?;
            let at: i64 = at.parse().ok()?;
            let mut times = at_work.iter();
            let is_in = times.any(|(from, to)| from.timestamp() <= at && at <= to.timestamp());
            let is_new = did.starts_with("commit") || did.starts_with("revert");
            (is_in && is_new).then(|| id.to_string())
        }));
    }
    !all.trim().is_empty() && all.lines().all(|id| own.contains(id.trim()))
}

/// Whether a remote-tracking branch holds `sha`, that is, whether the commit
/// was pushed (as far as this checkout knows).
pub fn on_remote_branch(dir: &str, sha: &str) -> Result<bool, String> {
    git(dir, &["branch", "-r", "--contains", sha], 10).map(|out| !out.trim().is_empty())
}

/// Whether `ancestor` is an ancestor of `descendant` (false when either is
/// unknown here, for example a commit this checkout has not fetched).
pub fn is_ancestor(dir: &str, ancestor: &str, descendant: &str) -> bool {
    git(
        dir,
        &["merge-base", "--is-ancestor", ancestor, descendant],
        10,
    )
    .is_ok()
}

/// The branch name the current branch tracks on its remote (`feature` for
/// `origin/feature`), if it tracks one.
pub fn upstream_branch(dir: &str) -> Option<String> {
    let branch = current_branch(dir).ok().filter(|b| b != "HEAD")?;
    let out = git(
        dir,
        &[
            "for-each-ref",
            "--format=%(upstream:lstrip=3)",
            &format!("refs/heads/{branch}"),
        ],
        10,
    )
    .ok()?;
    Some(out.trim().to_string()).filter(|s| !s.is_empty())
}

/// What Git says about a file in its work tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileState {
    /// New, or different from the last commit or the index (a staged edit
    /// counts even when the file on disk matches the commit again).
    Changed,
    /// Kept out of the repository by an ignore rule.
    Ignored,
    /// Tracked and the same as the last commit.
    Unchanged,
    /// Git gave no answer: a name it spells differently, a file inside
    /// another repository, a call that failed or was cut short.
    Unknown,
}

/// A name no repository is expected to ignore on its own, asked about to
/// learn whether a new file in a folder would be ignored.
const IGNORE_PROBE: &str = "orchevia-listing-probe";
/// Path bytes per Git call, well under any argument limit, so the reply
/// stays far below the captured-output cap. Windows takes 32 KiB for the whole
/// command line.
const PATHSPEC_BYTES: usize = if cfg!(windows) { 20 * 1024 } else { 32 * 1024 };
/// What a path costs beyond its own bytes: `:(literal)`, a space and quotes.
const PATHSPEC_EXTRA: usize = if cfg!(windows) { 13 } else { 0 };

/// `/`-separated relative path, or `None` for anything but plain UTF-8 names.
fn rel_string(path: &std::path::Path) -> Option<String> {
    path.components()
        .map(|part| match part {
            std::path::Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()
        .map(|parts| parts.join("/"))
}

/// What Git says about each of `files` (absolute paths inside `dir`), in
/// order. Only those files are asked about, so the answer stays small in any
/// repository. `None` when `dir` is outside a work tree Git can read, or when
/// a new file in `dir` would be ignored (an output folder the repository
/// keeps out): Git has nothing useful to say there. Takes no optional locks,
/// so a step committing at the same moment never waits; like any
/// `git status`, Git may still run a file's clean filter (Git LFS) to compare it.
pub fn file_states(dir: &std::path::Path, files: &[std::path::PathBuf]) -> Option<Vec<FileState>> {
    if files.is_empty() || !inside_repository(dir) {
        return None;
    }
    // Only Git's line ending is trimmed: a folder name may end in a space.
    let top = git(dir.to_str()?, &["rev-parse", "--show-toplevel"], 10).ok()?;
    let root = crate::paths::real(top.strip_suffix('\n').unwrap_or(&top)).ok()?;
    let root_str = root.to_str()?;
    let probe = rel_string(&dir.strip_prefix(&root).ok()?.join(IGNORE_PROBE))?;
    let spec = CommandSpec {
        executable: "git".to_string(),
        // `check-ignore` takes no `:(literal)`; a leading `./` keeps a
        // folder named like `:(exclude)x` from reading as pathspec magic.
        args: vec![
            "check-ignore".into(),
            "-q".into(),
            "--".into(),
            format!("./{probe}"),
        ],
        working_dir: Some(root_str.to_string()),
        stdin: None,
    };
    if run_command(&spec, Some(Duration::from_secs(10)))
        .ok()?
        .exit_code
        != Some(1)
    {
        return None;
    }
    // A name with a line break cannot travel in a line-based reply.
    let rels: Vec<Option<String>> = files
        .iter()
        .map(|file| rel_string(file.strip_prefix(&root).ok()?).filter(|rel| !rel.contains('\n')))
        .collect();
    let mut states = vec![FileState::Unknown; files.len()];
    // Which found files the index holds: one lookup each, read from stdin,
    // so the cost follows the files found, not the size of the repository.
    let mut tracked: Vec<(usize, &str)> = Vec::new();
    let mut untracked: Vec<(usize, &str)> = Vec::new();
    let found = rels
        .iter()
        .enumerate()
        .filter_map(|(index, rel)| rel.as_deref().map(|rel| (index, rel)));
    for batch in batches(found) {
        let Some(held) = in_index(root_str, &batch) else {
            continue;
        };
        for ((index, rel), held) in batch.into_iter().zip(held) {
            match held {
                Some(true) => tracked.push((index, rel)),
                Some(false) => untracked.push((index, rel)),
                None => {}
            }
        }
    }
    // Tracked files: changed when one status of the folder lists them.
    if !tracked.is_empty() {
        let scope = rel_string(dir.strip_prefix(&root).ok()?)?;
        if let Some(changed) = changed_tracked(root_str, &scope) {
            for (index, rel) in tracked {
                if let Some(slot) = states.get_mut(index) {
                    *slot = if changed.contains(rel) {
                        FileState::Changed
                    } else {
                        FileState::Unchanged
                    };
                }
            }
        }
    }
    // Files the index does not hold: new, or ignored.
    for batch in batches(untracked) {
        classify_untracked(root_str, &batch, &mut states);
    }
    Some(states)
}

/// Indexed paths in batches of at most `PATHSPEC_BYTES`.
fn batches<'a>(paths: impl IntoIterator<Item = (usize, &'a str)>) -> Vec<Vec<(usize, &'a str)>> {
    let mut all: Vec<Vec<(usize, &str)>> = Vec::new();
    let mut batch: Vec<(usize, &str)> = Vec::new();
    let mut bytes = 0usize;
    for (index, path) in paths {
        batch.push((index, path));
        bytes += path.len() + PATHSPEC_EXTRA;
        if bytes >= PATHSPEC_BYTES {
            all.push(std::mem::take(&mut batch));
            bytes = 0;
        }
    }
    if !batch.is_empty() {
        all.push(batch);
    }
    all
}

/// Why Git gave no list.
enum NoAnswer {
    /// The reply outgrew the captured-output cap.
    TooLong,
    Failed,
}

/// Git's stdout, unless it failed or was cut short.
fn git_reply(root: &str, args: &[&str], stdin: Option<String>) -> Result<String, NoAnswer> {
    let spec = CommandSpec {
        executable: "git".to_string(),
        args: args.iter().map(|s| (*s).to_string()).collect(),
        working_dir: Some(root.to_string()),
        stdin,
    };
    let result = run_command(&spec, Some(Duration::from_secs(15))).map_err(|_| NoAnswer::Failed)?;
    if result.exit_code != Some(0) {
        return Err(NoAnswer::Failed);
    }
    if result.stdout.ends_with("[truncated]") {
        return Err(NoAnswer::TooLong);
    }
    Ok(result.stdout)
}

/// For each path, whether the index holds it (stage 0), or `None` when the
/// reply is unclear.
fn in_index(root: &str, batch: &[(usize, &str)]) -> Option<Vec<Option<bool>>> {
    let input: String = batch.iter().map(|(_, rel)| format!(":0:{rel}\n")).collect();
    let out = git_reply(
        root,
        &["cat-file", "--batch-check=%(objecttype)"],
        Some(input),
    )
    .ok()?;
    let lines: Vec<&str> = out.lines().collect();
    if lines.len() != batch.len() {
        return None;
    }
    Some(
        lines
            .into_iter()
            .map(|line| match line {
                "blob" => Some(true),
                _ if line.ends_with(" missing") => Some(false),
                _ => None,
            })
            .collect(),
    )
}

/// Tracked files under `scope` (relative to the root, empty for all) that
/// differ from the last commit or the index. One status, no untracked walk.
fn changed_tracked(root: &str, scope: &str) -> Option<HashSet<String>> {
    let spec = format!(":(literal){scope}");
    let mut args = vec![
        "--no-optional-locks",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=no",
        "--no-renames",
    ];
    if !scope.is_empty() {
        args.extend(["--", spec.as_str()]);
    }
    let out = git_reply(root, &args, None).ok()?;
    Some(
        out.split('\0')
            .filter_map(|entry| entry.get(3..))
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

/// Mark files the index does not hold as new or ignored. A reply cut short is
/// asked again in halves, so only the path behind it stays unknown.
fn classify_untracked(root: &str, batch: &[(usize, &str)], states: &mut [FileState]) {
    let specs: Vec<String> = batch
        .iter()
        .map(|(_, rel)| format!(":(literal){rel}"))
        .collect();
    let others = |ignored: bool| -> Result<Vec<String>, NoAnswer> {
        let mut args = vec![
            "ls-files",
            "-z",
            "--full-name",
            "--others",
            "--exclude-standard",
        ];
        if ignored {
            args.push("--ignored");
        }
        args.push("--");
        args.extend(specs.iter().map(String::as_str));
        Ok(git_reply(root, &args, None)?
            .split('\0')
            .filter(|path| !path.is_empty())
            .map(str::to_string)
            .collect())
    };
    let (new, ignored) = match (others(false), others(true)) {
        (Ok(new), Ok(ignored)) => (new, ignored),
        (Err(NoAnswer::TooLong), _) | (_, Err(NoAnswer::TooLong)) => {
            if batch.len() > 1 {
                let (left, right) = batch.split_at(batch.len() / 2);
                classify_untracked(root, left, states);
                classify_untracked(root, right, states);
            }
            return;
        }
        _ => return,
    };
    let new: HashSet<&str> = new.iter().map(String::as_str).collect();
    let ignored_dirs: Vec<&str> = ignored
        .iter()
        .map(String::as_str)
        .filter(|path| path.ends_with('/'))
        .collect();
    let ignored: HashSet<&str> = ignored.iter().map(String::as_str).collect();
    for (index, rel) in batch {
        // Another repository inside this one is listed as a folder; its
        // files stay unknown.
        let state = if ignored.contains(rel) || ignored_dirs.iter().any(|dir| rel.starts_with(dir))
        {
            FileState::Ignored
        } else if new.contains(rel) {
            FileState::Changed
        } else {
            FileState::Unknown
        };
        if let Some(slot) = states.get_mut(*index) {
            *slot = state;
        }
    }
}

pub fn discover_root(dir: &str) -> Option<String> {
    git(dir, &["rev-parse", "--show-toplevel"], 10)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Current branch name (`HEAD` when detached).
pub fn current_branch(root: &str) -> Result<String, String> {
    git(root, &["rev-parse", "--abbrev-ref", "HEAD"], 10).map(|s| s.trim().to_string())
}

/// Porcelain status with ahead/behind counts.
pub fn status(root: &str) -> Result<GitStatus, String> {
    let branch = current_branch(root)?;
    // A clipped response contains an ellipsis instead of a status and a path.
    let porcelain = git_all(
        root,
        &[
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain=v1",
            "--branch",
        ],
        15,
    )?;
    let mut changed_files = Vec::new();
    let mut ahead = 0u32;
    let mut behind = 0u32;
    for line in porcelain.lines() {
        if let Some(tracking) = line.strip_prefix("## ") {
            // e.g. "## main...origin/main [ahead 1, behind 2]".
            if let Some((_, counts)) = tracking.split_once('[') {
                for chunk in counts.trim_end_matches(']').split(',').map(str::trim) {
                    if let Some(n) = chunk.strip_prefix("ahead ") {
                        ahead = n.trim().parse().unwrap_or(0);
                    }
                    if let Some(n) = chunk.strip_prefix("behind ") {
                        behind = n.trim().parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        if let (Some(status), Some(path)) = (line.get(..2), line.get(3..).filter(|s| !s.is_empty()))
        {
            changed_files.push(ChangedFile {
                status: status.to_string(),
                path: path.to_string(),
            });
        }
    }
    Ok(GitStatus {
        root: root.to_string(),
        branch,
        clean: changed_files.is_empty(),
        changed_files,
        ahead,
        behind,
    })
}

/// Unstaged + staged diff summary (`git diff HEAD --shortstat` + numstat).
pub fn diff_summary(root: &str) -> Result<DiffSummary, String> {
    let short = git(root, &["diff", "HEAD", "--shortstat"], 15)?;
    // e.g. " 2 files changed, 10 insertions(+), 3 deletions(-)".
    let mut files_changed = 0u32;
    let mut insertions = 0u32;
    let mut deletions = 0u32;
    for chunk in short.split(',') {
        let chunk = chunk.trim();
        if let Some(n) = chunk.split_whitespace().next() {
            let n: u32 = n.parse().unwrap_or(0);
            if chunk.contains("file") {
                files_changed = n;
            } else if chunk.contains("insertion") {
                insertions = n;
            } else if chunk.contains("deletion") {
                deletions = n;
            }
        }
    }
    Ok(DiffSummary {
        files_changed,
        insertions,
        deletions,
    })
}

/// Files with merge conflicts (unmerged paths).
pub fn conflict_files(root: &str) -> Result<Vec<String>, String> {
    let out = git(root, &["diff", "--name-only", "--diff-filter=U"], 15)?;
    Ok(out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect())
}

/// Create and switch to a branch. Refuses when the name exists (no silent
/// reuse) and when the worktree is conflicted.
pub fn branch_create(root: &str, name: &str) -> Result<String, String> {
    validate_branch_name(name)?;
    if !conflict_files(root)?.is_empty() {
        return Err("Repository has unresolved merge conflicts; resolve them first.".to_string());
    }
    git(root, &["checkout", "-b", name], FILES_SECS)?;
    Ok(format!("Created and switched to branch '{name}'."))
}

/// Local branch names plus the current one (`HEAD` when detached).
pub fn branches(root: &str) -> Result<(String, Vec<String>), String> {
    let current = current_branch(root)?;
    let out = git(root, &["branch", "--format=%(refname:short)"], 10)?;
    let mut names: Vec<String> = out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    names.sort();
    names.dedup();
    Ok((current, names))
}

/// Switch branch. Refuses with dirty worktree unless `allow_dirty` — and even
/// then only switches (never discards); checkout itself may refuse.
///
/// The `--` matters: without it Git takes a name that is no branch for a file
/// or folder, and `checkout docs` sets every change in `docs` back.
pub fn checkout(root: &str, name: &str, allow_dirty: bool) -> Result<String, String> {
    validate_branch_name(name)?;
    if !allow_dirty && !status(root)?.clean {
        return Err(
            "Worktree is dirty; commit, stash, or enable the explicit dirty-checkout option."
                .to_string(),
        );
    }
    git(root, &["checkout", name, "--"], FILES_SECS)?;
    Ok(format!("Switched to branch '{name}'."))
}

pub fn validate_branch_name(name: &str) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Branch name must not be empty.".to_string());
    }
    if trimmed.len() > 200 {
        return Err("Branch name is too long.".to_string());
    }
    for bad in [' ', '~', '^', ':', '?', '*', '[', '\\', '\'', '"', '\n'] {
        if trimmed.contains(bad) {
            return Err(format!("Branch name contains invalid character '{bad}'."));
        }
    }
    if trimmed.starts_with('-') || trimmed.contains("..") || trimmed.ends_with('/') {
        return Err("Branch name is not a valid git ref.".to_string());
    }
    Ok(())
}

/// Stage explicit paths (never `git add -A` implicitly).
pub fn stage(root: &str, paths: &[String]) -> Result<String, String> {
    if paths.is_empty() {
        return Err("Stage needs at least one explicit path.".to_string());
    }
    let mut args = vec!["add", "--"];
    args.extend(paths.iter().map(String::as_str));
    git(root, &args, COMMIT_SECS)?;
    Ok(format!("Staged {} path(s).", paths.len()))
}

/// Commit what is staged. Refuses when nothing is staged (no empty commits).
/// `stop` ends the project's own checks, which can take long.
pub fn commit_staged(root: &str, message: &str, stop: &AtomicBool) -> Result<String, String> {
    if message.trim().is_empty() {
        return Err("Commit message must not be empty.".to_string());
    }
    let staged = git(root, &["diff", "--cached", "--name-only"], 15)?;
    if staged.trim().is_empty() {
        return Err("Nothing staged; stage explicit paths first (no implicit -A).".to_string());
    }
    let spec = spec_of(root, &["commit", "-m", message.trim()])?;
    let observer = CommandObserver {
        cancel: stop,
        activity: &|| (),
        grace: Some(AFTER_STOP),
    };
    let result = run_observed(
        &spec,
        Some(Duration::from_secs(COMMIT_SECS)),
        Some(observer),
    )
    .map_err(|e| format!("Failed to run git: {e}"))?;
    if result.timed_out && result.exit_code != Some(0) && stop.load(Ordering::SeqCst) {
        return Err("The run was stopped, so the commit was not finished.".to_string());
    }
    answer(result, COMMIT_SECS)?;
    Ok("Committed staged changes.".to_string())
}

/// List remotes (`git remote -v`, fetch URLs).
pub fn remotes(root: &str) -> Result<Vec<RemoteInfo>, String> {
    let out = git(root, &["remote", "-v"], 10)?;
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        if let (Some(name), Some(url), Some(kind)) = (parts.next(), parts.next(), parts.next()) {
            if kind == "(fetch)" && seen.insert(name.to_string()) {
                result.push(RemoteInfo {
                    name: name.to_string(),
                    url: url.to_string(),
                });
            }
        }
    }
    Ok(result)
}

/// Bounded unified diff for one repo-relative path (`git diff HEAD -- <path>`).
/// Read-only. Rejects absolute paths, `..` escapes, and empty names; output
/// is capped to `max_lines` lines / 40k chars so the UI never loads a whole
/// repo into memory. Never executes file content.
pub fn file_diff(root: &str, path: &str, max_lines: usize) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("File path must not be empty.".to_string());
    }
    if path.len() > 500 {
        return Err("File path is too long.".to_string());
    }
    let p = std::path::Path::new(path);
    if !crate::paths::is_relative(p) || path.contains("..") || path.starts_with('~') {
        return Err("File path must be repo-relative without '..'.".to_string());
    }
    // `app/[id].tsx` is this file, not a pattern for others, and a space at the
    // end of a name belongs to it.
    let only = format!(":(literal){path}");
    let out = git(root, &["diff", "HEAD", "--", &only], 15)?;
    let cap_lines = max_lines.clamp(1, 500);
    let mut lines: Vec<&str> = out.lines().take(cap_lines + 1).collect();
    let truncated = lines.len() > cap_lines;
    lines.truncate(cap_lines);
    let mut text = lines.join("\n");
    if text.len() > 40_000 {
        text.truncate(text.floor_char_boundary(40_000));
        text.push_str("\n… [diff truncated]");
    } else if truncated {
        text.push_str("\n… [diff truncated]");
    }
    if text.trim().is_empty() {
        Ok("(no diff for this path against HEAD)\n".to_string())
    } else {
        text.push('\n');
        Ok(text)
    }
}

/// Linked worktrees (`git worktree list --porcelain`).
pub fn worktree_list(root: &str) -> Result<Vec<WorktreeInfo>, String> {
    let out = git(root, &["worktree", "list", "--porcelain"], 15)?;
    let mut worktrees = Vec::new();
    let mut path = String::new();
    let mut branch = String::new();
    let mut bare = false;
    let mut flush = |path: &mut String, branch: &mut String, bare: &mut bool| {
        if !path.is_empty() {
            worktrees.push(WorktreeInfo {
                path: std::mem::take(path),
                branch: std::mem::take(branch),
                bare: std::mem::replace(bare, false),
            });
        }
    };
    for line in out.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            flush(&mut path, &mut branch, &mut bare);
            path = p.to_string();
        } else if let Some(b) = line.strip_prefix("branch ") {
            branch = b.trim().trim_start_matches("refs/heads/").to_string();
        } else if line.trim() == "bare" {
            bare = true;
        } else if line.trim() == "detached" {
            branch = "HEAD (detached)".to_string();
        }
    }
    flush(&mut path, &mut branch, &mut bare);
    Ok(worktrees)
}

/// Where git puts a worktree path. A relative path is inside `root` (git's
/// working directory), not Orchevia's own folder, and `~/…` is the home
/// folder: with no shell in between, git would make a literal `~` folder.
fn worktree_path(root: &str, path: &str) -> Result<String, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("Worktree path must not be empty.".to_string());
    }
    let home = || {
        crate::paths::home().ok_or_else(|| {
            format!(
                "Cannot expand '~' in '{path}': {} is not set.",
                crate::paths::HOME
            )
        })
    };
    let resolved = if path == "~" {
        home()?
    } else if let Some(rest) = path.strip_prefix("~/") {
        home()?.join(rest)
    } else {
        std::path::Path::new(root).join(path)
    };
    Ok(resolved.to_string_lossy().into_owned())
}

/// Add an isolated worktree. The path must not exist yet; the branch is
/// created when missing (`-b`), reused otherwise. Never deletes user work.
pub fn worktree_add(root: &str, path: &str, branch: Option<&str>) -> Result<String, String> {
    let path = worktree_path(root, path)?;
    let path = path.as_str();
    if std::path::Path::new(path).exists() {
        return Err(format!("Worktree path already exists: {path}"));
    }
    if let Some(parent) = std::path::Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Cannot create worktree parent: {e}"))?;
        }
    }
    match branch {
        Some(name) => {
            validate_branch_name(name)?;
            // Create (-b) when the branch is new, attach when it exists.
            let exists = git(
                root,
                &["show-ref", "--verify", &format!("refs/heads/{name}")],
                10,
            )
            .is_ok();
            if exists {
                git(root, &["worktree", "add", path, name], FILES_SECS)?;
            } else {
                git(root, &["worktree", "add", "-b", name, path], FILES_SECS)?;
            }
            Ok(format!("Worktree ready at '{path}' on branch '{name}'."))
        }
        None => {
            git(root, &["worktree", "add", "--detach", path], FILES_SECS)?;
            Ok(format!("Detached worktree ready at '{path}'."))
        }
    }
}

/// Remove a worktree. It stays when anything in it is nowhere else: changes
/// that are not committed, commits on no branch, and ignored files that no tool
/// makes again. So failed runs stay debuggable and no user work is ever deleted.
/// There is intentionally no force flag — `git` itself would require `--force`,
/// which Orchevia never passes.
pub fn worktree_remove(root: &str, path: &str) -> Result<String, String> {
    let path = worktree_path(root, path)?;
    let path = path.as_str();
    let main = discover_root(root).unwrap_or_else(|| root.to_string());
    if same_path(path, &main) {
        return Err("Refusing to remove the main worktree.".to_string());
    }
    if let Some(reason) = crate::worktree::why_it_stays(&main, path)? {
        return Err(format!(
            "The worktree '{path}' was not removed, so that nothing is lost. {reason}"
        ));
    }
    // The person's own settings may hide untracked files from Git's last look.
    let shown = "status.showUntrackedFiles=normal";
    let args = ["-c", shown, "worktree", "remove", path];
    git(root, &args, FILES_SECS)?;
    Ok(format!("Removed worktree '{path}'."))
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| {
        crate::paths::real(p)
            .map(|c| c.to_string_lossy().into_owned())
            .unwrap_or_else(|_| p.to_string())
    };
    norm(a) == norm(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    static NEVER: AtomicBool = AtomicBool::new(false);

    fn git_available() -> bool {
        std::process::Command::new("git")
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    /// Fresh repo with one commit + user config (skips when git is missing).
    fn fresh_repo() -> Option<tempfile::TempDir> {
        if !git_available() {
            return None;
        }
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().to_string_lossy().into_owned();
        let run = |args: &[&str]| {
            let spec = CommandSpec {
                executable: "git".into(),
                args: args.iter().map(|s| (*s).to_string()).collect(),
                working_dir: Some(root.clone()),
                stdin: None,
            };
            run_command(&spec, Some(Duration::from_secs(15))).expect("git")
        };
        assert!(run(&["init", "-b", "main"]).exit_code == Some(0));
        assert!(run(&["config", "user.email", "test@orchevia.dev"]).exit_code == Some(0));
        assert!(run(&["config", "user.name", "Orchevia Test"]).exit_code == Some(0));
        std::fs::write(dir.path().join("a.txt"), "hello\n").expect("write");
        assert!(run(&["add", "a.txt"]).exit_code == Some(0));
        assert!(run(&["commit", "-m", "init"]).exit_code == Some(0));
        Some(dir)
    }

    #[test]
    fn file_states_answer_each_file_in_batches() {
        let Some(dir) = fresh_repo() else {
            return;
        };
        let root = crate::paths::real(dir.path()).expect("canonical");
        std::fs::write(root.join(".gitignore"), "*.log\n").expect("write");
        std::fs::write(root.join("a.txt"), "hello\n").expect("write");
        let mut files = vec![root.join("a.txt"), root.join("x.log")];
        std::fs::write(root.join("x.log"), "x").expect("write");
        // Enough long names for several Git calls.
        std::fs::create_dir_all(root.join("new")).expect("mkdir");
        for i in 0..400 {
            let file = root
                .join("new")
                .join(format!("{i:03}-{}.md", "n".repeat(100)));
            std::fs::write(&file, "x").expect("write");
            files.push(file);
        }
        files.push(root.join("missing.md"));
        let states = file_states(&root, &files).expect("a repository answers");
        assert_eq!(states.len(), files.len());
        assert_eq!(states[0], FileState::Unchanged);
        assert_eq!(states[1], FileState::Ignored);
        assert!(states[2..402].iter().all(|s| *s == FileState::Changed));
        assert_eq!(states[402], FileState::Unknown);
        // A folder named like pathspec magic is still asked about. Windows has
        // no such names.
        #[cfg(unix)]
        {
            let odd = root.join(":(exclude)new");
            std::fs::create_dir_all(&odd).expect("mkdir");
            std::fs::write(odd.join("a.md"), "x").expect("write");
            assert_eq!(
                file_states(&odd, &[odd.join("a.md")]),
                Some(vec![FileState::Changed])
            );
        }
        // Outside a repository there is nothing to go by.
        let plain = tempfile::tempdir().expect("tempdir");
        assert_eq!(
            file_states(plain.path(), &[plain.path().join("a.md")]),
            None
        );
    }

    #[test]
    fn status_reports_clean_repo() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let found = discover_root(&root).expect("root");
        assert!(!found.is_empty());
        let state = status(&found).expect("status");
        assert!(state.clean);
        assert_eq!(state.branch, "main");
        assert!(state.changed_files.is_empty());
    }

    #[test]
    fn status_reports_ahead_and_behind_for_a_diverged_tracking_branch() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        git(&root, &["branch", "upstream"], 10).expect("upstream branch");
        git(&root, &["branch", "--set-upstream-to=upstream", "main"], 10).expect("set tracking");
        assert_eq!(status(&root).expect("aligned").ahead, 0);
        std::fs::write(dir.path().join("local.txt"), "local\n").expect("local write");
        stage(&root, &["local.txt".into()]).expect("local stage");
        commit_staged(&root, "local commit", &NEVER).expect("local commit");
        assert_eq!(status(&root).expect("ahead").ahead, 1);
        checkout(&root, "upstream", false).expect("checkout upstream");
        std::fs::write(dir.path().join("remote.txt"), "remote\n").expect("remote write");
        stage(&root, &["remote.txt".into()]).expect("remote stage");
        commit_staged(&root, "upstream commit", &NEVER).expect("upstream commit");
        checkout(&root, "main", false).expect("checkout main");
        let porcelain =
            git(&root, &["status", "--porcelain=v1", "--branch"], 15).expect("porcelain fixture");
        assert!(porcelain.contains("[ahead 1, behind 1]"), "{porcelain}");
        let state = status(&root).expect("diverged status");
        assert_eq!(state.ahead, 1);
        assert_eq!(state.behind, 1);
        assert!(state.clean);
    }

    #[test]
    fn dirty_file_shows_up() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join("a.txt"), "changed\n").expect("write");
        let state = status(&root).expect("status");
        assert!(!state.clean);
        assert!(state.changed_files.iter().any(|f| f.path == "a.txt"));
        let summary = diff_summary(&root).expect("summary");
        assert_eq!(summary.files_changed, 1);
        assert!(summary.insertions + summary.deletions > 0);
    }

    #[test]
    fn branch_lifecycle_with_dirty_guard() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        branch_create(&root, "feature-x").expect("create");
        assert_eq!(current_branch(&root).expect("branch"), "feature-x");
        std::fs::write(dir.path().join("a.txt"), "dirty\n").expect("write");
        // Dirty checkout refused without opt-in.
        assert!(checkout(&root, "main", false).is_err());
        checkout(&root, "main", true).expect("dirty checkout with opt-in");
        assert_eq!(current_branch(&root).expect("branch"), "main");
    }

    #[test]
    fn checkout_of_a_name_that_is_no_branch_keeps_every_change() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let page = dir.path().join("docs").join("page.md");
        std::fs::create_dir(dir.path().join("docs")).expect("mkdir");
        std::fs::write(&page, "saved\n").expect("write");
        stage(&root, &["docs/page.md".to_string()]).expect("stage");
        commit_staged(&root, "docs", &NEVER).expect("commit");
        // A folder has the name, and no branch does.
        assert!(checkout(&root, "docs", false).is_err());
        std::fs::write(&page, "not saved yet\n").expect("write");
        for name in ["docs", ".", "a.txt", "docs/page.md"] {
            let problem = checkout(&root, name, true).expect_err(name);
            assert!(problem.contains(name), "{problem}");
            let now = std::fs::read_to_string(&page).expect("read");
            assert_eq!(now, "not saved yet\n", "{name}");
        }
        // With both, the branch is what is meant.
        git(&root, &["branch", "docs"], 10).expect("branch");
        checkout(&root, "docs", true).expect("switch");
        assert_eq!(current_branch(&root).expect("branch"), "docs");
        let now = std::fs::read_to_string(&page).expect("read");
        assert_eq!(now, "not saved yet\n");
    }

    #[cfg(unix)]
    #[test]
    fn git_that_is_stopped_says_so() {
        use std::os::unix::fs::PermissionsExt;
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let hook = dir.path().join(".git").join("hooks").join("pre-commit");
        std::fs::create_dir_all(hook.parent().expect("folder")).expect("mkdir");
        std::fs::write(&hook, "#!/bin/sh\nsleep 20\n").expect("write");
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let commit = ["commit", "--allow-empty", "-m", "slow"];
        let problem = git(&root, &commit, 1).expect_err("too slow");
        assert!(
            problem.starts_with("Git was stopped after 1 s, before it finished."),
            "{problem}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn stop_ends_the_checks_before_a_commit_and_leaves_no_lock() {
        use std::os::unix::fs::PermissionsExt;
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let hook = dir.path().join(".git").join("hooks").join("pre-commit");
        std::fs::create_dir_all(hook.parent().expect("folder")).expect("mkdir");
        let commit = |body: &str| {
            std::fs::write(&hook, format!("#!/bin/sh\n{body}\n")).expect("write");
            std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("mode");
            std::fs::write(dir.path().join("a.txt"), body).expect("write");
            stage(&root, &["a.txt".to_string()]).expect("stage");
            commit_staged(&root, body, &AtomicBool::new(true))
        };
        let since = std::time::Instant::now();
        let problem = commit("sleep 60").expect_err("stopped");
        assert!(problem.contains("was stopped"), "{problem}");
        assert!(since.elapsed() < Duration::from_secs(20));
        assert!(!dir.path().join(".git").join("index.lock").exists());
        // One that is quick still ends well.
        commit("exit 0").expect("commit");
    }

    #[test]
    fn commit_requires_staged_changes() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        assert!(commit_staged(&root, "nothing", &NEVER).is_err());
        std::fs::write(dir.path().join("a.txt"), "v2\n").expect("write");
        stage(&root, &["a.txt".to_string()]).expect("stage");
        commit_staged(&root, "second", &NEVER).expect("commit");
        assert!(status(&root).expect("status").clean);
    }

    #[cfg(unix)]
    #[test]
    fn a_picked_name_is_one_file_and_no_pattern() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let names = [":(literal)notes.txt", "notes.txt", "[id].txt", "i.txt"];
        for name in names {
            std::fs::write(dir.path().join(name), "one\n").expect("write");
        }
        // As the editor writes them after the file window (`gitPathFromPicked`).
        let picked = [":(literal):(literal)notes.txt", ":(literal)[id].txt"];
        stage(&root, &picked.map(String::from)).expect("stage");
        let staged = git(&root, &["diff", "--cached", "--name-only", "-z"], 15).expect("diff");
        let mut staged: Vec<_> = staged.split('\0').filter(|name| !name.is_empty()).collect();
        staged.sort_unstable();
        assert_eq!(staged, [":(literal)notes.txt", "[id].txt"]);
        // The page of one file shows this file only.
        stage(&root, &["i.txt".to_string()]).expect("stage");
        let diff = file_diff(&root, "[id].txt", 200).expect("diff");
        assert!(
            diff.contains("b/[id].txt") && !diff.contains("b/i.txt"),
            "{diff}"
        );
        // Not the file with almost the same name.
        std::fs::write(dir.path().join("i.txt "), "two\n").expect("write");
        let staged = "Staged 1 path(s).";
        assert_eq!(stage(&root, &["i.txt ".to_string()]).as_deref(), Ok(staged));
        let diff = file_diff(&root, "i.txt ", 200).expect("diff");
        assert!(diff.contains("+two") && !diff.contains("+one"), "{diff}");
    }

    #[test]
    fn worktree_add_and_remove_with_guards() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let wt = dir.path().join("wt-feature").to_string_lossy().into_owned();
        worktree_add(&root, &wt, Some("wt-branch")).expect("add");
        let list = worktree_list(&root).expect("list");
        let is_new = |w: &WorktreeInfo| {
            crate::paths::real(&w.path).ok() == crate::paths::real(&wt).ok()
                && (cfg!(windows) || w.path == wt)
        };
        assert!(list.iter().any(is_new));
        // Dirty worktree removal is refused (no force flag exists).
        std::fs::write(std::path::Path::new(&wt).join("new.txt"), "x\n").expect("write");
        assert!(worktree_remove(&root, &wt).is_err());
        std::fs::remove_file(std::path::Path::new(&wt).join("new.txt")).expect("clean");
        worktree_remove(&root, &wt).expect("remove when clean");
        let relisted = worktree_list(&root).expect("relist");
        assert!(!relisted.iter().any(|w| w.path == wt));
        assert_eq!(relisted.len(), list.len() - 1);
        // Main worktree can never be removed through this path.
        assert!(worktree_remove(&root, &root).is_err());
    }

    #[test]
    fn a_worktree_with_something_that_is_nowhere_else_stays() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join(".gitignore"), ".env*\nnode_modules/\n").expect("write");
        std::fs::write(dir.path().join(".env"), "KEY=1\n").expect("write");
        stage(&root, &[".gitignore".to_string()]).expect("stage");
        commit_staged(&root, "ignore", &NEVER).expect("commit");
        // Git then says that a folder with new files is clean.
        git(&root, &["config", "status.showUntrackedFiles", "no"], 10).expect("config");
        let wt = dir.path().join("wt");
        let at = wt.to_string_lossy().into_owned();
        worktree_add(&root, &at, None).expect("add");
        let stays = |why: &str| {
            let problem = worktree_remove(&root, &at).expect_err(why);
            assert!(problem.contains(why), "{problem}");
            assert!(wt.join("a.txt").is_file(), "{why}");
        };

        std::fs::write(wt.join("new.txt"), "new\n").expect("write");
        stays("not committed: new.txt");
        std::fs::remove_file(wt.join("new.txt")).expect("remove");

        std::fs::write(wt.join(".env"), "KEY=2\n").expect("write");
        std::fs::write(wt.join(".env.local"), "MINE=1\n").expect("write");
        stays(": .env, .env.local.");
        std::fs::remove_file(wt.join(".env.local")).expect("remove");
        stays(": .env.");
        // A copy of the project's own file is not lost.
        std::fs::write(wt.join(".env"), "KEY=1\n").expect("write");

        git(&at, &["commit", "--allow-empty", "-m", "loose"], 10).expect("commit");
        stays("not on any branch");
        git(&at, &["branch", "kept"], 10).expect("branch");

        std::fs::create_dir(wt.join("node_modules")).expect("mkdir");
        std::fs::write(wt.join("node_modules").join("x.js"), "1").expect("write");
        worktree_remove(&root, &at).expect("remove");
        assert!(!wt.exists());
        assert!(git(&root, &["log", "-1", "--format=%s", "kept"], 10)
            .expect("log")
            .contains("loose"));
    }

    #[test]
    fn a_worktree_with_the_only_copy_of_a_file_stays() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join(".gitignore"), "build/\n.env\n").expect("write");
        stage(&root, &[".gitignore".to_string()]).expect("stage");
        commit_staged(&root, "ignore", &NEVER).expect("commit");
        let wt = dir.path().join("wt");
        let at = wt.to_string_lossy().into_owned();
        worktree_add(&root, &at, Some("work")).expect("add");
        let stays = |file: &str| {
            let problem = worktree_remove(&root, &at).expect_err(file);
            assert!(
                problem.contains(&format!("exist only there: {file}.")),
                "{problem}"
            );
            assert!(wt.join(file).is_file());
        };

        // No tool is known to write this name.
        std::fs::create_dir_all(wt.join("build/data")).expect("mkdir");
        std::fs::write(wt.join("build/main.js"), "1").expect("write");
        std::fs::write(wt.join("build/data/only-copy.json"), "{}").expect("write");
        stays("build/data/only-copy.json");
        std::fs::remove_file(wt.join("build/data/only-copy.json")).expect("remove");

        // The project's file is only a link to the one in the worktree.
        std::fs::write(wt.join(".env"), "KEY=1\n").expect("write");
        #[cfg(unix)]
        {
            use crate::process::test_support::symlink;
            symlink(wt.join(".env"), dir.path().join(".env")).expect("link");
            stays(".env");
            std::fs::remove_file(dir.path().join(".env")).expect("remove");
            // The other way round nothing is lost.
            std::fs::rename(wt.join(".env"), dir.path().join(".env")).expect("move");
            symlink(dir.path().join(".env"), wt.join(".env")).expect("link");
        }
        #[cfg(not(unix))]
        std::fs::copy(wt.join(".env"), dir.path().join(".env")).expect("copy");
        worktree_remove(&root, &at).expect("remove");
        assert!(!wt.exists());
        let kept = std::fs::read_to_string(dir.path().join(".env")).expect("read");
        assert_eq!(kept, "KEY=1\n");
    }

    #[test]
    fn a_very_long_answer_is_whole() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        for number in 0..3_000 {
            let name = format!("{number:04}-été-{}.txt", "n".repeat(100));
            std::fs::write(dir.path().join(name), "").expect("write");
        }
        let state = status(&root).expect("long status");
        assert!(!state.clean);
        assert_eq!(state.changed_files.len(), 3_000);
        assert!(state
            .changed_files
            .iter()
            .all(|f| f.path.ends_with(".txt") && !f.path.contains('\\')));
        let args = ["ls-files", "--others", "-z"];
        assert!(crate::process::is_cut(&git(&root, &args, 30).expect("git")));
        let all = git_all(&root, &args, 30).expect("git");
        assert_eq!(all.split_terminator('\0').count(), 3_000);
        assert!(git_all(&root, &["no-such-command"], 30)
            .expect_err("unknown")
            .contains("no-such-command"));
    }

    #[test]
    fn relative_worktree_paths_live_inside_the_repository() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        // Orchevia's own folder (the test's) must not receive the parent.
        let stray = std::env::current_dir().unwrap().join("wt-rel-parent");
        worktree_add(&root, "wt-rel-parent/wt", Some("rel-branch")).expect("add");
        assert!(dir.path().join("wt-rel-parent/wt/a.txt").exists());
        assert!(!stray.exists());
        worktree_remove(&root, "wt-rel-parent/wt").expect("remove");
        assert!(!dir.path().join("wt-rel-parent/wt").exists());
    }

    #[test]
    fn tilde_worktree_paths_expand_to_home() {
        let home = std::env::var(crate::paths::HOME).unwrap_or_default();
        if !std::path::Path::new(&home).is_absolute() {
            return;
        }
        assert_eq!(
            worktree_path("/repo", "~/wt/x").unwrap(),
            std::path::Path::new(&home).join("wt/x").to_string_lossy()
        );
        assert_eq!(worktree_path("/repo", "/abs/wt").unwrap(), "/abs/wt");
        assert_eq!(
            worktree_path("/repo", "wt").unwrap().replace('\\', "/"),
            "/repo/wt"
        );
        assert!(worktree_path("/repo", "  ").is_err());
    }

    #[test]
    fn invalid_branch_names_rejected() {
        assert!(validate_branch_name("").is_err());
        assert!(validate_branch_name("has space").is_err());
        assert!(validate_branch_name("a..b").is_err());
        assert!(validate_branch_name("-dash").is_err());
        assert!(validate_branch_name("ok/feature-1").is_ok());
    }

    #[test]
    fn branches_lists_current_first() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        let (current, names) = branches(&root).expect("branches");
        assert_eq!(current, "main");
        assert!(names.contains(&"main".to_string()));
        branch_create(&root, "feature-x").expect("create");
        let (current, names) = branches(&root).expect("branches");
        assert_eq!(current, "feature-x");
        assert!(names.contains(&"main".to_string()));
    }

    #[test]
    fn file_diff_is_bounded_and_guarded() {
        let Some(dir) = fresh_repo() else {
            eprintln!("SKIP: git not installed");
            return;
        };
        let root = dir.path().to_string_lossy().into_owned();
        std::fs::write(dir.path().join("a.txt"), "changed\n").expect("write");
        let diff = file_diff(&root, "a.txt", 200).expect("diff");
        assert!(diff.contains("changed") || diff.contains("a.txt") || !diff.is_empty());
        assert!(file_diff(&root, "../escape.txt", 200).is_err());
        assert!(file_diff(&root, "/abs.txt", 200).is_err());
        assert!(file_diff(&root, "   ", 200).is_err());
    }

    #[test]
    fn outside_repo_has_no_root() {
        let dir = tempfile::tempdir().expect("tempdir");
        // Fresh tempdir is not a repo (unless tests run inside one — use a
        // distinctive missing subdir guard instead).
        let missing = dir.path().join("nope").to_string_lossy().into_owned();
        assert!(discover_root(&missing).is_none());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_link_out_of_a_repository_is_outside_it() {
        let repo = tempfile::tempdir().unwrap();
        std::fs::create_dir(repo.path().join(".git")).unwrap();
        let outside = tempfile::tempdir().unwrap();
        let link = repo.path().join("drafts");
        crate::process::test_support::symlink(outside.path(), &link).unwrap();
        assert!(inside_repository(repo.path()));
        assert!(!inside_repository(&link));
    }
}
