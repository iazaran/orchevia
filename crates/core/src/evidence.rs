//! What is certain about a run (v1.2.0): the files, commits and messages that
//! it left, the checks that really ran, what an AI only says, what people
//! decided and what is still open.
//!
//! No AI is asked. Everything comes from what the engine recorded, and the
//! files are compared with what is there at the moment somebody looks. An
//! online service is only asked when the person wants that ([`look_online`]).

mod checks;
pub(crate) mod folder;
mod opinions;
mod people;
mod reviews;
mod said;
mod subjects;
#[cfg(test)]
mod tests;

pub use crate::agent_output::TestCounts;
pub(crate) use checks::is_check;

use crate::actions::{self, Which};
use crate::db::{DbResult, RunStatus, SqliteDb, StoredNodeResult, StoredRun};
use crate::decided_from::{Device, Devices};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::Utc;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// The last answers of online services, so that a page can say what they were
/// without asking again.
pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS evidence_looks (
   run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
   place TEXT NOT NULL,
   version TEXT NOT NULL,
   problem TEXT NOT NULL DEFAULT '',
   looked_at TEXT NOT NULL,
   PRIMARY KEY (run_id, place)
 );";

/// Runs that a run started and that are read with it.
const MOST_RUNS: usize = 40;
/// Lines of one list.
const MOST_LINES: usize = 200;

/// A run that did nothing real.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Practice {
    DryRun,
    Rehearsal,
    /// A test on past work.
    PastWork,
}

/// Something is not as it was when it was read or checked.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    /// When it was changed last, if the disk tells.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    /// The commit of now.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub revision: String,
    /// What changed, by name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub names: Vec<String>,
    /// It is not there any more.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubjectKind {
    File,
    /// The files of a folder that a check of facts read.
    Folder,
    Commit,
    PullRequest,
    /// Rows of a table.
    Table,
    Message,
    Draft,
    Comment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    New,
    Changed,
    /// Made or changed: nobody noted which.
    Made,
    Deleted,
    /// The run only read it.
    Read,
    Sent,
}

/// How it is now, beside then.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Now {
    Same,
    Changed,
    /// The person put back what was there before the run.
    PutBack,
    /// Only an online service can tell, and nobody asked it yet.
    NotAsked,
    /// It cannot be looked at.
    Unknown,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rows {
    pub added: u64,
    pub already: u64,
    pub waiting: u64,
}

/// Something that the run is about or left behind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Subject {
    pub kind: SubjectKind,
    pub how: How,
    pub name: String,
    /// The path or the address.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub place: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub step: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// The SHA-256 of a file, or a commit.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub version: String,
    /// The name that a service gave it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub external_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<Rows>,
    pub now: Now,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<Changed>,
    /// When an online service was asked last.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asked_at: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckKind {
    Tests,
    /// Another command whose exit code says whether something is right.
    Command,
    /// A step that chooses the way.
    Condition,
    /// The facts of a text, compared with sources.
    Facts,
    /// Entries for a table.
    Records,
    /// E-invoices, tested by the rules for them.
    Invoices,
    /// Checks that ran on GitHub.
    Online,
    /// A check that the person made from a correction.
    Yours,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Passed,
    Failed,
    /// What a condition said.
    Yes,
    No,
    Skipped,
    /// It ran, and nobody knows how it ended.
    Unknown,
}

/// Why a check did not run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Skipped {
    /// The run took another way.
    OtherWay,
    /// The person left the step out.
    LeftOut,
    /// The run ended before it.
    NotReached,
    /// A dry run used a sample result.
    Sample,
    /// A rehearsal or a test only showed it.
    OnlyShown,
}

/// The files that a check ran on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RanOn {
    pub commit: String,
    /// How many files were not as in this commit.
    #[serde(default)]
    pub files: usize,
    /// The commit that has exactly the same files now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now_commit: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// Names this line, for the statements that stand beside it.
    pub key: String,
    pub node_id: String,
    pub step: String,
    pub kind: CheckKind,
    /// The command or the question.
    #[serde(default)]
    pub what: String,
    pub outcome: Outcome,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<TestCounts>,
    /// The program of an AI ran it inside its step, and reported how it ended.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub by_ai: bool,
    /// A condition that only looked at the words of an AI.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reads_ai: bool,
    /// The result comes from an earlier run.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub earlier: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<Skipped>,
    /// What it said, in short.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub detail: String,
    /// It failed, and a later try passed at this time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repaired_at: Option<String>,
    /// A later try of the same check stands instead.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub superseded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ran_on: Option<RanOn>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<Changed>,
    /// Which invoices it looked at. One says nothing about another.
    #[serde(skip)]
    pub(crate) invoices: checks::Invoices,
}

impl Check {
    pub(crate) fn ran(&self) -> bool {
        self.outcome != Outcome::Skipped && !self.earlier
    }
}

/// An AI says that something was tested.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub words: String,
    /// The checks that really ran, by their key. Empty: no step ran one.
    #[serde(default)]
    pub beside: Vec<String>,
}

/// What an AI step says. Never a result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Statement {
    pub node_id: String,
    pub step: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    /// It says that the work is fine, or that it is not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub good: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
    /// How many findings it reports.
    #[serde(default)]
    pub findings: usize,
    pub words: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub claims: Vec<Claim>,
    /// Tests that it proposes and that no step ran.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub proposals: Vec<String>,
    /// What it looked at is not the same any more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed: Option<Changed>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Side {
    pub node_id: String,
    pub step: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub good: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<String>,
    pub words: String,
}

/// The step after a disagreement that chose the way.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WentOn {
    pub step: String,
    pub answer: bool,
    /// The AI steps whose answer led there. Empty when it cannot be told.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub with: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
}

/// A value of the disagreement that a check really named.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestedValue {
    pub value: String,
    pub step: String,
    pub outcome: Outcome,
    /// The line of the output or the command that names it.
    pub line: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Disagreement {
    /// The same place with another level, and not another verdict.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub only_level: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<i64>,
    pub sides: Vec<Side>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub went_on: Option<WentOn>,
    /// The person who decided after it, by the step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<PersonSaid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tested: Vec<TestedValue>,
    /// Tests that somebody proposed and that no step ran.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub proposals: Vec<String>,
    /// Later they said the same.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub settled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonSaid {
    pub step: String,
    pub approved: bool,
}

/// What other AIs said about the answer of a step (`second_opinion.rs`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opinion {
    pub node_id: String,
    pub step: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(flatten)]
    pub said: crate::second_opinion::Opinions,
    /// The run waits for the person to decide.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub waits: bool,
    /// The step failed because of it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub failed: bool,
    /// The result comes from an earlier run.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub earlier: bool,
    /// On which device the person decided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<Device>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DecisionKind {
    Approved,
    Rejected,
    /// An approval that went on by itself, because the person allowed that.
    ByItself,
    Answered,
    /// Feedback on a step.
    Feedback,
    /// Entries for a table.
    Entries,
    /// The person looked whether something was sent.
    Looked,
    /// A step that the person left out.
    LeftOut,
    /// The person went on with an answer that a check of theirs had stopped.
    LetPass,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answered {
    pub question: String,
    /// Empty: the AI was to decide itself.
    pub answer: String,
}

/// Something that was let through once, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LetThrough {
    pub words: String,
    pub why: String,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub kind: DecisionKind,
    pub step: String,
    pub at: String,
    /// In the words of the person.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub words: String,
    /// The actions whose words the person changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changed_words: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed: Vec<LetThrough>,
    /// The checks that the words of the person break.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub broken: Vec<LetThrough>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub answers: Vec<Answered>,
    /// What became of feedback or of an entry.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub result: String,
    /// The steps that were done again because of it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub again: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
    /// `None`: it was not written down then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<Device>,
}

/// A line of "Sent and changed", without its text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub id: i64,
    pub step: String,
    pub kind: actions::Kind,
    pub target: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub account: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    pub state: actions::State,
    pub proof: actions::Proof,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub external_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
    pub at: String,
}

/// A step that another AI did, because the first one did not answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Instead {
    pub step: String,
    pub at: String,
    pub why: crate::no_answer::Why,
    /// The names of both, as they were then.
    pub first: String,
    pub by: String,
}

/// The language that an AI step was asked for. Nobody tests its answer for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskedFor {
    pub step: String,
    pub at: String,
    #[serde(flatten)]
    pub asked: crate::answer_language::Asked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OpenKind {
    /// Nobody knows whether it was sent.
    Unknown,
    NotSent,
    /// Entries of a table that wait.
    Entries,
    /// The run waits for a yes, or for answers.
    Approval,
    Questions,
    CheckFailed,
    CheckSkipped,
    /// A fact that no source supports.
    Fact,
    /// A problem that a person let through.
    Allowed,
    /// A step that did not finish.
    Step,
    Feedback,
    /// What was checked is not the same any more.
    Changed,
    /// An AI says that it tested, and no step did.
    Claim,
    Disagreement,
    /// Another AI disagrees with an answer, and nobody settled it.
    Opinion,
    /// An AI that was to check an answer did not.
    NotChecked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Open {
    pub kind: OpenKind,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub step: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub words: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub note: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<usize>,
}

impl Open {
    fn new(kind: OpenKind, step: &str, words: impl Into<String>) -> Self {
        Self {
            kind,
            step: step.into(),
            words: words.into(),
            note: String::new(),
            count: None,
        }
    }
}

/// The numbers of the first line.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    /// Checks that really ran in this run and still count.
    pub ran: usize,
    /// Those that failed, and no later try passed.
    pub failed: usize,
    pub skipped: usize,
    /// Failures that a later try repaired.
    pub repaired: usize,
    /// Lines whose files or commit changed since.
    pub outdated: usize,
    pub open: usize,
}

/// Mirrored by `Evidence` in `src/lib/evidence.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub run_id: String,
    pub workflow_name: String,
    pub status: RunStatus,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub practice: Option<Practice>,
    pub counts: Counts,
    pub about: Vec<Subject>,
    pub checks: Vec<Check>,
    pub statements: Vec<Statement>,
    pub disagreements: Vec<Disagreement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub opinions: Vec<Opinion>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub instead: Vec<Instead>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub languages: Vec<AskedFor>,
    pub decisions: Vec<Decision>,
    pub outside: Vec<Sent>,
    pub open: Vec<Open>,
    /// When the files of this computer were compared.
    pub looked_at: String,
    /// Something that only an online service can tell.
    pub can_ask: bool,
    /// Why the last question to an online service had no answer.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ask_problem: String,
    /// Lines that are not shown, because there are too many.
    #[serde(default)]
    pub left_out: usize,
    /// Files that this device may not see.
    #[serde(default)]
    pub hidden: usize,
}

/// One run with everything that its evidence is read from.
struct One<'a> {
    db: &'a SqliteDb,
    run: StoredRun,
    workflow: Workflow,
    rows: Vec<StoredNodeResult>,
    /// What each row says about itself.
    about: HashMap<i64, Value>,
    devices: Devices,
    /// The name of the workflow, when another run started this one.
    within: Option<String>,
    /// Steps whose sources are not the same any more.
    outdated: HashMap<String, Changed>,
}

const NOTHING: &Value = &Value::Null;

impl<'a> One<'a> {
    fn read(db: &'a SqliteDb, run_id: &str, first: bool) -> DbResult<Option<Self>> {
        let (Some(run), Some(workflow)) = (db.get_run(run_id)?, db.get_run_workflow(run_id)?)
        else {
            return Ok(None);
        };
        let workflow = crate::worktree::bind(&workflow, run.execution.worktree.as_ref());
        let rows = db.list_node_results(run_id)?;
        let about = (rows.iter())
            .filter_map(|row| Some((row.id, serde_json::from_str(&row.structured_json).ok()?)))
            .collect();
        Ok(Some(Self {
            db,
            within: (!first).then(|| workflow.name.clone()),
            devices: Devices::of(db, run_id)?,
            run,
            workflow,
            rows,
            about,
            outdated: HashMap::new(),
        }))
    }

    fn about(&self, row: &StoredNodeResult) -> &Value {
        self.about.get(&row.id).unwrap_or(NOTHING)
    }

    fn node(&self, id: &str) -> Option<&Node> {
        self.workflow.nodes.iter().find(|node| node.id == id)
    }

    /// The name that a person gave a step.
    fn step(&self, id: &str) -> String {
        let label = self.node(id).and_then(|node| node.label.as_deref());
        let name = label
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .unwrap_or(id);
        match &self.within {
            Some(within) => format!("{within}: {name}"),
            None => name.to_string(),
        }
    }

    /// Whether the row is a result of the step, and not of the talk about it.
    fn is_result(&self, row: &StoredNodeResult) -> bool {
        row.status != crate::questions::FEEDBACK_CHECK
            && row.status != crate::questions::ASKING
            && row.status != crate::questions::ANSWERED
            && self.about(row).get("feedbackCheck").is_none()
    }

    /// The last result of each step. A step that a later round of a loop did
    /// not come to again keeps what it did before.
    fn latest(&self) -> HashMap<&str, &StoredNodeResult> {
        let mut latest: HashMap<&str, &StoredNodeResult> = HashMap::new();
        for row in self.rows.iter().filter(|row| self.is_result(row)) {
            let before = latest.get(row.node_id.as_str());
            let passed_by = row.status == "skipped"
                && row.error.as_deref() != Some(crate::run_controls::LEFT_OUT)
                && before.is_some_and(|before| before.status == "succeeded");
            if !passed_by {
                latest.insert(&row.node_id, row);
            }
        }
        latest
    }

    fn is_over(&self) -> bool {
        matches!(
            self.run.status,
            RunStatus::Succeeded | RunStatus::Failed | RunStatus::Cancelled
        )
    }

    fn is_ai(&self, id: &str) -> bool {
        self.node(id)
            .is_some_and(|node| node.kind == NodeKind::Agent)
    }
}

/// How many checks of one run failed first and passed later. It reads only what
/// the run wrote down.
pub(crate) fn repaired(db: &SqliteDb, run_id: &str) -> DbResult<usize> {
    let one = One::read(db, run_id, true)?;
    Ok(one.as_ref().map_or(0, checks::repaired))
}

fn at(row: &StoredNodeResult) -> String {
    row.finished_at
        .map_or_else(|| row.started_at.to_rfc3339(), |at| at.to_rfc3339())
}

/// The first line of a text, not too long.
fn short(text: &str, most: usize) -> String {
    let line = text.trim().lines().next().unwrap_or_default().trim();
    match line.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", line[..at].trim_end()),
        None => line.to_string(),
    }
}

/// Look at a run and at the files of this computer. Asks nothing online.
pub fn of_run(db: &SqliteDb, run_id: &str) -> Result<Evidence, String> {
    let failed = |error: crate::db::DbError| error.to_string();
    let mut below: Vec<String> = db
        .runs_below(run_id)
        .map_err(failed)?
        .into_iter()
        .filter(|id| id != run_id)
        .collect();
    below.sort();
    let left_out = below.len().saturating_sub(MOST_RUNS);
    let first = One::read(db, run_id, true)
        .map_err(failed)?
        .ok_or("This run is not there any more.")?;
    let options = &first.run.execution.options;
    let mut all = Evidence {
        run_id: run_id.into(),
        workflow_name: first.workflow.name.clone(),
        status: first.run.status,
        started_at: first.run.started_at.to_rfc3339(),
        finished_at: first.run.finished_at.map(|at| at.to_rfc3339()),
        practice: if first.run.execution.trial.is_some() {
            Some(Practice::PastWork)
        } else if options.dry_run {
            Some(Practice::DryRun)
        } else if options.rehearsal {
            Some(Practice::Rehearsal)
        } else {
            None
        },
        counts: Counts::default(),
        about: Vec::new(),
        checks: Vec::new(),
        statements: Vec::new(),
        disagreements: Vec::new(),
        opinions: Vec::new(),
        instead: Vec::new(),
        languages: Vec::new(),
        decisions: Vec::new(),
        outside: Vec::new(),
        open: Vec::new(),
        looked_at: Utc::now().to_rfc3339(),
        can_ask: false,
        ask_problem: String::new(),
        left_out,
        hidden: 0,
    };
    let mut nested = Vec::new();
    for id in below.iter().take(MOST_RUNS) {
        nested.extend(One::read(db, id, false).map_err(failed)?);
    }
    nested.sort_by_key(|one| one.run.started_at);
    for mut one in std::iter::once(first).chain(nested) {
        add(&mut all, &mut one).map_err(failed)?;
    }
    let known: HashSet<String> = all.about.iter().map(|one| one.place.clone()).collect();
    let (files, more) = subjects::listed(db, run_id, &known);
    all.about.extend(files);
    all.left_out += usize::from(more);
    all.finish();
    Ok(all)
}

fn add(all: &mut Evidence, one: &mut One<'_>) -> DbResult<()> {
    let looks = Looks::of(one.db, &one.run.id)?;
    let subjects = subjects::of(one, &looks)?;
    one.outdated = subjects.outdated;
    all.can_ask |= subjects.can_ask;
    if all.ask_problem.is_empty() {
        all.ask_problem = looks.problem();
    }
    all.about.extend(subjects.list);
    let checks = checks::of(one);
    let statements = reviews::statements(one, &checks);
    let disagreements = reviews::disagreements(one, &checks);
    let opinions = opinions::of(one);
    let sent: Vec<actions::Action> = {
        let mut lines = one.db.list_outside_actions(&Which {
            run_id: Some(one.run.id.clone()),
            ..Which::default()
        })?;
        lines.reverse();
        lines
    };
    all.decisions.extend(people::decisions(one, &sent)?);
    all.open.extend(people::open(
        one,
        &checks,
        &statements,
        &disagreements,
        &sent,
    )?);
    all.open.extend(opinions::open(&opinions));
    all.outside.extend(sent.into_iter().map(|action| Sent {
        id: action.id,
        step: one.step(&action.node_id),
        kind: action.kind,
        target: action.target,
        account: action.account,
        title: action.title,
        state: action.state,
        proof: action.proof,
        external_id: action.external_id,
        url: action.url,
        problem: action.problem,
        at: action.updated_at.to_rfc3339(),
    }));
    all.checks.extend(checks);
    all.statements.extend(statements);
    all.disagreements.extend(disagreements);
    all.opinions.extend(opinions);
    all.instead.extend(done_instead(one));
    all.languages.extend(languages(one));
    Ok(())
}

/// Each step once, as it was done last.
fn done_instead(one: &One<'_>) -> Vec<Instead> {
    let mut found: Vec<(&str, Instead)> = Vec::new();
    for row in one.rows.iter().filter(|row| row.status == "succeeded") {
        found.retain(|(id, _)| *id != row.node_id);
        let about = one.about.get(&row.id).unwrap_or(NOTHING);
        if let Some(mark) = crate::no_answer::stood_in(about) {
            let instead = Instead {
                step: one.step(&row.node_id),
                at: row.finished_at.unwrap_or(row.started_at).to_rfc3339(),
                why: mark.why,
                first: mark.first.name,
                by: mark.by.name,
            };
            found.push((&row.node_id, instead));
        }
    }
    found.into_iter().map(|(_, instead)| instead).collect()
}

/// Each step once, when it had a text to answer or a language of its own.
fn languages(one: &One<'_>) -> Vec<AskedFor> {
    let mut found: Vec<(&str, AskedFor)> = Vec::new();
    for row in one.rows.iter().filter(|row| row.status == "succeeded") {
        found.retain(|(id, _)| *id != row.node_id);
        let about = one.about.get(&row.id).unwrap_or(NOTHING);
        let asked = &about[crate::answer_language::KEY];
        let Ok(asked) = serde_json::from_value::<crate::answer_language::Asked>(asked.clone())
        else {
            continue;
        };
        let says = !asked.found.is_empty()
            || asked.unclear
            || asked.wanted != crate::answer_language::AUTOMATIC;
        if says {
            let asked = AskedFor {
                step: one.step(&row.node_id),
                at: row.finished_at.unwrap_or(row.started_at).to_rfc3339(),
                asked,
            };
            found.push((&row.node_id, asked));
        }
    }
    found.into_iter().map(|(_, asked)| asked).collect()
}

impl Evidence {
    /// For somebody who may only look: without the names of files that no step
    /// named as a result, which can be somebody's own.
    pub fn only_named(mut self, db: &SqliteDb) -> Result<Self, String> {
        let named = crate::outputs::list_run_files(db, &self.run_id)?;
        let named: HashSet<String> = named.files.into_iter().map(|file| file.path).collect();
        let own = |one: &Subject| {
            one.kind != SubjectKind::File || one.how == How::Read || named.contains(&one.place)
        };
        let before = self.about.len();
        self.about.retain(own);
        self.hidden += before - self.about.len();
        let hide = |changed: &mut Option<Changed>| {
            if let Some(changed) = changed {
                changed.names.clear();
            }
        };
        self.checks
            .iter_mut()
            .for_each(|one| hide(&mut one.changed));
        (self.statements.iter_mut()).for_each(|one| hide(&mut one.changed));
        for open in &mut self.open {
            if open.kind == OpenKind::Changed {
                open.note.clear();
            }
        }
        Ok(self)
    }

    fn finish(&mut self) {
        let standing = || self.checks.iter().filter(|check| !check.superseded);
        let count = |test: &dyn Fn(&Check) -> bool| standing().filter(|one| test(one)).count();
        self.counts = Counts {
            ran: count(&Check::ran),
            failed: count(&|check| {
                check.ran() && check.outcome == Outcome::Failed && check.repaired_at.is_none()
            }),
            skipped: count(&|check| check.outcome == Outcome::Skipped),
            repaired: (self.checks.iter())
                .filter(|check| check.repaired_at.is_some())
                .count(),
            outdated: self
                .about
                .iter()
                .filter(|one| one.now == Now::Changed)
                .count()
                + count(&|check| check.changed.is_some())
                + (self.statements.iter())
                    .filter(|one| one.changed.is_some())
                    .count(),
            open: self.open.len(),
        };
        let mut left_out = 0;
        let mut cut = |length: usize| {
            left_out += length.saturating_sub(MOST_LINES);
        };
        cut(self.about.len());
        cut(self.checks.len());
        cut(self.statements.len());
        cut(self.outside.len());
        cut(self.open.len());
        cut(self.decisions.len());
        cut(self.opinions.len());
        cut(self.instead.len());
        cut(self.languages.len());
        self.about.truncate(MOST_LINES);
        self.checks.truncate(MOST_LINES);
        self.statements.truncate(MOST_LINES);
        self.outside.truncate(MOST_LINES);
        self.open.truncate(MOST_LINES);
        self.decisions.truncate(MOST_LINES);
        self.opinions.truncate(MOST_LINES);
        self.instead.truncate(MOST_LINES);
        self.languages.truncate(MOST_LINES);
        self.left_out += left_out;
    }
}

// --- asking an online service

/// What an online service said the last time.
struct Look {
    version: String,
    problem: String,
    at: String,
}

struct Looks(HashMap<String, Look>);

impl Looks {
    fn of(db: &SqliteDb, run_id: &str) -> DbResult<Self> {
        let conn = db.connection()?;
        let mut found = conn.prepare(
            "SELECT place, version, problem, looked_at FROM evidence_looks WHERE run_id = ?1",
        )?;
        let rows = found.query_map([run_id], |row| {
            let look = Look {
                version: row.get(1)?,
                problem: row.get(2)?,
                at: row.get(3)?,
            };
            Ok((row.get(0)?, look))
        })?;
        Ok(Self(rows.collect::<Result<_, _>>()?))
    }

    fn problem(&self) -> String {
        let mut problems = self.0.values().map(|look| look.problem.as_str());
        problems
            .find(|problem| !problem.is_empty())
            .unwrap_or_default()
            .to_string()
    }
}

/// Ask GitHub how the pull requests of a run are now, and look at the files
/// again. Only when the person wants it.
pub fn look_online(db: &SqliteDb, run_id: &str) -> Result<Evidence, String> {
    let failed = |error: crate::db::DbError| error.to_string();
    let mut runs: HashSet<String> = db.runs_below(run_id).map_err(failed)?;
    runs.insert(run_id.into());
    let mut known: HashMap<String, Result<String, String>> = HashMap::new();
    for id in runs.iter().take(MOST_RUNS) {
        let Some(one) = One::read(db, id, id == run_id).map_err(failed)? else {
            continue;
        };
        for place in subjects::online(&one) {
            let answer = known
                .entry(place.clone())
                .or_insert_with(|| subjects::ask(&one, &place));
            let (version, problem) = match answer {
                Ok(version) => (version.clone(), String::new()),
                Err(problem) => (String::new(), problem.clone()),
            };
            // An answer that does not come leaves the one before it.
            let conn = db.connection().map_err(failed)?;
            conn.execute(
                "INSERT INTO evidence_looks (run_id, place, version, problem, looked_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (run_id, place) DO UPDATE SET
                   looked_at = CASE WHEN excluded.problem = '' THEN excluded.looked_at ELSE looked_at END,
                   version = CASE WHEN excluded.problem = '' THEN excluded.version ELSE version END,
                   problem = excluded.problem",
                params![id, place, version, problem, Utc::now().to_rfc3339()],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    of_run(db, run_id)
}
