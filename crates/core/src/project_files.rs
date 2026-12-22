//! Workflows that live in a project folder, as files in
//! `.orchevia/workflows/`, so that a team can keep them in Git.
//!
//! The files are the app's own export, read with the same rules as any other
//! import. Nothing outside that folder is read or written and links are never
//! followed. A file from a repository is somebody else's work until the person
//! says otherwise, see [`is_approved`].

use std::cell::{Cell, RefCell};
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
    /// Together with the workflows that its steps run.
    pub risks: Vec<RiskCategory>,
    /// One of those was not found, so nobody can tell yet what it does.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub missing_workflow: bool,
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
    /// The workflows here that belong to a file: folder, file, id.
    files: Vec<(String, String, String)>,
}

impl Helpers {
    pub fn of(db: &SqliteDb) -> DbResult<Self> {
        Ok(Self {
            profiles: db.list_agent_profiles()?,
            effective: db.list_effective_agent_profiles()?,
            roles: crate::memory::role_map_for_db(db),
            files: db.all_file_links()?,
        })
    }

    fn id_of(&self, project: &Path, name: &str) -> Option<String> {
        let mut files = self.files.iter();
        files
            .find(|(folder, file, _)| Path::new(folder) == project && file == name)
            .map(|(_, _, id)| id.clone())
    }

    fn file_of(&self, project: &Path, workflow: &str) -> Option<String> {
        let mut files = self.files.iter();
        files
            .find(|(folder, _, id)| Path::new(folder) == project && id == workflow)
            .map(|(_, file, _)| file.clone())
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
    let real = crate::paths::real(folder).map_err(|e| format!("Could not open {folder}: {e}"))?;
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
        && !(cfg!(windows) && crate::paths::unusable_on_windows(file))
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
    let mut text = String::new();
    crate::paths::open_itself(std::fs::OpenOptions::new().read(true), path)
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

/// Change the workflows that steps run.
fn change_workflows(document: &mut Value, mut change: impl FnMut(&str) -> Option<String>) {
    let nodes = document.get_mut("nodes").and_then(Value::as_array_mut);
    for node in nodes.into_iter().flatten() {
        if let Some(value) = node.pointer_mut("/config/workflowId") {
            if let Some(new) = value.as_str().and_then(&mut change) {
                *value = Value::String(new);
            }
        }
    }
}

/// The file next to it that a workflow file names in a step: `./triage.json`.
/// An id means something only on one computer.
pub fn file_beside(workflow: &str) -> Option<&str> {
    let file = workflow.trim().strip_prefix("./")?;
    check_name(file).is_ok().then_some(file)
}

/// `.` and `./docs` in a file mean the project folder and a folder in it.
fn to_this_computer(document: &mut Value, project: &Path) {
    change_folders(document, |path| {
        let inside = match path.trim() {
            "." => "",
            path => path.strip_prefix("./")?,
        };
        // Its parts, joined as this system does it and without a last `/`.
        let full: PathBuf = project.join(inside).components().collect();
        stays_inside(Path::new(inside)).then(|| full.to_str().map(str::to_string))?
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
        let real = crate::paths::real(path).unwrap_or_default();
        let inside = [path, &real]
            .into_iter()
            .filter_map(|path| path.strip_prefix(project).ok())
            .find(|inside| stays_inside(inside) && inside.to_str().is_some())?;
        Some(match crate::paths::with_slashes(inside).as_str() {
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

/// A file in the words of this computer, as an import reads it. `id_of` knows
/// the workflow of a file beside it. Without one, the step keeps the file.
fn localized(
    text: &str,
    project: &Path,
    id_of: impl Fn(&str) -> Option<String>,
) -> Result<String, String> {
    let before = parse(text)?;
    let mut document = before.clone();
    to_this_computer(&mut document, project);
    change_workflows(&mut document, |id| id_of(file_beside(id)?));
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
    id_of: impl Fn(&str) -> Option<String>,
) -> Result<Workflow, String> {
    let mut workflow = import_document(
        &localized(text, project, id_of)?,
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
    change_workflows(&mut value, |id| {
        Some(format!("./{}", helpers.file_of(project, id.trim())?))
    });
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

/// Whether a file names a workflow by its id here, although that one has a file
/// of its own by now.
fn names_only_here(text: &str, project: &Path, helpers: &Helpers) -> bool {
    let mut found = false;
    if let Ok(mut document) = serde_json::from_str(text) {
        change_workflows(&mut document, |id| {
            found |= helpers.file_of(project, id.trim()).is_some();
            None
        });
    }
    found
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
    let open = |file: &str| {
        let text = read_file(&project, file)?.ok_or("The file is gone.")?;
        let here = |file: &str| helpers.id_of(&project, file);
        let workflow = decode(&text, &project, &helpers, "file", here)?;
        Ok::<_, String>((text, workflow))
    };
    // What a step runs after an import: a workflow here, or else the file beside
    // it that is not here yet. Many files may name one, which is read once.
    let beside = RefCell::new(HashMap::new());
    let find = |id: &str| match file_beside(id) {
        None => {
            let stored = saved.iter().find(|stored| stored.id == id);
            stored.map(|stored| stored.definition.clone())
        }
        Some(file) => {
            let mut beside = beside.borrow_mut();
            let read = beside.entry(file.to_string());
            read.or_insert_with(|| open(file).ok().map(|(_, workflow)| workflow))
                .clone()
        }
    };
    let mut files = Vec::new();
    for file in names {
        let read = open(&file);
        let (text, workflow) = match read {
            Ok(read) => read,
            Err(problem) => {
                files.push(ProjectFile {
                    name: file.clone(),
                    file,
                    state: FileState::New,
                    steps: 0,
                    risks: Vec::new(),
                    missing_workflow: false,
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
                    changed_here(&stored.definition, &link)
                        || names_only_here(&link.base_file, &project, &helpers),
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
        let (risks, missing_workflow) = risks_with_below(&workflow, &helpers, &find);
        files.push(ProjectFile {
            file,
            state,
            steps: workflow
                .nodes
                .iter()
                .filter(|node| !matches!(node.kind, NodeKind::Start | NodeKind::End))
                .count(),
            risks,
            missing_workflow,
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

/// [`risks`] and those of the workflows below, and whether one was not found.
fn risks_with_below(
    workflow: &Workflow,
    helpers: &Helpers,
    find: &dyn Fn(&str) -> Option<Workflow>,
) -> (Vec<RiskCategory>, bool) {
    let missing = Cell::new(false);
    let below = crate::nested::load(workflow, &|id| {
        let found = find(id);
        missing.set(missing.get() || found.is_none());
        found
    });
    let mut all = crate::trust::nested_risks(&below, &helpers.effective);
    all.extend(risks(workflow, helpers));
    (all.into_iter().collect(), missing.get())
}

/// One file, to review before it is imported.
pub fn read(db: &SqliteDb, folder: &str, file: &str) -> Result<ProjectFileContent, String> {
    let project = project(folder)?;
    let text = read_file(&project, file)?.ok_or("The file is gone. Open the folder again.")?;
    let helpers = Helpers::of(db).map_err(|e| e.to_string())?;
    Ok(ProjectFileContent {
        text: localized(&text, &project, |file| helpers.id_of(&project, file))?,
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
        .any(|path| path.len() > 1 && names_folder(&text, path));
    if personal {
        notes
            .push("The file names folders of this computer. Other people do not have them.".into());
    }
    for (node, id) in crate::nested::steps(&workflow) {
        if !id.is_empty() && file_beside(id).is_none() && helpers.file_of(&project, id).is_none() {
            let name = db.get_workflow(id).map_err(|e| e.to_string())?;
            notes.push(format!(
                "The step “{}” runs {}, which is not in this folder. Save that one here first, so that other people get both.",
                crate::terminal::summary::step_name(&workflow, &node.id),
                name.map_or("a workflow".into(), |stored| format!("“{}”", stored.name)),
            ));
        }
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

/// Whether the JSON `text` has this folder in it. On Windows that is with `/`,
/// or with `\` as JSON writes it, in capitals or not.
fn names_folder(text: &str, folder: &str) -> bool {
    if !cfg!(windows) {
        return text.contains(folder);
    }
    let same = |text: &str| text.replace("\\\\", "/").replace('\\', "/").to_lowercase();
    same(text).contains(&same(folder))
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

/// The workflows of files that are only run start with this.
const FILE_ID: &str = "file-";
/// Files that one file may bring along through its steps.
const MAX_BELOW: usize = 50;

/// A workflow file that is run without importing it.
#[derive(Debug, Clone)]
pub struct FileRun {
    /// The file's real path.
    pub path: PathBuf,
    pub text: String,
    pub workflow: Workflow,
    /// The files beside it that its steps run, directly or through others.
    /// Trust is for all of them together.
    pub below: Vec<FileRun>,
}

/// The same file has the same id, so its runs belong together.
fn file_id(path: &Path) -> Option<String> {
    Some(format!("{FILE_ID}{}", &hash(path.to_str()?)[..24]))
}

/// Whether this workflow is from a file that is only run.
pub(crate) fn is_from_file(workflow: &Workflow) -> bool {
    workflow.id.starts_with(FILE_ID)
}

/// Read and check a file as the command line names it.
pub fn open_to_run(path: &Path) -> Result<(PathBuf, String), String> {
    if std::fs::symlink_metadata(path).is_ok_and(|found| found.is_symlink()) {
        return Err(format!(
            "{} is a link. Give the path of the file itself.",
            path.display()
        ));
    }
    let real =
        crate::paths::real(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
    let text = read_text(&real)?.ok_or("The file is gone.")?;
    Ok((real, text))
}

impl FileRun {
    pub fn new(path: PathBuf, text: String, helpers: &Helpers) -> Result<Self, String> {
        let mut run = Self::one(path, text, helpers)?;
        let mut open = run.beside();
        while let Some((path, step)) = open.pop() {
            if path == run.path || run.below.iter().any(|known| known.path == path) {
                continue;
            }
            if run.below.len() == MAX_BELOW {
                return Err(format!("The steps run more than {MAX_BELOW} other files."));
            }
            let named = path;
            let (path, text) =
                open_to_run(&named).map_err(|e| format!("The step “{step}” runs a file. {e}"))?;
            if path != named {
                // Some file systems find it in another spelling too.
                let name = |path: &Path| path.file_name().map(|n| n.to_string_lossy().into_owned());
                return Err(format!(
                    "The step “{step}” runs “{}”, but the name of the file is “{}”. Write it the same way in the step.",
                    name(&named).unwrap_or_default(),
                    name(&path).unwrap_or_default()
                ));
            }
            let next = Self::one(path, text, helpers)
                .map_err(|e| format!("The step “{step}” runs a file that has a problem: {e}"))?;
            open.extend(next.beside());
            run.below.push(next);
        }
        // Together with the content, their order must not depend on the steps.
        run.below.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(run)
    }

    fn one(path: PathBuf, text: String, helpers: &Helpers) -> Result<Self, String> {
        let id =
            file_id(&path).ok_or("The file's path has characters that Orchevia cannot store.")?;
        // What is reviewed is what runs: a file beside this one, never the
        // version of it that was imported here.
        let beside = |file: &str| file_id(&path.with_file_name(file));
        let workflow = decode(&text, project_of(&path), helpers, &id, beside)?;
        // A workflow of this computer has no text that could be reviewed, and
        // whoever wrote the file cannot know what it is here.
        let elsewhere = crate::nested::steps(&workflow)
            .find(|(_, target)| !target.is_empty() && !target.starts_with(FILE_ID));
        if let Some((node, _)) = elsewhere {
            return Err(format!(
                "The step “{}” runs a workflow that is not in a file beside this one. Open both in Orchevia, save the other workflow to the same project folder, then save this one again.",
                crate::terminal::summary::step_name(&workflow, &node.id)
            ));
        }
        Ok(Self {
            path,
            text,
            workflow,
            below: Vec::new(),
        })
    }

    /// The files that steps of this one run, with the step.
    fn beside(&self) -> Vec<(PathBuf, String)> {
        // In the order of the steps, as the text has them.
        let mut files = Vec::new();
        if let Ok(mut document) = parse(&self.text) {
            change_workflows(&mut document, |id| {
                files.push(self.path.with_file_name(file_beside(id)?));
                None
            });
        }
        files
            .into_iter()
            .map(|path| {
                let id = file_id(&path).unwrap_or_default();
                let step = crate::nested::steps(&self.workflow)
                    .find(|(_, target)| *target == id)
                    .map(|(node, _)| crate::terminal::summary::step_name(&self.workflow, &node.id));
                (path, step.unwrap_or_default())
            })
            .collect()
    }

    /// This file and those below it.
    pub fn all(&self) -> impl Iterator<Item = &FileRun> {
        std::iter::once(self).chain(&self.below)
    }

    /// Names exactly this content. Long enough that nobody can make two files
    /// with one code.
    pub fn code(&self) -> String {
        let mut content = self.text.clone();
        for run in &self.below {
            let name = run.path.file_name().unwrap_or_default().to_string_lossy();
            content.push_str(&format!("\n{}\n{}", name, hash(&run.text)));
        }
        hash(&content)[..32].to_string()
    }

    pub fn is_approved(&self, db: &SqliteDb) -> DbResult<bool> {
        let conn = db.connection()?;
        let mut find = conn.prepare("SELECT 1 FROM approved_files WHERE key = ?1")?;
        for run in self.all() {
            if !find.exists([approval_key(&run.path, &run.text)])? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub fn approve(&self, db: &SqliteDb) -> DbResult<()> {
        let conn = db.connection()?;
        self.all()
            .try_for_each(|run| approve(&conn, &run.path, &run.text))
    }

    /// Make the workflow known, so that runs can refer to it. It is not one of
    /// the person's workflows and does not show in their lists.
    pub fn register(&self, db: &SqliteDb) -> DbResult<()> {
        let now = Utc::now().to_rfc3339();
        let mut conn = db.connection()?;
        let tx = conn.transaction()?;
        for run in self.all() {
            tx.execute(
                "INSERT INTO workflows (id, name, definition, created_at, updated_at, file_path)
                 VALUES (?1, ?2, ?3, ?4, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name,
                   definition = excluded.definition, updated_at = excluded.updated_at",
                params![
                    run.workflow.id,
                    run.workflow.name,
                    serde_json::to_string(&run.workflow)?,
                    now,
                    run.path.display().to_string(),
                ],
            )?;
        }
        Ok(tx.commit()?)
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
    connect(tx, workflow_id, link)
}

/// Workflows of the same folder that were opened first may have a step that
/// waits for this file. They run its workflow from now on.
fn connect(tx: &Connection, workflow_id: &str, link: &Link) -> DbResult<()> {
    let waiting: Vec<(String, String, String)> = tx
        .prepare(
            "SELECT w.id, w.definition, f.base_workflow
             FROM workflow_files f JOIN workflows w ON w.id = f.workflow_id
             WHERE f.folder = ?1 AND w.id != ?2",
        )?
        .query_map([&link.folder, workflow_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?
        .collect::<Result<_, _>>()?;
    let connected = |text: &str| -> DbResult<Option<String>> {
        let mut document: Value = serde_json::from_str(text)?;
        let mut found = false;
        change_workflows(&mut document, |id| {
            let this = file_beside(id)? == link.file;
            found |= this;
            this.then(|| workflow_id.to_string())
        });
        Ok(found.then(|| document.to_string()))
    };
    for (id, definition, base) in waiting {
        if let Some(definition) = connected(&definition)? {
            tx.execute(
                "UPDATE workflows SET definition = ?2, updated_at = ?3 WHERE id = ?1",
                params![id, definition, Utc::now().to_rfc3339()],
            )?;
        }
        if let Some(base) = connected(&base)? {
            tx.execute(
                "UPDATE workflow_files SET base_workflow = ?2 WHERE workflow_id = ?1",
                params![id, base],
            )?;
        }
    }
    Ok(())
}

impl SqliteDb {
    fn all_file_links(&self) -> DbResult<Vec<(String, String, String)>> {
        let conn = self.connection()?;
        let mut links = conn.prepare("SELECT folder, file, workflow_id FROM workflow_files")?;
        let rows = links.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// A workflow of a file that is only run, by its id.
    pub(crate) fn file_workflow(&self, id: &str) -> DbResult<Option<Workflow>> {
        let definition: Option<String> = self
            .connection()?
            .query_row(
                "SELECT definition FROM workflows WHERE id = ?1 AND file_path IS NOT NULL",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        definition
            .map(|json| Workflow::from_json(&json).map_err(Into::into))
            .transpose()
    }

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

#[cfg(all(test, any(unix, windows)))]
mod tests;
