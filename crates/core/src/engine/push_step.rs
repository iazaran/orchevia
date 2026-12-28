//! The step that pushes the current branch (v1.3.0).
//!
//! It looks at the server first, and it names the one branch that it sends, so
//! no setting of Git makes it push something else. Nothing here uses force.

use super::pushing::all_refused;
use super::sending::{already, OnGitHub, Sending};
use super::*;
use crate::actions::{Intent, Kind, Look};
use crate::exact::Planned;
use crate::github::GhRunner;
use crate::workflow::GitHubOp;

/// How long the server may take to say what it has.
const PATIENCE_SECS: u64 = 60;
/// The most commits and files that a text names.
const MAX_NAMED: usize = 20;
/// The most commits that the result names for a later approval. With more of
/// them that approval asks again.
const MAX_KEPT: usize = 250;

/// Whether this step pushes.
pub(super) fn pushes(node: &Node) -> bool {
    let op = node.config.github_op.as_ref();
    node.kind == NodeKind::GitHub && matches!(op, Some(GitHubOp::PushBranch { .. }))
}

/// What the server has of a branch.
#[derive(Debug, Default, PartialEq, Eq)]
struct OnServer {
    /// The main branch. `None`: it does not say so, as an empty project has none.
    main: Option<String>,
    main_at: Option<String>,
    at: Option<String>,
}

/// Read what `git ls-remote --symref` prints about HEAD and one branch.
fn on_server(listed: &str, branch: &str) -> OnServer {
    let mut found = OnServer::default();
    let own = format!("refs/heads/{branch}");
    for line in listed.lines() {
        let Some((what, name)) = line.split_once('\t') else {
            continue;
        };
        if name == "HEAD" {
            match what.strip_prefix("ref: refs/heads/") {
                Some(main) => found.main = Some(main.to_string()),
                None => found.main_at = Some(what.to_string()),
            }
        } else if name == own {
            found.at = Some(what.to_string());
        }
    }
    found
}

/// Where Git pushes this branch: the server that the person chose for it, or
/// the only one that there is.
fn server_of(root: &str, branch: &str) -> Result<String, String> {
    let says = |name: &str| {
        let value = crate::git::git(root, &["config", "--get", name], 10).ok()?;
        // A dot is another branch of the same folder.
        Some(value.trim().to_string()).filter(|one| !one.is_empty() && one != ".")
    };
    let chosen = says(&format!("branch.{branch}.pushRemote"))
        .or_else(|| says("remote.pushDefault"))
        .or_else(|| says(&format!("branch.{branch}.remote")));
    if let Some(chosen) = chosen {
        return Ok(chosen);
    }
    let all = crate::git::remotes(root)?;
    match all.as_slice() {
        [] => Err("This project has no server to push to. Connect it first, for example with “gh repo create”.".into()),
        [one] => Ok(one.name.clone()),
        all if all.iter().any(|one| one.name == "origin") => Ok("origin".into()),
        _ => Err(format!(
            "This project has several servers, and Git does not say where the branch {branch} belongs. Push it once yourself, then the step knows it."
        )),
    }
}

/// Where the commits really go, when Git reads from another place. Git can push
/// to several addresses at once, and then a look at one says nothing of the others.
fn address_of(root: &str, server: &str) -> Result<String, String> {
    let args = ["remote", "get-url", "--push", "--all", server];
    let listed = crate::git::git(root, &args, 10).unwrap_or_default();
    let lines = listed.lines().map(str::trim);
    let mut all: Vec<&str> = lines.filter(|url| !url.is_empty()).collect();
    all.dedup();
    match all.as_slice() {
        // The person can also write an address where the name of a server stands.
        [] => Ok(server.to_string()),
        [one] => Ok((*one).to_string()),
        _ => Err(format!(
            "Git pushes to several addresses at once for the server {server}. This step only pushes to one, so that it can look there first. Nothing was pushed."
        )),
    }
}

/// Who owns the project that the current branch is pushed to.
pub(super) fn owner_of(root: &str) -> Option<String> {
    let server = server_of(root, &crate::git::current_branch(root).ok()?).ok()?;
    let project = crate::github::project_at(&address_of(root, &server).ok()?)?;
    let (owner, _) = project.split_once('/')?;
    Some(owner.to_string())
}

fn ask_server(
    root: &str,
    (server, address): (&str, &str),
    branch: &str,
) -> Result<OnServer, String> {
    let name = format!("refs/heads/{branch}");
    let args = ["ls-remote", "--symref", "--", address, "HEAD", &name];
    match crate::git::git(root, &args, PATIENCE_SECS) {
        Ok(listed) => Ok(on_server(&listed, branch)),
        Err(problem) => Err(format!(
            "The server {server} did not say what it has: {}",
            without_sign_in(&problem)
        )),
    }
}

/// An address can have a password in it: `https://name:secret@host/`.
fn without_sign_in(text: &str) -> String {
    let mut parts = text.split("://");
    let mut clean = parts.next().unwrap_or("").to_string();
    for part in parts {
        let end = part.find(|c: char| c == '/' || c.is_whitespace());
        let (host, rest) = part.split_at(end.unwrap_or(part.len()));
        let host = host.rsplit_once('@').map_or(host, |(_, host)| host);
        clean.push_str("://");
        clean.push_str(host);
        clean.push_str(rest);
    }
    clean
}

/// A push that can be done.
struct Push {
    branch: String,
    server: String,
    address: String,
    /// The commit that goes out.
    head: String,
    /// The new commits with the first line of each, the newest first. At least
    /// the one of `head`.
    commits: Vec<(String, String)>,
    /// The server has this commit already.
    is_there: bool,
    /// Git does not know yet that the branch belongs to this one on the server.
    is_new: bool,
}

impl Push {
    /// Look at the folder and at the server. An error says what is in the way.
    fn look(root: &str, allow_main: bool) -> Result<Self, String> {
        let head = crate::git::head_sha(root)
            .map_err(|_| "This project has no commit yet, so there is nothing to push.")?;
        let state = crate::git::status(root)?;
        let branch = crate::git::current_branch(root)?;
        if branch == "HEAD" {
            return Err("The folder is not on a branch, so there is nothing to push. Switch to a branch first.".into());
        }
        if !state.clean {
            let files = state.changed_files.iter().map(|file| file.path.as_str());
            return Err(format!(
                "Some changes are not in a commit yet: {}. Commit them, or take them out of the folder. Nothing was pushed.",
                shortly(files.collect())
            ));
        }
        let server = server_of(root, &branch)?;
        let address = address_of(root, &server)?;
        let there = ask_server(root, (&server, &address), &branch)?;
        let is_main = match &there.main {
            Some(main) => *main == branch,
            None => matches!(branch.as_str(), "main" | "master"),
        };
        if is_main && !allow_main {
            return Err(format!(
                "The folder is on {branch}, the main branch of the project. Make another branch for the changes, or allow this in the step. Nothing was pushed."
            ));
        }
        let is_there = there.at.as_deref() == Some(head.as_str());
        if let Some(at) = there.at.as_deref().filter(|_| !is_there) {
            if !crate::git::is_ancestor(root, at, &head) {
                return Err(format!(
                    "The branch {branch} on the server has commits that this folder does not have. Get them first, for example with “git pull”. Orchevia never writes over them, so nothing was pushed."
                ));
            }
        }
        let is_on_main = |main: &String| crate::git::is_ancestor(root, &head, main);
        if there.at.is_none() && there.main_at.as_ref().is_some_and(is_on_main) {
            return Err(format!(
                "There is nothing to push: the branch {branch} has no commits of its own."
            ));
        }
        let known = [&there.at, &there.main_at];
        let known = known.into_iter().flatten();
        let known: Vec<String> = known
            .filter(|sha| crate::git::commit_of(root, sha).is_ok())
            .map(|sha| format!("^{sha}"))
            .collect();
        let log = |more: &[&str]| {
            let args = [&["log", "--format=%H%x09%h %s"], more].concat();
            let listed = crate::git::git(root, &args, 10).unwrap_or_default();
            let lines = listed.lines().filter_map(|line| line.split_once('\t'));
            let lines = lines.map(|(id, line)| (id.to_string(), line.to_string()));
            lines.collect::<Vec<_>>()
        };
        let fetched = format!("--remotes={server}");
        let mut args = vec!["--max-count=1000", "HEAD"];
        args.extend(known.iter().map(String::as_str));
        args.extend(["--not", &fetched]);
        let mut commits = log(&args);
        if commits.is_empty() {
            commits = log(&["--max-count=1", "HEAD"]);
        }
        let says = |name: &str| {
            let name = format!("branch.{branch}.{name}");
            let value = crate::git::git(root, &["config", "--get", &name], 10);
            value.map(|value| value.trim().to_string()).ok()
        };
        // A branch that was made from the main one can still belong to that. A
        // person who pushes to another server than they read from wants it so.
        let is_new = says("merge").is_none_or(|merge| {
            merge != format!("refs/heads/{branch}") && says("remote").as_deref() == Some(&*server)
        });
        Ok(Self {
            is_new,
            branch,
            server,
            address,
            head,
            commits,
            is_there,
        })
    }

    fn planned(&self, root: &str) -> Planned {
        let project = crate::github::project_at(&self.address)
            .unwrap_or_else(|| crate::github::project_name(root));
        let (branch, address) = (&self.branch, without_sign_in(&self.address));
        let lines = self.commits.iter().map(|(_, line)| line.clone());
        let mut content: Vec<String> = lines.take(MAX_NAMED).collect();
        let more = self.commits.len() - content.len();
        if more > 0 {
            content.push(format!("… and {more} more"));
        }
        Planned {
            does: format!("Push the branch {branch}"),
            target: format!("Branch {branch} of {project}"),
            place: format!("{branch}:{}:{address}", self.server),
            content: content.join("\n"),
            revision: self.head.clone(),
            editable: false,
            limits: if self.is_there {
                vec!["The server has the newest commit already.".into()]
            } else {
                Vec::new()
            },
            ..Planned::new(Kind::PullRequest)
        }
    }

    /// Only the commit that was looked at goes out, whatever came after it.
    fn send(&self, root: &str, timeout_secs: u64) -> Result<(), String> {
        let refs = format!("{}:refs/heads/{}", self.head, self.branch);
        let args = [
            "push",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            &self.server,
            &refs,
        ];
        let sent = crate::git::git(root, &args, timeout_secs);
        sent.map_err(|problem| {
            let problem = without_sign_in(&problem);
            if all_refused(&problem) && problem.contains("! [rejected]") {
                return format!(
                    "The branch {} on the server got new commits at this moment. Get them first, for example with “git pull”. Nothing was pushed.\n{problem}",
                    self.branch
                );
            }
            problem
        })?;
        // Only a name can be written down as the place of a branch.
        let is_name = |one: &crate::git::RemoteInfo| one.name == self.server;
        let remotes = crate::git::remotes(root).unwrap_or_default();
        if self.is_new && remotes.iter().any(is_name) {
            // The commit is there, so a problem with this is no failed push.
            let (branch, there) = (&self.branch, format!("refs/heads/{}", self.branch));
            for (name, value) in [("remote", &self.server), ("merge", &there)] {
                let name = format!("branch.{branch}.{name}");
                let _ = crate::git::git(root, &["config", &name, value], 10);
            }
        }
        Ok(())
    }
}

fn shortly(mut names: Vec<&str>) -> String {
    let more = names.len().saturating_sub(MAX_NAMED);
    names.truncate(MAX_NAMED);
    let names = names.join(", ");
    match more {
        0 => names,
        more => format!("{names} and {more} more"),
    }
}

/// What the step is about to do, for an approval.
pub(super) fn plan(root: &str, allow_main: bool) -> Result<Planned, String> {
    Ok(Push::look(root, allow_main)?.planned(root))
}

/// The same for the record: each commit is a push of its own, and the names of
/// the others can change with what the server has.
pub(super) fn intent(planned: &Planned) -> Intent {
    Intent {
        part: planned.revision.clone(),
        revision: planned.revision.clone(),
        content: planned.content.lines().next().unwrap_or("").into(),
        ..exact::in_words(planned)
    }
}

/// Whether the server has this commit on the current branch now.
pub(super) fn look(root: &str, commit: &str) -> Look {
    let seen = || {
        let branch = crate::git::current_branch(root)?;
        let server = server_of(root, &branch)?;
        ask_server(root, (&server, &address_of(root, &server)?), &branch)
    };
    match seen() {
        Ok(there) => match there.at {
            // Somebody can have pushed more on top of it.
            Some(at) if at == commit || crate::git::is_ancestor(root, commit, &at) => Look::There {
                id: String::new(),
                url: String::new(),
            },
            _ => Look::NotThere,
        },
        Err(_) => Look::unsure("The server did not answer."),
    }
}

/// The page of the branch, for a project on github.com.
fn page_of(address: &str, branch: &str) -> String {
    let is_plain = |c: char| c.is_ascii_alphanumeric() || "-_./".contains(c);
    match crate::github::project_at(address) {
        Some(project) if address.contains("github.com") && branch.chars().all(is_plain) => {
            format!("https://github.com/{project}/tree/{branch}")
        }
        _ => String::new(),
    }
}

/// Push the branch: what the step says, its data, and a note.
pub(super) fn run(
    sending: &Sending,
    op: &GitHubOp,
    root: &str,
    runner: &GhRunner,
) -> Result<(String, String, String), String> {
    let GitHubOp::PushBranch { allow_main } = op else {
        return Err("This step does not push.".into());
    };
    let push = Push::look(root, *allow_main)?;
    let planned = push.planned(root);
    if !sending.agrees(&planned) {
        return Err(format!(
            "The branch {} or its server changed right after your yes, so nothing was pushed. Go on with the run to look at it again.",
            push.branch
        ));
    }
    let intent = intent(&planned);
    let page = page_of(&push.address, &push.branch);
    let about = |pushed: &[(String, String)]| {
        let pushed = pushed.iter().take(MAX_KEPT).map(|(id, _)| id);
        serde_json::json!({
            "op": "pushBranch",
            "branch": push.branch,
            "commit": push.head,
            "pushed": pushed.collect::<Vec<_>>(),
        })
        .to_string()
    };
    // The branch is as it should be, so a round of a loop that changed no code
    // goes on. A try before this one that did it has a line.
    if push.is_there && !sending.has_line(&intent.part)? {
        let short: String = push.head.chars().take(10).collect();
        let text = format!(
            "Nothing new to push: the server has the newest commit of {} already, {short}.\n{page}\n",
            push.branch
        );
        return Ok((text, about(&[]), String::new()));
    }
    let done = sending::once(
        sending,
        &sending::Trace::new(sending, (runner, root, op), &intent.target, ""),
        (Kind::PullRequest, intent.clone()),
        || {
            push.send(root, runner.timeout_secs)?;
            Ok(((), String::new(), page.clone()))
        },
    )?;
    let note = match done {
        OnGitHub::Done(..) => String::new(),
        OnGitHub::There(action) => already(&action),
    };
    let short: String = push.head.chars().take(10).collect();
    let (branch, server) = (&push.branch, without_sign_in(&push.server));
    let what = match push.commits.len() {
        _ if !note.is_empty() => {
            format!("The newest commit of {branch}, {short}, is on {server} already.")
        }
        1 => format!("1 commit of {branch} pushed to {server}: {short}."),
        many => format!("{many} commits of {branch} pushed to {server}. The newest is {short}."),
    };
    let text = format!("{what}\n{page}\n");
    Ok((text, about(&push.commits), note))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_says_its_main_branch_and_the_commit_of_one() {
        let listed = "ref: refs/heads/trunk\tHEAD\naaa\tHEAD\nbbb\trefs/heads/fix\nccc\trefs/heads/x/refs/heads/fix\n";
        let found = on_server(listed, "fix");
        assert_eq!(found.main.as_deref(), Some("trunk"));
        assert_eq!(found.main_at.as_deref(), Some("aaa"));
        assert_eq!(found.at.as_deref(), Some("bbb"));
        assert_eq!(on_server("", "fix"), OnServer::default());
    }

    #[test]
    fn a_commit_that_came_after_the_look_is_not_pushed() {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("shop");
        std::fs::create_dir(&root).unwrap();
        let root = root.to_str().unwrap();
        let git = |args: &[&str]| crate::git::git(root, args, 30).unwrap();
        let commit = |words: &str| {
            let who = ["-c", "user.name=Ana", "-c", "user.email=ana@example.com"];
            let what = ["commit", "-q", "--allow-empty", "-m", words];
            git(&[&who[..], &what[..]].concat());
        };
        git(&["init", "-q", "--bare", "../server.git"]);
        git(&["init", "-q", "-b", "fix"]);
        git(&["remote", "add", "origin", "../server.git"]);
        commit("Seen");
        let push = Push::look(root, false).unwrap();
        commit("Not seen");
        push.send(root, 30).unwrap();
        let there = git(&["ls-remote", "origin", "refs/heads/fix"]);
        assert!(there.starts_with(&push.head), "{there}");
        assert_eq!(git(&["config", "branch.fix.remote"]).trim(), "origin");
        assert_eq!(
            git(&["config", "branch.fix.merge"]).trim(),
            "refs/heads/fix"
        );
    }

    #[test]
    fn a_password_in_an_address_is_not_shown() {
        assert_eq!(
            without_sign_in("fatal: unable to access 'https://me:secret@example.com/a.git/': no"),
            "fatal: unable to access 'https://example.com/a.git/': no"
        );
        assert_eq!(without_sign_in("plain a@b text"), "plain a@b text");
    }
}
