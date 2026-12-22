//! Workflows that live in a project folder, as files in
//! `.orchevia/workflows/`, so that a team can keep them in Git.
//!
//! The files are the app's own export, read with the same rules as any other
//! import. Nothing outside that folder is read or written and links are never
//! followed. A file from a repository is somebody else's work until the person
//! says otherwise, see [`is_approved`].

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::agents::AgentProfile;
use crate::db::{DbResult, SqliteDb, StoredWorkflow};
use crate::trust::RiskCategory;
use crate::workflow::{NodeKind, Workflow};
use crate::workflow_document::{export_document, import_document, DeveloperWorkflow};
use crate::workflow_history::{Change, VersionReason};

const FOLDERS: [&str; 2] = [".orchevia", "workflows"];
/// The same limit as for a file that is imported by hand.
const MAX_FILE: u64 = 5 * 1024 * 1024;
const MAX_FILES: usize = 200;

pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS workflow_files (
   workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
   folder TEXT NOT NULL,
   file TEXT NOT NULL,
   base_file TEXT NOT NULL,
   base_workflow TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS approved_files (key TEXT PRIMARY KEY, approved_at TEXT NOT NULL);";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileState {
    /// Not in Orchevia yet.
    New,
    Same,
    FileChanged,
    HereChanged,
    BothChanged,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    pub file: String,
    pub name: String,
    pub state: FileState,
    /// How many steps do something, without Start and End.
    pub steps: usize,
    pub risks: Vec<RiskCategory>,
    /// The workflow here that belongs to the file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workflow_id: Option<String>,
    /// Names the content that was compared. Without it, the file cannot be
    /// opened.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamp: Option<String>,
    /// Why the file cannot be opened.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFolder {
    /// The folder's real path.
    pub folder: String,
    pub files: Vec<ProjectFile>,
    /// Only the first files are listed.
    pub more: bool,
}

/// A file as the person reviews and imports it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFileContent {
    /// With the paths of this computer in place of `.` and `./…`.
    pub text: String,
    /// Names exactly this content of the file.
    pub stamp: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLink {
    pub folder: String,
    pub file: String,
}

/// What a save would write.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSave {
    pub text: String,
    /// Names exactly this text, for [`save`].
    pub stamp: String,
    /// What the person should know before the file is shared.
    pub notes: Vec<String>,
}

/// What [`take`] saved.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTaken {
    pub stored: StoredWorkflow,
    pub copy: Option<StoredWorkflow>,
}

/// What reading a workflow needs to know about this computer.
pub struct Helpers {
    profiles: Vec<AgentProfile>,
    /// With the app-wide permissions, to tell what a step may do.
    effective: Vec<AgentProfile>,
    roles: HashMap<String, String>,
}

impl Helpers {
    pub fn of(db: &SqliteDb) -> DbResult<Self> {
        Ok(Self {
            profiles: db.list_agent_profiles()?,
            effective: db.list_effective_agent_profiles()?,
            roles: crate::memory::role_map_for_db(db),
        })
    }
}

struct Link {
    folder: String,
    file: String,
    /// The file and the workflow when both were last the same.
    base_file: String,
    base_workflow: String,
}

impl Link {
    /// The file and the workflow say the same now.
    fn new(project: &Path, file: &str, text: &str, workflow: &Workflow) -> Result<Self, String> {
        Ok(Self {
            folder: project.display().to_string(),
            file: file.into(),
            base_file: text.into(),
            base_workflow: serde_json::to_string(workflow).map_err(|e| e.to_string())?,
        })
    }
}

fn hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

// -- Files -------------------------------------------------------------------

/// The real path of the folder a person chose.
fn project(folder: &str) -> Result<PathBuf, String> {
    let folder = folder.trim();
    if !Path::new(folder).is_absolute() {
        return Err("Choose a folder with its full path.".into());
    }
    let real =
        std::fs::canonicalize(folder).map_err(|e| format!("Could not open {folder}: {e}"))?;
    if !real.is_dir() {
        return Err(format!("{folder} is not a folder."));
    }
    if real.to_str().is_none() {
        return Err("The folder's name has characters that Orchevia cannot store.".into());
    }
    Ok(real)
}

/// `.orchevia/workflows` in the project, when it is there. A link could lead
/// out of the project, so neither part may be one.
fn files_folder(project: &Path) -> Result<Option<PathBuf>, String> {
    let mut path = project.to_path_buf();
    for part in FOLDERS {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(found) if found.is_dir() => {}
            Ok(_) => {
                return Err(format!(
                    "{} is a link or a file. Orchevia only uses a real folder there.",
                    path.display()
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("Could not open {}: {e}", path.display())),
        }
    }
    Ok(Some(path))
}

/// A plain name like `weekly-notes.json`: never a path.
fn check_name(file: &str) -> Result<(), String> {
    let plain = file.len() <= 120
        && file.len() > ".json".len()
        && file.ends_with(".json")
        && !file.starts_with('.')
        && !file
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'));
    if plain {
        Ok(())
    } else {
        Err("Give the file a plain name that ends in .json, such as weekly-notes.json.".into())
    }
}

/// The text of a regular file. Links are refused, not followed.
fn read_text(path: &Path) -> Result<Option<String>, String> {
    let failed = |e: std::io::Error| format!("Could not read {}: {e}", path.display());
    match std::fs::symlink_metadata(path) {
        Ok(found) if found.is_file() => {}
        Ok(_) => return Err(format!("{} is not a regular file.", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(failed(e)),
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let mut text = String::new();
    options
        .open(path)
        .map_err(failed)?
        .take(MAX_FILE + 1)
        .read_to_string(&mut text)
        .map_err(failed)?;
    if text.len() as u64 > MAX_FILE {
        return Err("The file is larger than 5 MB. Workflows are far smaller.".into());
    }
    Ok(Some(text))
}

fn read_file(project: &Path, file: &str) -> Result<Option<String>, String> {
    check_name(file)?;
    match files_folder(project)? {
        Some(folder) => read_text(&folder.join(file)),
        None => Ok(None),
    }
}

/// The content of `file` when it is still the one with this stamp.
fn read_seen(project: &Path, file: &str, stamp: &str) -> Result<String, String> {
    read_file(project, file)?
        .filter(|text| hash(text) == stamp)
        .ok_or_else(|| FILE_CHANGED.into())
}

/// Replace `before`, the content that the caller compared with; `None` for a
/// file that is not there yet. Whatever somebody else wrote since then stays.
fn write_file(project: &Path, file: &str, text: &str, before: Option<&str>) -> Result<(), String> {
    check_name(file)?;
    std::fs::create_dir_all(project.join(FOLDERS[0]).join(FOLDERS[1]))
        .map_err(|e| format!("Could not create .orchevia/workflows: {e}"))?;
    // Looked at again after creating: `create_dir_all` follows links.
    let folder = files_folder(project)?.ok_or("Could not create .orchevia/workflows.")?;
    let target = folder.join(file);
    let failed = |e: std::io::Error| format!("Could not write {file}: {e}");
    // A new file is created in place, which fails when there is one by now.
    let path = match before {
        Some(_) => folder.join(format!(".{}.tmp", uuid::Uuid::new_v4().simple())),
        None => target.clone(),
    };
    let mut out = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => FILE_CHANGED.into(),
            _ => failed(e),
        })?;
    let written = out
        .write_all(text.as_bytes())
        .and_then(|()| out.sync_all())
        .map_err(failed)
        .and_then(|()| match before {
            None => Ok(()),
            Some(_) if read_text(&target)?.as_deref() != before => Err(FILE_CHANGED.into()),
            Some(_) => std::fs::rename(&path, &target).map_err(failed),
        });
    if written.is_err() {
        let _ = std::fs::remove_file(&path);
    }
    written
}

// -- Content -----------------------------------------------------------------

/// Change the folders a workflow names: its project folder and each step's.
fn change_folders(document: &mut Value, change: impl Fn(&str) -> Option<String>) {
    let apply = |value: Option<&mut Value>| {
        if let Some(value) = value {
            if let Some(new) = value.as_str().and_then(&change) {
                *value = Value::String(new);
            }
        }
    };
    apply(document.pointer_mut("/defaults/repoDir"));
    if let Some(nodes) = document.get_mut("nodes").and_then(Value::as_array_mut) {
        for node in nodes {
            apply(node.pointer_mut("/config/workingDir"));
        }
    }
}

/// `.` and `./docs` in a file mean the project folder and a folder in it.
fn to_this_computer(document: &mut Value, project: &Path) {
    change_folders(document, |path| {
        let inside = match path.trim() {
            "." => "",
            path => path.strip_prefix("./")?,
        };
        let full = project.join(inside);
        stays_inside(Path::new(inside))
            .then(|| full.to_str().map(|path| path.trim_end_matches('/').into()))?
    });
}

fn stays_inside(relative: &Path) -> bool {
    relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
}

fn to_any_computer(document: &mut Value, project: &Path) {
    change_folders(document, |path| {
        let path = Path::new(path.trim());
        // It may lead into the project through a link.
        let real = std::fs::canonicalize(path).unwrap_or_default();
        let inside = [path, &real]
            .into_iter()
            .filter_map(|path| path.strip_prefix(project).ok())
            .find(|inside| stays_inside(inside))?
            .to_str()?;
        Some(match inside {
            "" => ".".into(),
            inside => format!("./{inside}"),
        })
    });
}

fn sorted(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut entries: Vec<_> = map.into_iter().collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Object(entries.into_iter().map(|(k, v)| (k, sorted(v))).collect())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(sorted).collect()),
        other => other,
    }
}

fn parse(text: &str) -> Result<Value, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|e| format!("This is not valid JSON: {e}"))?;
    if value.get("nodes").is_some_and(Value::is_array) && value.get("edges").is_some() {
        Ok(value)
    } else {
        Err("This is not an Orchevia workflow.".into())
    }
}

/// A file in the words of this computer, as an import reads it.
fn localized(text: &str, project: &Path) -> Result<String, String> {
    let before = parse(text)?;
    let mut document = before.clone();
    to_this_computer(&mut document, project);
    if document == before {
        return Ok(text.into());
    }
    // In the order of an export, which is easier to read.
    match DeveloperWorkflow::deserialize(&document) {
        Ok(simple) => serde_json::to_string_pretty(&simple),
        Err(_) => serde_json::to_string_pretty(&document),
    }
    .map_err(|e| e.to_string())
}

fn decode(
    text: &str,
    project: &Path,
    helpers: &Helpers,
    workflow_id: &str,
) -> Result<Workflow, String> {
    let mut workflow = import_document(
        &localized(text, project)?,
        None,
        &HashMap::new(),
        &helpers.profiles,
        &helpers.roles,
        workflow_id,
    )?;
    workflow.id = workflow_id.into();
    Ok(workflow)
}

/// A workflow as a file: the readable export in one fixed order, so that a
/// small change is a small difference in Git.
fn encode(
    workflow: &Workflow,
    project: &Path,
    helpers: &Helpers,
    base: Option<&Link>,
) -> Result<String, String> {
    let mut value: Value =
        serde_json::from_str(&export_document(workflow, &helpers.profiles)?.json)
            .map_err(|e| e.to_string())?;
    to_any_computer(&mut value, project);
    let mut document: DeveloperWorkflow =
        serde_json::from_value(value).map_err(|e| e.to_string())?;
    if let Some(base) = base {
        keep_helper_names(&mut document, workflow, base);
    }
    for node in &mut document.nodes {
        node.config = sorted(std::mem::take(&mut node.config));
    }
    let mut text = serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?;
    text.push('\n');
    Ok(text)
}

/// Everyone names their AI helpers differently. A step whose helper did not
/// change here keeps the names that are in the file.
fn keep_helper_names(document: &mut DeveloperWorkflow, workflow: &Workflow, base: &Link) {
    let (Ok(file), Ok(before)) = (
        serde_json::from_str::<DeveloperWorkflow>(&base.base_file),
        Workflow::from_json(&base.base_workflow),
    ) else {
        return;
    };
    // The export keeps the order of the steps.
    for (node, here) in document.nodes.iter_mut().zip(&workflow.nodes) {
        let same_helper = before.nodes.iter().any(|old| {
            old.id == here.id
                && old.config.agent_profile_id == here.config.agent_profile_id
                && old.config.agent_role == here.config.agent_role
        });
        let named = file
            .nodes
            .iter()
            .find(|old| old.key == node.key && old.kind == node.kind);
        if let (true, Some(named)) = (same_helper, named) {
            node.role.clone_from(&named.role);
            node.profile_name.clone_from(&named.profile_name);
        }
    }
}

/// Whether two files say the same, however they are laid out.
fn same_file(a: &str, b: &str) -> bool {
    a == b
        || match (
            serde_json::from_str::<Value>(a),
            serde_json::from_str::<Value>(b),
        ) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        }
}

/// A workflow without what a file does not keep: where steps are on the canvas.
fn essence(workflow: &Workflow) -> Option<Value> {
    let mut value = serde_json::to_value(workflow).ok()?;
    for node in value.get_mut("nodes")?.as_array_mut()? {
        node.as_object_mut()?.remove("position");
    }
    Some(value)
}

fn changed_here(workflow: &Workflow, base: &Link) -> bool {
    // Read back first: a newer version may write more fields than an older one.
    let before = Workflow::from_json(&base.base_workflow).ok();
    essence(workflow) != before.as_ref().and_then(essence)
}

// -- What the app does -------------------------------------------------------

/// List the workflow files of a project folder and compare them with the
/// workflows here.
pub fn list(db: &SqliteDb, folder: &str) -> Result<ProjectFolder, String> {
    let project = project(folder)?;
    let mut names: Vec<String> = match files_folder(&project)? {
        None => Vec::new(),
        Some(folder) => std::fs::read_dir(&folder)
            .map_err(|e| format!("Could not open {}: {e}", folder.display()))?
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| check_name(name).is_ok())
            .collect(),
    };
    names.sort();
    let more = names.len() > MAX_FILES;
    names.truncate(MAX_FILES);

    let helpers = Helpers::of(db).map_err(|e| e.to_string())?;
    let saved = db.list_workflows().map_err(|e| e.to_string())?;
    let here: Vec<(&str, Option<String>)> = saved
        .iter()
        .map(|stored| {
            let text = encode(&stored.definition, &project, &helpers, None);
            (stored.id.as_str(), text.ok())
        })
        .collect();
    let path = project.display().to_string();
    let mut files = Vec::new();
    for file in names {
        let read = read_file(&project, &file).and_then(|text| {
            let text = text.ok_or("The file is gone.")?;
            let workflow = decode(&text, &project, &helpers, "file")?;
            Ok((text, workflow))
        });
        let (text, workflow) = match read {
            Ok(read) => read,
            Err(problem) => {
                files.push(ProjectFile {
                    name: file.clone(),
                    file,
                    state: FileState::New,
                    steps: 0,
                    risks: Vec::new(),
                    workflow_id: None,
                    stamp: None,
                    problem: Some(problem),
                });
                continue;
            }
        };
        let as_here = encode(&workflow, &project, &helpers, None).ok();
        let link = db.file_link(&path, &file).map_err(|e| e.to_string())?;
        let linked = link.and_then(|(id, link)| {
            let stored = saved.iter().find(|stored| stored.id == id)?;
            Some((stored, link))
        });
        let (state, workflow_id) = match linked {
            Some((stored, link)) => {
                let state = match (
                    !same_file(&text, &link.base_file),
                    changed_here(&stored.definition, &link),
                ) {
                    (false, false) => FileState::Same,
                    (true, false) => FileState::FileChanged,
                    (false, true) => FileState::HereChanged,
                    // Both may have become the same again.
                    (true, true) => {
                        let mine = here.iter().find(|(id, _)| *id == stored.id);
                        if as_here.is_some() && mine.is_some_and(|(_, text)| *text == as_here) {
                            // Compare with this from now on.
                            let base = Link::new(&project, &file, &text, &stored.definition)?;
                            db.set_file_link(&stored.id, &base)
                                .map_err(|e| e.to_string())?;
                            FileState::Same
                        } else {
                            FileState::BothChanged
                        }
                    }
                };
                (state, Some(stored.id.clone()))
            }
            None => match here
                .iter()
                .find(|(_, text)| text.is_some() && *text == as_here)
            {
                Some((id, _)) => (FileState::Same, Some((*id).to_string())),
                None => (FileState::New, None),
            },
        };
        files.push(ProjectFile {
            file,
            state,
            steps: workflow
                .nodes
                .iter()
                .filter(|node| !matches!(node.kind, NodeKind::Start | NodeKind::End))
                .count(),
            risks: risks(&workflow, &helpers),
            name: workflow.name,
            workflow_id,
            stamp: Some(hash(&text)),
            problem: None,
        });
    }
    Ok(ProjectFolder {
        folder: path,
        files,
        more,
    })
}

pub fn risks(workflow: &Workflow, helpers: &Helpers) -> Vec<RiskCategory> {
    crate::trust::workflow_risks_with_profiles(workflow, &helpers.effective)
        .into_iter()
        .collect()
}

/// One file, to review before it is imported.
pub fn read(folder: &str, file: &str) -> Result<ProjectFileContent, String> {
    let project = project(folder)?;
    let text = read_file(&project, file)?.ok_or("The file is gone. Open the folder again.")?;
    Ok(ProjectFileContent {
        text: localized(&text, &project)?,
        stamp: hash(&text),
    })
}

/// Remember that a workflow belongs to a file. The person saw the content with
/// this stamp, so `orchevia run --file` may run it too.
pub fn link(
    db: &SqliteDb,
    workflow_id: &str,
    folder: &str,
    file: &str,
    stamp: &str,
) -> Result<(), String> {
    let project = project(folder)?;
    let text = read_seen(&project, file, stamp)?;
    let workflow = known_workflow(db, workflow_id)?;
    remember(db, &project, file, &text, &workflow)
}

/// Give a workflow the version in its project folder: `workflow` is the content
/// with this stamp, and replaces the version from `expected`. `copy` keeps the
/// version here as a separate workflow. All of it happens, or nothing.
pub fn take(
    db: &SqliteDb,
    workflow: &Workflow,
    expected: DateTime<Utc>,
    copy: Option<&Workflow>,
    folder: &str,
    file: &str,
    stamp: &str,
) -> Result<ProjectTaken, String> {
    let project = project(folder)?;
    let text = read_seen(&project, file, stamp)?;
    let link = Link::new(&project, file, &text, workflow)?;
    let save = || -> DbResult<ProjectTaken> {
        let now = Utc::now();
        let mut conn = db.connection()?;
        let tx = conn.transaction()?;
        let copy = copy
            .map(|copy| SqliteDb::save_workflow_in(&tx, copy, None, Change::default(), now))
            .transpose()?;
        // Always keeps the version that is replaced here.
        let change = Change {
            reason: VersionReason::Json,
            remote: false,
        };
        let stored = SqliteDb::save_workflow_in(&tx, workflow, Some(expected), change, now)?;
        set_link(&tx, &workflow.id, &link)?;
        approve(&tx, &path_of(&project, file), &text)?;
        tx.commit()?;
        Ok(ProjectTaken { stored, copy })
    };
    save().map_err(|e| e.to_string())
}

fn known_workflow(db: &SqliteDb, id: &str) -> Result<Workflow, String> {
    Ok(db
        .get_workflow(id)
        .map_err(|e| e.to_string())?
        .ok_or("This workflow is no longer in Orchevia.")?
        .definition)
}

fn remember(
    db: &SqliteDb,
    project: &Path,
    file: &str,
    text: &str,
    workflow: &Workflow,
) -> Result<(), String> {
    let link = Link::new(project, file, text, workflow)?;
    let save = || -> DbResult<()> {
        let mut conn = db.connection()?;
        let tx = conn.transaction()?;
        set_link(&tx, &workflow.id, &link)?;
        approve(&tx, &path_of(project, file), text)?;
        Ok(tx.commit()?)
    };
    save().map_err(|e| e.to_string())
}

fn path_of(project: &Path, file: &str) -> PathBuf {
    project.join(FOLDERS[0]).join(FOLDERS[1]).join(file)
}

/// The file a workflow belongs to.
pub fn linked(db: &SqliteDb, workflow_id: &str) -> Result<Option<ProjectLink>, String> {
    let link = db.link_of(workflow_id).map_err(|e| e.to_string())?;
    Ok(link.map(|link| ProjectLink {
        folder: link.folder,
        file: link.file,
    }))
}

struct Prepared {
    project: PathBuf,
    workflow: Workflow,
    /// What is in the file now.
    there: Option<String>,
    text: String,
    notes: Vec<String>,
}

/// Check a save completely, without writing anything.
fn prepare_save(
    db: &SqliteDb,
    workflow_id: &str,
    folder: &str,
    file: &str,
) -> Result<Prepared, String> {
    let project = project(folder)?;
    let there = read_file(&project, file)?;
    let workflow = known_workflow(db, workflow_id)?;
    let link = db
        .link_of(workflow_id)
        .map_err(|e| e.to_string())?
        .filter(|link| Path::new(&link.folder) == project && link.file == file);
    let helpers = Helpers::of(db).map_err(|e| e.to_string())?;
    let text = encode(&workflow, &project, &helpers, link.as_ref())?;
    if let Some(there) = &there {
        let known = match &link {
            Some(link) => same_file(there, &link.base_file),
            None => false,
        };
        if !known && !same_file(there, &text) {
            return Err(if link.is_some() {
                CHANGED_IN_FOLDER.into()
            } else {
                format!("{file} is already in this folder. Choose another name, or use Open from a project folder.")
            });
        }
    }
    let mut notes = Vec::new();
    if crate::run_memory::scrub_secrets(&text) != text {
        notes.push(
            "The file seems to contain a key or a password. Remove it before you share the file."
                .into(),
        );
    }
    let home = crate::workspace::home_dir();
    let personal = [Some(project.as_path()), home.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(Path::to_str)
        .any(|path| path.len() > 1 && text.contains(path));
    if personal {
        notes
            .push("The file names folders of this computer. Other people do not have them.".into());
    }
    if there.as_ref().is_some_and(|there| {
        serde_json::from_str::<Value>(there).is_ok_and(|file| file.get("schemaVersion").is_some())
    }) {
        notes.push(
            "The file becomes Orchevia Simple JSON, so its first difference in Git is large."
                .into(),
        );
    }
    Ok(Prepared {
        project,
        workflow,
        there,
        text,
        notes,
    })
}

/// Same text as in `src/lib/project-files.ts`, so the app can offer a way out.
pub const CHANGED_IN_FOLDER: &str =
    "This workflow also changed in the project folder. Choose Use newer version or Keep mine as a copy.";

/// Same text as in `src/lib/project-files.ts`, so the app can look again.
pub const FILE_CHANGED: &str = "The file changed while you looked at it. Look at it again.";

/// What [`save`] would write.
pub fn preview_save(
    db: &SqliteDb,
    workflow_id: &str,
    folder: &str,
    file: &str,
) -> Result<ProjectSave, String> {
    let prepared = prepare_save(db, workflow_id, folder, file)?;
    Ok(ProjectSave {
        stamp: hash(&prepared.text),
        text: prepared.text,
        notes: prepared.notes,
    })
}

/// Write a workflow to its project folder, as the preview with this stamp
/// showed it. A file that changed there since this workflow was last the same is
/// never replaced.
pub fn save(
    db: &SqliteDb,
    workflow_id: &str,
    folder: &str,
    file: &str,
    stamp: &str,
) -> Result<(), String> {
    let Prepared {
        project,
        workflow,
        there,
        text,
        ..
    } = prepare_save(db, workflow_id, folder, file)?;
    if hash(&text) != stamp {
        return Err(
            "This workflow changed while you looked at it. Read the new preview, then save again."
                .into(),
        );
    }
    if there.as_ref() != Some(&text) {
        write_file(&project, file, &text, there.as_deref())?;
    }
    remember(db, &project, file, &text, &workflow)
}

// -- Trust and runs of a file ------------------------------------------------

/// A workflow file that is run without importing it.
#[derive(Debug, Clone)]
pub struct FileRun {
    /// The file's real path.
    pub path: PathBuf,
    pub text: String,
    pub workflow: Workflow,
}

/// Read and check a file as the command line names it.
pub fn open_to_run(path: &Path) -> Result<(PathBuf, String), String> {
    if std::fs::symlink_metadata(path).is_ok_and(|found| found.is_symlink()) {
        return Err(format!(
            "{} is a link. Give the path of the file itself.",
            path.display()
        ));
    }
    let real = std::fs::canonicalize(path)
        .map_err(|e| format!("Could not open {}: {e}", path.display()))?;
    let text = read_text(&real)?.ok_or("The file is gone.")?;
    Ok((real, text))
}

impl FileRun {
    pub fn new(path: PathBuf, text: String, helpers: &Helpers) -> Result<Self, String> {
        let name = path
            .to_str()
            .ok_or("The file's path has characters that Orchevia cannot store.")?;
        // The same file has the same id, so its runs belong together.
        let id = format!("file-{}", &hash(name)[..24]);
        let workflow = decode(&text, project_of(&path), helpers, &id)?;
        Ok(Self {
            path,
            text,
            workflow,
        })
    }

    /// Names exactly this content. Long enough that nobody can make two files
    /// with one code.
    pub fn code(&self) -> String {
        hash(&self.text)[..32].to_string()
    }

    pub fn is_approved(&self, db: &SqliteDb) -> DbResult<bool> {
        let found: Option<i64> = db
            .connection()?
            .query_row(
                "SELECT 1 FROM approved_files WHERE key = ?1",
                [approval_key(&self.path, &self.text)],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    pub fn approve(&self, db: &SqliteDb) -> DbResult<()> {
        approve(&*db.connection()?, &self.path, &self.text)
    }

    /// Make the workflow known, so that runs can refer to it. It is not one of
    /// the person's workflows and does not show in their lists.
    pub fn register(&self, db: &SqliteDb) -> DbResult<()> {
        let now = Utc::now().to_rfc3339();
        db.connection()?.execute(
            "INSERT INTO workflows (id, name, definition, created_at, updated_at, file_path)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name,
               definition = excluded.definition, updated_at = excluded.updated_at",
            params![
                self.workflow.id,
                self.workflow.name,
                serde_json::to_string(&self.workflow)?,
                now,
                self.path.display().to_string(),
            ],
        )?;
        Ok(())
    }
}

/// `.` in a file is its project folder, or the file's own folder when it is
/// not in `.orchevia/workflows`.
fn project_of(path: &Path) -> &Path {
    let folder = path.parent().unwrap_or(path);
    folder
        .parent()
        .filter(|parent| folder.ends_with(FOLDERS[1]) && parent.ends_with(FOLDERS[0]))
        .and_then(Path::parent)
        .unwrap_or(folder)
}

/// An approval is for one content of one file. Any change, also one that
/// arrives with `git pull`, asks again.
fn approval_key(path: &Path, text: &str) -> String {
    hash(&format!("{}\n{text}", path.display()))
}

fn approve(conn: &Connection, path: &Path, text: &str) -> DbResult<()> {
    conn.execute(
        "INSERT OR IGNORE INTO approved_files (key, approved_at) VALUES (?1, ?2)",
        params![approval_key(path, text), Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// A file belongs to one workflow: the last one that was imported from it or
/// saved to it.
fn set_link(tx: &Connection, workflow_id: &str, link: &Link) -> DbResult<()> {
    tx.execute(
        "DELETE FROM workflow_files WHERE workflow_id = ?1 OR (folder = ?2 AND file = ?3)",
        params![workflow_id, link.folder, link.file],
    )?;
    tx.execute(
        "INSERT INTO workflow_files (workflow_id, folder, file, base_file, base_workflow)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            workflow_id,
            link.folder,
            link.file,
            link.base_file,
            link.base_workflow
        ],
    )?;
    Ok(())
}

impl SqliteDb {
    fn file_link(&self, folder: &str, file: &str) -> DbResult<Option<(String, Link)>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT workflow_id, folder, file, base_file, base_workflow
                 FROM workflow_files WHERE folder = ?1 AND file = ?2",
                [folder, file],
                |row| {
                    Ok((
                        row.get(0)?,
                        Link {
                            folder: row.get(1)?,
                            file: row.get(2)?,
                            base_file: row.get(3)?,
                            base_workflow: row.get(4)?,
                        },
                    ))
                },
            )
            .optional()?)
    }

    fn link_of(&self, workflow_id: &str) -> DbResult<Option<Link>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT folder, file, base_file, base_workflow
                 FROM workflow_files WHERE workflow_id = ?1",
                [workflow_id],
                |row| {
                    Ok(Link {
                        folder: row.get(0)?,
                        file: row.get(1)?,
                        base_file: row.get(2)?,
                        base_workflow: row.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    fn set_file_link(&self, workflow_id: &str, link: &Link) -> DbResult<()> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        set_link(&tx, workflow_id, link)?;
        Ok(tx.commit()?)
    }

    /// The file that a run's workflow came from, for a workflow that is not in
    /// Orchevia itself.
    pub(crate) fn workflow_file_path(&self, id: &str) -> DbResult<Option<String>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT file_path FROM workflows WHERE id = ?1",
                [id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten())
    }
}

#[cfg(all(test, unix))]
mod tests;
