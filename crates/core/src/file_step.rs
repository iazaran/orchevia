//! The File step (v1.2.0): read a file, list a folder, save a text as a file,
//! add to one, or work with e-invoices. No program and no AI is needed.
//!
//! Where a file goes is the person's choice. What a step or somebody else
//! wrote can only be a name in that folder, never another place.

use crate::data::Value;
use crate::outside::Origins;
use crate::workflow::Node;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// A text that a step reads.
const MAX_READ: u64 = 2 * 1024 * 1024;
/// A table to which rows are added is read for the names of its columns.
const MAX_HEAD: u64 = 256 * 1024;
const MAX_LISTED: usize = 1_000;
/// What a step can pass on. A part of a file would look like the whole one.
const MAX_TEXT: usize = crate::engine::MAX_STREAM_CHARS;
const MAX_LOOKED_AT: usize = 50_000;
/// `report (2).md` up to this number.
const MAX_SAME_NAME: u32 = 999;
const MAX_NAME: usize = 80;

/// Steps of several runs can add to one file at the same time.
static WRITING: Mutex<()> = Mutex::new(());

pub(crate) fn one_at_a_time() -> MutexGuard<'static, ()> {
    WRITING.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileAction {
    /// The text of a file.
    #[default]
    Read,
    /// The files of a folder, newest first.
    List,
    /// A new file.
    Save,
    /// A line at the end of a text, or rows at the end of a table.
    Add,
    /// The new entries at the end of a table, each once. A person looks at
    /// those that are not clear (`records.rs`).
    Record,
    /// Read and check an e-invoice, or all of a folder (`einvoice`).
    Invoice,
    /// A new e-invoice as an XML file.
    MakeInvoice,
}

/// What a step that keeps records tells besides its result. Mirrored by
/// `RECORD_VALUES`.
pub(crate) const RECORD_VALUES: &[&str] = &["summary", "added", "toReview"];

/// The same for a step that waits for a review: `REVIEW_VALUES`.
pub(crate) const REVIEW_VALUES: &[&str] = &["decision", "open", "conversations"];

/// The same for a step that reads or makes e-invoices: `INVOICE_VALUES`.
pub(crate) const INVOICE_VALUES: &[&str] = &["summary", "problems", "details"];

fn action_of(node: &Node) -> Option<FileAction> {
    let work = node.config.file.as_ref();
    let work = work.filter(|_| node.kind == crate::workflow::NodeKind::File);
    work.map(|work| work.action)
}

/// Whether this step keeps records in a table.
pub(crate) fn keeps_records(node: &Node) -> bool {
    action_of(node) == Some(FileAction::Record)
}

/// Whether this step reads e-invoices.
pub(crate) fn reads_invoices(node: &Node) -> bool {
    action_of(node) == Some(FileAction::Invoice)
}

/// Whether this step makes an e-invoice.
pub(crate) fn makes_invoice(node: &Node) -> bool {
    action_of(node) == Some(FileAction::MakeInvoice)
}

/// Whether this step waits for the review of a pull request.
pub(crate) fn waits_for_review(node: &Node) -> bool {
    use crate::workflow::{GitHubOp, NodeKind};
    let op = node.config.github_op.as_ref();
    node.kind == NodeKind::GitHub && matches!(op, Some(GitHubOp::WaitReview { .. }))
}

/// What a step tells besides its result.
pub(crate) fn values_of(node: &Node) -> &'static [&'static str] {
    match action_of(node) {
        Some(FileAction::Record) => RECORD_VALUES,
        Some(FileAction::Invoice | FileAction::MakeInvoice) => INVOICE_VALUES,
        _ if waits_for_review(node) => REVIEW_VALUES,
        _ => &[],
    }
}

/// What a File step does. Mirrored by `FileWork` in `src/lib/file-step.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWork {
    #[serde(default)]
    pub action: FileAction,
    #[serde(default)]
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Save over a file that has this name already. Otherwise the new one
    /// gets a number.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub replace: bool,
    /// The columns of the table for [`FileAction::Record`]. `text` is where the
    /// entries come from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub records: Option<crate::records::RecordWork>,
    /// For the two actions with e-invoices. `text` is what an invoice is
    /// compared with, or the data of a new one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invoice: Option<crate::einvoice::InvoiceWork>,
}

impl FileAction {
    pub fn writes(self) -> bool {
        matches!(
            self,
            Self::Save | Self::Add | Self::Record | Self::MakeInvoice
        )
    }

    /// Whether `text` is a part of the step.
    pub fn uses_text(self) -> bool {
        self.writes() || self == Self::Invoice
    }

    /// Whether the result is the place of the file that was written.
    pub fn gives_place(self) -> bool {
        matches!(self, Self::Save | Self::Add | Self::MakeInvoice)
    }
}

impl FileWork {
    pub fn writes(&self) -> bool {
        self.action.writes()
    }

    /// The text, when the step uses it.
    pub fn own_text(&self) -> Option<&str> {
        let text = self.text.as_deref();
        text.filter(|_| self.action.uses_text())
    }

    /// The table with the invoices of before.
    pub fn earlier(&self) -> Option<&str> {
        let invoice = self.invoice.as_ref();
        let invoice = invoice.filter(|_| self.action == FileAction::Invoice);
        let earlier = invoice.map(|invoice| invoice.earlier.trim());
        earlier.filter(|earlier| !earlier.is_empty())
    }

    /// Every place that the step names.
    pub fn paths(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.path.trim()).chain(self.earlier())
    }
}

/// Files that hold more than a text. Mirrored by `NOT_TEXTS`.
const NOT_TEXTS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "rtf", "pages",
    "numbers", "key", "epub", "png", "jpg", "jpeg", "gif", "webp", "heic", "mp3", "m4a", "wav",
    "mp4", "mov", "zip", "exe",
];

/// Why a text cannot be saved under this name.
fn wrong_ending(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next()?;
    let (_, end) = name.rsplit_once('.')?;
    let end = end.trim().to_ascii_lowercase();
    NOT_TEXTS.contains(&end.as_str()).then(|| {
        format!(
            "This step saves texts, and a .{end} file holds more than a text. Choose a name that ends in .txt, .md, .csv or .html, or let an AI step make the file."
        )
    })
}

/// Without a name at the end, the folder itself would be taken for the file.
fn no_name(path: &str) -> Option<String> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or("").trim();
    (!path.is_empty() && matches!(name, "" | "." | ".."))
        .then(|| "Write the name of the file after its folder.".to_string())
}

/// A name that ends with a value of the run is only known then.
fn no_table(path: &str) -> Option<String> {
    let is_open = path.is_empty() || path.ends_with("}}");
    let sign = || crate::record_table::sign_of(Path::new(path.trim_end_matches(['"', '\''])));
    (!is_open && sign().is_none()).then(|| {
        "Choose a table that ends in .csv or .tsv. A spreadsheet program can save a table as “CSV UTF-8”."
            .to_string()
    })
}

/// The same for the name of a new e-invoice.
fn no_invoice(path: &str) -> Option<String> {
    let plain = crate::workflow::normalize_path_input(path);
    let is_open = path.is_empty() || path.ends_with("}}");
    (!is_open && !plain.to_ascii_lowercase().ends_with(".xml"))
        .then(|| "An e-invoice is an XML file. Choose a name that ends in .xml.".to_string())
}

/// What is wrong with the name of a file that is written: as it is typed, and
/// as it is read without quotes, `file://` and `%2F`.
fn wrong_name(path: &str) -> Option<String> {
    [path, &crate::workflow::normalize_path_input(path)]
        .into_iter()
        .find_map(|path| no_name(path).or_else(|| wrong_ending(path)))
}

/// The settings that miss something or cannot work. Mirrors `fileProblems`.
pub fn problems(work: &FileWork) -> Vec<String> {
    let mut found = Vec::new();
    let path = work.path.trim();
    if path.is_empty() {
        found.push(match work.action {
            FileAction::List => "Choose the folder to list.".into(),
            FileAction::Record => "Choose the table.".into(),
            FileAction::Invoice => "Choose the e-invoice, or a folder with e-invoices.".into(),
            FileAction::MakeInvoice => "Choose where the e-invoice is saved.".into(),
            _ => "Choose the file.".into(),
        });
    }
    if work.action == FileAction::Record {
        found.extend(no_name(path).or_else(|| no_table(path)));
        if work.text.as_deref().unwrap_or("").trim().is_empty() {
            found.push("Choose where the entries come from.".into());
        }
        let records = work.records.clone().unwrap_or_default();
        found.extend(crate::records::problems(&records));
    } else if let Some(earlier) = work.earlier() {
        found.extend(no_table(earlier).map(|_| {
            "The table with earlier invoices must be a file that ends in .csv or .tsv.".into()
        }));
    } else if work.action == FileAction::MakeInvoice {
        found.extend(wrong_name(path).or_else(|| no_invoice(path)));
        if work.text.as_deref().unwrap_or("").trim().is_empty() {
            found.push("Choose the data of the invoice.".into());
        }
        let invoice = work.invoice.clone().unwrap_or_default();
        found.extend(invoice.own_problems());
    } else if work.writes() {
        found.extend(wrong_name(path));
        if work.text.as_deref().unwrap_or("").trim().is_empty() {
            found.push("Write what goes into the file.".into());
        }
    }
    found
}

pub fn referenced(work: &FileWork) -> Vec<String> {
    let mut names: Vec<String> = (work.paths().chain(work.own_text()))
        .flat_map(crate::prompt::referenced_variables)
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Whether a value in the path is only a part of a name. What the person typed
/// or entered can lead to any folder, and so can the place of a file. A text
/// of others never can, and what another step wrote only for reading.
pub(crate) fn only_a_name(writes: bool, origins: &Origins, name: &str) -> bool {
    if name.starts_with("run.") || origins.is_place(name) {
        return false;
    }
    origins.get(name).is_some() || (writes && !origins.is_own(name))
}

/// Whether a value in the text is not all the person's own.
pub(crate) fn needs_care(work: &FileWork, origins: &Origins) -> bool {
    crate::prompt::referenced_variables(work.text.as_deref().unwrap_or(""))
        .iter()
        .any(|name| origins.get(name).is_some() || !origins.is_own(name))
}

/// A text as a part of a file name: one line, without the characters that
/// separate folders or that a disk refuses.
pub(crate) fn as_name(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty());
    let name: String = crate::watch::plain_line(line.unwrap_or(""), MAX_NAME * 2)
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '＊' | '？' | '｜' | '‹' | '›' | '"' => '-',
            c => c,
        })
        .collect();
    // `~` is the home folder.
    let name = name.trim_matches(|c: char| ".-~".contains(c) || c.is_whitespace());
    let short: String = name.chars().take(MAX_NAME).collect();
    short.trim_end_matches([' ', '.']).to_string()
}

/// Where the step works.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Place {
    pub path: PathBuf,
    /// The folder that the person chose, when a name after it is not theirs.
    pub within: Option<PathBuf>,
    /// The run's own copy of the project, when the file is in it.
    pub copy: Option<PathBuf>,
}

impl Place {
    /// The same place in the folder that the run works in instead.
    pub fn moved(&self, to: impl Fn(&Path) -> Option<PathBuf>) -> Option<Self> {
        let inside = self.within.as_ref().and_then(|base| {
            let base_there = to(base)?;
            let rest = self.path.strip_prefix(base).ok()?;
            Some(Self {
                path: base_there.join(rest),
                within: Some(base_there),
                copy: None,
            })
        });
        inside.or_else(|| {
            Some(Self {
                path: to(&self.path)?,
                within: self.within.clone(),
                copy: None,
            })
        })
    }

    /// A link never leads a file that is written out of the run's own copy of
    /// the project.
    fn stays_in_copy(&self, work: &FileWork, whole: bool) -> Result<(), String> {
        let Some(copy) = self.copy.as_ref().filter(|_| work.writes()) else {
            return Ok(());
        };
        let there = |at: &&Path| std::fs::symlink_metadata(at).is_ok();
        let found = (self.path.ancestors())
            .skip(usize::from(!whole))
            .find(there);
        let Some(at) = found else {
            return Ok(());
        };
        if crate::paths::real(at).is_ok_and(|real| real.starts_with(copy)) {
            return Ok(());
        }
        Err(format!(
            "'{}' leads out of the run's own copy of the project through a link, so nothing was written. Choose the real folder instead.",
            shown(at)
        ))
    }

    /// Names that are not the person's can meet a link that leads out of the
    /// folder. It is never followed. A new name beside it is found for a file
    /// that is saved, so there only the folders count.
    pub fn no_links(&self, work: &FileWork) -> Result<(), String> {
        let whole = work.action != FileAction::Save || work.replace;
        self.stays_in_copy(work, whole)?;
        let Some(base) = &self.within else {
            return Ok(());
        };
        let last = self.path.components().count();
        let rest = self.path.strip_prefix(base).unwrap_or(&self.path);
        let first = last - rest.components().count();
        let mut at = base.clone();
        for (index, part) in rest.components().enumerate() {
            match part {
                Component::CurDir => continue,
                Component::ParentDir => {
                    at.pop();
                    continue;
                }
                part => at.push(part),
            }
            if !whole && first + index + 1 == last {
                break;
            }
            if std::fs::symlink_metadata(&at).is_ok_and(|meta| meta.file_type().is_symlink()) {
                return Err(format!(
                    "'{}' is a link to another place, so it stays as it is.",
                    shown(&at)
                ));
            }
        }
        Ok(())
    }
}

/// The part of a path in front of the first of these values, up to its last
/// folder.
fn folder_before<'a>(template: &'a str, names: &[String]) -> &'a str {
    let mut from = 0;
    while let Some(start) = template[from..].find("{{").map(|at| from + at) {
        let Some(end) = template[start..].find("}}").map(|at| start + at) else {
            break;
        };
        let name = template[start + 2..end].trim();
        if names.iter().any(|known| known == name) {
            let before = &template[..start];
            return before
                .rfind(['/', '\\'])
                .map_or("", |slash| &before[..=slash]);
        }
        from = end + 2;
    }
    ""
}

/// The same place without `..`. A folder that is not there yet would otherwise
/// make it another place as soon as the folder is made. `Err` is the link after
/// which `..` leads somewhere else than it reads.
fn straight(path: &Path) -> Result<PathBuf, PathBuf> {
    let mut plain = PathBuf::new();
    let mut astray = None;
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                // Above a link is above the folder that it leads to. Windows
                // reads the names only.
                let real = crate::paths::real(&plain).ok().filter(|_| cfg!(unix));
                let link = plain.clone();
                plain.pop();
                if let Some(real) = real {
                    // Nothing is above `/`, so `..` stays there.
                    let above = real.parent().unwrap_or(&real);
                    if crate::paths::real(&plain).is_ok_and(|named| named != above) {
                        astray = Some(link);
                        break;
                    }
                }
            }
            part => plain.push(part),
        }
    }
    astray.map_or(Ok(plain), Err)
}

/// The place without `..`. A file that is written never gets out of a folder
/// that way. What is read is read where the system finds it.
fn settled(path: &Path, work: &FileWork) -> Result<PathBuf, String> {
    match straight(path) {
        Ok(plain) => Ok(plain),
        Err(_) if !work.writes() => Ok(path.to_path_buf()),
        Err(link) => Err(format!(
            "'{}' is a link to another folder, so '..' after it leads somewhere else than it reads. Write the folder itself.",
            shown(&link)
        )),
    }
}

/// The place of the file, with its values filled in.
pub(crate) fn place(
    node: &Node,
    origins: &Origins,
    vars: &HashMap<String, String>,
    folder: Option<&str>,
) -> Result<Place, String> {
    let work = node.config.file.clone().unwrap_or_default();
    let free = |template: &str| {
        let mut names = crate::prompt::referenced_variables(template);
        names.retain(|name| only_a_name(work.writes(), origins, name));
        names
    };
    let mut template = work.path.trim().to_string();
    let mut vars = vars.clone();
    // The person's own part is read first: with a text of others in it, `~`
    // or `file://` would mean something else.
    if !free(&template).is_empty() {
        template = crate::workspace::plain_path_input(&template);
    }
    let names = free(&template);
    let first = template.strip_prefix("{{").and_then(|rest| {
        let (name, _) = rest.split_once("}}")?;
        Some(name.trim().to_string())
    });
    if let Some(value) = first
        .filter(|first| !names.is_empty() && !names.contains(first))
        .and_then(|first| vars.get_mut(&first))
    {
        *value = crate::workspace::clean_path_input(value);
    }
    for name in &names {
        if let Some(value) = vars.get_mut(name) {
            *value = as_name(value);
            if value.is_empty() {
                return Err(format!(
                    "The file has no name: {{{{{name}}}}} is empty, or holds nothing that a file name can have."
                ));
            }
        }
    }
    let path = crate::prompt::render_prompt_strict(&template, &vars)?;
    let typed = path.trim();
    let path = if names.is_empty() {
        crate::workspace::clean_path_input(typed)
    } else {
        crate::paths::with_slashes(Path::new(typed))
    };
    if [typed, &path]
        .iter()
        .any(|path| path.contains(['\n', '\r', '\0']))
    {
        return Err("The path has more than one line. It must be the path of one file.".into());
    }
    if work.writes() {
        let makes = work.action == FileAction::MakeInvoice;
        let problem = wrong_name(typed).or_else(|| wrong_name(&path));
        if let Some(problem) = problem.or_else(|| no_invoice(&path).filter(|_| makes)) {
            return Err(problem);
        }
    }
    if path.is_empty() {
        return Err("Choose the file.".into());
    }
    let whole = |path: &str| -> Result<PathBuf, String> {
        let path = PathBuf::from(path);
        if !crate::paths::is_relative(&path) {
            return Ok(path);
        }
        let folder = folder.ok_or("This step has no folder. Write the whole path of the file.")?;
        Ok(PathBuf::from(crate::workspace::clean_path_input(folder)).join(path))
    };
    let full = whole(&path)?;
    if !full.is_absolute() {
        return Err(format!("'{path}' is not the path of a file."));
    }
    if crate::paths::names_a_device(&full) {
        return Err(format!("'{path}' is not a name that a file can have."));
    }
    let within = if names.is_empty() {
        None
    } else {
        let own = crate::prompt::render_prompt_strict(folder_before(&template, &names), &vars)?;
        Some(whole(&crate::paths::with_slashes(Path::new(&own)))?)
    };
    let Some(base) = within else {
        return Ok(Place {
            path: settled(&full, &work)?,
            within: None,
            copy: None,
        });
    };
    // Names of others only ever go down from the folder of the person.
    let rest = full.strip_prefix(&base).unwrap_or(&full);
    if rest.components().any(|part| part == Component::ParentDir) {
        return Err(
            "'..' cannot stand after a name that comes from elsewhere. Write the folder in front of it."
                .into(),
        );
    }
    let base = settled(&base, &work)?;
    Ok(Place {
        path: base.join(rest),
        within: Some(base),
        copy: None,
    })
}

/// The files that a value names, when it is a list of them: what a trigger
/// found, the files of a mail, or the result of a step that listed a folder.
pub(crate) fn listed(value: &str) -> Option<Vec<String>> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Named {
        Path(String),
        File { path: String },
    }
    let value = value.trim();
    let list: Vec<Named> = (value.starts_with('['))
        .then(|| serde_json::from_str(value).ok())
        .flatten()?;
    let path = |one: Named| match one {
        Named::Path(path) | Named::File { path } => path,
    };
    Some(list.into_iter().map(path).collect())
}

/// The files of a step whose path is nothing but one value with such a list.
/// `None`: the path is that of one file or folder.
pub(crate) fn listed_places(
    work: &FileWork,
    origins: &Origins,
    vars: &HashMap<String, String>,
    folder: Option<&str>,
) -> Result<Option<Vec<Place>>, String> {
    let template = work.path.trim();
    let name = (template.strip_prefix("{{")).and_then(|rest| rest.strip_suffix("}}"));
    let Some(name) = name.map(str::trim).filter(|name| !name.contains("{{")) else {
        return Ok(None);
    };
    let Some(files) = vars.get(name).and_then(|value| listed(value)) else {
        return Ok(None);
    };
    if only_a_name(work.writes(), origins, name) {
        return Err("This list of files comes from a text that somebody else wrote. Use the files that the workflow started with, or a step that lists a folder.".into());
    }
    let place = |path: String| {
        let path = crate::workspace::clean_path_input(&path);
        if path.trim().is_empty() || path.contains(['\n', '\r', '\0']) {
            return Err("The list has something that is not the path of a file.".to_string());
        }
        let mut full = PathBuf::from(&path);
        if crate::paths::is_relative(&full) {
            let folder = folder.ok_or("This step has no folder. Write whole paths of files.")?;
            full = PathBuf::from(crate::workspace::clean_path_input(folder)).join(full);
        }
        if !full.is_absolute() || crate::paths::names_a_device(&full) {
            return Err(format!("'{path}' is not the path of a file."));
        }
        Ok(Place {
            path: full,
            within: None,
            copy: None,
        })
    };
    let places: Result<Vec<Place>, String> = files.into_iter().map(place).collect();
    places.map(Some)
}

/// What a File step gives back.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Done {
    pub text: String,
    pub note: String,
    /// The file that was written.
    pub wrote: Option<PathBuf>,
    pub rows: Option<usize>,
    /// What became of the entries of a table.
    pub kept: Option<serde_json::Value>,
}

fn shown(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into(),
    )
}

fn why(path: &Path, error: &std::io::Error) -> String {
    let name = shown(path);
    match error.kind() {
        ErrorKind::NotFound => format!("There is no '{name}' in {}.", folder_of(path)),
        ErrorKind::PermissionDenied => {
            format!("Orchevia may not open '{name}' in {}.", folder_of(path))
        }
        _ => format!("'{name}' cannot be opened: {error}"),
    }
}

fn folder_of(path: &Path) -> String {
    path.parent().unwrap_or(path).display().to_string()
}

/// The content of a file. `large` is what to do with one that is larger than
/// `most`.
pub(crate) fn bytes(place: &Place, most: u64, large: &str) -> Result<Vec<u8>, String> {
    let path = &place.path;
    let mut options = OpenOptions::new();
    options.read(true);
    // A folder cannot be opened everywhere, so what it is comes first.
    let meta = std::fs::metadata(path).map_err(|error| why(path, &error))?;
    if meta.is_dir() {
        return Err(format!(
            "'{}' is a folder. Choose 'List the files of a folder' for it.",
            shown(path)
        ));
    }
    if !meta.is_file() {
        return Err(format!("'{}' is not a file.", shown(path)));
    }
    if meta.len() > most {
        return Err(format!(
            "'{}' is larger than {} MB. {large}",
            shown(path),
            most / 1024 / 1024
        ));
    }
    let mut bytes = Vec::new();
    let file = if place.within.is_some() {
        crate::paths::open_itself(&mut options, path)
    } else {
        options.open(path)
    };
    file.and_then(|file| file.take(most).read_to_end(&mut bytes))
        .map_err(|error| why(path, &error))?;
    Ok(bytes)
}

pub(crate) fn read(place: &Place) -> Result<Done, String> {
    let path = &place.path;
    let large = "Let an AI step read it, or use a smaller file.";
    let bytes = bytes(place, MAX_READ, large)?;
    let text = decoded(&bytes).ok_or_else(|| {
        format!(
            "'{}' is not a text, such as a PDF, a picture or a Word file. Let an AI step read it: write its path in the task.",
            shown(path)
        )
    })?;
    if text.chars().count() > MAX_TEXT {
        return Err(format!(
            "'{}' is longer than the {MAX_TEXT} characters that a step can pass on. Let an AI step read it: write its path in the task. Or use a smaller file.",
            shown(path)
        ));
    }
    Ok(Done {
        text,
        ..Done::default()
    })
}

/// The texts of several files, each one below its name.
pub(crate) fn read_all(places: &[Place]) -> Result<Done, String> {
    let mut text = String::new();
    let mut room = MAX_TEXT;
    for place in places {
        let one = read(place)?.text;
        let part = format!("=== {} ===\n\n{}\n\n", shown(&place.path), one.trim_end());
        let Some(left) = room.checked_sub(part.chars().count()) else {
            return Err(format!(
                "The files are together longer than the {MAX_TEXT} characters that a step can pass on. Choose fewer files, or let an AI step read them: write their paths in the task."
            ));
        };
        room = left;
        text.push_str(&part);
    }
    Ok(Done {
        text: text.trim_end().to_string(),
        note: match places.len() {
            1 => "Read 1 file.".into(),
            many => format!("Read {many} files."),
        },
        ..Done::default()
    })
}

/// UTF-8, the UTF-16 of Windows programs, or the older letters of Excel.
pub(crate) fn decoded(bytes: &[u8]) -> Option<String> {
    let wide = |bytes: &[u8], order: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| order(*pair))
            .collect();
        String::from_utf16(&units).ok()
    };
    match bytes {
        [0xff, 0xfe, rest @ ..] => return wide(rest, u16::from_le_bytes),
        [0xfe, 0xff, rest @ ..] => return wide(rest, u16::from_be_bytes),
        _ => {}
    }
    if bytes.contains(&0) || bytes.starts_with(b"%PDF") {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some(text.trim_start_matches('\u{feff}').to_string()),
        Err(_) => {
            let odd = |b: &&u8| **b < 0x20 && !matches!(**b, b'\t' | b'\n' | b'\r' | 0x0c);
            (bytes.iter().filter(odd).count() == 0)
                .then(|| encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned())
        }
    }
}

/// The files of a folder, newest first, as a list with `name`, `path`, `size`
/// and `changed`.
pub(crate) fn list(folder: &Path) -> Result<Done, String> {
    if folder.is_file() {
        return Err(format!(
            "'{}' is a file. Choose 'Read a file' for it.",
            shown(folder)
        ));
    }
    let entries = std::fs::read_dir(folder).map_err(|error| why(folder, &error))?;
    let mut files = Vec::new();
    let mut odd = 0;
    for entry in entries.take(MAX_LOOKED_AT).flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        // Hidden files and those that a program is still writing.
        if name.starts_with('.') || name.starts_with("~$") || name.ends_with(".crdownload") {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let path = crate::paths::with_slashes(&path);
        // A command could read such a name as more than a name.
        if !crate::watch::safe_value(&path) {
            odd += 1;
            continue;
        }
        let changed = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        files.push((changed, name, path, meta.len()));
    }
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let found = files.len();
    files.truncate(MAX_LISTED);
    let mut items: Vec<Value> = files
        .into_iter()
        .map(|(changed, name, path, size)| {
            let changed = chrono::DateTime::<chrono::Local>::from(changed);
            Value::Record(vec![
                ("name".into(), Value::Text(name)),
                ("path".into(), Value::Text(path)),
                (
                    "changed".into(),
                    Value::Text(changed.format("%Y-%m-%d %H:%M").to_string()),
                ),
                ("size".into(), Value::Number(size.into())),
            ])
        })
        .collect();
    // The list stays whole JSON: long names mean fewer files.
    let text = loop {
        let list = Value::List(items);
        let text = serde_json::to_string_pretty(&list).unwrap_or_default();
        let Value::List(back) = list else {
            return Err("The files cannot be listed.".into());
        };
        items = back;
        if text.chars().count() <= MAX_TEXT {
            break text;
        }
        items.truncate(items.len() * 9 / 10);
    };
    let mut notes = Vec::new();
    if found > items.len() {
        notes.push(format!(
            "The folder has {} more files. Only the newest {} are in the list.",
            found - items.len(),
            items.len()
        ));
    }
    if odd > 0 {
        notes.push(format!(
            "Left out {odd} {} with signs in the name that a command could misread, such as $ or a quote.",
            if odd == 1 { "file" } else { "files" }
        ));
    }
    Ok(Done {
        text,
        note: notes.join("\n"),
        ..Done::default()
    })
}

/// Where a link of the person leads, or the file itself, to write there. Behind
/// a name that is not theirs, [`Place::no_links`] has just looked, and nothing
/// follows one that came since.
fn target(place: &Place) -> Result<PathBuf, String> {
    match std::fs::symlink_metadata(&place.path) {
        Ok(meta) if meta.is_dir() => Err(format!(
            "'{}' is a folder. Add the name of the file.",
            shown(&place.path)
        )),
        Ok(meta) if meta.file_type().is_symlink() && place.within.is_none() => {
            let real = crate::paths::real(&place.path).map_err(|error| why(&place.path, &error))?;
            // A link can have another ending than the file behind it.
            match wrong_name(&crate::paths::with_slashes(&real)) {
                Some(problem) => Err(problem),
                None => Ok(real),
            }
        }
        _ => Ok(place.path.clone()),
    }
}

/// The same for a table: one place for every way to write it, so that nobody
/// takes one table for two.
pub(crate) fn table_of(place: &Place) -> Result<PathBuf, String> {
    let path = target(place)?;
    let real = path
        .parent()
        .and_then(|folder| crate::paths::real(folder).ok());
    Ok(match (real, path.file_name()) {
        (Some(folder), Some(name)) => folder.join(name),
        _ => path,
    })
}

/// What a step says when an earlier try of it already wrote its text.
const ALREADY: &str = "An earlier try already wrote this, so it was not written again.";
/// The longest end of a file that is looked through for a text.
const MAX_ADDED: u64 = 16 * 1024 * 1024;

pub(crate) fn make_folder(path: &Path) -> Result<(), String> {
    let Some(folder) = path.parent() else {
        return Ok(());
    };
    std::fs::create_dir_all(folder)
        .map_err(|error| format!("The folder {} cannot be made: {error}", folder.display()))
}

/// Write this into a new file beside `path`, whole or not at all.
fn beside(path: &Path, content: &[u8]) -> Result<PathBuf, String> {
    let folder = path.parent().unwrap_or(Path::new("."));
    let hidden = folder.join(format!(".orchevia-{}", uuid::Uuid::new_v4().simple()));
    let written = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&hidden)
        .and_then(|mut file| {
            file.write_all(content)?;
            file.sync_all()
        });
    if let Err(error) = written {
        let _ = std::fs::remove_file(&hidden);
        return Err(format!("'{}' cannot be saved: {error}", shown(path)));
    }
    Ok(hidden)
}

fn numbered(path: &Path, number: u32) -> PathBuf {
    if number < 2 {
        return path.to_path_buf();
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned());
    let end = path
        .extension()
        .map_or(String::new(), |e| format!(".{}", e.to_string_lossy()));
    path.with_file_name(format!("{} ({number}){end}", stem.unwrap_or_default()))
}

/// What is about to be written.
pub(crate) struct Text<'a> {
    /// The file. A new one can still get a number in its name.
    pub path: &'a Path,
    /// How long the file is now, when something is added at its end.
    pub before: Option<u64>,
    /// The text of the step, before it becomes the rows of a table.
    pub text: &'a str,
}

/// Whether it is written.
pub(crate) enum Go {
    Now,
    /// It is there already, from an earlier try.
    Already(PathBuf),
}

/// The file that `fits`, among those that a new file with this name can have
/// become. `kept` is the one that the record names, and comes first. Any of
/// them can be gone by now, so a missing one says nothing about the next.
/// `None`: one of them cannot be read, so nobody can tell.
fn that_fits(
    path: &Path,
    kept: Option<&Path>,
    fits: impl Fn(&[u8]) -> bool,
) -> Option<Option<PathBuf>> {
    let numbers = (1..=MAX_SAME_NAME).map(|number| numbered(path, number));
    let mut all_read = true;
    for one in kept.map(Path::to_path_buf).into_iter().chain(numbers) {
        match std::fs::read(&one) {
            Ok(found) if fits(&found) => return Some(Some(one)),
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => all_read &= one.is_dir(),
        }
    }
    all_read.then_some(None)
}

/// How a step writes its text, which decides where that can be.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Way<'a> {
    /// A new file, which has a number when its name was taken. With the one that
    /// the record names.
    New(Option<&'a Path>),
    /// Over the file with this name. The same words in another one say nothing.
    Over,
    /// At the end of the file, which was this long before.
    AtEnd(u64),
}

/// Where the text of a step that was to be written is now, as the step writes it
/// (`guard`). `None`: nobody can tell.
pub(crate) fn is_there(
    path: &Path,
    way: Way<'_>,
    text: &str,
    guard: bool,
) -> Option<Option<PathBuf>> {
    let content = || whole(path, text, guard).ok();
    let is_it = |content: &Option<String>, found: &[u8]| {
        (content.as_ref()).is_some_and(|content| found == content.as_bytes())
    };
    let before = match way {
        Way::New(kept) => {
            let content = content();
            return that_fits(path, kept, |found| is_it(&content, found));
        }
        Way::Over => {
            return match std::fs::read(path) {
                Ok(found) => Some(is_it(&content(), &found).then(|| path.to_path_buf())),
                Err(error) if error.kind() == ErrorKind::NotFound => Some(None),
                Err(_) => None,
            }
        }
        Way::AtEnd(before) => before,
    };
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Some(None),
        Err(_) => return None,
    };
    // Shorter than it was: somebody else worked on it.
    if file.metadata().ok()?.len() < before {
        return None;
    }
    // The beginning of the file is as it was, so the same rows come out.
    let mut head = Vec::new();
    (&mut file)
        .take(before.min(MAX_HEAD))
        .read_to_end(&mut head)
        .ok()?;
    let mut ends_in_line = true;
    if before > 0 {
        let mut last = [0];
        file.seek(SeekFrom::Start(before - 1)).ok()?;
        file.read_exact(&mut last).ok()?;
        ends_in_line = last[0] == b'\n';
    }
    let mut rest = Vec::new();
    (&mut file).take(MAX_ADDED).read_to_end(&mut rest).ok()?;
    let old = has_old_letters(&mut file, before).ok()?;
    let head = head_text(&head, old);
    let mut half = false;
    for is_new in [true, false] {
        if is_new && before > 0 {
            continue;
        }
        let end = End {
            head: &head,
            ends_in_line,
            is_new,
            old,
        };
        let Ok(rows) = rows_after(path, &end, text, guard) else {
            continue;
        };
        let block = rows.block.as_slice();
        // There was nothing to add.
        // It is whole lines: the end of another line is not this text.
        let begins_line = |at: usize| at == 0 || block[0] == b'\n' || rest[at - 1] == b'\n';
        let stands = |(at, part): (usize, &[u8])| part == block && begins_line(at);
        if block.is_empty() || rest.windows(block.len()).enumerate().any(stands) {
            return Some(Some(path.to_path_buf()));
        }
        // A write that broke off leaves its beginning.
        half |= !rest.is_empty() && block.starts_with(&rest);
    }
    (!half).then_some(None)
}

/// What a new file holds.
fn whole(path: &Path, text: &str, guard: bool) -> Result<String, String> {
    let content = match table_sign(path) {
        Some(sign) => crate::data::table_file(text, sign, guard)?,
        None => text.trim_end().to_string(),
    };
    Ok(format!("{}{content}\n", start_of(path)))
}

/// The file that something is added to, as it was before.
struct End<'a> {
    head: &'a str,
    ends_in_line: bool,
    is_new: bool,
    /// It has the letters that Excel used before UTF-8.
    old: bool,
}

/// Whether the first `size` bytes of a file are a text with the old letters of
/// Windows, as [`decoded`] reads them. The first letter beyond ASCII tells.
fn has_old_letters(file: &mut std::fs::File, size: u64) -> std::io::Result<bool> {
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(0))?;
    // With the rest of a letter that begins right at the limit.
    file.take(size.min(MAX_ADDED + 3)).read_to_end(&mut bytes)?;
    let looked_at = usize::try_from(MAX_ADDED).unwrap_or(usize::MAX);
    let first = (bytes.iter().take(looked_at)).position(|byte| !byte.is_ascii());
    let letter: Vec<u8> = first.map_or_else(Vec::new, |at| {
        bytes.iter().skip(at).take(4).copied().collect()
    });
    Ok(std::str::from_utf8(&letter).is_err_and(|error| error.valid_up_to() == 0))
}

fn head_text(head: &[u8], old: bool) -> String {
    if old {
        encoding_rs::WINDOWS_1252.decode(head).0.into_owned()
    } else {
        String::from_utf8_lossy(head).into_owned()
    }
}

struct Rows {
    /// Everything that is written; empty when there is nothing to add.
    block: Vec<u8>,
    count: Option<usize>,
    note: String,
}

fn rows_after(path: &Path, end: &End<'_>, text: &str, guard: bool) -> Result<Rows, String> {
    let mut rows = Rows {
        block: Vec::new(),
        count: None,
        note: String::new(),
    };
    let new = match table_sign(path) {
        Some(sign) => {
            let new = crate::data::rows_for(end.head, text, sign, guard)?;
            rows.count = Some(new.count);
            if !new.left_out.is_empty() {
                rows.note = format!(
                    "Left out, because the table has no such column: {}.",
                    new.left_out.join(", ")
                );
            }
            new.lines
        }
        None => text.trim_end().to_string(),
    };
    if new.is_empty() {
        rows.note = "There was nothing to add.".into();
        return Ok(rows);
    }
    let start = if end.is_new {
        start_of(path)
    } else {
        String::from(if end.ends_in_line { "" } else { "\n" })
    };
    let block = format!("{start}{new}\n");
    rows.block = if !end.old {
        block.into_bytes()
    } else if table_sign(path).is_some() {
        crate::record_table::old_letters(&block, &crate::record_table::name_of(path))?
    } else {
        // In a plain text one odd letter is better than no text.
        let (old, _, odd) = encoding_rs::WINDOWS_1252.encode(&block);
        if odd {
            block.into_bytes()
        } else {
            old.into_owned()
        }
    };
    Ok(rows)
}

/// Give a new file this name, or the next one that is free.
fn to_a_free_name<T>(
    new: &Path,
    path: &Path,
    follow: impl Fn(&Path) -> T,
) -> std::io::Result<PathBuf> {
    let mut number = 1;
    loop {
        let free = numbered(path, number);
        let taken = std::fs::symlink_metadata(&free).is_ok();
        let done = if taken {
            Err(ErrorKind::AlreadyExists.into())
        } else {
            let _followed = follow(&free);
            crate::paths::move_to_free(new, &free)
        };
        match done {
            Ok(()) => return Ok(free),
            Err(error) if error.kind() == ErrorKind::AlreadyExists && number < MAX_SAME_NAME => {
                number += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

/// Save a file that came from an app. It never replaces another one, and the
/// same file is not saved twice.
pub(crate) fn save_bytes<T>(
    path: &Path,
    bytes: &[u8],
    follow: impl Fn(&Path) -> T,
) -> Result<PathBuf, String> {
    let _one = one_at_a_time();
    make_folder(path)?;
    if let Some(Some(there)) = has_bytes(path, None, &crate::actions::digest_bytes(bytes)) {
        return Ok(there);
    }
    let new = beside(path, bytes)?;
    to_a_free_name(&new, path, follow).map_err(|error| {
        let _ = std::fs::remove_file(&new);
        format!("'{}' cannot be saved: {error}", shown(path))
    })
}

/// The file with this content where the record names one, under this name, or
/// under one with a number. `None`: nobody can tell.
pub(crate) fn has_bytes(path: &Path, kept: Option<&Path>, digest: &str) -> Option<Option<PathBuf>> {
    that_fits(path, kept, |found| {
        crate::actions::digest_bytes(found) == digest
    })
}

/// Save a new file. `ask` hears what is about to be written. `follow` hears
/// which file is written next, and what it gives lives as long as that takes.
pub(crate) fn save<T>(
    place: &Place,
    text: &str,
    replace: bool,
    guard: bool,
    ask: impl Fn(Text<'_>) -> Result<Go, String>,
    follow: impl Fn(&Path) -> T,
) -> Result<Done, String> {
    let _one = one_at_a_time();
    let path = if replace {
        target(place)?
    } else {
        place.path.clone()
    };
    make_folder(&path)?;
    let content = whole(&path, text, guard)?;
    if let Go::Already(there) = ask(Text {
        path: &path,
        before: None,
        text,
    })? {
        return Ok(Done {
            text: crate::paths::with_slashes(&there),
            note: ALREADY.into(),
            ..Done::default()
        });
    }
    let new = beside(&path, content.as_bytes())?;
    let moved = if replace {
        if let Ok(meta) = std::fs::metadata(&path) {
            let _ = std::fs::set_permissions(&new, meta.permissions());
        }
        let _followed = follow(&path);
        std::fs::rename(&new, &path).map(|()| path.clone())
    } else {
        to_a_free_name(&new, &path, &follow)
    };
    let saved = moved.map_err(|error| {
        let _ = std::fs::remove_file(&new);
        format!("'{}' cannot be saved: {error}", shown(&path))
    })?;
    Ok(Done {
        text: crate::paths::with_slashes(&saved),
        wrote: Some(saved),
        ..Done::default()
    })
}

/// Excel takes a CSV file for one with old letters unless it starts with this.
fn start_of(path: &Path) -> String {
    String::from(if table_sign(path) == Some(',') {
        "\u{feff}"
    } else {
        ""
    })
}

/// How the cells of a table are separated, when the file is one.
fn table_sign(path: &Path) -> Option<char> {
    let end = path.extension()?.to_string_lossy().to_ascii_lowercase();
    match end.as_str() {
        "csv" => Some(','),
        "tsv" => Some('\t'),
        _ => None,
    }
}

/// Add to the end of a file, or start it. `guard`: the text is not all the
/// person's own, so no cell of a table may be a formula.
pub(crate) fn add<T>(
    place: &Place,
    text: &str,
    guard: bool,
    ask: impl Fn(Text<'_>) -> Result<Go, String>,
    follow: impl Fn(&Path) -> T,
) -> Result<Done, String> {
    let _one = one_at_a_time();
    let path = target(place)?;
    let mut head = Vec::new();
    let mut ends_in_line = true;
    let mut is_new = false;
    let mut old = false;
    match crate::paths::open_itself(OpenOptions::new().read(true), &path) {
        Ok(mut file) => {
            (&mut file)
                .take(MAX_HEAD)
                .read_to_end(&mut head)
                .map_err(|error| why(&path, &error))?;
            if !head.is_empty() {
                let mut last = [0];
                file.seek(SeekFrom::End(-1))
                    .and_then(|_| file.read_exact(&mut last))
                    .map_err(|error| why(&path, &error))?;
                ends_in_line = last[0] == b'\n';
                let size = file.metadata().map_or(MAX_ADDED, |meta| meta.len());
                old = has_old_letters(&mut file, size).map_err(|error| why(&path, &error))?;
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            is_new = true;
            make_folder(&path)?;
        }
        Err(error) => return Err(why(&path, &error)),
    }
    let wide = head.starts_with(&[0xff, 0xfe]) || head.starts_with(&[0xfe, 0xff]);
    if wide || head.contains(&0) || head.starts_with(b"%PDF") {
        return Err(format!(
            "'{}' is not a plain text or CSV file, so nothing can be added to it.",
            shown(&path)
        ));
    }
    let head = head_text(&head, old);
    let end = End {
        head: &head,
        ends_in_line,
        is_new,
        old,
    };
    let Rows { block, count, note } = rows_after(&path, &end, text, guard)?;
    let mut done = Done {
        text: crate::paths::with_slashes(&path),
        rows: count,
        note,
        ..Done::default()
    };
    if block.is_empty() {
        return Ok(done);
    }
    let before = std::fs::metadata(&path).map_or(0, |meta| meta.len());
    if let Go::Already(_) = ask(Text {
        path: &path,
        before: Some(before),
        text,
    })? {
        done.note = ALREADY.into();
        return Ok(done);
    }
    let _followed = follow(&path);
    // One write, so that another program never sees half of it.
    let added = crate::paths::open_itself(OpenOptions::new().append(true).create(true), &path)
        .and_then(|mut file| {
            file.write_all(&block)?;
            file.sync_all()
        });
    if let Err(error) = added {
        return Err(if take_back(&path, before, &block) {
            format!("Nothing was added to '{}': {error}", shown(&path))
        } else {
            format!(
                "'{}' may now end with a part of the new text: {error}. Look at the file before you do this step again.",
                shown(&path)
            )
        });
    }
    done.wrote = Some(path);
    Ok(done)
}

/// Take back what a write that failed left at the end of a file, so that the
/// step can be done again. Whether the file is as it was. What another program
/// added stays.
fn take_back(path: &Path, before: u64, block: &[u8]) -> bool {
    let cut = || -> std::io::Result<bool> {
        let mut file =
            match crate::paths::open_itself(OpenOptions::new().read(true).write(true), path) {
                Err(error) if error.kind() == ErrorKind::NotFound => return Ok(before == 0),
                file => file?,
            };
        if file.metadata()?.len() < before {
            return Ok(false);
        }
        file.seek(SeekFrom::Start(before))?;
        let mut left = Vec::new();
        (&mut file)
            .take(block.len() as u64 + 1)
            .read_to_end(&mut left)?;
        if !block.starts_with(&left) {
            return Ok(false);
        }
        file.set_len(before)?;
        file.sync_all()?;
        Ok(true)
    };
    cut().unwrap_or(false)
}

#[cfg(test)]
#[path = "file_step_tests.rs"]
mod tests;
