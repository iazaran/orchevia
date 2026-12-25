//! The File step that reads, checks or makes e-invoices (v1.2.0).
//!
//! `einvoice` knows the invoices and their rules. This finds the files, says
//! which ones it leaves out, and gives the later steps what came out.

use super::*;
use crate::einvoice::{self, InvoiceWork, Letter, Made, Told};
use crate::file_step::{self, FileAction, FileWork, Place};
use std::path::{Path, PathBuf};

/// Where the values that later steps use are kept.
pub(crate) const KEPT: &str = "invoicesChecked";
/// One step does not read more files than this.
const MAX_FILES: usize = 200;
const MAX_LOOKED_AT: usize = 50_000;

/// The files that a step reads.
pub(super) struct Found {
    places: Vec<Place>,
    /// The person named this one file, so without it the step cannot go on.
    is_one: bool,
    notes: Vec<String>,
    /// What the invoices are compared with.
    expected: String,
    /// The table with the invoices of before.
    earlier: Option<PathBuf>,
    rules: einvoice::Rules,
    names: einvoice::Names,
}

/// What came out.
pub(super) struct Checked {
    pub text: String,
    pub note: String,
    pub told: Told,
    /// The files as they were when they were read.
    pub sources: Vec<crate::exact::Source>,
}

fn work_of(node: &Node) -> (FileWork, InvoiceWork) {
    let work = node.config.file.clone().unwrap_or_default();
    let invoice = work.invoice.clone().unwrap_or_default();
    (work, invoice)
}

/// How the columns of a table beside the invoices can be called.
fn names_of(task: &TaskInput) -> einvoice::Names {
    let defaults = task.workflow_defaults.as_ref();
    let language =
        crate::answer_language::of_results(defaults, || crate::language::Language::English);
    einvoice::Names::for_results(language.is_some())
}

/// Only such a file can be an e-invoice.
fn can_be_one(path: &Path) -> bool {
    path.extension().is_some_and(|end| {
        let end = end.to_string_lossy().to_ascii_lowercase();
        matches!(end.as_str(), "xml" | "pdf")
    })
}

/// The files of a folder that can be e-invoices, the newest first.
fn in_folder(folder: &Place) -> Result<Vec<Place>, String> {
    let entries = std::fs::read_dir(&folder.path).map_err(|error| {
        format!(
            "The folder {} cannot be opened: {error}",
            folder.path.display()
        )
    })?;
    let mut files = Vec::new();
    for entry in entries.take(MAX_LOOKED_AT).flatten() {
        let (name, path) = (entry.file_name(), entry.path());
        let name = name.to_string_lossy();
        // Hidden files and those that a program is still writing.
        if name.starts_with('.') || name.starts_with("~$") || !can_be_one(&path) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if meta.is_file() {
            let changed = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            files.push((changed, path));
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let place = |(_, path)| Place {
        path,
        within: folder.within.clone(),
        copy: folder.copy.clone(),
    };
    Ok(files.into_iter().map(place).collect())
}

/// The place of a file that a step only reads.
fn place_of(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    path: &str,
) -> Result<Place, String> {
    let mut node = task.node.clone();
    let work = FileWork {
        action: FileAction::Read,
        path: path.into(),
        ..FileWork::default()
    };
    node.config.file = Some(work.clone());
    let folder = command_working_dir(task);
    let place = file_step::place(&node, &task.origins, vars, folder)?;
    place.no_links(&work)?;
    steps::in_copy(db, task, &work, place)
}

/// The invoice that a web request sends, read and checked right now. Its values
/// go to the others, as `{{invoice.xml}}`. `None`: the request sends none.
pub(super) fn letter(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &mut HashMap<String, String>,
) -> Result<Option<Letter>, String> {
    let request = task.node.config.http.as_ref();
    let path = request.and_then(|request| request.invoice.as_deref());
    let Some(path) = path.map(str::trim).filter(|path| !path.is_empty()) else {
        return Ok(None);
    };
    let place = place_of(db, task, vars, path)?;
    let bytes = file_step::bytes(&place, einvoice::MAX_FILE as u64, "No invoice needs that.")?;
    let letter = einvoice::to_send(&bytes)?;
    for (name, value) in letter.values() {
        vars.insert(format!("invoice.{name}"), value.to_string());
    }
    Ok(Some(letter))
}

/// Where the step finds its files.
pub(super) fn find(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
) -> Result<Found, String> {
    let (work, invoice) = work_of(&task.node);
    let folder = command_working_dir(task);
    let mut notes = Vec::new();
    let mut is_one = false;
    let listed = file_step::listed_places(&work, &task.origins, vars, folder)?;
    let mut places = if let Some(listed) = listed {
        let all = listed.len();
        let fit: Vec<Place> = (listed.into_iter())
            .filter(|place| can_be_one(&place.path))
            .collect();
        match all - fit.len() {
            0 => {}
            1 => notes.push("Left out 1 file that is neither XML nor PDF.".to_string()),
            left => notes.push(format!(
                "Left out {left} files that are neither XML nor PDF."
            )),
        }
        let copied = fit
            .into_iter()
            .map(|place| steps::in_copy(db, task, &work, place));
        copied.collect::<Result<_, _>>()?
    } else {
        let (place, _) = steps::file_place(db, task, vars)?;
        if place.path.is_dir() {
            in_folder(&place)?
        } else {
            is_one = true;
            vec![place]
        }
    };
    if places.len() > MAX_FILES {
        notes.push(format!(
            "There are {} files, and a step reads {MAX_FILES}. Only the first {MAX_FILES} were read, in a folder the newest.",
            places.len()
        ));
        places.truncate(MAX_FILES);
    }
    let expected = match work.own_text() {
        Some(text) => crate::prompt::render_prompt_strict(text, vars)?,
        None => String::new(),
    };
    let earlier = match work.earlier() {
        Some(earlier) => {
            let place = place_of(db, task, vars, earlier)?;
            Some(file_step::table_of(&place)?)
        }
        None => None,
    };
    Ok(Found {
        places,
        is_one,
        notes,
        expected,
        earlier,
        rules: invoice.rules,
        names: names_of(task),
    })
}

impl Found {
    /// Read and check them. `keeps_sources`: an approval looks later whether
    /// they are still the same.
    pub fn check(mut self, keeps_sources: bool) -> Result<Checked, String> {
        let before = match &self.earlier {
            Some(path) => {
                let name = crate::record_table::name_of(path);
                // There is no table before the first invoice.
                let bytes = crate::record_table::bytes_of(path)?.unwrap_or_default();
                let text = file_step::decoded(&bytes);
                Some(text.ok_or_else(|| {
                    format!("“{name}” is not a table. Choose a file that ends in .csv or .tsv.")
                })?)
            }
            None => None,
        };
        let task = einvoice::Task {
            rules: self.rules,
            expected: &self.expected,
            before: before.as_deref(),
            names: self.names,
        };
        let mut sources = Vec::new();
        let mut missing = None;
        let files = self.places.iter().map(|place| {
            // Looked at first: a change in between counts as one.
            if keeps_sources {
                sources.extend(crate::exact::file_source(&place.path));
            }
            let most = einvoice::MAX_FILE as u64;
            let bytes = file_step::bytes(place, most, "No invoice needs that.");
            if let (true, Err(problem)) = (self.is_one, &bytes) {
                missing = Some(problem.clone());
            }
            let source = einvoice::Source {
                name: crate::record_table::name_of(&place.path),
                path: crate::paths::with_slashes(&place.path),
            };
            (source, bytes)
        });
        let mut report = einvoice::check_all(files, &task)?;
        if let Some(problem) = missing {
            return Err(problem);
        }
        let text = report.json()?;
        self.notes.append(&mut report.notes);
        Ok(Checked {
            told: einvoice::told(&text),
            text,
            note: self.notes.join("\n"),
            sources,
        })
    }
}

/// The new e-invoice of a step, from its data.
pub(super) fn make(task: &TaskInput, data: &str) -> Result<Made, String> {
    let (_, invoice) = work_of(&task.node);
    einvoice::make(invoice.form, data, &invoice.own, names_of(task))
}

/// What a step that made an invoice tells.
pub(super) fn told_of(made: &Made) -> Told {
    let lines: Vec<String> = made.notes.iter().map(|note| format!("- {note}")).collect();
    Told {
        summary: made.invoice.title(),
        problems: made.notes.len(),
        details: lines.join("\n"),
    }
}

/// Put it with what the app knows about a result.
pub(super) fn note(about: &mut serde_json::Value, told: &Told) {
    about[KEPT] = serde_json::json!(told);
}

/// The same for a sample result in a dry run.
pub(super) fn note_sample(node: &Node, stdout: &str, about: &mut serde_json::Value) {
    if file_step::reads_invoices(node) {
        note(about, &einvoice::told(stdout));
    } else if file_step::makes_invoice(node) {
        note(about, &Told::default());
    }
}

/// `node.X.summary`, `node.X.problems` and `node.X.details`.
pub(super) fn values_of(structured_json: &str) -> Vec<(&'static str, String)> {
    if !structured_json.contains(KEPT) {
        return Vec::new();
    }
    let about: serde_json::Value = serde_json::from_str(structured_json).unwrap_or_default();
    let Some(told) = about.get(KEPT) else {
        return Vec::new();
    };
    file_step::INVOICE_VALUES
        .iter()
        .filter_map(|name| {
            let text = match told.get(*name)? {
                serde_json::Value::String(text) => text.clone(),
                value => value.to_string(),
            };
            Some((*name, text))
        })
        .collect()
}
