//! GitHub integration via the local `gh` CLI (Milestone 4).
//!
//! Orchevia never talks to github.com directly here: every operation shells
//! out to `gh` (argv, no shell) using the user's own authentication. Tokens
//! are never read, displayed, or persisted — `gh auth status` output is
//! reduced to a boolean + username. `--json` outputs are parsed tolerantly
//! (unknown fields ignored) into normalized structs.
//!
//! The executable is configurable ([`GhRunner`]) so tests point at fixture
//! scripts instead of real `gh` + network.

use crate::process::{run_command, CommandSpec, ProcessResult};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub authenticated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoIdentity {
    pub owner: String,
    pub repo: String,
    pub host: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: String,
    pub head_branch: String,
    pub base_branch: String,
    pub head_sha: String,
    pub url: String,
    pub is_draft: bool,
    #[serde(default)]
    pub review_requests: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFileMeta {
    pub path: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckStatus {
    pub name: String,
    pub state: String,
    pub conclusion: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrComment {
    /// GitHub's own id. Only watchers need it.
    #[serde(skip)]
    pub id: String,
    pub author: String,
    pub body: String,
    pub path: String,
    pub line: i64,
    pub created_at: String,
    /// Heuristic source: "coderabbit", "github-review", "comment", ...
    pub source: String,
}

#[derive(Debug, Clone)]
pub struct GhRunner {
    pub executable: String,
    pub timeout_secs: u64,
}

impl Default for GhRunner {
    fn default() -> Self {
        Self {
            executable: default_executable(),
            timeout_secs: 30,
        }
    }
}

/// Binary used for GitHub operations. `ORCHEVIA_GH_BIN` overrides it — a
/// documented test hook so fixture scripts stand in for `gh` without
/// touching the process PATH.
pub fn default_executable() -> String {
    std::env::var("ORCHEVIA_GH_BIN").unwrap_or_else(|_| "gh".to_string())
}

/// Whether the GitHub CLI resolves (honors the test override).
pub fn cli_available() -> bool {
    let exe = default_executable();
    if exe.contains('/') || (cfg!(windows) && exe.contains('\\')) {
        return std::path::Path::new(&exe).is_file();
    }
    crate::tools::find_executable(&exe).is_some()
}

/// Process-global lock for tests that mutate `ORCHEVIA_GH_BIN`: the key is
/// shared process state, so holders must serialize (parallel test threads).
/// A test that failed while holding it does not fail the others.
#[cfg(test)]
pub fn gh_bin_test_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl GhRunner {
    pub(crate) fn run(&self, cwd: &str, args: &[&str]) -> Result<String, String> {
        let result = self.run_result(cwd, args)?;
        if result.exit_code == Some(0) {
            Ok(result.stdout)
        } else {
            OkDenied::redact(&result.stdout, result.stderr.trim())
        }
    }

    fn run_result(&self, cwd: &str, args: &[&str]) -> Result<ProcessResult, String> {
        if !crate::paths::is_folder(cwd) {
            return Err(format!("Directory does not exist: {cwd}"));
        }
        let spec = CommandSpec {
            executable: self.executable.clone(),
            args: args.iter().map(|s| (*s).to_string()).collect(),
            working_dir: Some(cwd.to_string()),
            stdin: None,
        };
        run_command(&spec, Some(Duration::from_secs(self.timeout_secs)))
            .map_err(|e| format!("Failed to run '{}': {e}", self.executable))
    }
}

/// Whether what `gh` says about a problem will be the same in a minute: it is
/// not signed in or not installed, or GitHub does not have what is asked for.
pub(crate) fn stays(problem: &str) -> bool {
    [
        "gh auth login",
        "authentication required",
        "HTTP 401",
        "Bad credentials",
        "HTTP 404",
        "Could not resolve to a",
        "no git remotes found",
        "not a git repository",
        "Failed to run",
        "Directory does not exist",
    ]
    .iter()
    .any(|words| problem.contains(words))
}

/// Error path that redacts anything token-shaped before surfacing.
struct OkDenied;
impl OkDenied {
    fn redact<T>(_stdout: &str, stderr: &str) -> Result<T, String> {
        // Never surface long hex runs (possible tokens) from CLI errors.
        let mut scrubbed = String::with_capacity(stderr.len());
        let mut run = String::new();
        let flush_run = |run: &mut String, out: &mut String| {
            if run.len() > 20 {
                out.push_str("[redacted]");
            } else {
                out.push_str(run);
            }
            run.clear();
        };
        for ch in stderr.chars() {
            if ch.is_ascii_hexdigit() {
                run.push(ch);
            } else {
                flush_run(&mut run, &mut scrubbed);
                scrubbed.push(ch);
            }
        }
        flush_run(&mut run, &mut scrubbed);
        Err(scrubbed
            .chars()
            .take(2000)
            .collect::<String>()
            .trim()
            .to_string())
    }
}

/// Authentication status without exposing tokens.
pub fn auth_status(runner: &GhRunner) -> AuthStatus {
    match runner.run_result(&std::env::temp_dir().to_string_lossy(), &["auth", "status"]) {
        // Older gh prints the status on stderr.
        Ok(result) if result.exit_code == Some(0) => AuthStatus {
            authenticated: true,
            user: auth_user(&format!("{}\n{}", result.stdout, result.stderr)),
        },
        Ok(_) => AuthStatus {
            authenticated: false,
            user: None,
        },
        Err(_) => AuthStatus {
            authenticated: false,
            user: None,
        },
    }
}

/// The account name in `gh auth status` output: "Logged in to github.com
/// account alice (keyring)", or "… as alice (oauth_token)" from older gh.
fn auth_user(out: &str) -> Option<String> {
    out.lines()
        .find_map(|line| {
            // ASCII lowercasing keeps byte offsets, so `at` indexes `line`.
            let lower = line.to_ascii_lowercase();
            let (at, marker) = ["account ", " as "]
                .iter()
                .find_map(|marker| lower.find(marker).map(|at| (at, marker.len())))?;
            line[at + marker..]
                .split_whitespace()
                .next()
                .map(str::to_string)
        })
        .filter(|u| !u.is_empty() && u.len() <= 100)
}

pub fn repo_identity(runner: &GhRunner, cwd: &str) -> Result<RepoIdentity, String> {
    let out = runner.run(
        cwd,
        &[
            "repo",
            "view",
            "--json",
            "nameWithOwner,owner,name",
            "--jq",
            ".",
        ],
    )?;
    // Prefer structured parse; fall back to owner/repo split.
    let value: serde_json::Value = serde_json::from_str(&out)
        .map_err(|_| "Cannot parse `gh repo view` output.".to_string())?;
    let nwo = value
        .get("nameWithOwner")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let (owner, repo) = nwo.split_once('/').unwrap_or(("", ""));
    if owner.is_empty() || repo.is_empty() {
        return Err("Not a GitHub repository (no owner/repo).".to_string());
    }
    Ok(RepoIdentity {
        owner: owner.to_string(),
        repo: repo.to_string(),
        host: "github.com".to_string(),
    })
}

fn normalize_pr(value: &serde_json::Value) -> Option<PullRequest> {
    Some(PullRequest {
        number: value.get("number")?.as_u64()?,
        title: value
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        state: value
            .get("state")
            .and_then(|v| v.as_str())
            .unwrap_or("open")
            .to_string(),
        author: value
            .get("author")
            .and_then(|v| v.get("login"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        head_branch: value
            .get("headRefName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        base_branch: value
            .get("baseRefName")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        head_sha: value
            .get("headRefOid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        url: value
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        is_draft: value
            .get("isDraft")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        review_requests: value
            .get("reviewRequests")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|r| r.get("login").and_then(|v| v.as_str()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        labels: value
            .get("labels")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|l| l.get("name").and_then(|v| v.as_str()).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
    })
}

const PR_FIELDS: &str = "number,title,state,author,headRefName,baseRefName,headRefOid,url,isDraft,reviewRequests,labels";

/// Open PRs (optionally filtered by state).
pub fn list_prs(runner: &GhRunner, cwd: &str, state: &str) -> Result<Vec<PullRequest>, String> {
    let out = runner.run(
        cwd,
        &[
            "pr", "list", "--state", state, "--json", PR_FIELDS, "--limit", "50",
        ],
    )?;
    let values: serde_json::Value =
        serde_json::from_str(&out).map_err(|_| "Cannot parse `gh pr list` output.".to_string())?;
    Ok(values
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(normalize_pr)
        .collect())
}

/// The signed-in person's own open PRs. Drafts count: their checks run too.
pub fn list_own_prs(runner: &GhRunner, cwd: &str) -> Result<Vec<PullRequest>, String> {
    let out = runner.run(
        cwd,
        &[
            "pr", "list", "--state", "open", "--author", "@me", "--json", PR_FIELDS, "--limit",
            "50",
        ],
    )?;
    let values: Vec<serde_json::Value> =
        serde_json::from_str(&out).map_err(|_| "Cannot parse your open PRs.".to_string())?;
    Ok(values.iter().filter_map(normalize_pr).collect())
}

/// GitHub applies the authenticated user's requested-review scope, including
/// team requests. Scope the query before the result limit so unrelated PRs
/// cannot hide requested reviews on busy repositories.
pub fn list_requested_reviews(runner: &GhRunner, cwd: &str) -> Result<Vec<PullRequest>, String> {
    let out = runner.run(
        cwd,
        &[
            "pr",
            "list",
            "--state",
            "open",
            "--search",
            "review-requested:@me -author:@me",
            "--json",
            PR_FIELDS,
            "--limit",
            "50",
        ],
    )?;
    let values: Vec<serde_json::Value> = serde_json::from_str(&out)
        .map_err(|_| "Cannot parse requested-review PR list.".to_string())?;
    Ok(values.iter().filter_map(normalize_pr).collect())
}

pub fn pr_details(runner: &GhRunner, cwd: &str, number: u64) -> Result<PullRequest, String> {
    let num = number.to_string();
    let out = runner.run(cwd, &["pr", "view", &num, "--json", PR_FIELDS])?;
    let value: serde_json::Value =
        serde_json::from_str(&out).map_err(|_| "Cannot parse `gh pr view` output.".to_string())?;
    normalize_pr(&value).ok_or_else(|| format!("PR #{number} not found."))
}

/// PR for the current branch (empty when none).
pub fn pr_for_branch(runner: &GhRunner, cwd: &str) -> Result<Option<PullRequest>, String> {
    let branch = crate::git::current_branch(cwd).unwrap_or_default();
    let prs = list_prs(runner, cwd, "open")?;
    Ok(prs.into_iter().find(|pr| pr.head_branch == branch))
}

/// The open pull request of the current branch, also in a project with many
/// others. A fork of somebody else can have a branch with the same name. So it
/// has to come from `owner`, where this branch is pushed to, or have the commit
/// of this folder. The outer error is a look at GitHub that failed. The inner one
/// is an answer, and the next look would find the same.
pub(crate) fn own_pr(
    runner: &GhRunner,
    cwd: &str,
    owner: Option<&str>,
) -> Result<Result<PullRequest, String>, String> {
    let here =
        crate::git::current_branch(cwd).and_then(|branch| Ok((branch, crate::git::head_sha(cwd)?)));
    let (branch, head) = match here {
        Ok(here) => here,
        Err(problem) => return Ok(Err(problem)),
    };
    if branch == "HEAD" {
        return Ok(Err("The folder is not on a branch, so nobody can tell which pull request is meant. Write its number in the step.".into()));
    }
    let fields = format!("{PR_FIELDS},headRepositoryOwner");
    let out = runner.run(
        cwd,
        &[
            "pr", "list", "--head", &branch, "--state", "open", "--json", &fields, "--limit", "50",
        ],
    )?;
    let values: Vec<serde_json::Value> =
        serde_json::from_str(&out).map_err(|_| "Cannot parse `gh pr list` output.".to_string())?;
    let (mut ours, mut same) = (Vec::new(), Vec::new());
    for value in &values {
        let Some(pr) = normalize_pr(value).filter(|pr| pr.head_branch == branch) else {
            continue;
        };
        let from = value["headRepositoryOwner"]["login"].as_str();
        if from.is_some_and(|from| owner.is_some_and(|owner| same_name(from, owner))) {
            ours.push(pr);
        } else if pr.head_sha == head {
            same.push(pr);
        }
    }
    let mut all = if ours.is_empty() { same } else { ours };
    if all.len() > 1 {
        return Ok(Err(format!(
            "There are several open pull requests of the branch {branch}. Write the number of one in the step."
        )));
    }
    Ok(all.pop().ok_or_else(|| {
        format!("There is no open pull request of the branch {branch}. Open one first, or write its number in the step.")
    }))
}

/// The changed files of a pull request.
#[derive(Debug, Clone, PartialEq)]
pub struct PrFiles {
    pub files: Vec<ChangedFileMeta>,
    /// How many files GitHub counts. More than `files` when it did not list all.
    pub total: usize,
    /// The commit that they belong to, when gh tells it.
    pub head: String,
}

fn changed_file(file: &serde_json::Value) -> Option<ChangedFileMeta> {
    let count = |name: &str| file[name].as_u64().unwrap_or(0);
    Some(ChangedFileMeta {
        path: file["path"].as_str()?.to_string(),
        additions: count("additions"),
        deletions: count("deletions"),
    })
}

/// Up to 100 changed files, in one answer with the commit that they belong to.
fn first_files(runner: &GhRunner, cwd: &str, number: u64) -> Result<PrFiles, String> {
    let num = number.to_string();
    // `gh pr diff` has no per-file counts; `pr view --json files` does.
    let fields = "files,headRefOid,changedFiles";
    let out = runner.run(cwd, &["pr", "view", &num, "--json", fields])?;
    let value: serde_json::Value = serde_json::from_str(&out)
        .map_err(|_| "Cannot parse `gh pr view --json files` output.".to_string())?;
    let files = value
        .get("files")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| format!("PR #{number} returned no file list."))?;
    let files: Vec<ChangedFileMeta> = files.iter().filter_map(changed_file).collect();
    let total = value["changedFiles"].as_u64().unwrap_or(0) as usize;
    Ok(PrFiles {
        total: total.max(files.len()),
        files,
        head: value["headRefOid"].as_str().unwrap_or("").to_string(),
    })
}

/// How often the files of a large pull request are read again when somebody
/// pushed meanwhile.
const FILE_LOOKS: usize = 3;

/// Changed files with add/del counts.
pub fn pr_files(runner: &GhRunner, cwd: &str, number: u64) -> Result<PrFiles, String> {
    let mut found = first_files(runner, cwd, number)?;
    for _ in 0..FILE_LOOKS {
        if found.total <= found.files.len() {
            break;
        }
        let path = format!("repos/{{owner}}/{{repo}}/pulls/{number}/files?per_page=100");
        let jq = ".[] | {path: .filename, additions, deletions}";
        // Without it the step still has the first files, and says that some are
        // missing. The last line can be cut in the middle.
        let listed = runner.run(cwd, &["api", "--paginate", &path, "--jq", jq]);
        let all: Vec<ChangedFileMeta> = listed
            .unwrap_or_default()
            .lines()
            .filter_map(|line| changed_file(&serde_json::from_str(line).ok()?))
            .collect();
        // This list does not say its commit, and somebody can push meanwhile.
        let Ok(now) = pr_details(runner, cwd, number) else {
            break;
        };
        if now.head_sha == found.head {
            let known: HashSet<&str> = all.iter().map(|file| file.path.as_str()).collect();
            if (found.files.iter()).all(|file| known.contains(file.path.as_str())) {
                found.total = found.total.max(all.len());
                found.files = all;
            }
            break;
        }
        found = first_files(runner, cwd, number)?;
    }
    Ok(found)
}

/// CI/check conclusions for a PR.
pub fn pr_checks(runner: &GhRunner, cwd: &str, number: u64) -> Result<Vec<CheckStatus>, String> {
    let num = number.to_string();
    let result = runner.run_result(cwd, &["pr", "checks", &num, "--json", "name,state,bucket"])?;
    // gh uses 1 for failed checks and 8 for pending checks. Preserve those
    // results, but only when stdout really contains check data; auth/network
    // failures also use 1 and must remain errors with their stderr intact.
    let values = serde_json::from_str::<Vec<serde_json::Value>>(&result.stdout);
    let valid_checks = values.as_ref().is_ok_and(|values| {
        !values.is_empty()
            && values.iter().all(|value| {
                value.get("name").is_some_and(|name| name.is_string())
                    && value.get("state").is_some_and(|state| state.is_string())
                    && matches!(
                        value.get("bucket").and_then(|bucket| bucket.as_str()),
                        Some("pass" | "fail" | "pending" | "skipping" | "cancel")
                    )
            })
    });
    if result.exit_code != Some(0) && !(matches!(result.exit_code, Some(1 | 8)) && valid_checks) {
        return OkDenied::redact(&result.stdout, result.stderr.trim());
    }
    let values = values.map_err(|_| "Cannot parse `gh pr checks` output.".to_string())?;
    Ok(values
        .iter()
        .map(|v| CheckStatus {
            name: v
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            state: v
                .get("state")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            conclusion: if v.get("bucket").and_then(|bucket| bucket.as_str()) == Some("pending") {
                String::new()
            } else {
                v.get("state")
                    .and_then(|state| state.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
            },
        })
        .collect())
}

/// Comments that Orchevia posts have these words at their end.
pub(crate) const OWN_MARKER: &str = "posted by Orchevia";

/// What was said on a pull request: the texts of the reviews, their comments
/// on lines of code, and the comments below the pull request. Each has only
/// the beginning of its text, and the marker of Orchevia when it has one.
pub fn pr_comments(runner: &GhRunner, cwd: &str, number: u64) -> Result<Vec<PrComment>, String> {
    let comment = |line: serde_json::Value| {
        let text = |name: &str| line[name].as_str().unwrap_or("").to_string();
        let (author, body) = (text("who"), text("body"));
        PrComment {
            id: text("id"),
            source: classify_comment_source(&author, &body),
            author,
            body,
            path: text("file"),
            line: line["line"].as_i64().unwrap_or(-1),
            created_at: text("at"),
        }
    };
    let said = crate::reviews::said(runner, cwd, number)?;
    Ok(said.into_iter().map(comment).collect())
}

/// Recognize bot feedback (CodeRabbit et al.) without hard-coding the engine
/// to any single bot: login or body markers decide.
pub fn classify_comment_source(author: &str, body: &str) -> String {
    let lower = format!("{author}\n{body}").to_ascii_lowercase();
    if lower.contains("coderabbit") {
        return "coderabbit".to_string();
    }
    if lower.contains("[bot]") || author.ends_with("[bot]") || author.ends_with("-bot") {
        return "bot".to_string();
    }
    if lower.contains("lgtm") || lower.contains("approved") {
        return "github-review".to_string();
    }
    "comment".to_string()
}

#[derive(Debug, Clone)]
pub struct CreatePrRequest {
    pub title: String,
    pub body: String,
    pub base: String,
    pub head: String,
    pub draft: bool,
}

/// Preview the exact argv a PR creation would use (shown before execution).
pub fn preview_create_pr(request: &CreatePrRequest) -> Vec<String> {
    let mut args = vec![
        "pr".to_string(),
        "create".to_string(),
        "--title".to_string(),
        request.title.clone(),
        "--body".to_string(),
        request.body.clone(),
        "--base".to_string(),
        request.base.clone(),
        "--head".to_string(),
        request.head.clone(),
    ];
    if request.draft {
        args.push("--draft".to_string());
    }
    args
}

/// Create a PR. The caller (workflow node config) is explicit: title, base,
/// head, draft flag, and a body preview are required upstream.
pub fn create_pr(
    runner: &GhRunner,
    cwd: &str,
    request: &CreatePrRequest,
) -> Result<PullRequest, String> {
    if request.title.trim().is_empty() {
        return Err("PR title must not be empty.".to_string());
    }
    if request.base.trim().is_empty() || request.head.trim().is_empty() {
        return Err("PR base and head branches are required.".to_string());
    }
    let argv = preview_create_pr(request);
    let refs: Vec<&str> = argv.iter().map(String::as_str).collect();
    let began = chrono::Utc::now();
    let out = runner.run(cwd, &refs)?;
    // gh prints the new PR's URL: read that PR back by number.
    if let Some(number) = pr_number_from_url(&out) {
        // It exists by now, also when it cannot be read back.
        return Ok(
            pr_details(runner, cwd, number).unwrap_or_else(|_| PullRequest {
                number,
                title: request.title.clone(),
                state: "OPEN".into(),
                author: String::new(),
                head_branch: request.head.clone(),
                base_branch: request.base.clone(),
                head_sha: String::new(),
                url: out
                    .split_whitespace()
                    .rev()
                    .find(|word| word.contains("/pull/"))
                    .unwrap_or("")
                    .to_string(),
                is_draft: request.draft,
                review_requests: Vec::new(),
                labels: Vec::new(),
            }),
        );
    }
    let me = auth_status(runner).user.unwrap_or_default();
    let wanted = NewPr {
        head: &request.head,
        base: &request.base,
        title: &request.title,
        body: &request.body,
        me: &me,
    };
    let (number, _) = find_new_pr(runner, cwd, &wanted, &began)?
        .ok_or("PR created but could not be read back.")?;
    pr_details(runner, cwd, number.parse().unwrap_or_default())
}

/// The number in a `…/pull/<n>` URL printed by `gh pr create`.
fn pr_number_from_url(out: &str) -> Option<u64> {
    out.lines().rev().find_map(|line| {
        let (_, rest) = line.trim().rsplit_once("/pull/")?;
        rest.split(['/', '?', '#']).next()?.parse().ok()
    })
}

/// Post a comment (explicit workflow action only).
pub fn post_comment(
    runner: &GhRunner,
    cwd: &str,
    number: u64,
    body: &str,
) -> Result<String, String> {
    if body.trim().is_empty() {
        return Err("Comment body must not be empty.".to_string());
    }
    let num = number.to_string();
    runner.run(cwd, &["pr", "comment", &num, "--body", body.trim()])
}

/// Whether an error says that GitHub did not do it: it refused, or it was never
/// reached. Without such words it may have done it.
pub(crate) fn refused(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    let says = |signs: &[&str]| signs.iter().any(|sign| error.contains(sign));
    let clear = says(&[
        "not found",
        "could not resolve to",
        "no pull requests found",
        "gh auth login",
        "not logged",
        "authentication",
        "could not resolve host",
        "no such host",
        "error connecting to",
        "connection refused",
        "failed to run",
        "must not be empty",
        "are required",
        "already exists",
        "must be on a branch",
        "no commits between",
        "not a git repository",
        "directory does not exist",
        "unknown flag",
    ]);
    // GitHub had a problem of its own, or no time, and may have done it.
    let unclear = says(&[
        "something went wrong",
        "http 408",
        "timed out",
        "request timeout",
        "respond to your request in time",
    ]);
    clear || (!unclear && says(&["http 4", "graphql:"]))
}

/// How far before a request something may be dated that it made (clock skew
/// between this computer and GitHub).
const SKEW_SECS: i64 = 60;

/// When GitHub made it, in whole seconds. `None`: it does not say so.
fn made_at(value: &serde_json::Value) -> Option<i64> {
    let at = chrono::DateTime::parse_from_rfc3339(value["createdAt"].as_str()?).ok()?;
    Some(at.timestamp())
}

/// Whether GitHub made it since then. `None`: it does not say when.
fn made_since(value: &serde_json::Value, since: &chrono::DateTime<chrono::Utc>) -> Option<bool> {
    Some(made_at(value)? >= since.timestamp() - SKEW_SECS)
}

fn same_name(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// The comment that a step was about to post.
pub(crate) struct NewComment<'a> {
    /// On an issue, and not on a pull request.
    pub issue: bool,
    pub number: u64,
    pub body: &'a str,
    /// The comments that something else posted for sure, by the record.
    pub known: &'a HashSet<String>,
    /// The name of the person on GitHub. Empty when it is not known.
    pub me: &'a str,
}

/// What GitHub shows of a comment that may be there.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum OwnComment {
    /// Its id and its address.
    Here(String, String),
    Nowhere,
    /// The person wrote these since then, with other words. A comment can be
    /// changed on GitHub after it was posted, so one of them may be it.
    Others(Vec<(String, String)>),
}

/// The person's own comment with exactly this text since a moment. One from a
/// little before it can be the one too, as two clocks differ, but only when
/// nothing speaks against it. An error: GitHub does not say enough.
pub(crate) fn find_own_comment(
    runner: &GhRunner,
    cwd: &str,
    wanted: &NewComment<'_>,
    since: &chrono::DateTime<chrono::Utc>,
) -> Result<OwnComment, String> {
    let what = if wanted.issue { "issue" } else { "pr" };
    let number = wanted.number.to_string();
    let out = runner.run(cwd, &[what, "view", &number, "--json", "comments"])?;
    let value: serde_json::Value =
        serde_json::from_str(out.trim()).map_err(|_| "Cannot parse the comments.".to_string())?;
    let comments = value["comments"]
        .as_array()
        .ok_or("GitHub returned no list of comments.")?;
    let plain = |text: &str| text.replace("\r\n", "\n").trim().to_string();
    let words = plain(wanted.body);
    let cannot_tell = || {
        "There is a comment with these words, and GitHub does not say who wrote it or when."
            .to_string()
    };
    let (mut others, mut is_unknown, mut before) = (Vec::new(), false, None);
    for one in comments.iter().rev() {
        let same = plain(one["body"].as_str().unwrap_or("")) == words;
        let url = one["url"].as_str().unwrap_or("");
        let id = comment_id(url).unwrap_or_else(|| {
            let id = one["id"].as_str().unwrap_or("");
            id.to_string()
        });
        if made_since(one, since) == Some(false) || wanted.known.contains(&id) {
            continue;
        }
        let mine = match (one["viewerDidAuthor"].as_bool(), &one["author"]["login"]) {
            (Some(mine), _) => mine,
            // Older programs do not say it.
            (None, serde_json::Value::String(author)) if !wanted.me.is_empty() => {
                same_name(author, wanted.me)
            }
            _ if same => return Err(cannot_tell()),
            _ => {
                is_unknown = true;
                continue;
            }
        };
        if mine && !same {
            others.push((id, url.to_string()));
        } else if mine {
            let found = OwnComment::Here(id, url.to_string());
            // One of the same second can be older than the try.
            if made_at(one).ok_or_else(cannot_tell)? > since.timestamp() {
                return Ok(found);
            }
            before.get_or_insert(found);
        }
    }
    if !others.is_empty() {
        Ok(OwnComment::Others(others))
    } else if is_unknown {
        Err(
            "There is a newer comment with other words, and GitHub does not say who wrote it."
                .into(),
        )
    } else {
        Ok(before.unwrap_or(OwnComment::Nowhere))
    }
}

/// The number in the address of a comment: `…#issuecomment-12`.
pub(crate) fn comment_id(url: &str) -> Option<String> {
    let (_, id) = url.trim().rsplit_once("#issuecomment-")?;
    let known = !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit());
    known.then(|| id.to_string())
}

/// The pull request that a step was about to open.
pub(crate) struct NewPr<'a> {
    /// The branch, with its owner in front when it is in a fork.
    pub head: &'a str,
    pub base: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    /// The name of the person on GitHub. Empty when it is not known.
    pub me: &'a str,
}

/// How many pull requests of one branch are looked at.
const MOST_PRS: usize = 100;

/// The person's own pull request with exactly this content since a moment: its
/// number and its address. An error: there is one that may be it, or not.
pub(crate) fn find_new_pr(
    runner: &GhRunner,
    cwd: &str,
    wanted: &NewPr<'_>,
    since: &chrono::DateTime<chrono::Utc>,
) -> Result<Option<(String, String)>, String> {
    // Branch names cannot contain ':'.
    let (owner, branch) = match wanted.head.trim().rsplit_once(':') {
        Some((owner, branch)) => (owner.to_string(), branch),
        None => (repo_identity(runner, cwd)?.owner, wanted.head.trim()),
    };
    let fields =
        "number,url,createdAt,headRefName,baseRefName,headRepositoryOwner,author,title,body";
    let most = MOST_PRS.to_string();
    let out = runner.run(
        cwd,
        &[
            "pr", "list", "--head", branch, "--state", "all", "--limit", &most, "--json", fields,
        ],
    )?;
    let all: Vec<serde_json::Value> = serde_json::from_str(out.trim())
        .map_err(|_| "Cannot parse `gh pr list` output.".to_string())?;
    let is_old = |one: &serde_json::Value| made_since(one, since) == Some(false);
    let new: Vec<&serde_json::Value> = (all.iter())
        .filter(|one| !is_old(one))
        .filter(|one| {
            one["baseRefName"]
                .as_str()
                .is_none_or(|base| base == wanted.base.trim())
        })
        // The owner of a fork that is gone is not known.
        .filter(|one| {
            let from = one["headRepositoryOwner"]["login"].as_str();
            from.is_none_or(|from| same_name(from, &owner))
        })
        .collect();
    let cannot_tell = || {
        "There is a pull request from this branch, and nobody can tell whether it is the one of this step.".to_string()
    };
    let one = match new.as_slice() {
        // The newest come first, so an old one says that no new one is missing.
        [] if all.len() < MOST_PRS || all.iter().any(is_old) => return Ok(None),
        [one] => one,
        _ => return Err(cannot_tell()),
    };
    let plain = |text: &str| text.replace("\r\n", "\n").trim().to_string();
    let says = |name: &str, text: &str| {
        one[name]
            .as_str()
            .is_some_and(|there| plain(there) == plain(text))
    };
    let ours = !wanted.me.is_empty()
        && made_since(one, since).is_some()
        && says("baseRefName", wanted.base)
        && says("title", wanted.title)
        && says("body", wanted.body)
        && one["headRepositoryOwner"]["login"].is_string()
        && (one["author"]["login"].as_str()).is_some_and(|author| same_name(author, wanted.me));
    if !ours {
        return Err(cannot_tell());
    }
    let url = one["url"].as_str().unwrap_or("").to_string();
    Ok(Some((one["number"].to_string(), url)))
}

/// `owner/name` of the project in a folder, as its remote says. Nothing is
/// asked over the internet.
pub(crate) fn project_name(root: &str) -> String {
    let remotes = crate::git::remotes(root).unwrap_or_default();
    let remote = remotes.iter().find(|one| one.name == "origin");
    let url = remote
        .or(remotes.first())
        .map_or("", |one| one.url.as_str());
    project_at(url).unwrap_or_else(|| {
        std::path::Path::new(root)
            .file_name()
            .map_or_else(String::new, |name| name.to_string_lossy().into_owned())
    })
}

/// `owner/name` of the project at an address of a server.
pub(crate) fn project_at(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/').trim_end_matches(".git");
    let parts: Vec<&str> = url.rsplit(['/', ':']).take(2).collect();
    match parts.as_slice() {
        [name, owner] if !name.is_empty() && !owner.is_empty() => Some(format!("{owner}/{name}")),
        _ => None,
    }
}

/// Ask people and teams (`owner/team`) for a review, all of them or nobody. It
/// gives the address of the pull request. `gh pr edit` of older versions fails
/// in every project, so this does not use it.
pub fn request_reviewers(
    runner: &GhRunner,
    cwd: &str,
    number: u64,
    reviewers: &[String],
) -> Result<String, String> {
    if reviewers.is_empty() {
        return Err("At least one reviewer is required.".to_string());
    }
    let path = format!("repos/{{owner}}/{{repo}}/pulls/{number}/requested_reviewers");
    let names: Vec<String> = (reviewers.iter())
        .map(|name| match name.split_once('/') {
            Some((_, team)) => format!("team_reviewers[]={team}"),
            None => format!("reviewers[]={name}"),
        })
        .collect();
    let mut args = vec!["api", "--method", "POST", &path, "--jq", ".html_url"];
    for name in &names {
        args.extend(["-f", name]);
    }
    runner.run(cwd, &args)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// Fixture `gh`: a shell script dispatching on argv to canned outputs.
    fn fixture_runner() -> (tempfile::TempDir, GhRunner) {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("gh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
# Minimal gh fixture: match subcommand, print canned JSON.
# Somebody pushes to 74 after its first files were read, and to 75 all the time.
pushes="$(dirname "$0")/pushes"
commit() {
  case "$1" in
    74) [ -f "$pushes" ] && echo def456 || echo abc123 ;;
    75) echo "commit$(wc -l < "$pushes" | tr -d ' ')" ;;
    *) echo abc123 ;;
  esac
}
if [ "$1" = "auth" ]; then
  echo "Logged in to github.com account fixture-user (keyring)"
  exit 0
fi
if [ "$1" = "repo" ]; then
  echo '{"nameWithOwner":"acme/shop","owner":{"login":"acme"},"name":"shop"}'
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  echo '[{"number":7,"title":"Fix cart","state":"open","author":{"login":"bob"},"headRefName":"fix-cart","baseRefName":"main","headRefOid":"abc123","url":"https://github.com/acme/shop/pull/7","isDraft":true,"reviewRequests":[{"login":"alice"}],"labels":[{"name":"bug"}]}]'
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ] && [ "$5" = "files,headRefOid,changedFiles" ]; then
  case "$3" in
    7) total=1 ;;
    *) total=4 ;;
  esac
  echo '{"headRefOid":"'$(commit "$3")'","changedFiles":'$total',"files":[{"path":"a.ts","additions":10,"deletions":2}]}'
  exit 0
fi
if [ "$1 $2" = "api --paginate" ]; then
  case "$3" in
    'repos/{owner}/{repo}/pulls/70/files?per_page=100')
      for name in a b c d; do echo '{"path":"'$name'.ts","additions":10,"deletions":2}'; done
      exit 0 ;;
    'repos/{owner}/{repo}/pulls/71/files?per_page=100')
      for name in a b c; do echo '{"path":"'$name'.ts","additions":10,"deletions":2}'; done
      printf '{"path":"d.t\n… [truncated]'
      exit 0 ;;
    'repos/{owner}/{repo}/pulls/74/files?per_page=100')
      last=new; [ -f "$pushes" ] || last=mixed
      echo push >> "$pushes"
      for name in a b c $last; do echo '{"path":"'$name'.ts","additions":10,"deletions":2}'; done
      exit 0 ;;
    'repos/{owner}/{repo}/pulls/75/files?per_page=100')
      echo push >> "$pushes"
      for name in a b c mixed; do echo '{"path":"'$name'.ts","additions":10,"deletions":2}'; done
      exit 0 ;;
    'repos/{owner}/{repo}/pulls/72/files?per_page=100')
      echo '{"path":"of-another-project.ts","additions":1,"deletions":1}'
      exit 0 ;;
  esac
  echo 'HTTP 502' >&2
  exit 1
fi
if [ "$1" = "pr" ] && [ "$2" = "view" ]; then
  printf '{"number":%s,"title":"Fix cart","state":"open","author":{"login":"bob"},"headRefName":"fix-cart","baseRefName":"main","headRefOid":"%s","url":"https://github.com/acme/shop/pull/7","isDraft":true,"reviewRequests":[{"login":"alice"}],"labels":[]}\n' "$3" "$(commit "$3")"
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "graphql" ]; then
  case "$*" in
    *number=8*) head -c 300000 /dev/zero | tr '\0' 'x' ;;
    *id=PRR_9*after=c30*"on PullRequestReview{"*)
      echo '{"next":"c130"}'
      echo '{"id":"PRRC_31","who":"bob","at":"2026-01-02T00:00:00Z","file":"a.ts","line":31,"body":"and this"}' ;;
    *id=PRR_9*after=c130*"on PullRequestReview{"*)
      echo '{"next":null}'
      echo '{"id":"PRRC_131","who":"bob","at":"2026-01-02T00:00:00Z","file":"a.ts","line":131,"body":"the last one"}' ;;
    *number=9*"reviews(first"*)
      echo '{"next":null}'
      echo '{"id":"PRRC_1","who":"bob","at":"2026-01-02T00:00:00Z","file":"a.ts","line":1,"body":"this"}'
      echo '{"more":"PRR_9","after":"c30"}' ;;
    *after=page2*"reviews(first"*)
      echo '{"next":null}'
      echo '{"id":"PRRC_2","who":"bob","at":"2026-01-03T00:00:00Z","file":"b.ts","line":null,"body":"rename this"}' ;;
    *"reviews(first"*)
      echo '{"next":"page2"}'
      echo '{"id":"PRR_1","who":"coderabbitai","at":"2026-01-01T00:00:00Z","file":null,"line":null,"body":"possible N+1"}'
      echo '{"id":"PRRC_1","who":"bob","at":"2026-01-02T00:00:00Z","file":"a.ts","line":12,"body":"this can be empty"}' ;;
    *) echo '{"next":null}'
      echo '{"id":"IC_1","who":"alice","at":"2026-01-02T00:00:00Z","file":null,"line":null,"body":"please rebase"}' ;;
  esac
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "checks" ]; then
  if [ "$5" != "name,state,bucket" ]; then
    echo 'Unknown JSON field: "conclusion"' >&2
    exit 1
  fi
  case "$3" in
    8) echo '[{"name":"ci","state":"IN_PROGRESS","bucket":"pending"}]'; exit 8 ;;
    9) echo '[{"name":"ci","state":"FAILURE","bucket":"fail"}]'; exit 1 ;;
    10) echo 'authentication required' >&2; exit 1 ;;
    11) echo '{"message":"unexpected response"}'; exit 0 ;;
    *) echo '[{"name":"ci","state":"SUCCESS","bucket":"pass"}]'; exit 0 ;;
  esac
fi
if [ "$1" = "pr" ] && [ "$2" = "create" ]; then
  echo "https://github.com/acme/shop/pull/8"
  exit 0
fi
if [ "$1" = "pr" ] && [ "$2" = "comment" ]; then
  echo "commented"
  exit 0
fi
echo "unexpected: $*" >&2
exit 1
"#,
        )
        .expect("write fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod");
        }
        let runner = GhRunner {
            executable: script.to_string_lossy().into_owned(),
            timeout_secs: 10,
        };
        let _ = HashMap::<String, String>::new();
        (dir, runner)
    }

    fn cwd(dir: &tempfile::TempDir) -> String {
        dir.path().to_string_lossy().into_owned()
    }

    #[test]
    fn auth_reports_user_without_token() {
        let (dir, runner) = fixture_runner();
        let _ = cwd(&dir);
        let status = auth_status(&runner);
        assert!(status.authenticated);
        assert_eq!(status.user.as_deref(), Some("fixture-user"));
    }

    #[test]
    fn auth_user_reads_current_and_older_gh_output() {
        assert_eq!(
            auth_user("github.com\n  ✓ Logged in to github.com account alice (keyring)\n")
                .as_deref(),
            Some("alice")
        );
        assert_eq!(
            auth_user("github.com\n  ✓ Logged in to github.com as bob (oauth_token)\n").as_deref(),
            Some("bob")
        );
        assert_eq!(auth_user("github.com\n  ✓ Token scopes: repo\n"), None);
    }

    #[test]
    fn pr_number_comes_from_the_created_url() {
        assert_eq!(
            pr_number_from_url("Creating pull request\nhttps://github.com/acme/shop/pull/8\n"),
            Some(8)
        );
        assert_eq!(
            pr_number_from_url("https://ghe.example/o/r/pull/12/files"),
            Some(12)
        );
        assert_eq!(pr_number_from_url("created"), None);
    }

    #[test]
    fn repo_identity_parses_owner_repo() {
        let (dir, runner) = fixture_runner();
        let identity = repo_identity(&runner, &cwd(&dir)).expect("identity");
        assert_eq!(identity.owner, "acme");
        assert_eq!(identity.repo, "shop");
    }

    #[test]
    fn pr_list_and_details_normalize() {
        let (dir, runner) = fixture_runner();
        let prs = list_prs(&runner, &cwd(&dir), "open").expect("list");
        assert_eq!(prs.len(), 1);
        assert_eq!(prs[0].number, 7);
        assert!(prs[0].is_draft);
        assert_eq!(prs[0].review_requests, vec!["alice".to_string()]);
        let details = pr_details(&runner, &cwd(&dir), 7).expect("details");
        assert_eq!(details.head_sha, "abc123");
    }

    #[test]
    fn files_checks_comments_normalize() {
        let (dir, runner) = fixture_runner();
        let PrFiles { files, total, head } = pr_files(&runner, &cwd(&dir), 7).expect("files");
        assert_eq!((total, head.as_str()), (1, "abc123"));
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "a.ts");
        assert_eq!(files[0].additions, 10);
        let checks = pr_checks(&runner, &cwd(&dir), 7).expect("checks");
        assert_eq!(checks[0].conclusion, "success");
    }

    #[test]
    fn comments_on_lines_belong_to_what_was_said() {
        let (dir, runner) = fixture_runner();
        let comments = pr_comments(&runner, &cwd(&dir), 7).expect("comments");
        let said: Vec<_> = comments
            .iter()
            .map(|one| (one.id.as_str(), one.path.as_str(), one.line))
            .collect();
        assert_eq!(
            said,
            [
                ("PRR_1", "", -1),
                ("PRRC_1", "a.ts", 12),
                ("PRRC_2", "b.ts", -1),
                ("IC_1", "", -1)
            ]
        );
        assert_eq!(comments[0].source, "coderabbit");
        assert_eq!(comments[1].created_at, "2026-01-02T00:00:00Z");
    }

    #[test]
    fn a_review_with_many_comments_gives_all_of_them() {
        let (dir, runner) = fixture_runner();
        let comments = pr_comments(&runner, &cwd(&dir), 9).expect("comments");
        let ids: Vec<_> = comments.iter().map(|one| one.id.as_str()).collect();
        assert_eq!(ids, ["PRRC_1", "PRRC_31", "PRRC_131", "IC_1"]);
    }

    #[test]
    fn an_answer_that_was_cut_off_says_so() {
        let (dir, runner) = fixture_runner();
        let problem = pr_comments(&runner, &cwd(&dir), 8).expect_err("cut");
        assert_eq!(problem, TOO_LONG);
    }

    #[test]
    fn only_a_clear_no_of_github_counts_as_one() {
        for no in [
            "GraphQL: Could not resolve to a PullRequest with the number of 9. (repository.pullRequest)",
            "GraphQL: Resource not accessible by integration (addComment)",
            "HTTP 422: Validation Failed (https://api.github.com/repos/acme/shop/pulls)",
            "a pull request for branch \"timed out\" into branch \"main\" already exists",
        ] {
            assert!(refused(no), "{no}");
        }
        for unclear in [
            "GraphQL: Something went wrong while executing your query on 2026-12-28T10:00:00Z. Please include `ABCD:1` when reporting this issue.",
            "HTTP 408: Request Timeout (https://api.github.com/graphql)",
            "HTTP 504: We couldn't respond to your request in time. (https://api.github.com/graphql)",
            "HTTP 502: Bad Gateway",
            "",
        ] {
            assert!(!refused(unclear), "{unclear}");
        }
    }

    #[test]
    fn every_file_of_a_large_pull_request_is_listed_or_counted() {
        let (dir, runner) = fixture_runner();
        let listed = |number: u64| {
            let found = pr_files(&runner, &cwd(&dir), number).expect("files");
            let names: Vec<String> = found.files.into_iter().map(|file| file.path).collect();
            (names.join(" "), found.total)
        };
        assert_eq!(listed(70), ("a.ts b.ts c.ts d.ts".into(), 4));
        // The answer is too long and stops in the middle of a line.
        assert_eq!(listed(71), ("a.ts b.ts c.ts".into(), 4));
        // The list of something else, or none.
        assert_eq!(listed(72), ("a.ts".into(), 4));
        assert_eq!(listed(73), ("a.ts".into(), 4));
    }

    #[test]
    fn the_files_belong_to_the_commit_that_is_named_with_them() {
        let (dir, runner) = fixture_runner();
        let listed = |number: u64| {
            let _ = std::fs::remove_file(dir.path().join("pushes"));
            if number == 75 {
                std::fs::write(dir.path().join("pushes"), "").expect("write");
            }
            let found = pr_files(&runner, &cwd(&dir), number).expect("files");
            let names: Vec<String> = found.files.into_iter().map(|file| file.path).collect();
            (names.join(" "), found.total, found.head)
        };
        // A push came in between, so everything is read once more.
        assert_eq!(
            listed(74),
            ("a.ts b.ts c.ts new.ts".into(), 4, "def456".into())
        );
        // One after the other: only the files that came with their commit.
        assert_eq!(listed(75), ("a.ts".into(), 4, "commit3".into()));
    }

    #[test]
    fn pr_checks_returns_pending_and_failed_results_without_hiding_cli_errors() {
        let (dir, runner) = fixture_runner();
        let pending = pr_checks(&runner, &cwd(&dir), 8).expect("pending checks");
        assert_eq!(pending[0].state, "IN_PROGRESS");
        assert_eq!(pending[0].conclusion, "");
        let failed = pr_checks(&runner, &cwd(&dir), 9).expect("failed checks");
        assert_eq!(failed[0].conclusion, "failure");
        assert_eq!(
            pr_checks(&runner, &cwd(&dir), 10).expect_err("auth error"),
            "authentication required"
        );
        assert!(pr_checks(&runner, &cwd(&dir), 11).is_err());
    }

    #[test]
    fn create_pr_round_trips_to_list() {
        let (dir, runner) = fixture_runner();
        // Fixture list always returns PR 7; create targets a different head
        // to prove the read-back lookup path fails cleanly instead.
        let request = CreatePrRequest {
            title: "T".into(),
            body: "B".into(),
            base: "main".into(),
            head: "fix-cart".into(),
            draft: true,
        };
        let preview = preview_create_pr(&request);
        assert!(preview.contains(&"--draft".to_string()));
        // The fixture's create prints .../pull/8: that PR is read back, not the
        // listed #7 that shares the head branch.
        let created = create_pr(&runner, &cwd(&dir), &request).expect("create");
        assert_eq!(created.number, 8);
        let fork = CreatePrRequest {
            head: "contributor:fix-cart".into(),
            ..request
        };
        assert_eq!(
            create_pr(&runner, &cwd(&dir), &fork).expect("fork").number,
            8
        );
        assert!(post_comment(&runner, &cwd(&dir), 7, "hello").is_ok());
        assert!(post_comment(&runner, &cwd(&dir), 7, "   ").is_err());
    }

    #[test]
    fn missing_executable_is_unavailable_not_panic() {
        let runner = GhRunner {
            executable: "orchevia-definitely-missing-gh-xyz".into(),
            timeout_secs: 5,
        };
        let status = auth_status(&runner);
        assert!(!status.authenticated);
    }

    #[test]
    fn coderabbit_recognized_as_feedback_source() {
        assert_eq!(
            classify_comment_source("coderabbitai[bot]", "looks good"),
            "coderabbit"
        );
        assert_eq!(
            classify_comment_source("alice", "lgtm, approved"),
            "github-review"
        );
        assert_eq!(classify_comment_source("bob", "please fix"), "comment");
    }
}

// -- CI, Actions runs and issues (v0.4.0) -------------------------------------

/// One CI check, normalized from PR checks, commit check runs or commit
/// statuses. `bucket` is `pass`, `fail`, `pending` or `skip`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CiCheck {
    pub name: String,
    pub bucket: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub link: String,
}

/// Where a check is in its life, from GitHub's words for it.
fn bucket_of(status: &str, conclusion: &str) -> &'static str {
    match (
        status.to_ascii_lowercase().as_str(),
        conclusion.to_ascii_lowercase().as_str(),
    ) {
        (_, "success" | "pass") => "pass",
        (_, "skipped" | "skipping" | "neutral" | "skip") => "skip",
        (
            _,
            "failure" | "fail" | "cancelled" | "cancel" | "timed_out" | "action_required" | "error"
            | "startup_failure" | "stale",
        ) => "fail",
        ("completed", "") => "skip",
        _ => "pending",
    }
}

/// A PR's checks, with links to their runs.
pub fn pr_ci_checks(runner: &GhRunner, cwd: &str, number: u64) -> Result<Vec<CiCheck>, String> {
    let num = number.to_string();
    let result = runner.run_result(cwd, &["pr", "checks", &num, "--json", "name,bucket,link"])?;
    // gh exits 1 for failed and 8 for pending checks, still printing the
    // list; "no checks reported" is an empty list while CI has not started.
    let parsed = serde_json::from_str::<Vec<serde_json::Value>>(result.stdout.trim());
    let values = match (result.exit_code, parsed) {
        (Some(0), Ok(values)) | (Some(1 | 8), Ok(values)) => values,
        (Some(0), Err(_)) => return Err("Cannot parse `gh pr checks` output.".to_string()),
        _ if result.stderr.contains("no checks reported") => return Ok(Vec::new()),
        // Anything else is gh failing (auth, network, no such PR): say so.
        _ => return OkDenied::redact(&result.stdout, result.stderr.trim()),
    };
    Ok(values
        .iter()
        .map(|v| {
            let field = |name: &str| {
                v.get(name)
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string()
            };
            let bucket = match field("bucket").as_str() {
                "pass" => "pass",
                "fail" | "cancel" => "fail",
                "skipping" => "skip",
                _ => "pending",
            };
            CiCheck {
                name: field("name"),
                bucket: bucket.into(),
                link: field("link"),
            }
        })
        .collect())
}

fn commit_sha_ok(sha: &str) -> bool {
    (7..=64).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit())
}

/// Every page of a commit's check runs or statuses, one compact JSON
/// object per line (`--jq`), so hundreds of checks stay small.
pub(crate) fn api_lines(
    runner: &GhRunner,
    cwd: &str,
    path: &str,
    jq: &str,
) -> Result<Vec<serde_json::Value>, String> {
    let out = runner.run(cwd, &["api", "--paginate", path, "--jq", jq])?;
    json_lines(&out, path)
}

/// An answer of which only the beginning was kept.
const TOO_LONG: &str = "GitHub sent more than Orchevia can read at once.";

/// The JSON of each line that `gh api` printed.
pub(crate) fn json_lines(out: &str, path: &str) -> Result<Vec<serde_json::Value>, String> {
    if crate::process::is_cut(out) {
        return Err(TOO_LONG.into());
    }
    out.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            serde_json::from_str(line).map_err(|_| format!("Cannot parse `gh api {path}` output."))
        })
        .collect()
}

/// The commit a branch points to on GitHub.
pub fn branch_head(runner: &GhRunner, cwd: &str, branch: &str) -> Result<String, String> {
    // The name goes into an address: `#`, `%` or `{owner}` in it must stay
    // part of the name.
    let mut encoded = String::with_capacity(branch.len());
    for byte in branch.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_./".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    let path = format!("repos/{{owner}}/{{repo}}/git/ref/heads/{encoded}");
    let out = runner
        .run(cwd, &["api", &path, "--jq", ".object.sha"])
        .map_err(|error| {
            if error.contains("404") {
                format!("Branch '{branch}' was not found in this repository on GitHub.")
            } else {
                error
            }
        })?;
    let sha = out.trim();
    if commit_sha_ok(sha) {
        Ok(sha.to_string())
    } else {
        Err(format!(
            "Cannot read the latest commit of branch '{branch}'."
        ))
    }
}

/// The check runs and commit statuses on one commit.
pub fn commit_ci_checks(runner: &GhRunner, cwd: &str, sha: &str) -> Result<Vec<CiCheck>, String> {
    let all = commit_checks(runner, cwd, sha)?;
    Ok(all.into_iter().map(|one| one.check).collect())
}

/// A check of a commit, with who made it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CommitCheck {
    pub check: CiCheck,
    /// The app or the account, such as `coderabbitai`.
    pub by: String,
    /// How it ended, in the word of GitHub: `success`, `skipped`.
    pub ended: String,
    /// What it says about itself: `Review completed`.
    pub says: String,
}

/// The same with who made each check.
pub(crate) fn commit_checks(
    runner: &GhRunner,
    cwd: &str,
    sha: &str,
) -> Result<Vec<CommitCheck>, String> {
    if !commit_sha_ok(sha) {
        return Err(format!("Not a commit: {sha}"));
    }
    let field = |v: &serde_json::Value, name: &str| {
        v.get(name)
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string()
    };
    let mut checks: Vec<CommitCheck> = api_lines(
        runner,
        cwd,
        &format!("repos/{{owner}}/{{repo}}/commits/{sha}/check-runs?per_page=100"),
        ".check_runs[] | {name, status, conclusion, html_url, app: .app.slug, says: .output.title}",
    )?
    .iter()
    .map(|run| CommitCheck {
        check: CiCheck {
            name: field(run, "name"),
            bucket: bucket_of(&field(run, "status"), &field(run, "conclusion")).into(),
            link: field(run, "html_url"),
        },
        by: field(run, "app"),
        ended: field(run, "conclusion"),
        says: field(run, "says"),
    })
    .collect();
    // Commit statuses (deploy previews and other services) next to Actions.
    let statuses = api_lines(
        runner,
        cwd,
        &format!("repos/{{owner}}/{{repo}}/commits/{sha}/statuses?per_page=100"),
        ".[] | {context, state, target_url, by: .creator.login, says: .description}",
    )?;
    // The statuses list has every update, newest first: keep each context's
    // latest one.
    let mut seen = std::collections::HashSet::new();
    for item in statuses {
        let context = field(&item, "context");
        if !seen.insert(context.clone()) {
            continue;
        }
        let state = field(&item, "state");
        checks.push(CommitCheck {
            check: CiCheck {
                name: context,
                bucket: match state.as_str() {
                    "success" => "pass",
                    "failure" | "error" => "fail",
                    _ => "pending",
                }
                .into(),
                link: field(&item, "target_url"),
            },
            by: field(&item, "by"),
            ended: state,
            says: field(&item, "says"),
        });
    }
    Ok(checks)
}

/// Whether GitHub has a commit (pushed on a branch or only with a tag).
/// `Ok(false)` when GitHub answers that it has no such commit.
pub fn commit_on_github(runner: &GhRunner, cwd: &str, sha: &str) -> Result<bool, String> {
    if !commit_sha_ok(sha) {
        return Err(format!("Not a commit: {sha}"));
    }
    let path = format!("repos/{{owner}}/{{repo}}/commits/{sha}");
    let result = runner.run_result(cwd, &["api", &path, "--jq", ".sha"])?;
    if result.exit_code == Some(0) {
        return Ok(true);
    }
    if result.stderr.contains("No commit found") {
        return Ok(false);
    }
    OkDenied::redact(&result.stdout, result.stderr.trim())
}

/// Names of the Actions runs on a commit that have not finished. A queued
/// run's jobs have no check runs yet, so checks alone can look done early.
pub fn unfinished_runs(runner: &GhRunner, cwd: &str, sha: &str) -> Result<Vec<String>, String> {
    if !commit_sha_ok(sha) {
        return Err(format!("Not a commit: {sha}"));
    }
    let out = runner.run(
        cwd,
        &[
            "run",
            "list",
            "--commit",
            sha,
            "--limit",
            "100",
            "--json",
            "name,status",
        ],
    )?;
    let runs: Vec<serde_json::Value> =
        serde_json::from_str(out.trim()).map_err(|_| "Cannot parse `gh run list`.".to_string())?;
    Ok(runs
        .iter()
        .filter(|run| run.get("status").and_then(|v| v.as_str()) != Some("completed"))
        .map(|run| {
            run.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("workflow")
                .to_string()
        })
        .collect())
}

/// The id of an Actions run from a URL such as
/// `https://github.com/o/r/actions/runs/123/job/456`.
pub fn run_id_from_url(url: &str) -> Option<u64> {
    let rest = url.split("/actions/runs/").nth(1)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// The id of an Actions job from a check link (`…/actions/runs/1/job/2`).
pub fn job_id_from_url(url: &str) -> Option<u64> {
    let rest = url.split("/actions/runs/").nth(1)?;
    let rest = rest.split("/job/").nth(1)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// Strip `refs/heads/` or `refs/tags/` so a branch filter matches what
/// Actions records as the run's branch (a tag run records the tag).
fn branch_name(git_ref: &str) -> &str {
    let git_ref = git_ref.trim();
    git_ref
        .strip_prefix("refs/heads/")
        .or_else(|| git_ref.strip_prefix("refs/tags/"))
        .unwrap_or(git_ref)
}

/// A run of a job on GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Job {
    pub id: u64,
    pub url: String,
}

/// Start a `workflow_dispatch` run. Returns the run when gh prints it: from
/// version 2.87 on, and where GitHub's own answer names it.
pub(crate) fn dispatch_workflow(
    runner: &GhRunner,
    cwd: &str,
    workflow: &str,
    git_ref: &str,
    inputs: &std::collections::BTreeMap<String, String>,
) -> Result<Option<Job>, String> {
    if !crate::workflow::workflow_name_ok(workflow) || workflow.trim().is_empty() {
        return Err(format!("Not a workflow name or file: {workflow}"));
    }
    let mut args: Vec<String> = vec!["workflow".into(), "run".into(), workflow.trim().into()];
    if !git_ref.trim().is_empty() {
        // `--flag=value` keeps a value that starts with '-' a value.
        args.push(format!("--ref={}", git_ref.trim()));
    }
    for (key, value) in inputs {
        let key = key.trim();
        if key.is_empty() || key.contains(['=', '\n', '\r', '\0']) {
            return Err(format!(
                "Workflow input name '{key}' must not be empty or hold '=' or line breaks."
            ));
        }
        // A raw field keeps the value a plain string (no @file reading).
        args.push(format!("--raw-field={key}={value}"));
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = runner.run(cwd, &refs)?;
    Ok(out.split_whitespace().find_map(|word| {
        let id = run_id_from_url(word)?;
        let url = if word.starts_with("https://") {
            word.to_string()
        } else {
            String::new()
        };
        Some(Job { id, url })
    }))
}

/// How far before the dispatch a listed run may start (clock skew between
/// this machine and GitHub).
const DISPATCH_SKEW_SECS: i64 = 60;

/// How many runs are asked for, one try after the other. GitHub gives no more
/// than a thousand of one search.
const MOST_RUNS: [usize; 3] = [50, 200, 1_000];

/// The `workflow_dispatch` runs of `workflow` that this person started at or
/// after `since`, on `git_ref` when given. `me` is their name on GitHub. An
/// error: there can be others that GitHub did not tell.
pub(crate) fn dispatched_runs(
    runner: &GhRunner,
    cwd: &str,
    job: (&str, &str),
    me: Option<&str>,
    since: &chrono::DateTime<chrono::Utc>,
) -> Result<Vec<Job>, String> {
    let earliest = *since - chrono::Duration::seconds(DISPATCH_SKEW_SECS);
    for most in MOST_RUNS {
        let all = newest_runs(runner, cwd, job, me, most)?;
        let mut found = Vec::new();
        // The newest come first, so an old one says that no new one is missing.
        let mut is_end = false;
        for run in &all {
            let id = run["databaseId"].as_u64();
            let at = run["createdAt"].as_str();
            let at = at.and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok());
            match (id, at) {
                (_, Some(at)) if at < earliest => is_end = true,
                (Some(id), Some(_)) => found.push(Job {
                    id,
                    url: run["url"].as_str().unwrap_or("").to_string(),
                }),
                _ if is_end => {}
                _ => {
                    return Err(
                        "GitHub does not say of every run of this job which one it is and when it began."
                            .into(),
                    )
                }
            }
        }
        if is_end || all.len() < most {
            return Ok(found);
        }
    }
    Err("GitHub has too many runs of this job since then.".into())
}

fn newest_runs(
    runner: &GhRunner,
    cwd: &str,
    (workflow, git_ref): (&str, &str),
    me: Option<&str>,
    most: usize,
) -> Result<Vec<serde_json::Value>, String> {
    let most = most.to_string();
    let mut args: Vec<String> = [
        "run",
        "list",
        "--workflow",
        workflow.trim(),
        "--event",
        "workflow_dispatch",
        "--limit",
        &most,
        "--json",
        "databaseId,createdAt,url",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect();
    if !git_ref.trim().is_empty() {
        args.push(format!("--branch={}", branch_name(git_ref)));
    }
    if let Some(me) = me {
        args.push(format!("--user={me}"));
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = runner.run(cwd, &refs)?;
    serde_json::from_str(out.trim()).map_err(|_| "Cannot parse `gh run list`.".to_string())
}

/// An Actions run's state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionsRun {
    pub id: u64,
    pub status: String,
    pub conclusion: String,
    pub url: String,
    #[serde(default)]
    pub failed_jobs: Vec<String>,
    /// Ids of the failed jobs, for their logs (not part of the output).
    #[serde(skip)]
    pub failed_job_ids: Vec<u64>,
}

pub fn actions_run(runner: &GhRunner, cwd: &str, id: u64) -> Result<ActionsRun, String> {
    let out = runner.run(
        cwd,
        &[
            "run",
            "view",
            &id.to_string(),
            "--json",
            "status,conclusion,url,jobs",
        ],
    )?;
    let v: serde_json::Value =
        serde_json::from_str(out.trim()).map_err(|_| "Cannot parse `gh run view`.".to_string())?;
    let field = |name: &str| {
        v.get(name)
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string()
    };
    let failed: Vec<&serde_json::Value> = v
        .get("jobs")
        .and_then(|j| j.as_array())
        .map(|jobs| {
            jobs.iter()
                .filter(|job| {
                    bucket_of(
                        job.get("status").and_then(|x| x.as_str()).unwrap_or(""),
                        job.get("conclusion").and_then(|x| x.as_str()).unwrap_or(""),
                    ) == "fail"
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(ActionsRun {
        id,
        status: field("status"),
        conclusion: field("conclusion"),
        url: field("url"),
        failed_jobs: failed
            .iter()
            .filter_map(|job| job.get("name").and_then(|x| x.as_str()).map(str::to_string))
            .collect(),
        failed_job_ids: failed
            .iter()
            .filter_map(|job| job.get("databaseId").and_then(|x| x.as_u64()))
            .collect(),
    })
}

/// The last `max_chars` of a log. Output past the process cap is cut at the
/// end, so a cut log's tail is not the real end: say so instead.
fn log_tail(log: &str, max_chars: usize) -> String {
    const CUT: &str = "\n… [truncated]";
    let (body, cut) = match log.strip_suffix(CUT) {
        Some(body) => (body, true),
        None => (log, false),
    };
    let chars: Vec<char> = body.chars().collect();
    let tail: String = chars[chars.len().saturating_sub(max_chars)..]
        .iter()
        .collect();
    if cut {
        format!("{tail}\n… [the log goes on past what Orchevia reads; open the link for its end]")
    } else {
        tail
    }
}

/// The end of one failed job's failed-step logs.
pub fn failed_job_log(runner: &GhRunner, cwd: &str, job_id: u64, max_chars: usize) -> String {
    runner
        .run(
            cwd,
            &["run", "view", "--job", &job_id.to_string(), "--log-failed"],
        )
        .map(|log| log_tail(&log, max_chars))
        .unwrap_or_default()
}

/// The end of a whole run's failed-step logs, when its jobs are unknown.
pub fn failed_log_tail(runner: &GhRunner, cwd: &str, id: u64, max_chars: usize) -> String {
    runner
        .run(cwd, &["run", "view", &id.to_string(), "--log-failed"])
        .map(|log| log_tail(&log, max_chars))
        .unwrap_or_default()
}

/// Download a run's artifacts into `dir` (relative to `cwd`). A run with no
/// artifacts downloads nothing and is not an error.
pub fn download_artifacts(
    runner: &GhRunner,
    cwd: &str,
    id: u64,
    dir: &str,
) -> Result<String, String> {
    let dir = dir.trim();
    let target = format!("--dir={dir}");
    let result = runner.run_result(cwd, &["run", "download", &id.to_string(), &target])?;
    if result.exit_code == Some(0) {
        return Ok(format!("Artifacts downloaded to {dir}"));
    }
    if result.stderr.contains("no valid artifacts") || result.stderr.contains("no artifacts") {
        return Ok("The run published no artifacts.".into());
    }
    if result.stderr.contains("exists") {
        return Err(format!(
            "'{dir}' already holds files from an earlier download. Empty it first (for example in a Command step) or download to a new folder."
        ));
    }
    OkDenied::redact(&result.stdout, result.stderr.trim())
}

/// A GitHub issue, shaped like a Ticket step's ticket so `{{ticket.*}}`
/// variables work for issues too.
/// Whether an issue is open or closed, and its address.
pub(crate) fn issue_state(
    runner: &GhRunner,
    cwd: &str,
    number: u64,
) -> Result<(String, String), String> {
    let number = number.to_string();
    let out = runner.run(cwd, &["issue", "view", &number, "--json", "state,url"])?;
    let value: serde_json::Value = serde_json::from_str(out.trim())
        .map_err(|_| "Cannot parse `gh issue view`.".to_string())?;
    let text = |name: &str| value[name].as_str().unwrap_or("").to_string();
    Ok((text("state").to_ascii_lowercase(), text("url")))
}

pub fn issue_details(
    runner: &GhRunner,
    cwd: &str,
    number: u64,
) -> Result<serde_json::Value, String> {
    let out = runner.run(
        cwd,
        &[
            "issue",
            "view",
            &number.to_string(),
            "--json",
            "number,title,body,state,labels,url,author,comments",
        ],
    )?;
    if crate::process::is_cut(&out) {
        return Err(TOO_LONG.into());
    }
    serde_json::from_str(out.trim()).map_err(|_| "Cannot parse `gh issue view`.".to_string())
}

pub fn list_issues(
    runner: &GhRunner,
    cwd: &str,
    state: &str,
    label: Option<&str>,
) -> Result<Vec<serde_json::Value>, String> {
    let mut args = vec![
        "issue",
        "list",
        "--state",
        state,
        "--limit",
        "50",
        "--json",
        "number,title,state,labels,url",
    ];
    if let Some(label) = label.map(str::trim).filter(|l| !l.is_empty()) {
        args.extend(["--label", label]);
    }
    let out = runner.run(cwd, &args)?;
    serde_json::from_str(out.trim()).map_err(|_| "Cannot parse `gh issue list`.".to_string())
}

/// The number of the newest issue, open or closed; 0 when there is none.
pub fn newest_issue(runner: &GhRunner, cwd: &str) -> Result<u64, String> {
    let out = runner.run(
        cwd,
        &[
            "issue", "list", "--state", "all", "--limit", "1", "--json", "number",
        ],
    )?;
    let values: Vec<serde_json::Value> = serde_json::from_str(out.trim())
        .map_err(|_| "Cannot parse `gh issue list`.".to_string())?;
    Ok(values
        .iter()
        .filter_map(|issue| issue.get("number")?.as_u64())
        .max()
        .unwrap_or(0))
}

/// An open issue as a watcher needs it. The title and text are left out on
/// purpose: a workflow reads them itself with an issue step.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenIssue {
    pub number: u64,
    pub url: String,
    pub author: String,
    pub created_at: String,
}

/// The newest open issues, the oldest of them first.
pub fn open_issues(
    runner: &GhRunner,
    cwd: &str,
    label: Option<&str>,
) -> Result<Vec<OpenIssue>, String> {
    let mut args = vec![
        "issue",
        "list",
        "--state",
        "open",
        "--limit",
        "500",
        "--json",
        "number,url,author,createdAt",
    ];
    if let Some(label) = label {
        args.extend(["--label", label]);
    }
    let out = runner.run(cwd, &args)?;
    let values: Vec<serde_json::Value> = serde_json::from_str(out.trim())
        .map_err(|_| "Cannot parse `gh issue list`.".to_string())?;
    let mut issues: Vec<OpenIssue> = values
        .iter()
        .filter_map(|value| {
            let text = |at: &str| {
                value
                    .pointer(at)
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string()
            };
            Some(OpenIssue {
                number: value.get("number")?.as_u64()?,
                url: text("/url"),
                author: text("/author/login"),
                created_at: text("/createdAt"),
            })
        })
        .collect();
    issues.sort_by_key(|issue| issue.number);
    Ok(issues)
}

pub fn comment_issue(
    runner: &GhRunner,
    cwd: &str,
    number: u64,
    body: &str,
) -> Result<String, String> {
    if body.trim().is_empty() {
        return Err("Comment body must not be empty.".to_string());
    }
    runner.run(
        cwd,
        &[
            "issue",
            "comment",
            &number.to_string(),
            "--body",
            body.trim(),
        ],
    )
}

#[cfg(test)]
mod ci_tests {
    use super::*;

    #[test]
    fn check_words_map_to_buckets() {
        assert_eq!(bucket_of("completed", "success"), "pass");
        assert_eq!(bucket_of("completed", "failure"), "fail");
        assert_eq!(bucket_of("completed", "cancelled"), "fail");
        assert_eq!(bucket_of("completed", "timed_out"), "fail");
        assert_eq!(bucket_of("completed", "skipped"), "skip");
        assert_eq!(bucket_of("completed", "neutral"), "skip");
        assert_eq!(bucket_of("in_progress", ""), "pending");
        assert_eq!(bucket_of("queued", ""), "pending");
    }

    #[test]
    fn run_ids_come_from_run_and_job_links() {
        assert_eq!(
            run_id_from_url("https://github.com/o/r/actions/runs/123/job/456"),
            Some(123)
        );
        assert_eq!(
            run_id_from_url("https://github.com/o/r/actions/runs/987654321"),
            Some(987_654_321)
        );
        assert_eq!(run_id_from_url("https://vercel.com/o/r/abc"), None);
        assert_eq!(
            job_id_from_url("https://github.com/o/r/actions/runs/123/job/456"),
            Some(456)
        );
        assert_eq!(
            job_id_from_url("https://github.com/o/r/actions/runs/123"),
            None
        );
    }

    #[test]
    fn a_cut_log_says_its_end_is_missing() {
        assert_eq!(log_tail("one\ntwo\nthree", 5), "three");
        let cut = log_tail("start of a long log\n… [truncated]", 6);
        assert!(cut.starts_with("ng log"), "{cut}");
        assert!(cut.contains("goes on past what Orchevia reads"), "{cut}");
    }

    #[test]
    fn refs_and_commits_are_checked_before_gh_sees_them() {
        assert_eq!(branch_name(" refs/heads/release/1.2 "), "release/1.2");
        assert_eq!(branch_name("refs/tags/v1.2.0"), "v1.2.0");
        assert_eq!(branch_name("main"), "main");
        assert!(commit_sha_ok("0123abcdef"));
        assert!(!commit_sha_ok("main"));
        assert!(!commit_sha_ok("abc"));
    }
}
