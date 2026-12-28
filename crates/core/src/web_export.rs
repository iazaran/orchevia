//! A website export that a person showed once (v1.2.0): a list or a table on a
//! website that has no interface for programs. Orchevia opens the page again,
//! presses what was pressed, reads the chosen columns and gives a table.
//!
//! It only reads. This module holds what is stored, what may be pressed and
//! opened, how a page is compared with the one that was shown, and the way
//! through the pages ([`follow`]) and through a showing ([`showing`]). The
//! window belongs to the app (`src-tauri/src/web_export.rs`), which answers
//! through [`Site`]. `src/lib/web-export.ts` mirrors [`problems`] and
//! [`step_problems`]; `src/test/web-export.json` pins both.

mod address;
mod asked;
mod columns;
mod follow;
mod showing;
mod store;
mod words;

pub use address::{
    clean_start, may_open, next_page_fits, page_of, same_site, site_name, site_of, typed_address,
    QueryValue, Start,
};
pub use asked::{refuses_window, who_asked, Around, Asker, Away};
pub use columns::{kind_of, table_of, ColumnKind, RawList, Table};
pub use follow::{after_step, repeat, settle, Look, Pace, Settled, Site, Way, NO_ANSWER};
pub use showing::{Bar, Draft, Event, GoOn, Place, Preview, Question, Showing, ShowingView, Stage};
pub(crate) use store::{not_here, OLD_SIGN_INS, TABLE};
pub use store::{ExportInfo, LastRead, SavedExport};
pub use words::{refusal, NO_FILES};

use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, PoisonError, RwLock};
use std::time::Duration;

pub const MAX_PAGES: u32 = 50;
pub const USUAL_PAGES: u32 = 5;
pub const MAX_ROWS: u32 = 5_000;
pub const USUAL_ROWS: u32 = 1_000;
const MAX_STEPS: usize = 40;
const MAX_COLUMNS: usize = 60;
const MAX_NAME: usize = 80;
/// Longer than any name on a button, and short enough to compare.
const MAX_LABEL: usize = 200;
/// Without a time limit in the step.
pub const USUAL_TIME: Duration = Duration::from_secs(300);

/// Something on a page that can be pressed or changed, as a person would name
/// it. Never a place in the code of the page: that changes with every update.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Target {
    /// The kind of thing: `a`, `button`, `select`, `input:date`, `div`.
    pub tag: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub role: String,
    /// What it says, or what its label says.
    pub name: String,
    /// The page a link leads to, without its query.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<String>,
    /// The part of the page it is in. Only stored when the name alone fits
    /// more than one thing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub within: Option<String>,
}

/// What is done with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Act {
    Press,
    /// Choose the entry with this text.
    Choose {
        text: String,
    },
    /// Fill in a date.
    Date {
        value: String,
    },
    /// Turn a box or a switch on or off.
    Turn {
        on: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteStep {
    pub act: Act,
    pub target: Target,
    /// The page after it, without its query.
    pub to: String,
    /// Whether the website loaded a new page for it.
    #[serde(default)]
    pub new_page: bool,
    #[serde(default, skip_serializing_if = "Effect::is_page")]
    pub effect: Effect,
    /// While showing, the field itself said something else right after it, such
    /// as a list of choices that only leads to another page.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub forgets: bool,
    /// While showing, the field still said it on the page of the list. So it has
    /// to say it there each time.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stays: bool,
}

/// What a step did while showing, and has to do again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    /// Another page, or something else on it.
    #[default]
    Page,
    /// Only what can be seen of the page, such as a filter that hides rows.
    View,
    /// Only what the field itself says, for a button that comes later.
    Field,
}

impl Effect {
    fn is_page(&self) -> bool {
        *self == Self::Page
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListKind {
    #[default]
    Table,
    /// The same block again and again, such as the products of a shop.
    Cards,
}

/// The list, as it looked when it was shown.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebsiteList {
    pub kind: ListKind,
    /// Its caption or the heading above it.
    pub name: String,
    /// What one block looks like. Empty for a table.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub shape: String,
    /// Another list on the page had these columns too. Without a name, only
    /// exactly the same columns are this one then.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub has_double: bool,
    /// Another list on the page had this name with other numbers, such as
    /// `Invoices 2025` and `Invoices 2026`. Then the numbers count.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub exact_name: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteColumn {
    /// Its name on the page, or `#3` for the third one without a name.
    pub source: String,
    /// The name in the result.
    pub name: String,
    pub kind: ColumnKind,
    /// Whether it is read. The others only show that the list is the same.
    pub read: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebsiteExport {
    /// Also names the folder with its sign-in.
    pub id: String,
    pub name: String,
    /// The first address, with the query values that the person agreed to.
    pub start: String,
    /// The page that the first address leads to.
    pub lands: String,
    /// Other websites that the person allowed for signing in.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sign_in_sites: Vec<String>,
    /// Every page that was opened while showing. Repeating opens no other.
    pub pages: Vec<String>,
    pub steps: Vec<WebsiteStep>,
    pub list: WebsiteList,
    pub columns: Vec<WebsiteColumn>,
    /// What leads to the next page of the list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<Target>,
    pub max_pages: u32,
    pub max_rows: u32,
}

/// The setting of a **Web page or service** step that reads a saved export.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WebsiteUse {
    pub export_id: String,
    /// Its name when it was chosen, for a computer that does not have it.
    pub name: String,
    #[serde(skip_serializing_if = "Shape::is_csv")]
    pub shape: Shape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Shape {
    #[default]
    Csv,
    Json,
}

impl Shape {
    fn is_csv(&self) -> bool {
        *self == Self::Csv
    }
}

/// Why nothing was read. The message is for the person.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stop {
    pub why: Why,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// The website wants to know who is there.
    SignIn,
    /// Something is missing, has another name or has other content.
    Changed,
    /// More than one thing fits.
    Unclear,
    /// It could change something.
    Refused,
    /// Too much, too slow, or no window.
    Failed,
}

impl Stop {
    pub fn new(why: Why, message: impl Into<String>) -> Self {
        Self {
            why,
            message: message.into(),
        }
    }
}

/// What was read.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub pages: u32,
    /// What the person should know, although it worked.
    pub notes: Vec<String>,
}

/// A row as an object that keeps the order of the columns.
struct Row<'a>(&'a [String], &'a [String]);

impl Serialize for Row<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.0.iter().zip(self.1))
    }
}

impl Reading {
    pub fn text(&self, shape: Shape) -> String {
        match shape {
            Shape::Csv => crate::data::csv_text(&self.columns, &self.rows),
            Shape::Json => {
                let rows: Vec<Row<'_>> = self.rows.iter().map(|r| Row(&self.columns, r)).collect();
                serde_json::to_string_pretty(&rows).unwrap_or_default()
            }
        }
    }

    /// The same as a file for a spreadsheet: no cell of the website is a formula.
    pub fn file(&self) -> String {
        let text = self.text(Shape::Csv);
        crate::data::table_file(&text, ',', true).unwrap_or(text)
    }
}

// -- The window --------------------------------------------------------------------

pub type Answer<'a> = Pin<Box<dyn Future<Output = Result<Reading, Stop>> + Send + 'a>>;

/// Opens a website. Only the app can: it sets this at the start.
pub trait Reader: Send + Sync {
    /// Read the list. The window closes when the answer is dropped.
    fn read(&self, export: WebsiteExport) -> Answer<'_>;
}

static READER: RwLock<Option<Arc<dyn Reader>>> = RwLock::new(None);

pub fn set_reader(reader: Arc<dyn Reader>) {
    *READER.write().unwrap_or_else(PoisonError::into_inner) = Some(reader);
}

const NO_WINDOW: &str = "Reading a website you showed needs the open Orchevia app: a command in a terminal has no window for it. Open the app and run the workflow there.";

pub(crate) fn reader() -> Result<Arc<dyn Reader>, Stop> {
    let set = READER.read().unwrap_or_else(PoisonError::into_inner);
    or_no_window(set.clone())
}

fn or_no_window(reader: Option<Arc<dyn Reader>>) -> Result<Arc<dyn Reader>, Stop> {
    reader.ok_or_else(|| Stop::new(Why::Failed, NO_WINDOW))
}

// -- Checking what is stored ---------------------------------------------------------

fn text_ok(text: &str, most: usize) -> bool {
    text.chars().count() <= most && !text.contains(char::is_control)
}

/// Whether an id may name a folder. A restored database can hold anything.
pub fn id_ok(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
}

/// What is wrong with the choices of the person.
/// Mirrored by `exportProblems` in `src/lib/web-export.ts`.
pub fn problems(
    name: &str,
    columns: &[WebsiteColumn],
    max_pages: u32,
    max_rows: u32,
) -> Vec<String> {
    let mut found = Vec::new();
    if name.trim().is_empty() {
        found.push("Give the export a name.".to_string());
    } else if !text_ok(name, MAX_NAME) {
        found.push(format!("A name has up to {MAX_NAME} characters."));
    }
    let read: Vec<&WebsiteColumn> = columns.iter().filter(|column| column.read).collect();
    if read.is_empty() {
        found.push("Choose at least one column.".to_string());
    }
    if read.iter().any(|column| column.name.trim().is_empty()) {
        found.push("Name each column you want.".to_string());
    }
    let mut names: Vec<String> = read
        .iter()
        .map(|column| column.name.trim().to_lowercase())
        .filter(|name| !name.is_empty())
        .collect();
    names.sort();
    let count = names.len();
    names.dedup();
    if names.len() < count {
        found.push("Two columns have the same name. Give each its own.".to_string());
    }
    if !(1..=MAX_PAGES).contains(&max_pages) {
        found.push(format!("Read 1 to {MAX_PAGES} pages."));
    }
    if !(1..=MAX_ROWS).contains(&max_rows) {
        found.push(format!("Read 1 to {MAX_ROWS} rows."));
    }
    found
}

/// What is wrong with the setting of a step.
/// Mirrored by `websiteStepProblems` in `src/lib/web-export.ts`.
pub fn step_problems(chosen: &WebsiteUse, also_web: bool) -> Vec<String> {
    let mut found = Vec::new();
    if chosen.export_id.trim().is_empty() {
        found.push("Choose the website export that this step reads.".to_string());
    }
    if also_web {
        found.push("This step reads a web address and a website export. Choose one.".to_string());
    }
    found
}

/// Whether a stored export may be repeated. It can come from a backup file of
/// somebody else, so every rule of the showing counts here too.
pub fn check(export: &WebsiteExport) -> Result<(), String> {
    let broken = |what: &str| {
        Err(format!(
            "This website export cannot be used: {what} Show it again."
        ))
    };
    if !id_ok(&export.id) {
        return broken("its number is damaged.");
    }
    if let Some(problem) = problems(
        &export.name,
        &export.columns,
        export.max_pages,
        export.max_rows,
    )
    .first()
    {
        return broken(problem);
    }
    if export.columns.len() > MAX_COLUMNS || export.steps.len() > MAX_STEPS {
        return broken("it is too long.");
    }
    let Some(site) = site_of(&export.start) else {
        return broken("its address is not a safe web address.");
    };
    if clean_start(&export.start).map(|start| start.address) != Ok(export.start.clone()) {
        return broken("its address holds a secret.");
    }
    let tos = export.steps.iter().map(|step| &step.to);
    let mut all = export.pages.iter().chain(tos).chain([&export.lands]);
    if all.any(|page| page_of(page).as_ref() != Some(page) || !same_site(&site, page)) {
        return broken("it leads to another website.");
    }
    if export
        .sign_in_sites
        .iter()
        .any(|other| site_of(other).as_ref() != Some(other))
    {
        return broken("a sign-in address is not safe.");
    }
    let targets = export.steps.iter().map(|step| &step.target);
    for target in targets.chain(&export.next) {
        if !text_ok(&target.name, MAX_LABEL) || target.name.is_empty() {
            return broken("a step has no name.");
        }
        let thing = Thing {
            target: target.clone(),
            ..Thing::default()
        };
        if let Some(problem) = refusal(&thing) {
            return Err(problem);
        }
    }
    let texts = export.columns.iter().map(|column| &column.source);
    if texts.chain([&export.list.name]).any(|t| !text_ok(t, 1_000)) {
        return broken("a name in it is damaged.");
    }
    Ok(())
}

/// Something on the page right now.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Thing {
    #[serde(flatten)]
    pub target: Target,
    /// Everything else that it says, such as a hint or a picture's text.
    pub says: String,
    /// The whole address of a link.
    pub href: String,
    /// `post` or `get` for a button that sends a form.
    pub sends: String,
    /// It belongs to a form that signs in, pays or asks for a secret.
    pub secret: bool,
    /// It takes files.
    pub file: bool,
    pub download: bool,
    pub disabled: bool,
    /// A box or a switch, and whether it is on.
    pub on: Option<bool>,
    /// What a list of choices or a date says now. Never stored.
    pub holds: Option<String>,
    /// The page itself says that it leads to the next one.
    pub next: bool,
    /// The one that the person pressed.
    pub this: bool,
}

impl Thing {
    /// Whether it says what `act` wanted it to say.
    fn keeps(&self, act: &Act) -> bool {
        let holds = |wanted: &str| {
            let now = self.holds.as_deref();
            now.is_some_and(|now| columns::tidy(now) == columns::tidy(wanted))
        };
        match act {
            Act::Press => false,
            Act::Choose { text } => holds(text),
            Act::Date { value } => holds(value),
            Act::Turn { on } => self.on == Some(*on),
        }
    }
}

/// Two names of the same thing. A number behind it often counts what is new:
/// `Orders (12)`.
fn same_name(a: &str, b: &str) -> bool {
    fn bare(name: &str) -> &str {
        let short = name.trim_end_matches(|c: char| {
            c.is_ascii_digit() || c.is_whitespace() || "()[]+.,".contains(c)
        });
        if short.is_empty() {
            name
        } else {
            short
        }
    }
    a == b || bare(a) == bare(b)
}

/// Which of the things on the page is meant. Links with the same name to the
/// same page count as one: many pages repeat their menu.
pub fn pick(target: &Target, things: &[Thing]) -> Way<usize> {
    let mut fits: Vec<usize> = (0..things.len())
        .filter(|&i| {
            let own = &things[i].target;
            own.tag == target.tag
                && own.role == target.role
                && same_name(&own.name, &target.name)
                && (target.page.is_none() || own.page == target.page)
        })
        .collect();
    // The exact name before one that only counts differently.
    if fits.iter().any(|&i| things[i].target.name == target.name) {
        fits.retain(|&i| things[i].target.name == target.name);
    }
    if let Some(within) = &target.within {
        fits.retain(|&i| things[i].target.within.as_ref() == Some(within));
    }
    let Some(&first) = fits.first() else {
        return Way::Missing;
    };
    let same_link = |&i: &usize| {
        !things[first].href.is_empty() && things[i].href == things[first].href && {
            things[i].on.is_none() && things[i].sends.is_empty()
        }
    };
    if fits.len() == 1 || fits.iter().all(same_link) {
        Way::One(first)
    } else {
        Way::Many(fits.len())
    }
}

/// `Orders`, or what kind of thing it is when it says nothing.
fn shown(name: &str) -> String {
    let short: String = name.chars().take(60).collect();
    let dots = if short.len() < name.len() { "…" } else { "" };
    format!("“{short}{dots}”")
}

#[cfg(test)]
mod step_tests;
#[cfg(test)]
mod tests;
