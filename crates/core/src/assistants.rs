//! Ready-made assistants for a small business (v1.2.0).
//!
//! An assistant is a thin layer over normal workflows: which jobs belong to
//! it, and what it knows about the business. The kinds and their jobs are in
//! `src/lib/assistants.json`, which `src/lib/assistants.ts` reads too. The
//! workflows stay the person's: each can be opened, changed and deleted.
//!
//! What the business tells is kept once, here and never in a workflow. A run
//! of a job gets it when it starts, like any other value, so a change counts
//! for the next run and every run keeps what it used. A workflow that is
//! shared or saved in a file does not have it.
//!
//! Setting one up starts nothing, asks no AI and sends nothing.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::checks::{Check, Test};
use crate::data::{plain_path, DataOp};
use crate::db::{DbError, DbResult, RunStatus, SqliteDb};
use crate::engine::Engine;
use crate::fact_check::{is_text, FactSource, SourceFrom};
use crate::file_step::FileAction;
use crate::pick::{Picks, Place, Shape};
use crate::templates::{builtin_templates, Template};
use crate::values::{DayOrder, Decimals};
use crate::workflow::{file_list, Node, NodeKind, Workflow};
use crate::workflow_history::Change;

/// The links name workflows and never hold on to them: a workflow can be
/// deleted at any time.
pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS assistants (
   id TEXT PRIMARY KEY,
   definition TEXT NOT NULL,
   created_at TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS assistant_jobs (
   workflow_id TEXT PRIMARY KEY,
   assistant TEXT NOT NULL,
   job TEXT NOT NULL,
   created_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS assistant_jobs_assistant ON assistant_jobs(assistant);
 CREATE TABLE IF NOT EXISTS business_knowledge (
   id INTEGER PRIMARY KEY CHECK (id = 1),
   definition TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );";

/// The most characters of one text about the business.
pub const MAX_TEXT: usize = 20_000;
const MAX_FACT: usize = 2_000;
const MAX_TASK: usize = 20_000;
const MAX_FILES: usize = 20;
/// The largest table that is opened to choose its columns.
const MAX_TABLE: u64 = 8 * 1024 * 1024;
const SHOWN_ROWS: usize = 3;
const SHOWN_RUNS: usize = 8;
/// The job of a task that is done once.
pub const TASK: &str = "task";

// -- The catalog -----------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub facts: Vec<Fact>,
    pub assistants: Vec<Kind>,
    pub columns: BTreeMap<String, String>,
    /// What “Give it a task” runs.
    pub task: Workflow,
}

/// Something that a business can tell about itself.
#[derive(Debug, Clone, Deserialize)]
pub struct Fact {
    pub id: String,
    pub label: String,
    pub hint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub about: String,
    /// The kinds of work of `work-profiles.json` that it is offered for.
    pub work: Vec<String>,
    pub never: Vec<String>,
    /// The facts that this kind asks for.
    pub asks: Vec<String>,
    /// For the steps of its jobs that write to somebody. `{{knowledge}}`
    /// stands for what the business told.
    pub checks: Vec<Check>,
    /// The same limits in the words that an AI gets with a task.
    pub limits: String,
    pub jobs: Vec<Job>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Job {
    pub id: String,
    pub template: String,
    pub name: String,
    pub about: String,
    /// Chosen before the person chooses.
    pub on: bool,
    /// What the inputs of its workflow get: `about`, `files` or a fact.
    pub knows: BTreeMap<String, String>,
    /// The table that another job writes and this one reads.
    #[serde(default)]
    pub feeds: Option<Feed>,
    pub words: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Feed {
    pub input: String,
    pub job: String,
    pub file: String,
}

impl Kind {
    fn job(&self, id: &str) -> Option<&Job> {
        self.jobs.iter().find(|job| job.id == id)
    }
}

/// A test makes sure that the file can be read.
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/lib/assistants.json")).unwrap_or_else(
            |_| Catalog {
                facts: Vec::new(),
                assistants: Vec::new(),
                columns: BTreeMap::new(),
                task: Workflow {
                    schema_version: crate::workflow::CURRENT_SCHEMA_VERSION,
                    id: String::new(),
                    name: String::new(),
                    nodes: Vec::new(),
                    edges: Vec::new(),
                    inputs: Vec::new(),
                    defaults: None,
                    limits: None,
                },
            },
        )
    })
}

fn kind(id: &str) -> Result<&'static Kind, String> {
    let found = catalog().assistants.iter().find(|one| one.id == id);
    found.ok_or_else(|| "There is no such assistant.".to_string())
}

// -- What it knows ---------------------------------------------------------------

/// What all assistants know about the business. Mirrored by `Business` in
/// `src/lib/assistants.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Business {
    pub about: String,
    /// The answers to the questions of the catalog.
    pub facts: BTreeMap<String, String>,
    /// A folder with documents.
    pub folder: String,
}

/// The part of one assistant.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Own {
    /// What only this one knows.
    extra: String,
    /// The AI for its jobs.
    profile: String,
    /// The automations that “Pause all jobs” turned off.
    paused: Vec<String>,
}

fn clean(business: &Business) -> Result<Business, String> {
    let long = |text: &str, most: usize, what: &str| match text.chars().count() > most {
        true => Err(format!("{what} is longer than {most} characters.")),
        false => Ok(text.trim().to_string()),
    };
    let mut facts = BTreeMap::new();
    for fact in &catalog().facts {
        let text = business.facts.get(&fact.id).map_or("", String::as_str);
        let text = long(text, MAX_FACT, &format!("“{}”", fact.label))?;
        if !text.is_empty() {
            facts.insert(fact.id.clone(), text);
        }
    }
    let folder = crate::workspace::clean_path_input(&business.folder);
    if !folder.is_empty() {
        let path = Path::new(&folder);
        if !path.is_absolute() || !path.is_dir() {
            return Err(format!(
                "The folder with your documents is not there: {folder}. Choose another one, or leave it empty."
            ));
        }
    }
    Ok(Business {
        about: long(&business.about, MAX_TEXT, "“About your business”")?,
        facts,
        folder,
    })
}

/// The text that a job gets: the business, its facts by their names, and what
/// only this assistant knows. Mirrored by `knowledgeText`.
fn told(business: &Business, extra: &str) -> String {
    let fact = |fact: &Fact| {
        let text = business.facts.get(&fact.id)?;
        Some(format!("{}: {text}", fact.label))
    };
    let facts: Vec<String> = catalog().facts.iter().filter_map(fact).collect();
    [business.about.trim(), &facts.join("\n"), extra.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

impl SqliteDb {
    pub fn business(&self) -> DbResult<Business> {
        let found: Option<String> = (self.connection()?)
            .query_row("SELECT definition FROM business_knowledge", [], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(match found {
            Some(text) => serde_json::from_str(&text)?,
            None => Business::default(),
        })
    }

    fn save_business(&self, business: &Business) -> DbResult<()> {
        Self::save_business_in(&*self.connection()?, business)
    }

    fn save_business_in(conn: &Connection, business: &Business) -> DbResult<()> {
        conn.execute(
            "INSERT INTO business_knowledge (id, definition, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET definition = excluded.definition, updated_at = excluded.updated_at",
            params![serde_json::to_string(business)?, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    fn own(&self, id: &str) -> DbResult<Option<Own>> {
        let found: Option<String> = (self.connection()?)
            .query_row(
                "SELECT definition FROM assistants WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        found
            .map(|text| Ok(serde_json::from_str(&text)?))
            .transpose()
    }

    fn save_own(&self, id: &str, own: &Own) -> DbResult<()> {
        Self::save_own_in(&*self.connection()?, id, own)
    }

    fn save_own_in(conn: &Connection, id: &str, own: &Own) -> DbResult<()> {
        conn.execute(
            "INSERT INTO assistants (id, definition, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET definition = excluded.definition, updated_at = excluded.updated_at",
            params![id, serde_json::to_string(own)?, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    /// The jobs of an assistant whose workflow is still there, the oldest first.
    fn jobs_of(&self, id: &str) -> DbResult<Vec<(String, String)>> {
        let conn = self.connection()?;
        let mut found = conn.prepare(
            "SELECT job, workflow_id FROM assistant_jobs WHERE assistant = ?1
               AND workflow_id IN (SELECT id FROM workflows) ORDER BY created_at, rowid",
        )?;
        let rows = found.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn link_job(&self, id: &str, job: &str, workflow_id: &str) -> DbResult<()> {
        Self::link_job_in(&*self.connection()?, id, job, workflow_id)
    }

    fn link_job_in(conn: &Connection, id: &str, job: &str, workflow_id: &str) -> DbResult<()> {
        // What is left of deleted workflows goes with the next link.
        conn.execute(
            "DELETE FROM assistant_jobs WHERE workflow_id NOT IN (SELECT id FROM workflows)",
            [],
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO assistant_jobs (workflow_id, assistant, job, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![workflow_id, id, job, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    /// An assistant with its first jobs, or with more of them: all of it, or
    /// nothing.
    fn save_set_up(
        &self,
        id: &str,
        business: &Business,
        own: &Own,
        made: &[(&Job, Workflow)],
    ) -> DbResult<()> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        Self::save_business_in(&tx, business)?;
        Self::save_own_in(&tx, id, own)?;
        for (job, workflow) in made {
            Self::save_workflow_in(&tx, workflow, None, Change::default(), Utc::now())?;
            Self::link_job_in(&tx, id, &job.id, &workflow.id)?;
        }
        Ok(tx.commit()?)
    }

    /// What an assistant is made of, to see whether it is still the same.
    fn made_of(conn: &Connection, id: &str) -> DbResult<Vec<String>> {
        let mut all = conn.prepare(
            "SELECT definition FROM assistants WHERE id = ?1
             UNION ALL SELECT definition FROM business_knowledge
             UNION ALL SELECT job || ' ' || workflow_id FROM assistant_jobs WHERE assistant = ?1",
        )?;
        let rows = all.query_map([id], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn job_of(&self, workflow_id: &str) -> DbResult<Option<(String, String)>> {
        Ok((self.connection()?)
            .query_row(
                "SELECT assistant, job FROM assistant_jobs WHERE workflow_id = ?1",
                [workflow_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }
}

/// The inputs of a job with what they get.
fn knows(id: &str, job: &str) -> Vec<(String, String)> {
    if job == TASK {
        return ["about", "files"]
            .map(|name| (name.to_string(), name.to_string()))
            .into();
    }
    let job = kind(id).ok().and_then(|kind| kind.job(job));
    job.map_or_else(Vec::new, |job| {
        (job.knows.iter())
            .map(|(input, what)| (input.clone(), what.clone()))
            .collect()
    })
}

/// The values of a run with what the assistant of its workflow knows. A value
/// that the person gave for this run stays.
pub(crate) fn filled(
    db: &SqliteDb,
    workflow: &Workflow,
    inputs: &HashMap<String, String>,
) -> DbResult<HashMap<String, String>> {
    let mut values = inputs.clone();
    let Some((id, job)) = db.job_of(&workflow.id)? else {
        return Ok(values);
    };
    let business = db.business()?;
    let extra = db.own(&id)?.unwrap_or_default().extra;
    for (name, what) in knows(&id, &job) {
        let Some(input) = workflow.inputs.iter().find(|input| input.name == name) else {
            continue;
        };
        let given = values.get(&name).map_or("", |value| value.trim());
        if !given.is_empty() && Some(given) != input.default.as_deref().map(str::trim) {
            continue;
        }
        let text = match what.as_str() {
            "about" => told(&business, &extra),
            "files" => business.folder.clone(),
            fact => business.facts.get(fact).cloned().unwrap_or_default(),
        };
        if !text.is_empty() {
            values.insert(name, text);
        }
    }
    Ok(values)
}

// -- What the person sees --------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum JobState {
    /// Something of it waits for the person.
    NeedsYou,
    /// It works by itself.
    Repeats,
    /// It prepares and compares with what the person does (`alongside.rs`).
    BesideYou,
    /// It has an automation that is turned off.
    Paused,
    NotStarted,
}

/// A value of a job that comes from a column of a table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    /// What the job calls it.
    pub label: String,
    /// The column that is chosen. Empty: the table has none for it.
    pub column: String,
    pub optional: bool,
    pub shape: Shape,
}

/// A table that a job reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobTable {
    pub input: String,
    pub label: String,
    /// The file. Empty: the person has not chosen one.
    pub path: String,
    pub columns: Vec<Column>,
    pub decimals: Decimals,
    pub dates: DayOrder,
    /// Another job writes a table that fits, and it is there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feed: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    pub job: String,
    pub workflow_id: String,
    pub name: String,
    pub state: JobState,
    /// The name of what starts it, on or off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub automation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<DateTime<Utc>>,
    pub asks_ai: bool,
    /// The person took an input away that gets what the assistant knows.
    pub knows_less: bool,
    pub tables: Vec<JobTable>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WaitingFor {
    /// A run asks something. `id` is the run.
    Run,
    /// Entries of a table are not clear. `id` is the table.
    Records,
    /// Suggestions wait for what the person did. `id` is the comparison.
    Alongside,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    pub kind: WaitingFor,
    pub id: String,
    pub workflow_id: String,
    pub name: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunLine {
    pub run_id: String,
    pub workflow_id: String,
    pub name: String,
    pub status: RunStatus,
    pub at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantView {
    pub id: String,
    pub extra: String,
    pub profile: String,
    /// “Pause all jobs” turned something off that is still off.
    pub paused: bool,
    pub jobs: Vec<JobView>,
    pub waiting: Vec<Waiting>,
    pub runs: Vec<RunLine>,
}

/// Everything on the page. Mirrored by `Assistants` in `src/lib/assistants.ts`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assistants {
    pub business: Business,
    pub list: Vec<AssistantView>,
}

pub fn list(db: &SqliteDb) -> DbResult<Assistants> {
    let mut list = Vec::new();
    for kind in &catalog().assistants {
        if db.own(&kind.id)?.is_some() {
            list.push(view(db, kind)?);
        }
    }
    Ok(Assistants {
        business: db.business()?,
        list,
    })
}

/// What starts a workflow by itself.
struct Automation {
    id: String,
    name: String,
    enabled: bool,
    next: Option<DateTime<Utc>>,
}

fn automations(db: &SqliteDb, workflow_id: &str) -> DbResult<Vec<Automation>> {
    let schedules = db.list_schedules()?.into_iter();
    let watchers = db.list_watchers()?.into_iter();
    let schedules = schedules
        .filter(|one| one.workflow_id == workflow_id)
        .map(|one| Automation {
            next: one.next_run_at.filter(|_| one.enabled),
            id: one.id,
            name: one.name,
            enabled: one.enabled,
        });
    let watchers = watchers
        .filter(|one| one.workflow_id == workflow_id)
        .map(|one| Automation {
            next: None,
            id: one.id,
            name: one.name,
            enabled: one.enabled,
        });
    Ok(schedules.chain(watchers).collect())
}

fn view(db: &SqliteDb, kind: &Kind) -> DbResult<AssistantView> {
    let own = db.own(&kind.id)?.unwrap_or_default();
    let links = db.jobs_of(&kind.id)?;
    let glances = db.list_alongside()?;
    let mut seen = AssistantView {
        id: kind.id.clone(),
        extra: own.extra,
        profile: own.profile,
        paused: false,
        jobs: Vec::new(),
        waiting: Vec::new(),
        runs: Vec::new(),
    };
    for (job, workflow_id) in &links {
        let stored = db.get_workflow(workflow_id)?;
        let mut name = stored.as_ref().map(|one| one.name.clone());
        let before = seen.waiting.len();
        let called = |run: &crate::db::StoredRun| {
            let file = run.execution.file.as_ref();
            file.map_or_else(String::new, |file| file.name.clone())
        };
        // What waits for the person is there however many runs came after it.
        for run in db.list_waiting_runs(workflow_id)? {
            let name = name.get_or_insert_with(|| called(&run));
            seen.waiting.push(Waiting {
                kind: WaitingFor::Run,
                id: run.id,
                workflow_id: workflow_id.clone(),
                name: name.clone(),
                count: 1,
            });
        }
        for run in db.list_real_runs(workflow_id, SHOWN_RUNS)? {
            let name = name.get_or_insert_with(|| called(&run));
            seen.runs.push(RunLine {
                run_id: run.id,
                workflow_id: workflow_id.clone(),
                name: name.clone(),
                status: run.status,
                at: run.started_at,
            });
        }
        let name = name.unwrap_or_default();
        for (place, count) in unclear_records(db, workflow_id)? {
            seen.waiting.push(Waiting {
                kind: WaitingFor::Records,
                id: place,
                workflow_id: workflow_id.clone(),
                name: name.clone(),
                count,
            });
        }
        let glance = (glances.iter()).find(|one| {
            one.observation.workflow_id == *workflow_id && one.observation.stage.is_open()
        });
        if let Some(glance) = glance.filter(|one| one.counts.waiting > 0) {
            seen.waiting.push(Waiting {
                kind: WaitingFor::Alongside,
                id: glance.observation.id.clone(),
                workflow_id: workflow_id.clone(),
                name: name.clone(),
                count: glance.counts.waiting,
            });
        }
        // A task is a run and no job of its own.
        let (Some(stored), Some(known)) = (stored, kind.job(job)) else {
            continue;
        };
        let starts = automations(db, workflow_id)?;
        let on = starts.iter().find(|one| one.enabled);
        let state = if seen.waiting.len() > before {
            JobState::NeedsYou
        } else if on.is_some() {
            JobState::Repeats
        } else if glance.is_some() {
            JobState::BesideYou
        } else if starts.is_empty() {
            JobState::NotStarted
        } else {
            JobState::Paused
        };
        seen.paused |= (starts.iter()).any(|one| !one.enabled && own.paused.contains(&one.id));
        let workflow = &stored.definition;
        let declared = |name: &String| workflow.inputs.iter().any(|input| input.name == *name);
        seen.jobs.push(JobView {
            job: job.clone(),
            workflow_id: workflow_id.clone(),
            name,
            state,
            automation: on.or(starts.first()).map(|one| one.name.clone()),
            next: starts.iter().filter_map(|one| one.next).min(),
            asks_ai: asks_ai(workflow),
            knows_less: !known.knows.keys().all(declared),
            tables: tables(db, known, &links, workflow),
        });
    }
    seen.runs.sort_by_key(|run| std::cmp::Reverse(run.at));
    seen.runs.truncate(SHOWN_RUNS);
    let place = |job: &JobView| kind.jobs.iter().position(|one| one.id == job.job);
    seen.jobs.sort_by_key(place);
    Ok(seen)
}

fn unclear_records(db: &SqliteDb, workflow_id: &str) -> DbResult<Vec<(String, usize)>> {
    let conn = db.connection()?;
    let mut found = conn.prepare(
        "SELECT place, COUNT(*) FROM record_entries
         WHERE state = 'waiting' AND workflow_id = ?1 GROUP BY place ORDER BY place",
    )?;
    let rows = found.query_map([workflow_id], |row| {
        Ok((row.get(0)?, row.get::<_, i64>(1)?.max(0) as usize))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn asks_ai(workflow: &Workflow) -> bool {
    (workflow.nodes.iter()).any(|node| node.kind == NodeKind::Agent)
}

// -- Tables of the person --------------------------------------------------------

/// A step that reads a table of the person, and the one that picks from it.
struct Part {
    input: String,
    file: usize,
    pick: usize,
}

/// Found by how the steps hang together, so it holds after a change by hand.
fn parts(workflow: &Workflow) -> Vec<Part> {
    let mut found = Vec::new();
    for input in &workflow.inputs {
        let wanted = format!("{{{{input.{}}}}}", input.name);
        let reads = |node: &Node| {
            (node.config.file.as_ref())
                .is_some_and(|work| work.action == FileAction::Read && work.path.trim() == wanted)
        };
        let Some(file) = workflow.nodes.iter().position(reads) else {
            continue;
        };
        let source = format!("{{{{node.{}.output}}}}", workflow.nodes[file].id);
        let picks_from = |node: &Node| {
            (node.config.data.as_ref())
                .is_some_and(|data| data.source.trim() == source && picks(node).is_some())
        };
        if let Some(pick) = workflow.nodes.iter().position(picks_from) {
            found.push(Part {
                input: input.name.clone(),
                file,
                pick,
            });
        }
    }
    found
}

fn picks(node: &Node) -> Option<&Picks> {
    let changes = &node.config.data.as_ref()?.changes;
    changes.iter().find_map(|change| match change {
        DataOp::Pick(picks) => Some(picks),
        _ => None,
    })
}

fn picks_mut(node: &mut Node) -> Option<&mut Picks> {
    let changes = &mut node.config.data.as_mut()?.changes;
    changes.iter_mut().find_map(|change| match change {
        DataOp::Pick(picks) => Some(picks),
        _ => None,
    })
}

fn template(id: &str) -> Option<&'static Template> {
    static ALL: OnceLock<Vec<Template>> = OnceLock::new();
    let all = ALL.get_or_init(builtin_templates);
    all.iter().find(|one| one.id == id)
}

/// What the template calls each value of a table, by its name.
fn labels(template: &Template, input: &str) -> HashMap<String, String> {
    let parts = parts(&template.workflow);
    let part = parts.iter().find(|part| part.input == input);
    let values = part.and_then(|part| picks(&template.workflow.nodes[part.pick]));
    let named = |pick: &crate::pick::Pick| match &pick.from {
        Place::Field { path } => Some((pick.name.clone(), path.clone())),
        _ => None,
    };
    values.map_or_else(HashMap::new, |picks| {
        picks.values.iter().filter_map(named).collect()
    })
}

/// The name of a column that the table of the person does not have.
fn left_out(label: &str) -> String {
    format!("{label} (not used)")
}

fn tables(
    db: &SqliteDb,
    job: &Job,
    links: &[(String, String)],
    workflow: &Workflow,
) -> Vec<JobTable> {
    let Some(template) = template(&job.template) else {
        return Vec::new();
    };
    let read = |part: Part| {
        let input = (workflow.inputs.iter()).find(|input| input.name == part.input)?;
        let picks = picks(&workflow.nodes[part.pick])?;
        let labels = labels(template, &part.input);
        let columns = picks.values.iter().filter_map(|pick| {
            let Place::Field { path } = &pick.from else {
                return None;
            };
            let label = labels.get(&pick.name).unwrap_or(&pick.name).clone();
            Some(Column {
                name: pick.name.clone(),
                column: match *path == left_out(&label) {
                    true => String::new(),
                    false => plain_path(path),
                },
                label,
                optional: pick.optional,
                shape: pick.shape,
            })
        });
        let feed = job.feeds.as_ref().filter(|feed| feed.input == part.input);
        Some(JobTable {
            label: input.label.clone().unwrap_or_else(|| input.name.clone()),
            path: input.default.clone().unwrap_or_default(),
            columns: columns.collect(),
            decimals: picks.decimals,
            dates: picks.dates,
            feed: feed.and_then(|feed| fed(db, feed, links)),
            input: part.input,
        })
    };
    parts(workflow).into_iter().filter_map(read).collect()
}

/// The table of another job, when it is there.
fn fed(db: &SqliteDb, feed: &Feed, links: &[(String, String)]) -> Option<String> {
    let (_, id) = links.iter().find(|(job, _)| *job == feed.job)?;
    let workflow = db.get_workflow(id).ok()??.definition;
    let own = workflow.defaults.as_ref();
    let own = own.and_then(|defaults| defaults.repo_dir.clone());
    let folder = match own.filter(|folder| !folder.trim().is_empty()) {
        Some(folder) => folder.into(),
        None => {
            let root = crate::workspace::root(db)?;
            crate::workspace::workflow_folder(&root, &workflow.name, &workflow.id)
        }
    };
    let path = folder.join(&feed.file);
    path.is_file().then(|| crate::paths::with_slashes(&path))
}

/// A column of a table that the person showed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub name: String,
    /// The first values in it.
    pub first: Vec<String>,
    /// How its amounts are written, when all that show it say the same.
    pub decimals: Decimals,
    pub dates: DayOrder,
}

/// Look into a table to choose its columns. Nothing of it is kept.
pub fn look_at_table(path: &str) -> Result<Vec<Seen>, String> {
    let path = crate::workspace::clean_path_input(path);
    let file = Path::new(&path);
    if !file.is_absolute() {
        return Err("Choose your table first.".into());
    }
    let cannot = |_| format!("This file cannot be opened: {path}");
    let meta = std::fs::metadata(file).map_err(cannot)?;
    if !meta.is_file() {
        return Err(format!("This is not a file: {path}"));
    }
    if meta.len() > MAX_TABLE {
        return Err("This table is larger than 8 MB. Move older rows to another one first.".into());
    }
    let not_one = "This is no table that can be read. Open it in your spreadsheet program and save it as CSV.";
    let text = std::fs::read(file).map_err(cannot)?;
    let text = crate::file_step::decoded(&text).ok_or(not_one)?;
    let (names, rows) = crate::data::table_of(&text);
    if names.len() < 2 {
        return Err(not_one.into());
    }
    let seen = |(at, name): (usize, &String)| {
        let cells = || rows.iter().filter_map(|row| row.get(at));
        let filled = cells()
            .map(|cell| cell.trim())
            .filter(|cell| !cell.is_empty());
        Seen {
            name: name.clone(),
            first: (filled.take(SHOWN_ROWS))
                .map(|cell| cell.chars().take(60).collect())
                .collect(),
            decimals: agreed(cells().map(|cell| crate::values::decimals_of(cell))),
            dates: agreed(cells().map(|cell| crate::values::day_order_of(cell))),
        }
    };
    Ok(names.iter().enumerate().map(seen).collect())
}

/// What all that say something say, or the word for “nobody knows”.
fn agreed<T: Default + PartialEq + Copy>(all: impl Iterator<Item = T>) -> T {
    let mut found = T::default();
    for one in all.filter(|one| *one != T::default()) {
        if found != T::default() && found != one {
            return T::default();
        }
        found = one;
    }
    found
}

/// The columns that the person chose for a table of a job.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Chosen {
    pub workflow_id: String,
    pub input: String,
    pub path: String,
    /// The column for each value, by the name of the value.
    pub columns: BTreeMap<String, String>,
    pub decimals: Decimals,
    pub dates: DayOrder,
}

/// A name as a path of a step. One with a bracket in it needs quotes.
fn column_path(name: &str) -> String {
    match crate::data::path_problem(name) {
        None => name.to_string(),
        Some(_) => format!("[{}]", serde_json::Value::from(name)),
    }
}

/// Keep which table a job reads and which columns it takes. The made-up
/// examples get the same names of columns, so they still show what it does.
pub fn choose_table(db: &SqliteDb, chosen: &Chosen) -> Result<(), String> {
    let say = |error: crate::db::DbError| error.to_string();
    let gone = "This job is not there any more. Refresh the page.";
    let stored = db
        .get_workflow(&chosen.workflow_id)
        .map_err(say)?
        .ok_or(gone)?;
    let (id, job) = db.job_of(&chosen.workflow_id).map_err(say)?.ok_or(gone)?;
    let job = kind(&id)?.job(&job).ok_or(gone)?;
    let template = template(&job.template).ok_or(gone)?;
    let mut workflow = stored.definition;
    let part = (parts(&workflow).into_iter())
        .find(|part| part.input == chosen.input)
        .ok_or("The steps of this workflow were changed. Open it and choose the columns there.")?;
    let there: HashSet<String> = (look_at_table(&chosen.path)?.into_iter())
        .map(|column| column.name)
        .collect();
    let labels = labels(template, &part.input);
    let picks = picks_mut(&mut workflow.nodes[part.pick]).ok_or(gone)?;
    let mut taken = HashSet::new();
    let mut renamed = HashMap::new();
    for pick in &mut picks.values {
        let Place::Field { path } = &mut pick.from else {
            continue;
        };
        let label = labels.get(&pick.name).unwrap_or(&pick.name);
        let column = chosen
            .columns
            .get(&pick.name)
            .map_or("", |name| name.trim());
        let next = if column.is_empty() {
            if !pick.optional {
                return Err(format!("Choose the column for “{label}”."));
            }
            left_out(label)
        } else if !there.contains(column) {
            return Err(format!(
                "Your table has no column “{column}”. Look at it again."
            ));
        } else if !taken.insert(column.to_string()) {
            return Err(format!(
                "“{column}” is chosen twice. Each column can stand for one thing."
            ));
        } else {
            column.to_string()
        };
        // A later export without this column says so, and no value of it is
        // taken for an empty one.
        pick.expected = !column.is_empty();
        renamed.insert(plain_path(path), next.clone());
        *path = column_path(&next);
    }
    picks.decimals = chosen.decimals;
    picks.dates = chosen.dates;
    let file = workflow.nodes[part.file].id.clone();
    let path = crate::workspace::clean_path_input(&chosen.path);
    for input in &mut workflow.inputs {
        if input.name == part.input {
            input.default = Some(path.clone());
        }
    }
    db.upsert_workflow(&workflow).map_err(say)?;
    for mut example in db.examples_of(&workflow.id).map_err(say)? {
        if !example.invented {
            continue;
        }
        for answer in &mut example.answers {
            if answer.node_id == file {
                answer.result.stdout = with_columns(&answer.result.stdout, &renamed);
            }
        }
        db.save_example(example).map_err(say)?;
    }
    Ok(())
}

/// The table with other names in its first line.
fn with_columns(text: &str, renamed: &HashMap<String, String>) -> String {
    let (head, rest) = text.split_once('\n').unwrap_or((text, ""));
    let names: Vec<String> = (head.trim_end_matches('\r').split(','))
        .map(|name| renamed.get(name.trim()).map_or(name, String::as_str).into())
        .collect();
    format!("{}\n{rest}", crate::data::csv_line(&names, ','))
}

// -- Setting up ------------------------------------------------------------------

/// What the person chose. Mirrored by `SetUp` in `src/lib/assistants.ts`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SetUp {
    pub id: String,
    pub jobs: Vec<String>,
    pub business: Business,
    pub extra: String,
    /// The AI for the jobs that need one.
    pub profile: String,
}

/// The workflow of a job. The AI, the limits of the assistant, and room for
/// what it knows.
fn workflow_for(kind: &Kind, job: &Job, profile: &str) -> Result<Workflow, String> {
    let template = template(&job.template).ok_or("This job is not there any more.")?;
    let nodes = template.workflow.nodes.iter();
    let roles: HashMap<String, String> = nodes
        .filter_map(|node| node.config.agent_role.clone())
        .map(|role| (role, profile.to_string()))
        .collect();
    let mut workflow = crate::templates::instantiate(template, &roles, true)?.workflow;
    workflow.name.clone_from(&job.name);
    for input in &mut workflow.inputs {
        let Some(what) = job.knows.get(&input.name) else {
            continue;
        };
        if input.default.is_none() {
            input.default = Some(String::new());
        }
        input.required = false;
        input.description = Some(match what.as_str() {
            "files" => {
                "Leave it empty: your assistant fills in the folder with your documents.".into()
            }
            _ => {
                "Leave it empty: your assistant fills in what it knows about your business.".into()
            }
        });
    }
    let about = (job.knows.iter()).find(|(_, what)| *what == "about");
    let about = about.map(|(name, _)| format!("{{{{input.{name}}}}}"));
    add_checks(&mut workflow, &kind.checks, about.as_deref());
    Ok(workflow)
}

/// The limits of an assistant on every step that writes a draft, which is one
/// that a fact check reads.
fn add_checks(workflow: &mut Workflow, checks: &[Check], about: Option<&str>) {
    let read: Vec<String> = (workflow.nodes.iter())
        .filter_map(|node| node.config.data.as_ref())
        .filter(|data| (data.changes.iter()).any(|change| matches!(change, DataOp::Check(_))))
        .map(|data| data.source.trim().to_string())
        .collect();
    for node in &mut workflow.nodes {
        let drafts = node.kind == NodeKind::Agent
            && read.contains(&format!("{{{{node.{}.output}}}}", node.id));
        if !drafts {
            continue;
        }
        for check in checks {
            if node.config.checks.iter().any(|own| own.says == check.says) {
                continue;
            }
            let mut check = check.clone();
            if let Test::Promise { confirmed_by, .. } = &mut check.test {
                *confirmed_by = about.map(String::from).into_iter().collect();
            }
            node.config.checks.push(check);
        }
    }
}

fn check_profile(db: &SqliteDb, profile: &str) -> Result<(), String> {
    let found = db.get_effective_agent_profile(profile);
    match found.map_err(|e| e.to_string())? {
        Some(_) => Ok(()),
        None => Err("Choose the AI that does these jobs.".into()),
    }
}

/// Set up an assistant, or add jobs to it. What is there stays as it is.
/// Nothing starts, no AI is asked and nothing is sent.
pub async fn set_up(engine: &Engine, plan: &SetUp) -> Result<AssistantView, String> {
    let db = engine.db();
    let say = |error: crate::db::DbError| error.to_string();
    let kind = kind(&plan.id)?;
    let business = clean(&plan.business)?;
    let extra = clean_extra(&plan.extra)?;
    let there = db.jobs_of(&kind.id).map_err(say)?;
    let mut wanted = Vec::new();
    for id in &plan.jobs {
        let job = kind.job(id).ok_or("There is no such job.")?;
        let known = |(there, _): &(String, String)| there == id;
        if !there.iter().any(known) && !wanted.iter().any(|one: &&Job| one.id == *id) {
            wanted.push(job);
        }
    }
    if there.is_empty() && wanted.is_empty() {
        return Err("Choose at least one job.".into());
    }
    let profile = plan.profile.trim();
    let asks = |job: &&Job| template(&job.template).is_some_and(|one| asks_ai(&one.workflow));
    let needs_ai = wanted.iter().any(asks);
    if !profile.is_empty() || needs_ai {
        check_profile(db, profile)?;
    }
    // All of them are made before the first one is saved.
    let language = crate::language::Language::of(db);
    let made = (wanted.into_iter())
        .map(|job| {
            let mut workflow = workflow_for(kind, job, profile)?;
            crate::your_words::in_your_words(&mut workflow, language);
            Ok((job, workflow))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut own = db.own(&kind.id).map_err(say)?.unwrap_or_default();
    own.extra = extra;
    // Jobs without an AI ask for none, so none is kept for a later task.
    if !profile.is_empty() && (plan.jobs.is_empty() || needs_ai) {
        own.profile = profile.to_string();
    }
    db.save_set_up(&kind.id, &business, &own, &made)
        .map_err(say)?;
    for (job, workflow) in made {
        // The job is there, also when its examples cannot be added.
        let added = crate::templates::samples::add(engine, &workflow.id, &job.template).await;
        if let Err(problem) = added {
            eprintln!("The examples of a job could not be added: {problem}");
        }
    }
    view(db, kind).map_err(say)
}

fn clean_extra(extra: &str) -> Result<String, String> {
    if extra.chars().count() > MAX_TEXT {
        return Err(format!(
            "“Only for this assistant” is longer than {MAX_TEXT} characters."
        ));
    }
    Ok(extra.trim().to_string())
}

/// Change what the assistants know. It counts for the next run of every job.
pub fn save_knowledge(
    db: &SqliteDb,
    business: &Business,
    id: Option<&str>,
    extra: &str,
) -> Result<Assistants, String> {
    let say = |error: crate::db::DbError| error.to_string();
    let business = clean(business)?;
    if let Some(id) = id {
        let extra = clean_extra(extra)?;
        let mut own = (db.own(id).map_err(say)?).ok_or("This assistant was removed.")?;
        own.extra = extra;
        db.save_own(id, &own).map_err(say)?;
    }
    db.save_business(&business).map_err(say)?;
    list(db).map_err(say)
}

// -- Pausing and removing --------------------------------------------------------

/// What pausing or going on could not do, in sentences for the person.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    pub assistant: AssistantView,
    pub notes: Vec<String>,
}

/// Turn everything off that starts a job of this assistant, or turn on again
/// what this turned off. A run that is going on ends as usual.
pub fn pause(engine: &Engine, id: &str, off: bool) -> Result<Changed, String> {
    let db = engine.db();
    let say = |error: crate::db::DbError| error.to_string();
    let kind = kind(id)?;
    let mut own = (db.own(id).map_err(say)?).ok_or("This assistant was removed.")?;
    let mut notes = Vec::new();
    let links = db.jobs_of(id).map_err(say)?;
    let ours: HashSet<&String> = links.iter().map(|(_, workflow)| workflow).collect();
    let turns = |workflow: &String, id: &String, enabled: bool| {
        ours.contains(workflow) && enabled == off && (off || own.paused.contains(id))
    };
    let mut done = Vec::new();
    for mut schedule in db.list_schedules().map_err(say)? {
        if !turns(&schedule.workflow_id, &schedule.id, schedule.enabled) {
            continue;
        }
        schedule.enabled = !off;
        match crate::scheduler::save_schedule(db, &schedule, Utc::now()) {
            Ok(_) => done.push(schedule.id),
            Err(problem) if off => return Err(problem),
            Err(problem) => notes.push(format!("“{}” stays off: {problem}", schedule.name)),
        }
    }
    for before in db.list_watchers().map_err(say)? {
        if !turns(&before.workflow_id, &before.id, before.enabled) {
            continue;
        }
        let mut watcher = before.clone();
        watcher.enabled = !off;
        watcher.prepare_save(Some(&before));
        let saved = match off {
            true => Ok(()),
            false => crate::scheduler::validate_watcher_workflow(db, &watcher),
        }
        .and_then(|()| db.upsert_watcher(&watcher).map_err(say));
        match saved {
            Ok(()) => done.push(watcher.id),
            Err(problem) if off => return Err(problem),
            Err(problem) => notes.push(format!("“{}” stays off: {problem}", watcher.name)),
        }
    }
    if off {
        for glance in db.list_alongside().map_err(say)? {
            let seen = &glance.observation;
            if ours.contains(&seen.workflow_id) && seen.stage.is_open() {
                engine.stop_alongside(&seen.id).map_err(|e| e.to_string())?;
                notes.push(format!(
                    "“{}” no longer works beside you. Begin it again when you want to.",
                    glance.workflow_name
                ));
            }
        }
        own.paused.extend(done);
        own.paused.sort();
        own.paused.dedup();
    } else {
        own.paused.retain(|id| !done.contains(id));
    }
    db.save_own(id, &own).map_err(say)?;
    Ok(Changed {
        assistant: view(db, kind).map_err(say)?,
        notes,
    })
}

const CHANGED: &str = "This assistant changed meanwhile. Look at it again, and then remove it.";

/// Take an assistant away. Its workflows stay with what it knows today, or go
/// with their runs. What the business told stays for the others. All of it
/// happens, or nothing.
pub async fn remove(engine: &Engine, id: &str, keep_workflows: bool) -> Result<(), String> {
    let db = engine.db();
    let say = |error: crate::db::DbError| error.to_string();
    kind(id)?;
    let made_of = (db.connection()).and_then(|conn| SqliteDb::made_of(&conn, id));
    let made_of = made_of.map_err(say)?;
    let links = db.jobs_of(id).map_err(say)?;
    let (mut stay, mut go) = (Vec::new(), Vec::new());
    if keep_workflows {
        // A task that was done once is in no list, and saving would put it there.
        for stored in db.list_workflows().map_err(say)? {
            if !links.iter().any(|(_, linked)| *linked == stored.id) {
                continue;
            }
            let mut workflow = stored.definition;
            let known = filled(db, &workflow, &HashMap::new()).map_err(say)?;
            if known.is_empty() {
                continue;
            }
            for input in &mut workflow.inputs {
                if let Some(value) = known.get(&input.name) {
                    input.default = Some(value.clone());
                }
            }
            stay.push((workflow, stored.updated_at));
        }
    } else {
        // The results of tasks stay in Runs.
        let jobs = links.into_iter().filter(|(job, _)| job != TASK);
        go.extend(jobs.map(|(_, workflow_id)| workflow_id));
    }
    let id = id.to_string();
    let gone = engine.delete_workflows_with(&go, move |tx| {
        let changed = || DbError::Refused(CHANGED.into());
        if SqliteDb::made_of(tx, &id)? != made_of {
            return Err(changed());
        }
        for (workflow, seen) in &stay {
            let now: Option<String> = tx
                .query_row(
                    "SELECT updated_at FROM workflows WHERE id = ?1",
                    [&workflow.id],
                    |row| row.get(0),
                )
                .optional()?;
            if now.and_then(|at| at.parse::<DateTime<Utc>>().ok()) != Some(*seen) {
                return Err(changed());
            }
            SqliteDb::save_workflow_in(tx, workflow, Some(*seen), Change::default(), Utc::now())?;
        }
        tx.execute("DELETE FROM assistant_jobs WHERE assistant = ?1", [&id])?;
        tx.execute("DELETE FROM assistants WHERE id = ?1", [&id])?;
        Ok(())
    });
    gone.await.map(drop).map_err(crate::engine::plainly)
}

// -- A task ----------------------------------------------------------------------

/// The workflow and the values for a task that is done once. It is known and
/// linked, so its run gets what the assistant knows. The caller starts it, and
/// forgets it (`once::forget`) when it cannot start.
pub fn task(
    db: &SqliteDb,
    id: &str,
    text: &str,
    files: &[String],
) -> Result<(Workflow, HashMap<String, String>), String> {
    let say = |error: crate::db::DbError| error.to_string();
    let kind = kind(id)?;
    let own = (db.own(id).map_err(say)?).ok_or("Set this assistant up first.")?;
    let text = text.trim();
    if text.is_empty() {
        return Err("Write what it should do.".into());
    }
    if text.chars().count() > MAX_TASK {
        return Err(format!("The task is longer than {MAX_TASK} characters."));
    }
    if files.len() > MAX_FILES {
        return Err(format!("Give at most {MAX_FILES} files."));
    }
    check_profile(db, &own.profile)?;
    let mut paths = Vec::new();
    for file in files {
        let exact = crate::workflow::exact_path_input(file);
        if let Some(problem) = crate::workspace::path_name_problem(&exact) {
            return Err(problem);
        }
        let path = crate::workspace::clean_path_input(file);
        if !Path::new(&path).is_file() {
            return Err(format!("This file is not there: {path}"));
        }
        paths.push(path);
    }
    let mut workflow = task_workflow(kind, &own.profile, text, &paths);
    let language = crate::language::Language::of(db);
    // The rest of the name is from the person.
    let name = (workflow.name).replacen(&kind.name, &language.say(&kind.name), 1);
    crate::your_words::in_your_words(&mut workflow, language);
    workflow.name = name;
    crate::once::register(db, &workflow)?;
    db.link_job(id, TASK, &workflow.id).map_err(say)?;
    let inputs = HashMap::from([
        ("task".to_string(), text.to_string()),
        ("taskFiles".to_string(), file_list(&paths)),
    ]);
    Ok((workflow, inputs))
}

/// Mirrored by `taskWorkflow` in `src/lib/assistants.ts`.
fn task_workflow(kind: &Kind, profile: &str, text: &str, files: &[String]) -> Workflow {
    let mut workflow = catalog().task.clone();
    workflow.id = format!("wf-{}", uuid::Uuid::new_v4().simple());
    let first = text.lines().next().unwrap_or_default().trim();
    let short: String = first.chars().take(60).collect();
    workflow.name = format!("{}: {short}", kind.name);
    for node in &mut workflow.nodes {
        let config = &mut node.config;
        if node.kind == NodeKind::Agent {
            config.agent_profile_id = Some(profile.to_string());
            if let Some(prompt) = &mut config.prompt {
                *prompt = prompt.replace("{{limits}}", &kind.limits);
            }
        }
        for change in config.data.iter_mut().flat_map(|data| &mut data.changes) {
            let DataOp::Check(check) = change else {
                continue;
            };
            // Only texts can be compared. The AI may read the others too, and
            // what it takes from them is marked for a look.
            let texts = files.iter().filter(|path| is_text(Path::new(path)));
            for (at, path) in texts.enumerate() {
                let name = crate::record_table::name_of(Path::new(path));
                let taken = check.sources.iter().any(|one| one.name == name);
                check.sources.push(FactSource {
                    name: if taken {
                        format!("{name} ({})", at + 1)
                    } else {
                        name
                    },
                    from: SourceFrom::File,
                    text: path.clone(),
                    ..FactSource::default()
                });
            }
        }
    }
    add_checks(&mut workflow, &kind.checks, Some("{{input.about}}"));
    workflow
}

#[cfg(all(test, unix))]
#[path = "assistants_tests.rs"]
mod tests;
