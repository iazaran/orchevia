//! A Git worktree for one run (v1.1.0). A workflow can ask for it with
//! `defaults.worktree`: each run then works in its own checkout of the
//! project's repository, so it never touches the branch, the files or the
//! uncommitted changes of the person's own checkout, and two tickets can run
//! at the same time.
//!
//! The saved workflow and the run's snapshot keep the project folder. The run
//! records its worktree in `RunExecution`, and `bind` points the steps there
//! whenever the run starts, resumes or lists its files. A file inside Git's
//! own folder for the worktree names its owner. Nothing here ever passes
//! `--force`: a worktree that holds work Git does not have elsewhere stays.
//!
//! A run that a step of another run started gets a worktree of its own when
//! its workflow asks for one. Otherwise it shares the one of the run above, so
//! it sees that run's files and never works in the person's checkout. The run
//! above owns a shared folder and cleans it up.

use crate::agents::{AgentProfile, WorkingDirMode};
pub use crate::budget::Leaving;
use crate::db::{RunStatus, SqliteDb};
use crate::git::{git, git_all};
use crate::run_controls::RunExecution;
use crate::workflow::{Node, NodeKind, Workflow};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub mod left_behind;
mod newest;

/// The folder under the workspace folder that holds every run's worktree.
const PARENT: &str = "Worktrees";
/// Names the owner, in Git's folder for the worktree (never in the checkout).
const OWNER_FILE: &str = "orchevia-run";
/// A large repository takes a while to check out.
const CHECKOUT_SECS: u64 = 900;
const STATUS_SECS: u64 = 120;

/// Ignored files and folders that only tools write to and make again: they
/// never keep a worktree. Everything else that Git ignores (`.env`) does.
const REBUILDABLE: &[&str] = &[
    "node_modules",
    "bower_components",
    "venv",
    ".venv",
    ".tox",
    ".gradle",
    ".next",
    ".nuxt",
    ".output",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".parcel-cache",
    ".vite",
    ".angular",
    ".dart_tool",
    ".build",
    ".eslintcache",
    ".stylelintcache",
    ".phpunit.result.cache",
    ".phpunit.cache",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".nyc_output",
    ".DS_Store",
    "Thumbs.db",
    "Pods",
    "DerivedData",
    "__pycache__",
];
/// Folders for the results of tools, where a person or a step may also save
/// something. They keep a worktree when they hold a document or data.
const OUTPUT_FOLDERS: &[&str] = &["vendor", "target", "dist", "build", "coverage", "htmlcov"];
/// In one of these only the tool's own files are left, and the packages that a
/// build put under `target`.
const MADE_BY_TOOLS: &[&str] = &["CACHEDIR.TAG", "autoload.php", "modules.txt"];
const DOCUMENTS: &[&str] = &[
    "md", "markdown", "txt", "rtf", "pdf", "doc", "docx", "odt", "xls", "xlsx", "ods", "csv",
    "tsv", "ppt", "pptx", "odp", "sql", "sqlite", "sqlite3", "db", "patch", "diff", "key", "pem",
    "exe", "mp4", "mov", "webm", "mp3", "wav",
];
/// A finished package: a step may have made it to be kept.
const PACKAGES: &[&str] = &[
    "zip", "tar", "gz", "tgz", "xz", "zst", "7z", "dmg", "pkg", "deb", "rpm", "appimage", "msi",
    "msix", "apk", "aab", "ipa", "vsix", "whl",
];
/// What tools write into their output folders. Before a person removes a copy
/// from the list, only these files count as made again there.
const BUILT: &[&str] = &[
    "js", "mjs", "cjs", "ts", "mts", "cts", "css", "html", "map", "wasm", "svg", "ico", "woff",
    "woff2", "ttf", "otf", "eot", "br", "o", "a", "d", "so", "dll", "dylib", "lib", "pdb", "rlib",
    "rmeta", "class", "jar", "pyc", "pyo", "pyd", "lcov", "info", "gcda", "gcno",
];
/// Files with other endings that tools write next to those.
const BUILT_NAMES: &[&str] = &[
    "manifest.json",
    "asset-manifest.json",
    "package.json",
    "coverage-final.json",
    "coverage-summary.json",
    "clover.xml",
    "cobertura.xml",
    "cobertura-coverage.xml",
    "coverage.xml",
    "robots.txt",
    ".gitignore",
    ".gitkeep",
    ".nojekyll",
];
/// Where Cargo works under `target`. What it unpacks there is not a result.
const CARGO_WORK: &[&str] = &["deps", "build", "incremental", ".fingerprint"];
/// More entries than this are not looked through.
const MAX_LOOKED_AT: usize = 100_000;
/// More hidden or left commits than this are not looked at one by one.
const MAX_COMPARED: usize = 500;
/// A larger ignored file is not compared with the one of the project.
const MAX_SAME: u64 = 1024 * 1024;

/// The worktree of a run, kept in `RunExecution`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunWorktree {
    /// The repository the worktree belongs to.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub repo: String,
    /// The folder the run works in. Blank when it uses the project folder.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// The run it was made for. A recovery continues in the same folder.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub created: bool,
    /// It is the folder of the run that started this one, which cleans it up.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shared: bool,
    /// Why this run works in the project folder itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Why the folder stayed after the run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub removed: Option<RemovedWorktree>,
}

/// Where the work is once the folder is gone.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedWorktree {
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
}

/// What a request to remove a worktree did.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRemoval {
    pub removed: bool,
    /// Why nothing was removed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Only these ignored files are in the way: the person may agree to
    /// lose them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ignored: Vec<String>,
}

impl RunWorktree {
    fn fallback(note: String) -> Self {
        Self {
            note: Some(note),
            ..Self::default()
        }
    }

    /// The run has a folder of its own, made or still to make.
    fn isolated(&self) -> bool {
        !self.path.is_empty() && self.removed.is_none()
    }

    /// The folder exists as far as the run knows.
    fn present(&self) -> bool {
        self.isolated() && self.created
    }

    /// The folder is there and this run, not the one above it, cleans it up.
    fn owned(&self) -> bool {
        self.present() && !self.shared
    }
}

/// Whether the workflow asks for a worktree for each run.
pub fn enabled(workflow: &Workflow) -> bool {
    workflow.defaults.as_ref().is_some_and(|d| d.worktree)
}

/// Whether that worktree starts from the newest state on the server.
pub(crate) fn starts_fresh(workflow: &Workflow) -> bool {
    enabled(workflow) && workflow.defaults.as_ref().is_some_and(|d| d.worktree_fresh)
}

/// What is wrong with that choice. Mirrors `freshProblems` in `worktree.ts`.
pub(crate) fn fresh_problem(workflow: &Workflow) -> Option<(&'static str, String)> {
    if !workflow.defaults.as_ref()?.worktree_fresh {
        return None;
    }
    if !enabled(workflow) {
        return Some((
            "worktree-fresh-alone",
            "Only a run with its own copy can start from the newest state on the server. Turn on “Let each run work in its own copy” too.".into(),
        ));
    }
    let branch = newest::chosen_branch(workflow)?;
    let problem = crate::git::validate_branch_name(branch).err()?;
    Some(("git-branch-invalid", problem))
}

/// A Git step that adds or removes worktrees itself, in a workflow that
/// already gives each run one: the two would work against each other.
pub(crate) const OWN_WORKTREE_STEP: &str = "Each run already gets its own worktree. Remove this step, or turn off the separate worktree in the workflow's settings.";

fn works_in_project(kind: NodeKind) -> bool {
    matches!(
        kind,
        NodeKind::Agent | NodeKind::Command | NodeKind::File | NodeKind::Git | NodeKind::GitHub
    )
}

fn filled(dir: Option<&str>) -> Option<&str> {
    dir.map(str::trim).filter(|d| !d.is_empty())
}

fn project_folder(workflow: &Workflow) -> Option<&str> {
    filled(
        workflow
            .defaults
            .as_ref()
            .and_then(|d| d.repo_dir.as_deref()),
    )
    .or_else(|| {
        // A file can be anywhere, so its folder counts when no other step has
        // one.
        [false, true].into_iter().find_map(|file| {
            let mut steps = workflow.nodes.iter();
            steps
                .by_ref()
                .filter(|n| works_in_project(n.kind) && (n.kind == NodeKind::File) == file)
                .find_map(|n| filled(n.config.working_dir.as_deref()))
        })
    })
}

/// Every folder that the workflow names for its work.
fn folders(workflow: &Workflow) -> impl Iterator<Item = &str> {
    let steps = workflow.nodes.iter().filter(|n| works_in_project(n.kind));
    steps
        .map(|n| n.config.working_dir.as_deref())
        .chain(workflow.defaults.iter().map(|d| d.repo_dir.as_deref()))
        .filter_map(filled)
}

/// Where `dir` is inside the worktree, when it is part of the repository.
fn moved(worktree: &RunWorktree, dir: &str) -> Option<String> {
    let target = in_copy(worktree, Path::new(dir.trim()))?;
    Some(target.to_string_lossy().into_owned())
}

/// The worktrees of the runs above this one, the nearest first. A run in
/// between may have none, when no step of its own works in the project.
pub(crate) fn above(
    db: &SqliteDb,
    origin: Option<&crate::nested::Origin>,
) -> crate::db::DbResult<Vec<RunWorktree>> {
    let mut found = Vec::new();
    let mut next = origin.map(|origin| origin.parent_run_id.clone());
    while let Some(run) = next.map(|id| db.get_run(&id)).transpose()?.flatten() {
        found.extend(run.execution.worktree);
        next = run.execution.nested.map(|origin| origin.parent_run_id);
    }
    Ok(found)
}

/// Where a file of a File step is in the run's own copy, when its name is one in
/// the repository. A link in the repository that leads elsewhere is still a name
/// in it, so the file never slips past the copy through it.
pub(crate) fn file_in_copy(worktree: &RunWorktree, path: &Path) -> Option<PathBuf> {
    if worktree.path.is_empty() {
        return None;
    }
    let inside = |at: &Path| {
        // `C:` alone is the folder that Orchevia works in on this drive.
        if !at.is_absolute() {
            return None;
        }
        let real = crate::paths::real(at).ok()?;
        real.strip_prefix(&worktree.repo).map(PathBuf::from).ok()
    };
    // The way so far, and what it is called in the repository.
    let mut at = PathBuf::new();
    let mut named: Option<PathBuf> = None;
    for part in path.components() {
        if part == Component::ParentDir {
            at = named.as_ref().map_or_else(
                || crate::paths::real(&at).unwrap_or_else(|_| at.clone()),
                |rel| Path::new(&worktree.repo).join(rel),
            );
            at.pop();
            named = named.and_then(|mut rel| rel.pop().then_some(rel));
            continue;
        }
        at.push(part);
        named = inside(&at).or_else(|| named.map(|rel| rel.join(part)));
    }
    let rel = named?;
    // The copy can be inside the project, when the workspace is.
    let copy = Path::new(&worktree.path);
    if worktree.path != worktree.repo && Path::new(&worktree.repo).join(&rel).starts_with(copy) {
        return None;
    }
    Some(if rel.as_os_str().is_empty() {
        copy.to_path_buf()
    } else {
        copy.join(rel)
    })
}

/// The copy that this path names a place in.
pub(crate) fn copy_with<'a>(
    mut worktrees: impl Iterator<Item = &'a RunWorktree>,
    path: &Path,
) -> Option<PathBuf> {
    let mut plain = PathBuf::new();
    for part in path.components() {
        match part {
            Component::ParentDir => {
                plain.pop();
            }
            part => plain.push(part),
        }
    }
    let found = worktrees.find(|one| !one.path.is_empty() && plain.starts_with(&one.path));
    found.map(|one| PathBuf::from(&one.path))
}

/// The same for a folder that a step works in, which may not be there yet.
fn in_copy(worktree: &RunWorktree, path: &Path) -> Option<PathBuf> {
    if worktree.path.is_empty() {
        return None;
    }
    let real = |path: &Path| {
        let found = path.ancestors().find_map(|above| {
            let real = crate::paths::real(above).ok()?;
            let rest = path.strip_prefix(above).ok()?;
            Some(if rest.as_os_str().is_empty() {
                real
            } else {
                real.join(rest)
            })
        });
        found.unwrap_or_else(|| path.to_path_buf())
    };
    let whole = real(path);
    // A link in the project that leads elsewhere is still a name in it.
    let as_named = || Some(real(path.parent()?).join(path.file_name()?));
    let real = Some(whole)
        .filter(|whole| whole.starts_with(&worktree.repo) || whole.starts_with(&worktree.path))
        .or_else(as_named)?;
    // The copy can be inside the project, when the workspace is.
    if worktree.path != worktree.repo && real.starts_with(&worktree.path) {
        return None;
    }
    let rel = real.strip_prefix(&worktree.repo).ok()?;
    Some(if rel.as_os_str().is_empty() {
        PathBuf::from(&worktree.path)
    } else {
        Path::new(&worktree.path).join(rel)
    })
}

/// The workflow with every folder of the repository replaced by the same
/// folder in the run's worktree. Folders elsewhere stay as they are.
pub fn bind(workflow: &Workflow, worktree: Option<&RunWorktree>) -> Workflow {
    let mut bound = workflow.clone();
    let Some(worktree) = worktree.filter(|w| !w.path.is_empty()) else {
        return bound;
    };
    if let Some(defaults) = &mut bound.defaults {
        if let Some(dir) = filled(defaults.repo_dir.as_deref()).and_then(|dir| moved(worktree, dir))
        {
            defaults.repo_dir = Some(dir);
        }
    }
    for node in &mut bound.nodes {
        let config = &mut node.config;
        if let Some(dir) =
            filled(config.working_dir.as_deref()).and_then(|dir| moved(worktree, dir))
        {
            config.working_dir = Some(dir);
        }
        // A script often finds its project from its own place, so the main
        // checkout's copy would work on the main checkout.
        if let Some(script) = filled(config.script_file.as_deref())
            .filter(|s| Path::new(s).is_absolute())
            .and_then(|script| moved(worktree, script))
        {
            config.script_file = Some(script);
        }
    }
    bound
}

/// Letters, digits, `-`, `_` and `.` of a name, short enough for a folder.
fn slug(name: &str, max: usize) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if out.len() >= max {
            break;
        }
        if c.is_ascii_alphanumeric() || matches!(c, '_' | '.') {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches(['-', '.']).to_string()
}

/// The run's ticket, for the folder name only.
fn ticket(workflow: &Workflow, inputs: &HashMap<String, String>) -> Option<String> {
    let vars: HashMap<String, String> = inputs
        .iter()
        .map(|(name, value)| (format!("input.{name}"), value.clone()))
        .collect();
    let from_step = workflow
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Ticket)
        .filter_map(|n| n.config.ticket_key.as_deref())
        .find_map(|template| crate::prompt::render_prompt_strict(template, &vars).ok());
    let value = from_step.or_else(|| {
        ["ticket", "ticketKey", "ticket_key"]
            .iter()
            .find_map(|name| inputs.get(*name).cloned())
    })?;
    if let Some(story) = crate::ticket::shortcut_story_id(&value) {
        return Some(format!("SC-{story}"));
    }
    let key = crate::ticket::ticket_key(&value).to_ascii_uppercase();
    let (project, number) = key.split_once('-')?;
    let valid = key.len() <= 60
        && project.starts_with(|c: char| c.is_ascii_uppercase())
        && project
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
        && !number.is_empty()
        && number.bytes().all(|b| b.is_ascii_digit());
    valid.then_some(key)
}

/// `<workspace>/Worktrees/<repository>-<hash>/<ticket or workflow>-<run>`.
fn new_path(
    db: &SqliteDb,
    repo: &Path,
    workflow: &Workflow,
    run_id: &str,
    inputs: &HashMap<String, String>,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let root = crate::workspace::root(db)
        .ok_or("Choose a workspace folder in Settings → Tools & folders first.")?;
    let hash: String = Sha256::digest(repo.as_os_str().as_encoded_bytes())[..4]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let name = repo
        .file_name()
        .map(|n| slug(&n.to_string_lossy(), 40))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "repository".into());
    let folder = format!("{name}-{hash}");
    let parent = root.join(PARENT).join(&folder);
    let existing = parent
        .ancestors()
        .find(|dir| dir.exists())
        .ok_or("The workspace folder does not exist.")?;
    if crate::git::inside_repository(existing) {
        return Err(format!(
            "The workspace folder {} is inside a Git repository. Choose another one in Settings → Tools & folders to give each run its own worktree.",
            root.display()
        ));
    }
    std::fs::create_dir_all(&parent)
        .map_err(|e| format!("Could not create the folder {}: {e}", parent.display()))?;
    // `Worktrees` may be a link to another disk. A link below it leads to a
    // folder Orchevia did not make.
    let made = crate::paths::real(root.join(PARENT))
        .map_err(|e| e.to_string())?
        .join(folder);
    let parent = crate::paths::real(parent).map_err(|e| e.to_string())?;
    if made != parent {
        return Err(format!(
            "{} is a link to {}. Remove the link, so Orchevia can make its own folder for the worktrees of this project.",
            made.display(),
            parent.display()
        ));
    }
    let label = ticket(workflow, inputs)
        .or_else(|| Some(slug(&workflow.name, 40)).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "run".into());
    let id: Vec<char> = run_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let id: String = id[id.len().saturating_sub(6)..].iter().collect();
    for attempt in 1..100 {
        let name = if attempt == 1 {
            format!("{label}-{id}")
        } else {
            format!("{label}-{id}-{attempt}")
        };
        let path = parent.join(name);
        if path.symlink_metadata().is_err() {
            return path
                .to_str()
                .map(str::to_string)
                .ok_or_else(|| "The worktree folder name is not valid UTF-8.".into());
        }
    }
    Err(format!(
        "Too many worktree folders for this run in {}.",
        parent.display()
    ))
}

/// The steps that would work in the repository must follow the step's folder.
fn check_profile(profile: &AgentProfile) -> Result<(), String> {
    if profile.working_dir_mode == WorkingDirMode::Node {
        return Ok(());
    }
    Err(format!(
        "AI agent '{}' uses a folder of its own, so it would not work in this run's worktree. Set its working folder to the step's folder, or turn off the separate worktree for this workflow.",
        profile.name
    ))
}

/// Every AI agent that works in the repository must follow the step's folder.
fn check_profiles(
    db: &SqliteDb,
    workflow: &Workflow,
    worktree: &RunWorktree,
) -> Result<(), String> {
    let project_dir = workflow
        .defaults
        .as_ref()
        .and_then(|d| d.repo_dir.as_deref());
    for node in workflow.nodes.iter().filter(|n| n.kind == NodeKind::Agent) {
        let dir = filled(node.config.working_dir.as_deref()).or(filled(project_dir));
        if dir.and_then(|dir| moved(worktree, dir)).is_none() {
            continue;
        }
        if let Some(id) = node.config.agent_profile_id.as_deref() {
            if let Some(profile) = db
                .get_effective_agent_profile(id)
                .map_err(|e| e.to_string())?
            {
                check_profile(&profile)?;
            }
        }
    }
    Ok(())
}

/// The paths of the File steps, as the person wrote them.
fn files_of(workflow: &Workflow) -> impl Iterator<Item = &str> {
    let steps = workflow.nodes.iter().filter(|n| n.kind == NodeKind::File);
    steps.filter_map(|n| filled(n.config.file.as_ref().map(|work| work.path.as_str())))
}

/// Whether a File step names a whole path in the repository.
fn names_file_in(workflow: &Workflow, worktree: &RunWorktree) -> bool {
    files_of(workflow).any(|path| {
        let path = PathBuf::from(crate::workspace::plain_path_input(path));
        path.is_absolute() && file_in_copy(worktree, &path).is_some()
    })
}

/// Where a run works that a step of another run starts: in its own worktree
/// when its workflow asks for one, else in the one of the nearest run above that
/// has the same repository, else in its usual folders.
pub(crate) fn plan_below(
    db: &SqliteDb,
    workflow: &Workflow,
    run_id: &str,
    inputs: &HashMap<String, String>,
    above: &[RunWorktree],
) -> Result<Option<RunWorktree>, String> {
    if enabled(workflow) {
        return plan(db, workflow, run_id, inputs);
    }
    let above: Vec<_> = above.iter().filter(|w| w.present()).collect();
    let nearest = above
        .iter()
        .find(|w| bind(workflow, Some(w)) != *workflow)
        .or_else(|| above.iter().find(|w| names_file_in(workflow, w)))
        // The path of a file can also come from the run above.
        .or_else(|| {
            above
                .first()
                .filter(|_| files_of(workflow).next().is_some())
        })
        .copied();
    let Some(nearest) = nearest else {
        return Ok(None);
    };
    // The other folder would be the person's own checkout, which the run above
    // promised to leave alone.
    let split = folders(workflow)
        .filter(|dir| moved(nearest, dir).is_none())
        .find(|dir| above.iter().any(|w| moved(w, dir).is_some()));
    if let Some(dir) = split {
        return Err(format!(
            "This workflow works in {} and in {dir}. The runs above it have a separate worktree for each, and one run can use only one of them. Make a workflow for each folder.",
            nearest.repo
        ));
    }
    check_profiles(db, workflow, nearest)?;
    Ok(Some(RunWorktree {
        shared: true,
        kept: None,
        ..nearest.clone()
    }))
}

/// The server that the copy of a run starts from. Without one, a run would
/// start from what is there, new or old. Asks nobody outside this computer.
pub(crate) fn server_of(workflow: &Workflow) -> Result<String, String> {
    let project = project_folder(workflow)
        .ok_or("This workflow has no project folder, so a run cannot start from the newest state on the server. Choose the folder of a project that uses Git, or turn off “Start from the newest state on the server” in the settings of the workflow.")?;
    if !crate::engine::is_executable_available("git") {
        return Err("Git was not found, so a run cannot start from the newest state on the server. Install Git first.".into());
    }
    let root = crate::git::discover_root(project)
        .ok_or_else(|| format!("{project} is not a Git repository, so a run cannot start from the newest state on the server. Choose the folder of a project that uses Git, or turn off “Start from the newest state on the server” in the settings of the workflow."))?;
    newest::remote(&root, newest::chosen_branch(workflow))
}

/// Decide where a new run works. Makes nothing yet, except the parent folder.
/// `None` when the workflow does not ask for a worktree.
pub fn plan(
    db: &SqliteDb,
    workflow: &Workflow,
    run_id: &str,
    inputs: &HashMap<String, String>,
) -> Result<Option<RunWorktree>, String> {
    if !enabled(workflow) {
        return Ok(None);
    }
    if starts_fresh(workflow) {
        server_of(workflow)?;
    }
    let Some(project) = project_folder(workflow) else {
        return Ok(Some(RunWorktree::fallback(
            "This workflow has no project folder, so the run has no worktree of its own.".into(),
        )));
    };
    if !crate::engine::is_executable_available("git") {
        return Ok(Some(RunWorktree::fallback(format!(
            "Git was not found, so this run works in {project} itself."
        ))));
    }
    let Some(root) = crate::git::discover_root(project) else {
        return Ok(Some(RunWorktree::fallback(format!(
            "{project} is not a Git repository, so this run works in that folder itself."
        ))));
    };
    let repo = crate::paths::real(&root)
        .map_err(|e| format!("Could not open the repository {root}: {e}"))?;
    let mut worktree = RunWorktree {
        repo: repo
            .to_str()
            .ok_or("The repository folder name is not valid UTF-8.")?
            .to_string(),
        owner: run_id.to_string(),
        ..RunWorktree::default()
    };
    if git(&root, &["rev-parse", "--verify", "HEAD^{commit}"], 10).is_err() {
        return Err(format!(
            "{root} has no commit yet, so this run cannot get its own worktree. Make a first commit, or turn off the separate worktree for this workflow."
        ));
    }
    // Any path will do to see which steps work in the repository.
    worktree.path.clone_from(&worktree.repo);
    check_profiles(db, workflow, &worktree)?;
    worktree.path = new_path(db, &repo, workflow, run_id, inputs)?;
    Ok(Some(worktree))
}

/// Git's own folder for a worktree, read without running Git.
fn admin_dir(path: &Path) -> Option<PathBuf> {
    if crate::paths::real(path).ok()? != path {
        return None;
    }
    let link = path.join(".git");
    let text = std::fs::read_to_string(&link).ok()?;
    let admin = crate::paths::real(path.join(text.trim().strip_prefix("gitdir:")?.trim())).ok()?;
    let back = std::fs::read_to_string(admin.join("gitdir")).ok()?;
    let back = crate::paths::real(admin.join(back.trim())).ok()?;
    (back == crate::paths::real(link).ok()?).then_some(admin)
}

/// The folder is still the worktree Orchevia made for this run.
fn verify(worktree: &RunWorktree) -> Result<(), String> {
    let owner = admin_dir(Path::new(&worktree.path))
        .and_then(|admin| std::fs::read_to_string(admin.join(OWNER_FILE)).ok());
    if owner.as_deref() == Some(worktree.owner.as_str()) {
        return Ok(());
    }
    Err(format!(
        "The worktree of this run is missing or was replaced: {}. Nothing more was done there. Start a new run.",
        worktree.path
    ))
}

/// `start` is the commit that it begins with.
fn create(worktree: &RunWorktree, start: &str) -> Result<(), String> {
    if Path::new(&worktree.path).symlink_metadata().is_ok() {
        return Err(format!("{} already exists.", worktree.path));
    }
    // Detached: the project's own checkout may be on the branch, and a branch
    // step makes the run's branch here.
    git(
        &worktree.repo,
        &["worktree", "add", "--detach", &worktree.path, start],
        CHECKOUT_SECS,
    )
    .map_err(|e| format!("Git could not make the worktree for this run: {e}"))?;
    let admin = admin_dir(Path::new(&worktree.path))
        .ok_or_else(|| format!("Git made no worktree at {}.", worktree.path))?;
    std::fs::write(admin.join(OWNER_FILE), &worktree.owner)
        .map_err(|e| format!("Could not mark the worktree at {}: {e}", worktree.path))
}

/// Every project folder of the workflow must exist in the new checkout.
fn check_folders(bound: &Workflow, worktree: &RunWorktree) -> Result<(), String> {
    for dir in folders(bound) {
        let dir = Path::new(dir);
        if let Ok(rel) = dir.strip_prefix(&worktree.path) {
            if !dir.is_dir() && starts_fresh(bound) {
                return Err(format!(
                    "The folder '{}' is not in the newest state of {} on the server, so it is missing in this run's worktree. Choose a branch that has it, or push it first.",
                    rel.display(),
                    worktree.repo
                ));
            }
            if !dir.is_dir() {
                return Err(format!(
                    "The folder '{}' is not in the last commit of {}, so it is missing in this run's worktree. Commit it first, or turn off the separate worktree for this workflow.",
                    rel.display(),
                    worktree.repo
                ));
            }
        }
    }
    Ok(())
}

/// Make the run's worktree, or check it when the run comes back, and return
/// the workflow bound to it. `None` when the run works in its usual folders.
pub(crate) async fn enter(
    db: &Arc<SqliteDb>,
    run_id: &str,
    workflow: &Workflow,
    execution: &mut RunExecution,
    cancelled: &Arc<AtomicBool>,
) -> Result<Option<Workflow>, String> {
    let stays = (execution.privacy.as_ref()).is_some_and(crate::private_mode::Privacy::is_local);
    let Some(worktree) = execution.worktree.as_mut().filter(|w| !w.path.is_empty()) else {
        return Ok(None);
    };
    // A run cancelled before its first step needs no checkout.
    if !worktree.created && cancelled.load(Ordering::SeqCst) {
        return Ok(None);
    }
    let mut entered = worktree.clone();
    let db = Arc::clone(db);
    let run = run_id.to_string();
    let source = workflow.clone();
    let stop = Arc::clone(cancelled);
    let made = tokio::task::spawn_blocking(move || {
        if entered.removed.is_some() {
            return Err("The worktree of this run was removed. Start a new run.".to_string());
        }
        if !entered.created {
            let start = if !starts_fresh(&source) {
                "HEAD".to_string()
            } else if stays {
                return Err(crate::private_mode::strict::fetches().text());
            } else {
                let branch = newest::chosen_branch(&source);
                match newest::fetch(&entered.repo, branch, &stop) {
                    Ok(commit) => commit,
                    Err(newest::Missing::Because(problem)) => return Err(problem),
                    Err(newest::Missing::Cancelled) => return Ok(None),
                }
            };
            create(&entered, &start)?;
            entered.created = true;
            db.set_run_worktree(&run, &entered)
                .map_err(|e| e.to_string())?;
        }
        verify(&entered)?;
        let bound = bind(&source, Some(&entered));
        check_folders(&bound, &entered)?;
        Ok(Some((entered, bound)))
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some((entered, bound)) = made else {
        return Ok(None);
    };
    *worktree = entered;
    Ok(Some(bound))
}

/// Before a step works in the run's worktree: it is still there, and the AI
/// agent still follows the step's folder (its settings can change while a run
/// waits). `dir` is the folder the step would use.
pub(crate) fn check_step(
    db: &SqliteDb,
    execution: &RunExecution,
    node: &Node,
    dir: Option<&str>,
) -> Result<(), String> {
    let Some(worktree) = its_worktree(execution, node, dir) else {
        return Ok(());
    };
    verify(worktree)?;
    if node.kind == NodeKind::Agent {
        let id = node.config.agent_profile_id.as_deref().unwrap_or("");
        if let Ok(Some(profile)) = db.get_effective_agent_profile(id) {
            check_profile(&profile)?;
        }
    }
    Ok(())
}

/// The worktree of the run, when this step works in it.
fn its_worktree<'a>(
    execution: &'a RunExecution,
    node: &Node,
    dir: Option<&str>,
) -> Option<&'a RunWorktree> {
    let worktree = execution.worktree.as_ref().filter(|w| !w.path.is_empty())?;
    let inside = dir.is_some_and(|dir| Path::new(dir).starts_with(&worktree.path));
    (works_in_project(node.kind) && inside).then_some(worktree)
}

/// The same for an AI that the step does not name: it follows the folder too.
pub(crate) fn check_ai(
    execution: &RunExecution,
    node: &Node,
    dir: Option<&str>,
    profile: &AgentProfile,
) -> Result<(), String> {
    match its_worktree(execution, node, dir) {
        Some(_) => check_profile(profile),
        None => Ok(()),
    }
}

/// A run goes on in the place where it began. When the changed workflow wants
/// to work somewhere else, the files of the finished steps are not there.
pub(crate) fn check_change(
    db: &SqliteDb,
    workflow: &Workflow,
    source: &crate::db::StoredRun,
    above: &[RunWorktree],
) -> Result<(), String> {
    if source.execution.options.practice() {
        return Ok(());
    }
    let own = |worktree: Option<RunWorktree>| worktree.filter(|w| !w.path.is_empty());
    let now = own(plan_below(db, workflow, &source.id, &source.inputs, above)?);
    let then = own(source.execution.worktree.clone());
    match (now, then) {
        (None, _) => Ok(()),
        (Some(now), Some(then)) if now.repo == then.repo => Ok(()),
        _ => Err("The workflow now works in a separate copy of the project, and this run began somewhere else. Start a new run instead.".into()),
    }
}

/// The worktree a recovery of `source` works in: the same folder, with the
/// files of the steps it reuses. `above` are the worktrees of the runs above
/// the recovery, when a step starts it.
pub(crate) fn for_recovery(
    db: &SqliteDb,
    workflow: &Workflow,
    source: &crate::db::StoredRun,
    new_id: &str,
    above: &[RunWorktree],
) -> Result<Option<RunWorktree>, String> {
    let Some(worktree) = source.execution.worktree.as_ref() else {
        // The changed workflow asks for one and cannot have it: say why.
        let now = plan_below(db, workflow, new_id, &source.inputs, above)?;
        return Ok(now.filter(|now| now.path.is_empty()));
    };
    if worktree.shared {
        return match plan_below(db, workflow, new_id, &source.inputs, above)? {
            Some(shared) if shared.path == worktree.path => Ok(Some(shared)),
            _ => Err("The run that starts this one works in another folder now.".into()),
        };
    }
    if worktree.path.is_empty() {
        return Ok(Some(worktree.clone()));
    }
    if worktree.removed.is_some() {
        return Err(
            "The worktree of this run was removed, so the run cannot continue in it. Start a new run instead."
                .into(),
        );
    }
    // Orchevia may have closed between making the folder and noting it.
    if !worktree.created && verify(worktree).is_err() {
        return plan(db, workflow, new_id, &source.inputs);
    }
    verify(worktree)?;
    if in_use(db, &worktree.path)? {
        return Err("Another run still works in the worktree of this run. Let it finish, or cancel it first.".into());
    }
    Ok(Some(RunWorktree {
        created: true,
        kept: None,
        ..worktree.clone()
    }))
}

/// Whether a running or paused run works in the folder.
fn in_use(db: &SqliteDb, path: &str) -> Result<bool, String> {
    Ok(db
        .runs_with_worktree()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|(_, status, worktree)| {
            worktree.path == path && matches!(status, RunStatus::Running | RunStatus::Paused)
        }))
}

/// Which files that Git ignores may go with a worktree.
#[derive(Clone, Copy, PartialEq)]
enum Ignored {
    /// Those that tools make again, and no document or data.
    MadeAgain,
    /// Only those that tools are known to write. For the list of copies, where
    /// a person removes many at once and may not know what is in each, and for a
    /// step that removes a worktree of the person's own.
    Known,
    /// All, because the person read their names and agreed.
    All,
}

/// What is in a worktree that Git has nowhere else.
#[derive(Debug, Default)]
struct Leftovers {
    /// Somebody told Git to keep it, with this reason or an empty one.
    locked: Option<String>,
    branch: Option<String>,
    commit: String,
    changes: Vec<String>,
    /// Commits that nothing but this worktree holds.
    loose_commits: bool,
    /// Git never removes a worktree whose submodules were fetched, unless forced.
    submodules: bool,
    ignored: Vec<String>,
}

impl Leftovers {
    /// Why the folder must stay whatever the person says.
    fn unsaved(&self) -> Option<String> {
        if let Some(why) = &self.locked {
            Some(match why.is_empty() {
                true => "Somebody locked it in Git.".into(),
                false => format!("Somebody locked it in Git: {why}."),
            })
        } else if !self.changes.is_empty() {
            Some(format!(
                "It has changes that are not committed: {}.",
                names(&self.changes)
            ))
        } else if self.loose_commits {
            Some("It has commits that are not on any branch.".into())
        } else if self.submodules {
            Some("It has submodules, and Git does not remove such a folder. Check whether you still need something in it, then delete the folder yourself.".into())
        } else {
            None
        }
    }

    fn reason(&self) -> Option<String> {
        self.unsaved().or_else(|| {
            (!self.ignored.is_empty()).then(|| {
                format!(
                    "It has files that Git ignores, so they exist only there: {}.",
                    names(&self.ignored)
                )
            })
        })
    }
}

fn names(files: &[String]) -> String {
    let shown = files
        .iter()
        .take(3)
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(", ");
    match files.len() {
        0..=3 => shown,
        more => format!("{shown} and {} more", more - 3),
    }
}

/// What speaks against losing a file or folder that Git ignores: it itself, or a
/// document or data that somebody saved in it. `None` when tools make it again.
fn in_the_way(root: &Path, file: &str, ignored: Ignored) -> Option<String> {
    let parts: Vec<&str> = file.split('/').filter(|part| !part.is_empty()).collect();
    if parts.iter().any(|part| REBUILDABLE.contains(part))
        || [".pyc", ".pyo", ".tsbuildinfo", ".class", ".o"]
            .iter()
            .any(|end| file.ends_with(end))
    {
        return None;
    }
    let Some(at) = parts.iter().position(|part| OUTPUT_FOLDERS.contains(part)) else {
        return Some(file.to_string());
    };
    let folder = root.join(parts[..=at].join("/"));
    let target = parts[at] == "target";
    let made = MADE_BY_TOOLS.iter().any(|name| folder.join(name).is_file());
    if made && !target {
        return None;
    }
    let made = made || (target && folder.with_file_name("pom.xml").is_file());
    let found = result_in(root.join(file), made, ignored)?;
    let inside = found.strip_prefix(root).ok();
    Some(inside.map_or_else(|| file.to_string(), crate::paths::with_slashes))
}

/// The first finished package in a folder, or the file itself. When no tool made
/// the folder (`made`), also a document, data or settings. What cannot be looked
/// at counts too.
fn result_in(path: PathBuf, made: bool, ignored: Ignored) -> Option<PathBuf> {
    let mut open = vec![path];
    let mut seen = 0;
    while let Some(path) = open.pop() {
        seen += 1;
        let Ok(kind) = path.symlink_metadata() else {
            return Some(path);
        };
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if kind.is_dir() {
            let work = made && CARGO_WORK.contains(&name.as_str());
            if work || REBUILDABLE.contains(&name.as_str()) {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&path) else {
                return Some(path);
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    return Some(path);
                };
                open.push(entry.path());
            }
        } else if kind.is_file() {
            let end = name.rsplit_once('.').map_or("", |(_, end)| end);
            // Bundlers put these next to their output.
            let copied = name == "robots.txt"
                || name == "notice.txt"
                || (name.contains("license") && matches!(end, "txt" | "md"));
            let document = DOCUMENTS.contains(&end) && !copied;
            let built = copied || BUILT.contains(&end) || BUILT_NAMES.contains(&name.as_str());
            if ignored == Ignored::Known && !made && !built {
                return Some(path);
            }
            if PACKAGES.contains(&end) || (!made && (document || name.starts_with(".env"))) {
                return Some(path);
            }
        }
        if seen + open.len() > MAX_LOOKED_AT {
            return Some(path);
        }
    }
    None
}

/// Tracked files with content that Git was told not to compare
/// (`assume-unchanged`, `skip-worktree`). Neither `git status` nor
/// `git worktree remove` sees their changes.
fn hidden_changes(path: &str) -> Result<Vec<String>, String> {
    let listed = git_all(path, &["ls-files", "-v", "-z"], STATUS_SECS)?;
    let files: Vec<&str> = listed
        .split('\0')
        .filter_map(|entry| entry.split_once(' '))
        .filter(|(tag, _)| *tag == "S" || tag.starts_with(|c: char| c.is_ascii_lowercase()))
        .map(|(_, file)| file)
        // A sparse checkout leaves most of them out.
        .filter(|file| Path::new(path).join(file).symlink_metadata().is_ok())
        .collect();
    if files.len() > MAX_COMPARED {
        return Ok(files.into_iter().map(String::from).collect());
    }
    let same = |file: &str| {
        let saved = git(path, &["rev-parse", &format!(":{file}")], STATUS_SECS).ok()?;
        let now = git(path, &["hash-object", "--", file], STATUS_SECS).ok()?;
        Some(saved == now)
    };
    let changed = files.into_iter().filter(|file| same(file) != Some(true));
    Ok(changed.map(String::from).collect())
}

/// Commits made here that no branch, tag, remote branch or log of a branch
/// has. They are only in this worktree's own log, which goes with it.
fn has_loose_commits(worktree: &RunWorktree, head: &str) -> Result<bool, String> {
    let path = &worktree.path;
    let ids = |args: &[&str]| -> Result<Vec<String>, String> {
        let text = git_all(path, args, STATUS_SECS)?;
        let mut ids: Vec<String> = text.lines().map(|line| line.trim().to_string()).collect();
        ids.sort();
        ids.dedup();
        Ok(ids)
    };
    let mut commits = ids(&["log", "--walk-reflogs", "--format=%H", "HEAD"])?;
    if commits.is_empty() {
        return Err(
            "Git keeps no log here, so Orchevia cannot tell whether every commit is on a branch."
                .into(),
        );
    }
    if commits.len() > MAX_COMPARED {
        return Err(
            "Too many commits were made here to tell whether every one is on a branch.".into(),
        );
    }
    commits.push(head.to_string());
    let mut args = vec!["rev-list"];
    args.extend(commits.iter().map(String::as_str));
    args.extend(["--not", "--branches", "--tags", "--remotes"]);
    // The project's own checkout may be on a commit without a branch.
    let project = crate::git::head_sha(&worktree.repo).ok();
    args.extend(project.as_deref());
    let loose = ids(&args)?;
    if loose.is_empty() {
        return Ok(false);
    }
    // What a branch had before an amend or a rebase stays in the branch's log.
    let logged = ids(&["log", "--walk-reflogs", "--branches", "--format=%H"])?;
    Ok(loose.iter().any(|id| logged.binary_search(id).is_err()))
}

fn look(worktree: &RunWorktree, ignored: Ignored) -> Result<Leftovers, String> {
    let path = &worktree.path;
    // Explicit options: the person's Git settings may hide untracked files.
    let status = git_all(
        path,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=normal",
            "--ignored=traditional",
            "--ignore-submodules=none",
        ],
        STATUS_SECS,
    )?;
    let admin = admin_dir(Path::new(path));
    let lock = admin.as_ref().map(|admin| admin.join("locked"));
    let mut found = Leftovers {
        submodules: admin.is_some_and(|admin| admin.join("modules").is_dir()),
        locked: lock.filter(|lock| lock.exists()).map(|lock| {
            let why = std::fs::read_to_string(lock).unwrap_or_default();
            why.trim().trim_end_matches('.').to_string()
        }),
        ..Leftovers::default()
    };
    for entry in status.split('\0').filter(|e| !e.trim().is_empty()) {
        let (code, file) = entry.split_at_checked(3).unwrap_or(("", entry));
        let file = file.to_string();
        if code.starts_with("!!") {
            if in_the_way(Path::new(path), &file, ignored).is_some() {
                found.ignored.push(file);
            }
        } else {
            found.changes.push(file);
        }
    }
    found.commit = crate::git::head_sha(path)?;
    found.branch = crate::git::current_branch(path)
        .ok()
        .filter(|name| name != "HEAD");
    found.changes.extend(hidden_changes(path)?);
    found.loose_commits = has_loose_commits(worktree, &found.commit)?;
    Ok(found)
}

/// Why a worktree must stay that a step of the person's own wants to remove, or
/// `None` when Git has everything in it.
pub(crate) fn why_it_stays(repo: &str, path: &str) -> Result<Option<String>, String> {
    let real =
        crate::paths::real(path).map_err(|_| format!("There is no worktree at '{path}'."))?;
    let worktree = RunWorktree {
        repo: repo.to_string(),
        path: real.to_string_lossy().into_owned(),
        ..RunWorktree::default()
    };
    let mut found = look(&worktree, Ignored::Known)?;
    // A copy of a file that the project still has, such as its `.env`. A link in
    // the project can lead back into this folder, and then there is only one.
    let same = |file: &String| {
        let here = real.join(file);
        let own = crate::paths::real(Path::new(repo).join(file)).ok();
        let Some(own) = own.filter(|own| !own.starts_with(&real)) else {
            return false;
        };
        let size = here.metadata().map_or(u64::MAX, |meta| meta.len());
        let read = |path: &Path| std::fs::read(path).ok();
        size <= MAX_SAME && read(&here).is_some_and(|here| read(&own) == Some(here))
    };
    found.ignored.retain(|file| !same(file));
    // Not only the folder, such as `build/`: nobody would look for it there.
    for file in &mut found.ignored {
        if let Some(inside) = in_the_way(&real, file, Ignored::Known) {
            *file = inside;
        }
    }
    Ok(found.reason())
}

/// Remove a worktree nobody works in. Git checks again and refuses a folder
/// with changes; it is never forced.
fn remove(worktree: &RunWorktree, found: &Leftovers) -> Result<RemovedWorktree, String> {
    git(
        &worktree.repo,
        &[
            "-c",
            "status.showUntrackedFiles=normal",
            "worktree",
            "remove",
            &worktree.path,
        ],
        CHECKOUT_SECS,
    )?;
    if let Some(parent) = Path::new(&worktree.path).parent() {
        // Only when it was the last one: a folder with content stays.
        let _ = std::fs::remove_dir(parent);
    }
    Ok(RemovedWorktree {
        at: chrono::Utc::now().to_rfc3339(),
        branch: found.branch.clone(),
        commit: Some(found.commit.clone()),
    })
}

/// One folder at a time, so two runs that end together never both look at the
/// folder they share.
static CLEANING: Mutex<()> = Mutex::new(());

/// Remove the worktree when Git has everything in it. Records the outcome on
/// every run that shares the folder. `Ok(None)` when it was removed, else the
/// reason it stayed and, when only ignored files are in the way, their names.
fn clean_up(
    db: &SqliteDb,
    worktree: &RunWorktree,
    ignored: Ignored,
) -> Result<Option<(String, Vec<String>)>, String> {
    let mut next = worktree.clone();
    let outcome = if Path::new(&worktree.path).symlink_metadata().is_err() {
        next.removed = Some(RemovedWorktree {
            at: chrono::Utc::now().to_rfc3339(),
            ..RemovedWorktree::default()
        });
        None
    } else {
        verify(worktree)?;
        let found = look(worktree, ignored)?;
        let reason = if ignored == Ignored::All {
            found.unsaved()
        } else {
            found.reason()
        };
        match reason {
            Some(reason) => {
                let ignored = if found.unsaved().is_none() {
                    found.ignored
                } else {
                    vec![]
                };
                Some((reason, ignored))
            }
            None => match remove(worktree, &found) {
                Ok(removed) => {
                    next.removed = Some(removed);
                    None
                }
                Err(error) => Some((format!("Git did not remove it: {error}"), vec![])),
            },
        }
    };
    next.kept = outcome.as_ref().map(|(reason, _)| reason.clone());
    for (id, _, shared) in db.runs_with_worktree().map_err(|e| e.to_string())? {
        if shared.path == worktree.path {
            let record = RunWorktree {
                shared: shared.shared,
                ..next.clone()
            };
            db.set_run_worktree(&id, &record)
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(outcome)
}

/// The run ended and no recovery will continue in its folder.
fn over(status: RunStatus) -> bool {
    matches!(status, RunStatus::Succeeded | RunStatus::Cancelled)
}

/// A failed run can go on in its folder. One that a step started can as long as
/// the first run can be recovered.
fn may_go_on(db: &SqliteDb, run: &crate::db::StoredRun) -> bool {
    let recoverable = || {
        let first = db.first_run(&run.id).and_then(|id| db.run_status(&id));
        !first.is_ok_and(|status| status.is_some_and(over))
    };
    run.status == RunStatus::Failed && (run.execution.nested.is_none() || recoverable())
}

/// After a run ended: remove its worktree when nothing in it would be lost.
/// A failed run that can go on keeps it.
pub fn release(db: &SqliteDb, run_id: &str) {
    let Ok(Some(run)) = db.get_run(run_id) else {
        return;
    };
    let above = run.execution.nested.as_ref();
    if !over(run.status) && (run.status != RunStatus::Failed || may_go_on(db, &run)) {
        return;
    }
    match run.execution.worktree.as_ref() {
        // The run above may have ended before this one let go of the folder.
        Some(worktree) if worktree.present() && worktree.shared => {
            if let Some(above) = above {
                release(db, &above.parent_run_id);
            }
        }
        Some(worktree) if worktree.present() => tidy(db, run_id),
        _ => {}
    }
    if above.is_some() {
        return;
    }
    let below = db.runs_below(run_id).unwrap_or_default();
    if below.is_empty() {
        return;
    }
    for (id, _, worktree) in db.runs_with_worktree().unwrap_or_default() {
        if below.contains(&id) && worktree.owned() && worktree.kept.is_none() {
            release(db, &id);
        }
    }
}

/// Remove the run's own worktree if nothing works there or would be lost.
fn tidy(db: &SqliteDb, run_id: &str) {
    let _one = CLEANING.lock().unwrap_or_else(|e| e.into_inner());
    // As it is now: another run that shares the folder may have removed it.
    let run = db.get_run(run_id).ok().flatten();
    let Some(worktree) = run
        .and_then(|run| run.execution.worktree)
        .filter(RunWorktree::owned)
    else {
        return;
    };
    if in_use(db, &worktree.path).unwrap_or(true) {
        return;
    }
    if let Err(error) = clean_up(db, &worktree, Ignored::MadeAgain) {
        eprintln!("[orchevia] kept the worktree of run {run_id}: {error}");
        let _ = db.set_run_worktree(
            run_id,
            &RunWorktree {
                kept: Some(error),
                ..worktree
            },
        );
    }
}

/// `release` off the caller's thread, for commands that must answer at once.
pub(crate) fn release_soon(db: &Arc<SqliteDb>, run_id: &str) {
    let db = Arc::clone(db);
    let run_id = run_id.to_string();
    std::thread::spawn(move || release(&db, &run_id));
}

/// Runs that ended while Orchevia could not look at their worktree any more
/// (it was closed at that moment). One it looked at and kept is left alone:
/// the person may work there now.
pub fn release_unfinished(db: &SqliteDb) {
    for (id, _, worktree) in db.runs_with_worktree().unwrap_or_default() {
        if worktree.owned() && worktree.kept.is_none() {
            release(db, &id);
        }
    }
}

fn ended_worktree(db: &SqliteDb, run_id: &str) -> Result<RunWorktree, String> {
    let run = db
        .get_run(run_id)
        .map_err(|e| e.to_string())?
        .ok_or("Run not found.")?;
    run.execution
        .worktree
        .filter(RunWorktree::present)
        .ok_or_else(|| "This run has no worktree.".into())
}

/// The person asked to remove a run's worktree. Changes and commits that Git
/// has nowhere else always keep it; ignored files only until they agree.
pub fn remove_for_run(
    db: &SqliteDb,
    run_id: &str,
    ignored_too: bool,
) -> Result<WorktreeRemoval, String> {
    let _one = CLEANING.lock().unwrap_or_else(|e| e.into_inner());
    let worktree = ended_worktree(db, run_id)?;
    if worktree.shared {
        return Err(
            "This worktree belongs to the run that started this one. Remove it there.".into(),
        );
    }
    if in_use(db, &worktree.path)? {
        return Err(
            "A run still works in this worktree. Let it finish, or cancel it first.".into(),
        );
    }
    let ignored = match ignored_too {
        true => Ignored::All,
        false => Ignored::MadeAgain,
    };
    Ok(match clean_up(db, &worktree, ignored)? {
        None => WorktreeRemoval {
            removed: true,
            ..WorktreeRemoval::default()
        },
        Some((reason, ignored)) => WorktreeRemoval {
            removed: false,
            reason: Some(reason),
            ignored,
        },
    })
}

/// Show the run's worktree in the file manager.
pub fn open_for_run(db: &SqliteDb, run_id: &str) -> Result<(), String> {
    let worktree = ended_worktree(db, run_id)?;
    verify(&worktree)?;
    crate::desktop::open_path(Path::new(&worktree.path))
}

/// The worktrees that belong to runs which leave the history. A folder that
/// another run still needs is not one of them.
fn leaving_with(db: &SqliteDb, leaving: Leaving<'_>) -> Vec<(String, RunWorktree)> {
    let runs = db.runs_with_worktree().unwrap_or_default();
    if runs.is_empty() {
        return Vec::new();
    }
    let gone = db.runs_leaving(leaving).unwrap_or_default();
    let kept: Vec<&str> = runs
        .iter()
        .filter(|(id, _, _)| !gone.contains(id))
        .map(|(_, _, worktree)| worktree.path.as_str())
        .collect();
    runs.iter()
        .filter(|(id, _, worktree)| {
            gone.contains(id) && worktree.owned() && !kept.contains(&worktree.path.as_str())
        })
        .map(|(id, _, worktree)| (id.clone(), worktree.clone()))
        .collect()
}

/// The folders that deleting these runs removes when Git has everything in
/// them, and leaves on disk otherwise.
pub fn folders_leaving(db: &SqliteDb, leaving: Leaving<'_>) -> Vec<String> {
    let mut folders: Vec<String> = leaving_with(db, leaving)
        .into_iter()
        .map(|(_, worktree)| worktree.path)
        .filter(|path| Path::new(path).symlink_metadata().is_ok())
        .collect();
    folders.sort();
    folders.dedup();
    folders
}

/// The folders of all runs of this workflow, before it goes.
pub(crate) fn of_workflow(db: &SqliteDb, id: &str) -> Vec<RunWorktree> {
    let leaving = leaving_with(db, Leaving::Workflow(id)).into_iter();
    leaving.map(|(_, worktree)| worktree).collect()
}

/// The same as [`release_deleted`] for the folders of runs that are gone by now.
pub(crate) fn release_left(db: &SqliteDb, left: &[RunWorktree]) {
    let mut done = std::collections::HashSet::new();
    for worktree in left.iter().filter(|one| done.insert(&one.path)) {
        let _one = CLEANING.lock().unwrap_or_else(|e| e.into_inner());
        if !in_use(db, &worktree.path).unwrap_or(true) {
            let _ = clean_up(db, worktree, Ignored::MadeAgain);
        }
    }
}

/// Before finished runs leave the history: remove their worktrees when Git
/// has everything in them. Others stay on disk.
pub fn release_deleted(db: &SqliteDb, leaving: Leaving<'_>) {
    for (id, _) in leaving_with(db, leaving) {
        let _one = CLEANING.lock().unwrap_or_else(|e| e.into_inner());
        // Another run in this list may have shared it and be done already.
        let current = db.get_run(&id).ok().flatten();
        if let Some(worktree) = current
            .and_then(|run| run.execution.worktree)
            .filter(RunWorktree::owned)
        {
            let _ = clean_up(db, &worktree, Ignored::MadeAgain);
        }
    }
}

#[cfg(test)]
#[path = "worktree_tests.rs"]
mod tests;
