//! Past work that a change is tested on (v1.2.0).
//!
//! An example holds what one run got, what the steps answered then, and what
//! came out of it. A trial goes through the changed workflow with the same
//! values: a step that would ask the same again takes its answer of then, one
//! that sends or changes something is only shown, and the rest is asked anew
//! only when the person allows it. What nobody could test is called untested,
//! never fine. The engine part is in `engine/trial.rs`.

use crate::db::{DbError, DbResult, SqliteDb};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, Utc};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS examples (
   id TEXT PRIMARY KEY,
   workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
   definition TEXT NOT NULL,
   created_at TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS examples_workflow ON examples(workflow_id);
 CREATE TABLE IF NOT EXISTS trials (
   id TEXT PRIMARY KEY,
   workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
   definition TEXT NOT NULL,
   created_at TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS trials_workflow ON trials(workflow_id, created_at);";

/// The most examples of one workflow.
pub const MAX_EXAMPLES: usize = 100;
/// The most examples that one trial goes through.
pub const MAX_CASES: usize = 50;
/// Everything that one example holds.
const MAX_BYTES: usize = 4_000_000;
const MAX_NAME: usize = 200;
/// Trials that are kept for a workflow.
const KEPT_TRIALS: usize = 10;

fn yes() -> bool {
    true
}

fn is_zero(number: &u32) -> bool {
    *number == 0
}

/// One thing that a run sent or changed, or would have.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Act {
    pub node_id: String,
    pub step: String,
    /// In words for people, with where it goes.
    pub what: String,
    pub text: String,
    /// What the words do not say: the project, the folder, the key. `None`:
    /// nobody noted it then.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// What became of the records in `text`, with the values that the table
    /// gets. `None`: it keeps none, or a person wrote another text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stored: Option<String>,
}

/// Something that a trial could not find out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Untested {
    pub node_id: String,
    pub step: String,
    pub why: String,
}

/// What came out of a run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Outcome {
    /// The text that the run ended with.
    pub text: String,
    /// What it sent and changed.
    pub actions: Vec<Act>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub untested: Vec<Untested>,
    /// Why it ended early.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
}

/// What a step answered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub node_id: String,
    /// What the step was asked, with every value filled in, as a hash. The
    /// answer stands for the same question only.
    pub asked: String,
    pub result: crate::run_controls::FixtureResult,
    /// A test asked it anew: the run of the example did not give it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fresh: bool,
    /// What the step worked on, when it only confirms what it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    /// Why it failed then.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
}

/// Mirrors `Example` in `src/lib/examples.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    pub id: String,
    pub workflow_id: String,
    pub name: String,
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
    /// The day it is about: a trial takes this one for today.
    pub at: DateTime<Utc>,
    /// The time zone of that day, in minutes from UTC, so that it stays the
    /// same day on a computer in another one. Without it, the one here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<i32>,
    /// The language of the app then, such as `nl`: a trial writes in this one,
    /// so that it compares. Without it, the one of now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub answers: Vec<Answer>,
    /// The steps with an answer, for lists without the answers themselves.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stored: Vec<String>,
    /// What the workflow remembered of earlier runs then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<crate::run_memory::RunMemory>,
    /// What is right for these values, as the person accepted it.
    pub expected: Outcome,
    /// What n8n did with these values. Such an example compares with n8n, step
    /// by step (`from_n8n.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_n8n: Option<crate::from_n8n::FromN8n>,
    /// Kept away from everything that learns, to see whether it learned.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub apart: bool,
    /// Made-up values, so it may be given to others.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub invented: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    /// The run that it comes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default = "Utc::now")]
    pub created_at: DateTime<Utc>,
    #[serde(default = "Utc::now")]
    pub updated_at: DateTime<Utc>,
}

impl Example {
    fn check(&self) -> Result<(), String> {
        let name = self.name.trim();
        if name.is_empty() {
            return Err("Give the example a name.".into());
        }
        if name.chars().count() > MAX_NAME {
            return Err(format!("The name has at most {MAX_NAME} characters."));
        }
        Ok(())
    }

    /// Without the answers of its steps, for a list.
    pub(crate) fn short(mut self) -> Self {
        self.memory = None;
        if let Some(from) = &mut self.from_n8n {
            from.short();
        }
        self.stored.clear();
        for answer in self.answers.drain(..) {
            if !self.stored.contains(&answer.node_id) {
                self.stored.push(answer.node_id);
            }
        }
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Part {
    /// The text at the end, or one field of it.
    Result,
    /// Something that is sent or changed.
    Action,
}

/// One difference. Without `then` it is new, without `now` it is missing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub part: Part,
    /// The field, or what the action does. Empty for a whole text.
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub then: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Same,
    /// Whether that is better, only the person can say.
    Different,
    /// It ends in a mistake, or against a check that the person made.
    Broken,
    /// Some of it could not be found out.
    Untested,
}

/// What the person thinks of a difference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Judged {
    Better,
    AsGood,
    Worse,
}

/// What the answers of the AI took when they were asked, also when a trial
/// took one of then and paid nothing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Work {
    pub answers: usize,
    pub cost_usd: f64,
    /// Answers whose AI did not say what they cost.
    pub unknown_costs: usize,
    pub duration_ms: u64,
}

/// One of several AIs that go through the same examples.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Contender {
    /// The trials of one comparison share it.
    pub group: String,
    /// What the person calls it.
    pub name: String,
    /// The steps that it does.
    pub steps: Vec<String>,
    /// The saved AI. Without one it is the workflow as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    /// No AI: a fixed rule does the steps.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub rule: bool,
}

/// One example in a trial.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Case {
    pub example_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    /// What is right, as the person accepted it.
    pub then: Outcome,
    /// What the workflow did before the change, with the answers of then, and
    /// whether that was right.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<Outcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<Verdict>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<Outcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verdict: Option<Verdict>,
    #[serde(default)]
    pub changes: Vec<Change>,
    /// The checks of the person that it broke, in words.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub broken: Vec<String>,
    /// The same with the step of each check. Two steps can have the same words.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub broken_in: Vec<BrokenCheck>,
    /// Steps that took their answer of then, and steps that were asked anew.
    #[serde(default)]
    pub stored: Vec<String>,
    #[serde(default)]
    pub asked: Vec<String>,
    /// Steps whose answer was tested against the checks of the person. One
    /// that n8n gave, for example, only goes on.
    #[serde(default)]
    pub checked: Vec<String>,
    /// What the AI said that it cost, and how many of them said nothing.
    #[serde(default)]
    pub cost_usd: f64,
    #[serde(default)]
    pub unknown_costs: usize,
    #[serde(default)]
    pub duration_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work: Option<Work>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub judged: Option<Judged>,
    /// Each step beside what n8n did, for an example that comes from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n8n: Option<crate::from_n8n::Beside>,
}

/// A check that an answer broke, and the step that has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokenCheck {
    pub node_id: String,
    pub says: String,
}

impl Case {
    pub(crate) fn of(example: &Example) -> Self {
        Self {
            example_id: example.id.clone(),
            name: example.name.clone(),
            run_id: None,
            then: example.expected.clone(),
            before: None,
            was: None,
            now: None,
            verdict: None,
            changes: Vec::new(),
            broken: Vec::new(),
            broken_in: Vec::new(),
            stored: Vec::new(),
            asked: Vec::new(),
            checked: Vec::new(),
            cost_usd: 0.0,
            unknown_costs: 0,
            duration_ms: 0,
            work: None,
            judged: None,
            n8n: None,
        }
    }

    /// Whether it needs another go when the person allows more.
    pub(crate) fn is_open(&self) -> bool {
        self.verdict.is_none()
            || self
                .now
                .as_ref()
                .is_some_and(|now| !now.untested.is_empty())
    }

    /// It could not even start.
    pub(crate) fn failed(mut self, problem: &str) -> Self {
        self.now = Some(Outcome {
            problem: problem.into(),
            ..Outcome::default()
        });
        self.verdict = Some(Verdict::Broken);
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrialState {
    Running,
    Done,
    /// The person stopped it, or Orchevia was closed.
    Stopped,
}

/// The steps of examples, by the id of the example.
pub type Steps = BTreeMap<String, BTreeSet<String>>;
/// The page could not read the settings of the AIs, or it is an old one.
const NOT_SEEN: &str = "Orchevia cannot tell which settings of the AI you saw, so it did not ask it. Load the page again and say yes once more.";

/// AIs with a name for their settings, by the id of the AI (`Engine::ai_marks`).
pub type Marks = BTreeMap<String, String>;

/// What a trial may do beside taking the answers of then.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Allowed {
    /// Ask the AI anew where the question is another one now.
    pub ask: bool,
    /// Read pages, files and apps anew where the step is another one now.
    pub read: bool,
    /// The steps that the person saw when they said yes. One that comes up only
    /// later can give the texts to somebody else, so it needs a yes of its own.
    /// A new trial without this is about every step of its workflow.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steps: Option<Steps>,
    /// The AIs with the settings that the person saw. One that is set to another
    /// model, service or folder gives the texts to somebody else. A yes that
    /// leaves out one that it lets ask is refused ([`Self::check_seen`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ais: Option<Marks>,
}

/// The AIs that a step asks: the one that writes, and those that check.
pub(crate) fn asked_by(node: &Node) -> impl Iterator<Item = &str> {
    let writer = (node.kind == NodeKind::Agent)
        .then_some(node.config.agent_profile_id.as_deref())
        .flatten();
    let checks = crate::second_opinion::on(node);
    let checks = checks.into_iter().flat_map(|setting| &setting.by);
    writer.into_iter().chain(checks.map(String::as_str))
}

impl Allowed {
    /// Refuse a yes to ask an AI that does not say with which settings the
    /// person saw it. Nobody can tell afterwards. `now`: the AIs that there are.
    pub(crate) fn check_seen(&self, workflow: &Workflow, now: &Marks) -> Result<(), String> {
        let is_named = |node: &&Node| match &self.steps {
            Some(steps) => steps.values().any(|own| own.contains(&node.id)),
            None => true,
        };
        let is_seen = |id: &str| self.ais.as_ref().is_some_and(|all| all.contains_key(id));
        let mut asked = workflow.nodes.iter().filter(is_named).flat_map(asked_by);
        if self.ask && asked.any(|id| now.contains_key(id) && !is_seen(id)) {
            return Err(NOT_SEEN.into());
        }
        Ok(())
    }

    /// Whether this AI is still set as it was when the person said yes.
    pub(crate) fn is_still(&self, id: &str, mark: &str) -> bool {
        let then = self.ais.as_ref().and_then(|all| all.get(id));
        then.is_some_and(|then| then == mark)
    }

    /// The same without the AIs that this workflow does not ask.
    fn only_of(mut self, workflow: &Workflow) -> Self {
        let asked: BTreeSet<&str> = workflow.nodes.iter().flat_map(asked_by).collect();
        if let Some(all) = &mut self.ais {
            all.retain(|id, _| asked.contains(id.as_str()));
        }
        self
    }
    fn covers(&self, example_id: &str, node_id: &str) -> bool {
        let own = self.steps.as_ref().and_then(|all| all.get(example_id));
        own.is_some_and(|own| own.contains(node_id))
    }

    pub(crate) fn may_ask(&self, example_id: &str, node_id: &str) -> bool {
        self.ask && self.covers(example_id, node_id)
    }

    pub(crate) fn may_read(&self, example_id: &str, node_id: &str) -> bool {
        self.read && self.covers(example_id, node_id)
    }

    /// The part of it that is about one example.
    pub(crate) fn of(&self, example_id: &str) -> Self {
        let own = self.steps.as_ref().and_then(|all| all.get(example_id));
        Self {
            ask: self.ask,
            read: self.read,
            steps: own.map(|own| Steps::from([(example_id.to_string(), own.clone())])),
            ais: self.ais.clone(),
        }
    }

    /// An AI is asked, and what a step has from outside is read.
    fn is_for(&self, node: &Node) -> bool {
        match node.kind {
            NodeKind::Agent => self.ask,
            NodeKind::Data => {
                let work = node.config.data.as_ref();
                self.read && work.is_some_and(|work| work.check().is_some())
            }
            NodeKind::Start
            | NodeKind::End
            | NodeKind::Approval
            | NodeKind::Condition
            | NodeKind::Message
            | NodeKind::Wait
            | NodeKind::Workflow => false,
            _ => self.read,
        }
    }

    /// With names for all steps that a new trial may ask or read.
    pub(crate) fn named(mut self, workflow: &Workflow, examples: &[Example]) -> Self {
        if self.steps.is_none() && (self.ask || self.read) {
            let steps = workflow.nodes.iter().filter(|node| self.is_for(node));
            let steps: BTreeSet<String> = steps.map(|node| node.id.clone()).collect();
            let all = examples.iter().map(|one| (one.id.clone(), steps.clone()));
            self.steps = Some(all.collect());
        }
        self.only_of(workflow)
    }

    /// Both together, for a person who allows more than before.
    fn with(mut self, more: Allowed, workflow: &Workflow) -> Self {
        let more = more.only_of(workflow);
        // The yes of before was about an AI as it was then. Only the steps that
        // the new one names may ask it as it is now.
        let known = self.ais.get_or_insert_default();
        let mut others = BTreeSet::new();
        for (id, mark) in more.ais.into_iter().flatten() {
            let before = known.insert(id.clone(), mark.clone());
            if before.is_some_and(|before| before != mark) {
                others.insert(id);
            }
        }
        let asks_another = |id: &String| {
            let node = workflow.nodes.iter().find(|node| node.id == *id);
            node.is_some_and(|node| asked_by(node).any(|ai| others.contains(ai)))
        };
        for steps in self.steps.iter_mut().flat_map(Steps::values_mut) {
            steps.retain(|id| !asks_another(id));
        }
        for (example, steps) in more.steps.into_iter().flatten() {
            let all = self.steps.get_or_insert_with(Steps::new);
            all.entry(example).or_default().extend(steps);
        }
        self.ask |= more.ask;
        self.read |= more.read;
        self
    }
}

/// Mirrors `Trial` in `src/lib/examples.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trial {
    pub id: String,
    pub workflow_id: String,
    /// The workflow that was tested, as it was then.
    pub workflow: Workflow,
    /// What it was before the change.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<Workflow>,
    pub allowed: Allowed,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contender: Option<Contender>,
    pub state: TrialState,
    /// How often the person let it go on. A worker of an earlier time stops.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub round: u32,
    pub cases: Vec<Case>,
    pub created_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
}

/// The steps of each example that a trial could not try, and that this is for.
fn open_steps(trial: &Trial, allowed: &Allowed) -> Steps {
    let mut open = Steps::new();
    let meant = |id: &str| {
        let node = trial.workflow.nodes.iter().find(|node| node.id == id);
        node.is_some_and(|node| allowed.is_for(node))
    };
    for case in &trial.cases {
        let untested = case.now.iter().flat_map(|now| &now.untested);
        let ids = untested.map(|step| &step.node_id);
        let steps: BTreeSet<String> = ids.filter(|id| meant(id)).cloned().collect();
        if !steps.is_empty() {
            open.insert(case.example_id.clone(), steps);
        }
    }
    open
}

/// How a run knows that it is part of a trial.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialRun {
    pub trial_id: String,
    pub example_id: String,
    pub allowed: Allowed,
    pub at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    /// The run that the example comes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_run: Option<String>,
    /// It came in the file of a routine (`routine.rs`). Its answers are found
    /// by their step, and nothing of this computer is read for it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub portable: bool,
}

impl TrialRun {
    /// The day that it takes for today.
    pub(crate) fn day(&self) -> String {
        day_in(self.at, self.zone)
    }

    /// The same as a date.
    pub(crate) fn date(&self) -> chrono::NaiveDate {
        date_in(self.at, self.zone)
    }

    /// The language that it takes for the one of the app.
    pub(crate) fn language(&self) -> Option<crate::language::Language> {
        crate::language::Language::parse(self.language.as_deref()?).ok()
    }
}

/// The date of a moment, in a time zone or in the one of this computer.
pub(crate) fn day_in(at: DateTime<Utc>, zone: Option<i32>) -> String {
    date_in(at, zone).format("%Y-%m-%d").to_string()
}

/// When a run began, as its steps can read it.
#[derive(Debug, Clone)]
pub(crate) struct Moment {
    /// Such as `2026-12-24`.
    pub day: String,
    /// On the clock of this computer, such as `08:30`.
    pub time: String,
}

impl Moment {
    pub(crate) fn of(at: DateTime<Utc>) -> Self {
        Self {
            day: day_in(at, None),
            time: at.with_timezone(&chrono::Local).format("%H:%M").to_string(),
        }
    }

    /// The English name of the day, such as `Monday`.
    pub(crate) fn weekday(&self) -> Option<String> {
        let day = chrono::NaiveDate::parse_from_str(&self.day, "%Y-%m-%d").ok()?;
        Some(day.format("%A").to_string())
    }
}

fn date_in(at: DateTime<Utc>, zone: Option<i32>) -> chrono::NaiveDate {
    let zone = zone
        .and_then(|minutes| minutes.checked_mul(60))
        .and_then(chrono::FixedOffset::east_opt);
    match zone {
        Some(zone) => at.with_timezone(&zone).date_naive(),
        None => at.with_timezone(&chrono::Local).date_naive(),
    }
}

/// How far this computer is from UTC at a moment, in minutes.
pub(crate) fn zone_here(at: DateTime<Utc>) -> i32 {
    use chrono::Offset as _;
    let here = at.with_timezone(&chrono::Local);
    here.offset().fix().local_minus_utc() / 60
}

// -- Comparing ---------------------------------------------------------------

/// The JSON of a text, also inside a fenced block.
pub(crate) fn json_in(text: &str) -> Option<serde_json::Value> {
    let text = text.trim();
    let inner = text
        .strip_prefix("```")
        .and_then(|rest| rest.split_once('\n'))
        .and_then(|(_, rest)| rest.trim_end().strip_suffix("```"))
        .unwrap_or(text)
        .trim();
    if !inner.starts_with(['{', '[']) {
        return None;
    }
    serde_json::from_str(inner).ok()
}

/// The name of a field, or the number of an item. `{"1": …}` and a list with
/// one item are two things.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Place {
    Field(String),
    Item(usize),
}

/// Every value of a JSON text by its place, as it is.
fn fields_of<'a>(
    value: &'a serde_json::Value,
    place: &[Place],
    into: &mut BTreeMap<Vec<Place>, &'a serde_json::Value>,
) {
    let below = |step: Place| [place, &[step]].concat();
    match value {
        serde_json::Value::Object(all) if !all.is_empty() => {
            for (name, value) in all {
                fields_of(value, &below(Place::Field(name.clone())), into);
            }
        }
        serde_json::Value::Array(all) if !all.is_empty() => {
            for (at, value) in all.iter().enumerate() {
                fields_of(value, &below(Place::Item(at + 1)), into);
            }
        }
        other => {
            into.insert(place.to_vec(), other);
        }
    }
}

/// `2 › amount`
fn name_of(place: &[Place]) -> String {
    let steps = place.iter().map(|step| match step {
        Place::Field(name) => name.clone(),
        Place::Item(number) => number.to_string(),
    });
    steps.collect::<Vec<_>>().join(" › ")
}

/// The yes and no of a program is something else than the word for it.
fn same_value(then: &serde_json::Value, now: &serde_json::Value) -> bool {
    match (then.as_str(), now.as_str()) {
        (Some(then), Some(now)) => then.trim() == now.trim(),
        _ => then == now,
    }
}

/// Two values in words. Texts have quotes when nobody could tell them apart
/// without.
fn told(
    then: Option<&serde_json::Value>,
    now: Option<&serde_json::Value>,
) -> (Option<String>, Option<String>) {
    let words = |value: &serde_json::Value| {
        let text = value.as_str().map(|text| text.trim().to_string());
        text.unwrap_or_else(|| value.to_string())
    };
    let plain = (then.map(words), now.map(words));
    if plain.0 == plain.1 {
        return (then.map(ToString::to_string), now.map(ToString::to_string));
    }
    plain
}

/// Without what nobody sees: line ends, spaces at the end, empty lines around.
fn plain(text: &str) -> String {
    let lines: Vec<&str> = text.trim().lines().map(str::trim_end).collect();
    lines.join("\n")
}

/// The differences of two texts; for two JSON texts, those of their fields.
pub(crate) fn text_changes(part: Part, name: &str, then: &str, now: &str) -> Vec<Change> {
    let (then, now) = (plain(then), plain(now));
    if then == now {
        return Vec::new();
    }
    if let (Some(then), Some(now)) = (json_in(&then), json_in(&now)) {
        let (mut old, mut new) = (BTreeMap::new(), BTreeMap::new());
        fields_of(&then, &[], &mut old);
        fields_of(&now, &[], &mut new);
        let places: BTreeSet<&Vec<Place>> = old.keys().chain(new.keys()).collect();
        let mut places: Vec<(String, &Vec<Place>)> = (places.into_iter())
            .map(|place| (name_of(place), place))
            .collect();
        places.sort();
        return places
            .into_iter()
            .filter_map(|(field, place)| {
                let (then, now) = (old.get(place).copied(), new.get(place).copied());
                if then
                    .zip(now)
                    .is_some_and(|(then, now)| same_value(then, now))
                {
                    return None;
                }
                let (then, now) = told(then, now);
                Some(Change {
                    part,
                    name: [name, field.as_str()]
                        .iter()
                        .filter(|part| !part.is_empty())
                        .copied()
                        .collect::<Vec<_>>()
                        .join(" › "),
                    then,
                    now,
                })
            })
            .collect();
    }
    let some = |text: String| (!text.is_empty()).then_some(text);
    vec![Change {
        part,
        name: name.into(),
        then: some(then),
        now: some(now),
    }]
}

/// What is another one now. An action is the same one when it is the same step,
/// or when it does the same at the same place.
pub fn changes(then: &Outcome, now: &Outcome) -> Vec<Change> {
    let mut found = Vec::new();
    let mut left: Vec<&Act> = now.actions.iter().collect();
    let mut pairs: Vec<(&Act, Option<&Act>)> = then.actions.iter().map(|act| (act, None)).collect();
    let same: [fn(&Act, &Act) -> bool; 3] = [
        |a, b| a.what == b.what && plain(&a.text) == plain(&b.text),
        |a, b| !a.node_id.is_empty() && a.node_id == b.node_id,
        |a, b| a.what == b.what,
    ];
    for same in same {
        for (old, new) in pairs.iter_mut().filter(|(_, new)| new.is_none()) {
            if let Some(at) = left.iter().position(|act| same(old, act)) {
                *new = Some(left.remove(at));
            }
        }
    }
    let whole = |act: &Act| {
        if act.text.trim().is_empty() {
            act.what.clone()
        } else {
            act.text.clone()
        }
    };
    for (old, new) in pairs {
        let Some(new) = new else {
            found.push(Change {
                part: Part::Action,
                name: old.what.clone(),
                then: Some(whole(old)),
                now: None,
            });
            continue;
        };
        if old.what != new.what {
            found.push(Change {
                part: Part::Action,
                name: old.step.clone(),
                then: Some(old.what.clone()),
                now: Some(new.what.clone()),
            });
        } else if let (Some(then), Some(now)) = (&old.to, &new.to) {
            // The same words, and it goes somewhere else.
            if then != now {
                let some = |text: &String| (!text.is_empty()).then(|| text.clone());
                found.push(Change {
                    part: Part::Action,
                    name: old.what.clone(),
                    then: Some(some(then).unwrap_or_else(|| old.what.clone())),
                    now: Some(some(now).unwrap_or_else(|| new.what.clone())),
                });
            }
        }
        let texts = text_changes(Part::Action, &new.what, &old.text, &new.text);
        // Two steps with the same entries can store something else.
        if let (true, Some(then), Some(now)) = (texts.is_empty(), &old.stored, &new.stored) {
            if then != now {
                found.push(Change {
                    part: Part::Action,
                    name: new.what.clone(),
                    then: Some(then.clone()),
                    now: Some(now.clone()),
                });
            }
        }
        found.extend(texts);
    }
    found.extend(left.into_iter().map(|act| Change {
        part: Part::Action,
        name: act.what.clone(),
        then: None,
        now: Some(whole(act)),
    }));
    // What was sent is compared already, so the same text is not told twice.
    let told = |outcome: &Outcome| {
        let text = plain(&outcome.text);
        (outcome.actions.iter()).any(|act| plain(&act.text) == text)
    };
    if !(told(then) && told(now)) {
        found.extend(text_changes(Part::Result, "", &then.text, &now.text));
    }
    found
}

/// What an example says about a change.
pub fn verdict(now: &Outcome, changes: &[Change], broken: &[String]) -> Verdict {
    if !broken.is_empty() || !now.problem.is_empty() {
        Verdict::Broken
    } else if !now.untested.is_empty() {
        Verdict::Untested
    } else if changes.is_empty() {
        Verdict::Same
    } else {
        Verdict::Different
    }
}

// -- Storage -----------------------------------------------------------------

fn new_id(kind: &str) -> String {
    format!("{kind}-{}", uuid::Uuid::new_v4().simple())
}

fn read<T: serde::de::DeserializeOwned>(text: &str) -> DbResult<T> {
    Ok(serde_json::from_str(text)?)
}

impl SqliteDb {
    /// The examples of a workflow, oldest first, without the answers.
    pub fn list_examples(&self, workflow_id: &str) -> DbResult<Vec<Example>> {
        Ok(self
            .examples_of(workflow_id)?
            .into_iter()
            .map(Example::short)
            .collect())
    }

    pub(crate) fn examples_of(&self, workflow_id: &str) -> DbResult<Vec<Example>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT definition FROM examples WHERE workflow_id = ?1 ORDER BY created_at, rowid",
        )?;
        let texts = stmt.query_map([workflow_id], |row| row.get::<_, String>(0))?;
        texts.map(|text| read(&text?)).collect()
    }

    pub(crate) fn example(&self, id: &str) -> DbResult<Option<Example>> {
        let conn = self.connection()?;
        let text: Option<String> = conn
            .query_row(
                "SELECT definition FROM examples WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        text.map(|text| read(&text)).transpose()
    }

    /// Write a new example, or change one. The answers of its steps stay,
    /// because a list does not show them: only new inputs make them useless.
    pub fn save_example(&self, example: Example) -> DbResult<Example> {
        let refuse = |problem: String| DbError::Refused(problem);
        example.check().map_err(refuse)?;
        let old = (!example.id.is_empty())
            .then(|| self.example(&example.id))
            .transpose()?
            .flatten();
        let mut example = example;
        example.name = example.name.trim().to_string();
        example.stored.clear();
        example.updated_at = Utc::now();
        match old {
            Some(old) => {
                example.workflow_id = old.workflow_id;
                example.created_at = old.created_at;
                example.run_id = old.run_id;
                if example.answers.is_empty() && example.inputs == old.inputs {
                    example.answers = old.answers;
                    example.memory = old.memory;
                }
                // A list does not show what n8n gave, and other values make it
                // an example like any other.
                if example.from_n8n.is_some() {
                    let same = example.inputs == old.inputs;
                    example.from_n8n = old.from_n8n.filter(|_| same);
                }
            }
            None => {
                if self.examples_of(&example.workflow_id)?.len() >= MAX_EXAMPLES {
                    return Err(refuse(format!(
                        "A workflow has at most {MAX_EXAMPLES} examples. Delete one first."
                    )));
                }
                if example.id.is_empty() {
                    example.id = new_id("example");
                }
                example.created_at = example.updated_at;
            }
        }
        let text = serde_json::to_string(&example)?;
        if text.len() > MAX_BYTES {
            return Err(refuse("This is too much text for one example.".into()));
        }
        self.connection()?.execute(
            "INSERT INTO examples (id, workflow_id, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET definition = excluded.definition,
                                           updated_at = excluded.updated_at",
            params![
                example.id,
                example.workflow_id,
                text,
                example.created_at.to_rfc3339(),
                example.updated_at.to_rfc3339()
            ],
        )?;
        Ok(example.short())
    }

    /// Keep what a trial asked anew. The answers of the example itself come
    /// first, and the oldest others go when it gets too much.
    pub(crate) fn add_answers(&self, id: &str, answers: Vec<Answer>) -> DbResult<()> {
        let Some(mut example) = self.example(id)? else {
            return Ok(());
        };
        let own = example.answers.len();
        for answer in answers {
            if !example.answers.iter().any(|one| one.asked == answer.asked) {
                example.answers.push(answer);
            }
        }
        while example.answers.len() > own && serde_json::to_string(&example)?.len() > MAX_BYTES {
            example.answers.remove(own);
        }
        self.connection()?.execute(
            "UPDATE examples SET definition = ?2 WHERE id = ?1",
            params![id, serde_json::to_string(&example)?],
        )?;
        Ok(())
    }

    /// The workflow that an example belongs to.
    pub fn workflow_of_example(&self, id: &str) -> DbResult<Option<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare("SELECT workflow_id FROM examples WHERE id = ?1")?;
        Ok(stmt.query_row([id], |row| row.get(0)).optional()?)
    }

    pub fn delete_example(&self, id: &str) -> DbResult<bool> {
        let gone = self
            .connection()?
            .execute("DELETE FROM examples WHERE id = ?1", [id])?;
        Ok(gone > 0)
    }

    /// The newest trials of a workflow first.
    pub fn list_trials(&self, workflow_id: &str) -> DbResult<Vec<Trial>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT definition FROM trials WHERE workflow_id = ?1
             ORDER BY created_at DESC, rowid DESC",
        )?;
        let texts = stmt.query_map([workflow_id], |row| row.get::<_, String>(0))?;
        texts.map(|text| read(&text?)).collect()
    }

    pub fn get_trial(&self, id: &str) -> DbResult<Option<Trial>> {
        let conn = self.connection()?;
        let text: Option<String> = conn
            .query_row("SELECT definition FROM trials WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?;
        text.map(|text| read(&text)).transpose()
    }

    /// Create a trial. The oldest ones go, with their runs. The free ones after
    /// each change do not push out those that asked an AI.
    pub(crate) fn add_trial(&self, trial: &Trial) -> DbResult<()> {
        let (asked, free): (Vec<_>, Vec<_>) = self
            .list_trials(&trial.workflow_id)?
            .into_iter()
            .partition(|one| {
                one.allowed.ask
                    || one.allowed.read
                    || one.cases.iter().any(|case| case.judged.is_some())
            });
        let kinds = [(asked, KEPT_TRIALS), (free, KEPT_TRIALS - 1)];
        for one in kinds.iter().flat_map(|(old, kept)| old.iter().skip(*kept)) {
            if one.state != TrialState::Running {
                self.delete_trial(&one.id)?;
            }
        }
        self.connection()?.execute(
            "INSERT INTO trials (id, workflow_id, definition, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![
                trial.id,
                trial.workflow_id,
                serde_json::to_string(trial)?,
                trial.created_at.to_rfc3339()
            ],
        )?;
        Ok(())
    }

    /// Change a trial with nobody else in between.
    pub(crate) fn change_trial(
        &self,
        id: &str,
        change: impl FnOnce(&mut Trial),
    ) -> DbResult<Option<Trial>> {
        self.change_trial_if(id, |trial| {
            change(trial);
            Ok(())
        })
    }

    /// The same, when nothing speaks against it at that moment.
    fn change_trial_if(
        &self,
        id: &str,
        change: impl FnOnce(&mut Trial) -> DbResult<()>,
    ) -> DbResult<Option<Trial>> {
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let text: Option<String> = tx
            .query_row("SELECT definition FROM trials WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?;
        let Some(text) = text else { return Ok(None) };
        let mut trial: Trial = read(&text)?;
        change(&mut trial)?;
        tx.execute(
            "UPDATE trials SET definition = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, serde_json::to_string(&trial)?, Utc::now().to_rfc3339()],
        )?;
        tx.commit()?;
        Ok(Some(trial))
    }

    /// The person allows more for the examples that are still open. Two that
    /// do it at the same time, here and on a phone, start it once. Returns the
    /// runs that are over with it, too.
    pub(crate) fn go_on_with_trial(
        &self,
        id: &str,
        allowed: Allowed,
    ) -> DbResult<Option<(Trial, Vec<String>)>> {
        let mut over = Vec::new();
        let trial = self.change_trial_if(id, |trial| {
            if trial.state == TrialState::Running {
                return Err(DbError::Refused("This test still runs.".into()));
            }
            // Without names it is about what is open now, and nothing else.
            let steps = (allowed.steps.clone()).unwrap_or_else(|| open_steps(trial, &allowed));
            let allowed = Allowed {
                steps: Some(steps),
                ..allowed
            };
            trial.allowed = std::mem::take(&mut trial.allowed).with(allowed, &trial.workflow);
            trial.state = TrialState::Running;
            trial.round += 1;
            trial.finished_at = None;
            for case in trial.cases.iter_mut().filter(|case| case.is_open()) {
                over.extend(case.run_id.take());
                case.verdict = None;
                case.now = None;
            }
            Ok(())
        })?;
        Ok(trial.map(|trial| (trial, over)))
    }

    /// What the person thinks of a difference; `None` takes it back.
    pub fn judge_case(
        &self,
        trial_id: &str,
        example_id: &str,
        judged: Option<Judged>,
    ) -> DbResult<Trial> {
        self.change_trial(trial_id, |trial| {
            for case in &mut trial.cases {
                if case.example_id == example_id {
                    case.judged = judged;
                }
            }
        })?
        .ok_or_else(|| DbError::Refused("This test is gone.".into()))
    }

    /// From now on, what came out of a trial is what is right.
    pub fn accept_case(&self, trial_id: &str, example_id: &str) -> DbResult<Example> {
        let gone = || DbError::Refused("This test or its example is gone.".into());
        let trial = self.get_trial(trial_id)?.ok_or_else(gone)?;
        let case = trial.cases.iter().find(|one| one.example_id == example_id);
        let now = case.and_then(|case| case.now.clone()).ok_or_else(gone)?;
        if !now.untested.is_empty() || !now.problem.is_empty() {
            return Err(DbError::Refused(
                "Only a result that was tested to its end can become the right one.".into(),
            ));
        }
        let mut example = self.example(example_id)?.ok_or_else(gone)?;
        // From now on it is about this workflow, and not about n8n.
        example.from_n8n = None;
        example.expected = now;
        self.save_example(example)
    }

    pub(crate) fn trial_runs(&self, id: &str) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare("SELECT id FROM runs WHERE trial_id = ?1")?;
        let ids = stmt.query_map([id], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    pub fn delete_trial(&self, id: &str) -> DbResult<bool> {
        for run in self.trial_runs(id)? {
            self.delete_run(&run)?;
        }
        let gone = self
            .connection()?
            .execute("DELETE FROM trials WHERE id = ?1", [id])?;
        Ok(gone > 0)
    }

    /// Nobody goes on with the trials that were at work when Orchevia ended.
    /// Those of another window that is open have a run or changed just now.
    pub(crate) fn close_trials(&self) -> DbResult<()> {
        let quiet = Utc::now() - chrono::Duration::minutes(2);
        let open: Vec<String> = {
            let conn = self.connection()?;
            let mut stmt = conn.prepare(
                "SELECT id FROM trials WHERE json_extract(definition, '$.state') = 'running'
                 AND updated_at < ?1 AND NOT EXISTS (
                   SELECT 1 FROM runs WHERE trial_id = trials.id AND status = 'running')",
            )?;
            let ids = stmt.query_map([quiet.to_rfc3339()], |row| row.get(0))?;
            ids.collect::<Result<_, _>>()?
        };
        for id in open {
            self.change_trial(&id, |trial| {
                trial.state = TrialState::Stopped;
                trial.finished_at = Some(Utc::now());
            })?;
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
#[path = "examples_tests.rs"]
pub(crate) mod tests;
