//! The newest state of a branch on the server (v1.3.0), for a run whose own
//! copy starts there (`defaults.worktreeFresh`, see `worktree.rs`).
//!
//! In the repository of the person only Git's note of that branch on the
//! server changes (`refs/remotes/…`), as with every `git fetch`. Their own
//! branches, files and checkout stay as they are, also when the settings of
//! the remote would write to them. Git never asks anything here: it signs in
//! with what this computer has, or it fails.

use crate::process::{run_prepared, CommandObserver, CommandSpec};
use crate::workflow::{GitOp, NodeKind, Workflow};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

/// The server answers a question about its branches at once. One that wants a
/// person to do something first gets no longer than this.
const ASK_SECS: u64 = 60;
/// A large repository takes a while to fetch.
const FETCH_SECS: u64 = 900;

/// Why there is no newest state.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Missing {
    /// The person stopped the run.
    Cancelled,
    Because(String),
}

/// The branch that the person chose, else `None`: the main branch of the
/// server. A branch that a step makes is not on the server yet.
pub(crate) fn chosen_branch(workflow: &Workflow) -> Option<&str> {
    let chosen = workflow.defaults.as_ref()?.branch.as_deref()?.trim();
    let made = |name: &str| name.trim().is_empty() || name.trim() == chosen;
    let made_here = workflow.nodes.iter().any(|node| {
        node.kind == NodeKind::Git
            && matches!(&node.config.git_op, Some(GitOp::BranchCreate { name }) if made(name))
    });
    (!chosen.is_empty() && !made_here).then_some(chosen)
}

/// The remote that has the branch: the one that Git notes for it, else
/// `origin`, else the only one.
pub(crate) fn remote(repo: &str, branch: Option<&str>) -> Result<String, String> {
    let names = crate::git::git(repo, &["remote"], 10)?;
    let names: Vec<&str> = names.lines().map(str::trim).collect();
    let noted = branch.and_then(|branch| {
        let key = format!("branch.{branch}.remote");
        crate::git::git(repo, &["config", "--get", &key], 10).ok()
    });
    let noted = noted.as_deref().map(str::trim);
    let found = noted
        .filter(|name| names.contains(name))
        .or_else(|| names.contains(&"origin").then_some("origin"))
        .or(match names[..] {
            [only] => Some(only),
            _ => None,
        });
    found.map(String::from).ok_or_else(|| match names[..] {
        [] => format!(
            "The project {repo} has no server (Git calls it a remote), so a run cannot start from the newest state on the server. Add one, or turn off “Start from the newest state on the server” in the settings of the workflow."
        ),
        _ => format!(
            "The project {repo} has several servers ({}), and none of them is called origin. Choose a branch that belongs to one of them in the settings of the workflow.",
            names.join(", ")
        ),
    })
}

// Two fetches can race writing the same loose object on Windows, before
// either has updated the remote ref. Linked worktrees share these files.
static FETCHING: Mutex<Vec<Option<PathBuf>>> = Mutex::new(Vec::new());

// The Git directory can have a name we cannot represent as text. If we
// cannot identify the object directory, let this fetch run on its own.
fn object_dir(repo: &str, cancelled: &AtomicBool) -> Option<PathBuf> {
    let dir = git(repo, &["rev-parse", "--git-path", "objects"], 10, cancelled).ok()?;
    let dir = dir.trim_end_matches(['\r', '\n']);
    if dir.is_empty() || dir.contains('\u{fffd}') {
        return None;
    }
    crate::paths::real(Path::new(repo).join(dir)).ok()
}

struct FetchGuard(Option<PathBuf>);

impl FetchGuard {
    fn claim(objects: Option<&Path>) -> Option<Self> {
        let mut busy = FETCHING.lock().unwrap_or_else(|e| e.into_inner());
        if busy
            .iter()
            .any(|dir| objects.is_none() || dir.is_none() || dir.as_deref() == objects)
        {
            return None;
        }
        let key = objects.map(Path::to_owned);
        busy.push(key.clone());
        Some(Self(key))
    }

    fn wait(repo: &str, cancelled: &AtomicBool) -> Result<Self, Missing> {
        let objects = object_dir(repo, cancelled);
        while !cancelled.load(Ordering::SeqCst) {
            if let Some(guard) = Self::claim(objects.as_deref()) {
                return Ok(guard);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Err(Missing::Cancelled)
    }
}

impl Drop for FetchGuard {
    fn drop(&mut self) {
        let mut busy = FETCHING.lock().unwrap_or_else(|e| e.into_inner());
        busy.retain(|dir| dir != &self.0);
    }
}

/// Fetch the branch and return its newest commit.
pub(crate) fn fetch(
    repo: &str,
    branch: Option<&str>,
    cancelled: &AtomicBool,
) -> Result<String, Missing> {
    let remote = remote(repo, branch).map_err(Missing::Because)?;
    let failed = |problem: String| {
        Missing::Because(format!(
            "Orchevia could not get the newest state from the server ({remote}): {problem} The run stopped before its first step. Check the connection, and that “git fetch” works in a terminal without a question. Or turn off “Start from the newest state on the server” in the settings of the workflow."
        ))
    };
    let ask = |args: &[&str], limit: u64| match git(repo, args, limit, cancelled) {
        Err(_) if cancelled.load(Ordering::SeqCst) => Err(None),
        answer => answer.map_err(Some),
    };
    let or_failed = |problem: Option<String>| problem.map_or(Missing::Cancelled, failed);

    let wanted = branch.map(|branch| format!("refs/heads/{branch}"));
    let mut question = vec!["ls-remote", "--symref", "--", &remote, "HEAD"];
    question.extend(wanted.as_deref());
    // Ask after waiting. The server and the local ref can both move meanwhile.
    let _fetch = FetchGuard::wait(repo, cancelled)?;
    let answer = ask(&question, ASK_SECS).map_err(or_failed)?;
    let (name, there) = match &wanted {
        Some(name) => (name.clone(), commit_in(&answer, name)),
        None => {
            let main = answer.lines().find_map(|line| {
                let name = line.strip_prefix("ref: ")?.strip_suffix("\tHEAD")?;
                name.starts_with("refs/heads/").then(|| name.to_string())
            });
            let main = main.ok_or_else(|| {
                Missing::Because(format!(
                    "The server ({remote}) does not say which branch is its main one. Choose a branch in the settings of the workflow."
                ))
            })?;
            (main, commit_in(&answer, "HEAD"))
        }
    };
    let short = name.trim_start_matches("refs/heads/");
    let there = there.ok_or_else(|| {
        Missing::Because(format!(
            "The server ({remote}) has no branch “{short}”. Choose one that is there in the settings of the workflow, or none to start from its main branch."
        ))
    })?;

    let note = format!("refs/remotes/{remote}/{short}");
    let noted = || crate::git::commit_of(repo, &note);
    if noted().as_ref() == Ok(&there) {
        return Ok(there);
    }
    let what = format!("+{name}:{note}");
    let get = |quietly: Option<&'static str>| {
        let mut args = vec![
            "fetch",
            "--no-tags",
            "--no-prune",
            "--no-recurse-submodules",
        ];
        args.extend(quietly);
        // Only what stands here, not what the remote is set to write.
        args.extend(["--refmap=", "--", &remote, &what]);
        ask(&args, FETCH_SECS)
    };
    // The person may still want what they fetched last (`FETCH_HEAD`).
    let quietly = "--no-write-fetch-head";
    let fetched = match get(Some(quietly)) {
        // Git before 2.29.
        Err(Some(problem)) if problem.contains(quietly.trim_start_matches('-')) => get(None),
        fetched => fetched,
    };
    match (fetched, noted()) {
        (Ok(_), Ok(commit)) => Ok(commit),
        // Another run or program fetched the same at this moment.
        (Err(Some(_)), Ok(commit)) if commit == there => Ok(commit),
        (Err(problem), _) => Err(or_failed(problem)),
        (Ok(_), Err(problem)) => Err(failed(problem)),
    }
}

fn commit_in(answer: &str, name: &str) -> Option<String> {
    let mut lines = answer.lines().filter_map(|line| line.split_once('\t'));
    let (commit, _) = lines.find(|(commit, of)| *of == name && !commit.starts_with("ref: "))?;
    Some(commit.to_string())
}

/// Git, without any way to ask a person.
fn git(repo: &str, args: &[&str], limit: u64, cancelled: &AtomicBool) -> Result<String, String> {
    let spec = CommandSpec {
        executable: "git".into(),
        args: args.iter().map(|arg| (*arg).to_string()).collect(),
        working_dir: Some(repo.to_string()),
        stdin: None,
    };
    let ssh = if args.first() == Some(&"rev-parse") {
        None
    } else {
        ssh_without_questions(repo)
    };
    let observer = CommandObserver {
        grace: None,
        cancel: cancelled,
        activity: &|| {},
    };
    let done = run_prepared(
        &spec,
        Some(Duration::from_secs(limit)),
        Some(observer),
        |cmd| {
            cmd.env("GIT_TERMINAL_PROMPT", "0")
                // Empty: no program that opens a window for the question.
                .env("GIT_ASKPASS", "")
                .env("SSH_ASKPASS_REQUIRE", "never")
                .env("GCM_INTERACTIVE", "never");
            if let Some(ssh) = &ssh {
                cmd.env("GIT_SSH_COMMAND", ssh);
            }
        },
    )
    .map_err(|error| format!("{error}."))?;
    if done.timed_out {
        return Err("It did not answer in time.".into());
    }
    if done.exit_code == Some(0) {
        return Ok(done.stdout);
    }
    Err(said(&done.stderr))
}

/// The SSH command that Git would use, told not to ask. Another program than
/// `ssh` does not know these options and stays as it is.
fn ssh_without_questions(repo: &str) -> Option<String> {
    let filled = |text: String| Some(text.trim().to_string()).filter(|text| !text.is_empty());
    let own = std::env::var("GIT_SSH_COMMAND")
        .ok()
        .and_then(filled)
        .or_else(|| {
            let args = ["config", "--get", "core.sshCommand"];
            crate::git::git(repo, &args, 10).ok().and_then(filled)
        });
    if own.is_none() && std::env::var_os("GIT_SSH").is_some() {
        return None;
    }
    let command = own.unwrap_or_else(|| "ssh".into());
    let program = match command.strip_prefix(['"', '\'']) {
        Some(quoted) => quoted.split(['"', '\'']).next(),
        None => command.split_whitespace().next(),
    }?;
    let name = program.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    matches!(name.as_str(), "ssh" | "ssh.exe")
        .then(|| format!("{command} -oBatchMode=yes -oConnectTimeout=30"))
}

/// What Git said, in one line and without a password in an address.
fn said(errors: &str) -> String {
    let lines = errors.lines().map(str::trim);
    let lines = lines.filter(|line| !line.is_empty() && !line.starts_with("hint:"));
    let text = lines.take(4).collect::<Vec<_>>().join(" ");
    let words = text.split(' ').map(|word| {
        let hidden = word.split_once("://").and_then(|(scheme, rest)| {
            let host = rest.split('/').next()?;
            let (_, after) = host.rsplit_once('@')?;
            Some(format!("{scheme}://{after}{}", &rest[host.len()..]))
        });
        hidden.unwrap_or_else(|| word.to_string())
    });
    let text: String = words.collect::<Vec<_>>().join(" ");
    let text: String = text.chars().take(600).collect();
    match text.is_empty() {
        true => "Git did not say why.".into(),
        false if text.ends_with('.') => text,
        false => format!("{text}."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_worktrees_take_turns_but_other_projects_do_not_wait() {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().to_str().unwrap();
        let run = |args: &[&str]| crate::git::git(repo, args, 30).unwrap();
        run(&["init", "-q"]);
        run(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "one",
            "--allow-empty",
        ]);
        run(&["worktree", "add", "-q", "--detach", "linked", "HEAD"]);
        run(&["init", "-q", "other"]);
        let go = AtomicBool::new(false);
        let objects = object_dir(repo, &go).unwrap();
        let sibling =
            |name: &str| object_dir(root.path().join(name).to_str().unwrap(), &go).unwrap();
        let linked = sibling("linked");
        let first = FetchGuard::claim(Some(&objects)).unwrap();
        assert!(FetchGuard::claim(Some(&linked)).is_none());
        assert!(FetchGuard::claim(None).is_none());
        assert!(FetchGuard::claim(Some(&sibling("other"))).is_some());
        assert!(matches!(
            FetchGuard::wait(repo, &AtomicBool::new(true)),
            Err(Missing::Cancelled)
        ));
        drop(first);
        assert!(FetchGuard::claim(Some(&linked)).is_some());
    }

    #[test]
    fn what_git_said_is_one_line_without_a_password() {
        assert_eq!(
            said("hint: x\nfatal: unable to access 'https://sam:secret@example.test/app.git/': no route\n\n"),
            "fatal: unable to access 'https://example.test/app.git/': no route."
        );
        assert_eq!(said("No access.\nTry again.\n"), "No access. Try again.");
        assert_eq!(said(" \n"), "Git did not say why.");
    }
}
