//! Work alongside me (v1.2.0).
//!
//! Instead of turning a workflow on, a person lets it prepare suggestions for
//! a while and goes on working as always. Orchevia then puts what it would
//! have done beside what they did.
//!
//! - Nothing is read before their yes, and only what they chose is read after
//!   it. The yes is for one plan, one version of the workflow and its AIs
//!   ([`Terms::fingerprint`]).
//! - Every suggestion comes from a rehearsal (`rehearsal.rs`). Its run carries
//!   [`AlongsideRun`], and four places refuse such a run anything outside:
//!   where runs are created, where a step begins, where an outside action is
//!   written down (`actions::begin`) and where a run is recovered. The run is
//!   deleted as soon as its suggestion is kept.
//! - It always ends, and it gives no permission: it makes no approval and no
//!   automation, and it marks nothing as done.
//!
//! What is kept stays on this computer. It is in no backup, no export and no
//! shared copy, and discarding deletes it.
//!
//! The engine part is in `engine/alongside.rs`, looking in `alongside/look.rs`
//! and comparing in `alongside/compare.rs`.

pub(crate) mod compare;
pub(crate) mod look;

use crate::db::{DbError, DbResult, SqliteDb};
use crate::examples::{Act, Answer, Example, Untested};
use crate::schedule::{Watcher, WatcherKind};
use chrono::{DateTime, Duration, Utc};
use compare::{judge, Judged, Verdict};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Old versions ignore both. Deleting the workflow deletes them too.
pub(crate) const TABLES: &str = "CREATE TABLE IF NOT EXISTS alongside (
   id TEXT PRIMARY KEY,
   workflow_id TEXT NOT NULL UNIQUE REFERENCES workflows(id) ON DELETE CASCADE,
   definition TEXT NOT NULL,
   memory TEXT NOT NULL DEFAULT '{}',
   created_at TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS alongside_items (
   id TEXT PRIMARY KEY,
   observation_id TEXT NOT NULL REFERENCES alongside(id) ON DELETE CASCADE,
   definition TEXT NOT NULL,
   kept TEXT NOT NULL DEFAULT '{}',
   created_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS alongside_items_of ON alongside_items(observation_id, created_at);";

/// What is deleted must not stay readable in the file of the database, also
/// when the workflow goes and takes its observation with it.
pub(crate) fn careful(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    let any = "SELECT EXISTS(SELECT 1 FROM alongside)";
    if conn.query_row(any, [], |row| row.get(0))? {
        conn.pragma_update(None, "secure_delete", true)?;
    }
    Ok(())
}

/// No backup holds an observation: discarding it has to delete every copy.
pub(crate) fn take_out(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    let there: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'alongside')",
        [],
        |row| row.get(0),
    )?;
    if !there {
        return Ok(());
    }
    // Otherwise the texts stay in the free pages of the file.
    conn.pragma_update(None, "secure_delete", true)?;
    conn.execute_batch(
        "CREATE TEMP TABLE suggesting AS SELECT id FROM runs
           WHERE json_extract(execution_json, '$.alongside') IS NOT NULL;
         DELETE FROM node_results WHERE run_id IN (SELECT id FROM suggesting);
         DELETE FROM runs WHERE id IN (SELECT id FROM suggesting);
         DROP TABLE suggesting;
         DROP TABLE IF EXISTS alongside_items;
         DROP TABLE alongside;",
    )
}

/// Why a run that prepares a suggestion does nothing else.
pub const ONLY_DRAFTS: &str = "This run only prepares a suggestion while Orchevia works alongside you. It cannot send or change anything.";

pub const DEFAULT_DAYS: u32 = 7;
pub const MAX_DAYS: u32 = 31;
pub const DEFAULT_WAIT_HOURS: u32 = 48;
const MAX_WAIT_HOURS: u32 = 24 * 14;
pub const MAX_ATTEMPTS: u32 = 5_000;
/// The most items of one comparison.
pub(crate) const MAX_ITEMS: usize = 500;
/// Things that belong to no item, and times without looking, that are kept.
const MAX_LOOSE: usize = 30;
const MAX_GAPS: usize = 20;
/// The longest text that is kept of what the person did.
pub(crate) const MAX_TEXT: usize = 100_000;

const TOO_LATE: &str = "The time was over before its suggestion was prepared.";

/// The mark of a run that prepares a suggestion.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlongsideRun {
    pub observation_id: String,
    pub item_id: String,
}

// -- What the person chooses ---------------------------------------------------------

/// The folder with the mails that they sent, in the mailbox that is watched.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SentFolder {
    /// The name at a mail server, the id at Outlook.
    pub folder: String,
    /// The name for people.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub name: String,
}

/// Where to see what they did. Nothing else is looked at.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Compare {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent: Option<SentFolder>,
    /// The folder in which their results are.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// A table in a file, for the rows that they add.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table: Option<String>,
}

/// When the Inbox tells about it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tell {
    Never,
    #[default]
    End,
    Daily,
}

/// Mirrors `AlongsidePlan` in `src/lib/alongside.ts`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub workflow_id: String,
    /// Where new things come from, in the words of an automation. It is never
    /// saved as one. `None`: only texts that the person pastes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watcher: Option<Watcher>,
    /// The input of the workflow that a pasted text goes into.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paste: Option<String>,
    /// The other inputs, the same for every item.
    #[serde(default)]
    pub inputs: HashMap<String, String>,
    #[serde(default)]
    pub compare: Compare,
    pub days: u32,
    /// How long after an item no answer means that they did nothing.
    pub wait_hours: u32,
    /// The most questions to an AI in all.
    pub max_attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_usd: Option<f64>,
    #[serde(default)]
    pub tell: Tell,
}

/// An AI step that will be asked, and where its text goes.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asked {
    pub step: String,
    pub profile: String,
    /// `Claude Code`, or the name of an AI service.
    pub service: String,
    /// The company or the address that gets the text.
    pub place: String,
    /// The text stays on this computer.
    pub here: bool,
}

/// What a workflow gets of new things, beyond their names and their words.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Takes {
    /// The files of the folder, and not only their names.
    pub contents: bool,
    /// The files of the mails.
    pub attached: bool,
}

impl Takes {
    pub(crate) fn within(self, agreed: Self) -> bool {
        self.contents <= agreed.contents && self.attached <= agreed.attached
    }
}

/// What the person agrees to. Reading it reads nothing of theirs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Terms {
    pub plan: Plan,
    pub workflow_name: String,
    /// The places that are read, in whole sentences.
    pub reads: Vec<String>,
    pub asks: Vec<Asked>,
    /// Other steps that really happen, because they only read.
    pub steps: Vec<String>,
    /// Among them, those that only read because the person said so.
    pub marked: Vec<String>,
    /// The steps that are held back.
    pub held: Vec<String>,
    /// What keeps it from starting.
    pub problems: Vec<String>,
    /// Good to know before it starts.
    pub notes: Vec<String>,
    /// The comparison of this workflow that is there already. The yes says what
    /// becomes of exactly this one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<Glance>,
    pub fingerprint: String,
}

// -- An observation ------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Running,
    /// The workflow, or what it may use, is another one now. Nothing is asked
    /// until the person says how to go on.
    Changed,
    /// The limit is used up. Nothing more is asked.
    Limit,
    /// The time is over. No new items, but the person may still do something
    /// about the last ones.
    Comparing,
    Done,
    /// The person stopped it.
    Stopped,
}

impl Stage {
    /// It still looks at something.
    pub fn is_open(self) -> bool {
        !matches!(self, Self::Done | Self::Stopped)
    }

    /// New items still count.
    fn collects(self) -> bool {
        matches!(self, Self::Running | Self::Changed)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trouble {
    pub what: String,
    pub since: DateTime<Utc>,
}

/// A time in which nobody looked: the computer slept, or Orchevia was closed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActKind {
    /// A draft of a reply.
    Mail,
    File,
    /// Rows for a table.
    Row,
    App,
    Message,
    Other,
    /// The text that a workflow without outside steps ends with.
    Result,
}

/// One comparison: what was agreed, and how it goes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    pub id: String,
    pub workflow_id: String,
    pub plan: Plan,
    /// The workflow with its AIs, apps and receivers that the person said yes
    /// to, as a hash.
    pub digest: String,
    /// Rises when the person goes on with a changed workflow.
    pub version: u32,
    /// What the workflow can do outside.
    #[serde(default)]
    pub acts: Vec<ActKind>,
    /// What the person said yes to give it. Without another yes a changed
    /// workflow gets no more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) takes: Option<Takes>,
    pub stage: Stage,
    pub started_at: DateTime<Utc>,
    pub until: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trouble: Option<Trouble>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub gaps: Vec<Gap>,
    /// Questions to an AI so far, what they cost, and how many did not say it.
    #[serde(default)]
    pub attempts: u32,
    #[serde(default)]
    pub cost_usd: f64,
    #[serde(default)]
    pub unknown_cost: u32,
    /// The last time that everything new was looked at, and everything that
    /// the person did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub looked_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compared_at: Option<DateTime<Utc>>,
    /// What the person did that belongs to no item yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub loose: Vec<Deed>,
    /// New things that were left out, with the reason.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left_out: Vec<String>,
    /// The last line in the Inbox, and the stage that it was about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub told_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) told: Option<Stage>,
    /// Why it ended before its time, when it was not the person.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ended_why: String,
    /// The automation that the person made of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turned_on: Option<String>,
}

impl Observation {
    /// What a yes is about. Every yes gives it another end.
    pub(crate) fn mark(&self) -> serde_json::Value {
        serde_json::json!([self.id, self.version, self.until, self.stage.is_open()])
    }

    /// Whether the last yes covers what this workflow gets of new things.
    fn allows(&self, workflow: &crate::workflow::Workflow) -> bool {
        let now = self.plan.takes(workflow);
        (self.takes).map_or(self.stage == Stage::Running, |agreed| now.within(agreed))
    }

    pub(crate) fn left(&self) -> u32 {
        self.plan.max_attempts.saturating_sub(self.attempts)
    }

    pub(crate) fn left_usd(&self) -> Option<f64> {
        self.plan
            .max_usd
            .map(|most| (most - self.cost_usd).max(0.0))
    }

    pub(crate) fn used_up(&self) -> bool {
        self.left() == 0 || self.left_usd().is_some_and(|left| left <= 0.0)
    }

    pub(crate) fn leave_out(&mut self, what: String) {
        if self.left_out.len() < MAX_LOOSE && !self.left_out.contains(&what) {
            self.left_out.push(what);
        }
    }

    pub(crate) fn add_gap(&mut self, from: DateTime<Utc>, to: DateTime<Utc>) {
        self.gaps.push(Gap { from, to });
        let old = self.gaps.len().saturating_sub(MAX_GAPS);
        self.gaps.drain(..old);
    }

    pub(crate) fn add_loose(&mut self, deed: Deed) {
        self.loose.push(deed);
        let old = self.loose.len().saturating_sub(MAX_LOOSE);
        self.loose.drain(..old);
    }

    fn end(&mut self, stage: Stage, now: DateTime<Utc>) {
        self.stage = stage;
        self.ended_at = Some(now);
        self.trouble = None;
    }
}

// -- One item ------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ItemState {
    /// It waits for its turn.
    #[default]
    Waiting,
    Working,
    Ready,
    /// There is no suggestion, and `problem` says why.
    Failed,
}

/// One thing that a real run would have sent or changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggested {
    pub kind: ActKind,
    pub node_id: String,
    pub step: String,
    pub what: String,
    pub text: String,
    /// The file that it writes, or the address that it writes to.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub place: String,
    /// It adds to a file that has more in it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub adds: bool,
    /// How a test on past work calls it, when that is something else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example: Option<Act>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub acts: Vec<Suggested>,
    /// Messages to the person's own Inbox, beside what it does outside.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub told: Vec<Suggested>,
    /// Rows that the table had already. When the person was quicker than the
    /// suggestion, they are theirs.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub known: Vec<Suggested>,
    /// The text that the run ended with.
    #[serde(default)]
    pub text: String,
    /// Steps whose words only a real run would know.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub untested: Vec<Untested>,
    pub at: DateTime<Utc>,
}

impl Suggestion {
    pub(crate) fn is_nothing(&self) -> bool {
        self.acts.is_empty() && self.untested.is_empty()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DeedKind {
    #[default]
    Told,
    Mail,
    File,
    Row,
}

/// One thing that the person did.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Deed {
    pub id: String,
    pub kind: DeedKind,
    pub what: String,
    pub text: String,
    /// The file, or who got the mail.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub place: String,
    pub at: DateTime<Utc>,
    /// Why its content cannot be compared.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub unread: String,
    /// What is in the file, as a hash.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(crate) content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    /// Seen in a place that the person named.
    Found,
    /// The person chose which one it is.
    Chosen,
    /// The person said it.
    Said,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Did {
    pub how: How,
    /// “I did the same”, or “It means the same”.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub same: bool,
    /// Empty: they did nothing.
    #[serde(default)]
    pub deeds: Vec<Deed>,
    pub at: DateTime<Utc>,
}

/// How to know what belongs to an item. It holds no words of the item.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Link {
    /// The file below the folder, and what is in it as a hash.
    pub path: String,
    pub content: String,
    /// The id of the mail and of its thread.
    pub mail: String,
    pub thread: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    /// When it came.
    pub at: DateTime<Utc>,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub from: String,
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
    #[serde(default, skip_serializing)]
    pub(crate) link: Link,
    pub version: u32,
    #[serde(default)]
    pub state: ItemState,
    /// Why there is no suggestion.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default)]
    pub(crate) tries: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<Suggestion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub did: Option<Did>,
    /// What they did that could belong to this item or to another one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub may: Vec<Deed>,
    /// What the person said does not belong to it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub not: Vec<String>,
    /// The example that was made of it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example_id: Option<String>,
}

/// An item as it is stored: [`Item`] does not tell its link to anybody.
#[derive(Serialize, Deserialize)]
struct StoredItem {
    #[serde(flatten)]
    item: Item,
    #[serde(default, rename = "linkedTo")]
    linked_to: Link,
}

impl Item {
    pub(crate) fn new(name: String, at: DateTime<Utc>, version: u32) -> Self {
        Self {
            id: new_id("item"),
            at,
            name,
            from: String::new(),
            inputs: BTreeMap::new(),
            link: Link::default(),
            version,
            state: ItemState::Waiting,
            problem: String::new(),
            run_id: None,
            tries: 0,
            suggestion: None,
            did: None,
            may: Vec::new(),
            not: Vec::new(),
            example_id: None,
        }
    }

    /// Nobody said yet what the person did, so what is found still counts.
    pub(crate) fn is_free(&self) -> bool {
        self.did.is_none()
    }
}

/// What a suggestion needs to become an example. No list shows it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Kept {
    pub answers: Vec<Answer>,
    pub memory: Option<crate::run_memory::RunMemory>,
    /// The one of the app when the suggestion was made.
    pub language: Option<String>,
}

// -- What the person sees ------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    #[serde(flatten)]
    pub item: Item,
    #[serde(flatten)]
    pub judged: Judged,
}

/// How the items of the workflow as it is now came out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Counts {
    pub items: usize,
    pub preparing: usize,
    pub waiting: usize,
    pub asks: usize,
    pub open: usize,
    pub same: usize,
    pub different: usize,
    pub omission: usize,
    pub false_alarm: usize,
    pub unclear: usize,
    /// Items from before the workflow changed. They are in none of the others.
    pub earlier: usize,
}

impl Counts {
    pub fn of<'a>(all: impl Iterator<Item = (&'a Item, Verdict)>, version: u32) -> Self {
        let mut counts = Self::default();
        for (item, verdict) in all {
            if item.version != version {
                counts.earlier += 1;
                continue;
            }
            counts.items += 1;
            *match verdict {
                Verdict::Preparing => &mut counts.preparing,
                Verdict::Waiting => &mut counts.waiting,
                Verdict::Asks => &mut counts.asks,
                Verdict::Open => &mut counts.open,
                Verdict::Same => &mut counts.same,
                Verdict::Different => &mut counts.different,
                Verdict::Omission => &mut counts.omission,
                Verdict::FalseAlarm => &mut counts.false_alarm,
                Verdict::Unclear => &mut counts.unclear,
            } += 1;
        }
        counts
    }

    pub fn compared(&self) -> usize {
        self.same + self.other()
    }

    /// Where it would have done something else than the person.
    pub fn other(&self) -> usize {
        self.different + self.omission + self.false_alarm
    }
}

/// One comparison in short, for the workflow page and the automation list.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Glance {
    pub observation: Observation,
    pub workflow_name: String,
    pub counts: Counts,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    pub glance: Glance,
    /// The newest first.
    pub items: Vec<ItemView>,
}

/// What the person says about one item.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "camelCase")]
pub enum Say {
    /// “I did the same.” Also when the words are others and mean the same.
    Same,
    /// “I did it differently”, with what they did if they want.
    Different {
        #[serde(default)]
        text: String,
    },
    Nothing,
    /// This one of the things that were found.
    This {
        deed: String,
    },
    /// None of the things that were found, or not the one that was taken for it.
    NoneOfThese,
    /// Take back what they said.
    Undo,
}

pub(crate) fn new_id(kind: &str) -> String {
    format!("{kind}-{}", uuid::Uuid::new_v4().simple())
}

fn read<T: serde::de::DeserializeOwned>(text: &str) -> DbResult<T> {
    Ok(serde_json::from_str(text)?)
}

fn refuse<T>(text: &str) -> DbResult<T> {
    Err(DbError::Refused(text.into()))
}

const GONE: &str = "This comparison is gone.";
/// A yes to something else than what is there by now.
pub(crate) const CHANGED: &str =
    "Something about this workflow changed meanwhile. Read again what it will do, and then say yes.";
const ITEM_GONE: &str = "This item is gone.";

fn stored(item: &Item) -> DbResult<String> {
    Ok(serde_json::to_string(&StoredItem {
        item: item.clone(),
        linked_to: item.link.clone(),
    })?)
}

fn item_of(text: &str) -> DbResult<Item> {
    let StoredItem {
        mut item,
        linked_to,
    } = read(text)?;
    item.link = linked_to;
    Ok(item)
}

/// What the person did instead of the items that they see, all in one place.
fn view_of(item: Item, seen: &Observation, now: DateTime<Utc>) -> ItemView {
    let judged = judge(&item, seen, now);
    ItemView { item, judged }
}

impl SqliteDb {
    /// The runs that prepare suggestions, without those that they started.
    pub(crate) fn suggesting_runs(&self) -> DbResult<Vec<String>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id FROM runs WHERE trial_id IS NOT NULL AND parent_run_id IS NULL
               AND json_extract(execution_json, '$.alongside') IS NOT NULL",
        )?;
        let ids = stmt.query_map([], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Whether this run, or one that it belongs to, may only prepare a
    /// suggestion.
    pub(crate) fn only_prepares(&self, run_id: &str) -> DbResult<bool> {
        let marked: bool = self.connection()?.query_row(
            "WITH RECURSIVE up(id, depth) AS (
               SELECT ?1, 0
               UNION
               SELECT coalesce(r.parent_run_id, json_extract(r.execution_json, '$.recoveredFrom')),
                      up.depth + 1
               FROM runs r JOIN up ON r.id = up.id WHERE up.depth < 60)
             SELECT EXISTS(SELECT 1 FROM runs JOIN up ON runs.id = up.id
               WHERE json_extract(runs.execution_json, '$.alongside') IS NOT NULL)",
            [run_id],
            |row| row.get(0),
        )?;
        Ok(marked)
    }

    pub(crate) fn observations(&self) -> DbResult<Vec<Observation>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare("SELECT definition FROM alongside ORDER BY created_at DESC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        // One that an older or newer version wrote must not hide the others.
        Ok(rows
            .collect::<Result<Vec<_>, _>>()?
            .iter()
            .filter_map(|text| read(text).ok())
            .collect())
    }

    pub(crate) fn observation(&self, id: &str) -> DbResult<Option<Observation>> {
        let text: Option<String> = self
            .connection()?
            .query_row(
                "SELECT definition FROM alongside WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        text.map(|text| read(&text)).transpose()
    }

    pub(crate) fn observation_of(&self, workflow_id: &str) -> DbResult<Option<Observation>> {
        let all = self.observations()?;
        Ok(all.into_iter().find(|one| one.workflow_id == workflow_id))
    }

    /// `instead_of`: the one that the person gives up for it, as they saw it.
    /// Both happen, or neither.
    pub(crate) fn add_observation(
        &self,
        seen: &Observation,
        memory: &look::Memory,
        instead_of: Option<&Observation>,
    ) -> DbResult<()> {
        let mut conn = self.connection()?;
        // What is deleted later must not stay readable in the file.
        conn.pragma_update(None, "secure_delete", true)?;
        let tx = conn.transaction()?;
        if let Some(before) = instead_of {
            let there: Option<String> = tx
                .query_row(
                    "SELECT definition FROM alongside WHERE id = ?1",
                    [&before.id],
                    |row| row.get(0),
                )
                .optional()?;
            let there: Option<Observation> = there.map(|text| read(&text)).transpose()?;
            if there.map(|one| one.mark()) != Some(before.mark()) {
                return refuse(CHANGED);
            }
            delete_observation(&tx, &before.id)?;
        }
        tx.execute(
            "INSERT INTO alongside (id, workflow_id, definition, memory, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                seen.id,
                seen.workflow_id,
                serde_json::to_string(seen)?,
                serde_json::to_string(memory)?,
                seen.started_at.to_rfc3339()
            ],
        )?;
        tx.commit()?;
        if instead_of.is_some() {
            clear_deleted(&conn);
        }
        Ok(())
    }

    pub(crate) fn alongside_memory(&self, id: &str) -> DbResult<look::Memory> {
        let text: Option<String> = self
            .connection()?
            .query_row("SELECT memory FROM alongside WHERE id = ?1", [id], |row| {
                row.get(0)
            })
            .optional()?;
        text.map_or_else(|| refuse(GONE), |text| read(&text))
    }

    /// Change an observation and its items with nobody else in between. `None`
    /// when it is gone.
    pub(crate) fn change_observation<T>(
        &self,
        id: &str,
        change: impl FnOnce(&mut Whole) -> DbResult<T>,
    ) -> DbResult<Option<T>> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let found: Option<(String, String)> = tx
            .query_row(
                "SELECT definition, memory FROM alongside WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((definition, memory)) = found else {
            return Ok(None);
        };
        let mut whole = Whole {
            seen: read(&definition)?,
            memory: read(&memory)?,
            items: items_in(&tx, id)?,
            fresh: Vec::new(),
        };
        let before: HashMap<String, Item> = (whole.items.iter())
            .map(|item| (item.id.clone(), item.clone()))
            .collect();
        let answer = change(&mut whole)?;
        let (now, memory_now) = (
            serde_json::to_string(&whole.seen)?,
            serde_json::to_string(&whole.memory)?,
        );
        if now != definition || memory_now != memory {
            tx.execute(
                "UPDATE alongside SET definition = ?2, memory = ?3 WHERE id = ?1",
                params![id, now, memory_now],
            )?;
        }
        for item in &whole.items {
            if before.get(&item.id) != Some(item) {
                tx.execute(
                    "UPDATE alongside_items SET definition = ?2 WHERE id = ?1",
                    params![item.id, stored(item)?],
                )?;
            }
        }
        for gone in before.keys() {
            if !whole.items.iter().any(|item| item.id == *gone) {
                tx.execute("DELETE FROM alongside_items WHERE id = ?1", [gone])?;
            }
        }
        for item in &whole.fresh {
            insert_item(&tx, id, item)?;
        }
        tx.commit()?;
        Ok(Some(answer))
    }

    pub(crate) fn alongside_items(&self, id: &str) -> DbResult<Vec<Item>> {
        items_in(&*self.connection()?, id)
    }

    pub(crate) fn keep_for_example(&self, item_id: &str, kept: &Kept) -> DbResult<()> {
        self.connection()?.execute(
            "UPDATE alongside_items SET kept = ?2 WHERE id = ?1",
            params![item_id, serde_json::to_string(kept)?],
        )?;
        Ok(())
    }

    fn kept_for_example(&self, item_id: &str) -> DbResult<Kept> {
        let text: Option<String> = self
            .connection()?
            .query_row(
                "SELECT kept FROM alongside_items WHERE id = ?1",
                [item_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text
            .map(|text| read(&text))
            .transpose()?
            .unwrap_or_default())
    }

    /// Delete every trace of it, also from the file of the database.
    pub(crate) fn forget_observation(&self, id: &str) -> DbResult<bool> {
        let conn = self.connection()?;
        conn.pragma_update(None, "secure_delete", true)?;
        let gone = delete_observation(&conn, id)?;
        clear_deleted(&conn);
        Ok(gone > 0)
    }

    // -- For the app -----------------------------------------------------------

    fn glance(&self, seen: Observation, items: &[Item], now: DateTime<Utc>) -> DbResult<Glance> {
        let judged = items
            .iter()
            .map(|item| (item, judge(item, &seen, now).verdict));
        let counts = Counts::of(judged, seen.version);
        let workflow = self.get_workflow(&seen.workflow_id)?;
        Ok(Glance {
            counts,
            workflow_name: workflow.map_or_else(String::new, |stored| stored.definition.name),
            observation: seen,
        })
    }

    pub fn list_alongside(&self) -> DbResult<Vec<Glance>> {
        let now = Utc::now();
        let all = self.observations()?.into_iter();
        all.map(|mut seen| {
            let items = self.alongside_items(&seen.id)?;
            let glance = self.glance(seen.clone(), &items, now)?;
            // A list needs none of their words.
            seen.loose.clear();
            Ok(Glance {
                observation: seen,
                ..glance
            })
        })
        .collect()
    }

    pub fn get_alongside(&self, id: &str) -> DbResult<Option<View>> {
        let Some(seen) = self.observation(id)? else {
            return Ok(None);
        };
        let now = Utc::now();
        let items = self.alongside_items(id)?;
        let glance = self.glance(seen, &items, now)?;
        let views = items
            .into_iter()
            .rev()
            .map(|item| view_of(item, &glance.observation, now));
        Ok(Some(View {
            items: views.collect(),
            glance,
        }))
    }

    /// What the person says that they did.
    pub fn answer_alongside(&self, id: &str, item_id: &str, say: &Say) -> DbResult<ItemView> {
        let now = Utc::now();
        self.change_observation(id, |whole| {
            let Some(at) = whole.items.iter().position(|item| item.id == item_id) else {
                return refuse(ITEM_GONE);
            };
            whole.answer(at, say, now)?;
            Ok(view_of(whole.items[at].clone(), &whole.seen, now))
        })?
        .map_or_else(|| refuse(GONE), Ok)
    }

    /// Their version of one item becomes what the workflow has to do.
    pub fn keep_alongside_example(&self, id: &str, item_id: &str) -> DbResult<Example> {
        let Some(seen) = self.observation(id)? else {
            return refuse(GONE);
        };
        let items = self.alongside_items(id)?;
        let Some(item) = items.into_iter().find(|item| item.id == item_id) else {
            return refuse(ITEM_GONE);
        };
        let now = Utc::now();
        match judge(&item, &seen, now).verdict {
            Verdict::Same | Verdict::Different | Verdict::Omission | Verdict::FalseAlarm => {}
            _ => return refuse("Say first what you did with this item."),
        }
        let workflow = self.get_workflow(&seen.workflow_id)?;
        let runs_others = |stored: &crate::db::StoredWorkflow| {
            crate::nested::steps(&stored.definition).next().is_some()
        };
        if workflow.as_ref().is_some_and(runs_others) {
            return refuse("A step of this workflow runs another workflow, and a test cannot look into that one. Keep examples in the other workflow.");
        }
        let before = (item.example_id.as_deref())
            .map(|id| self.example(id))
            .transpose()?
            .flatten();
        if let Some(before) = before {
            return Ok(before.short());
        }
        let kept = self.kept_for_example(item_id)?;
        let day = item.at.with_timezone(&chrono::Local).format("%Y-%m-%d");
        let example = self.save_example(Example {
            id: String::new(),
            workflow_id: seen.workflow_id.clone(),
            name: item.name.chars().take(80).collect(),
            inputs: item.inputs.clone(),
            at: item.at,
            zone: Some(crate::examples::zone_here(item.at)),
            language: (kept.language)
                .or_else(|| Some(crate::language::Language::of(self).code().into())),
            answers: kept.answers,
            stored: Vec::new(),
            memory: kept.memory,
            expected: compare::expected(&item),
            from_n8n: None,
            apart: false,
            invented: false,
            enabled: true,
            note: format!("What you did yourself on {day}, while Orchevia worked alongside you."),
            run_id: None,
            created_at: now,
            updated_at: now,
        })?;
        self.change_observation(id, |whole| {
            for item in whole.items.iter_mut().filter(|item| item.id == item_id) {
                item.example_id = Some(example.id.clone());
            }
            Ok(())
        })?;
        Ok(example)
    }

    /// Stop looking. What is compared already stays.
    pub fn stop_alongside(&self, id: &str) -> DbResult<Glance> {
        let now = Utc::now();
        self.change_observation(id, |whole| {
            whole.stop(now);
            Ok(())
        })?
        .map_or_else(|| refuse(GONE), Ok)?;
        self.glance_of(id)
    }

    pub(crate) fn glance_of(&self, id: &str) -> DbResult<Glance> {
        let Some(seen) = self.observation(id)? else {
            return refuse(GONE);
        };
        let items = self.alongside_items(id)?;
        self.glance(seen, &items, Utc::now())
    }

    /// A text that the person pasted, as the next item.
    pub fn paste_alongside(&self, id: &str, text: &str) -> DbResult<Glance> {
        let text = text.trim();
        if text.is_empty() {
            return refuse("Paste a text first.");
        }
        if text.len() > MAX_TEXT {
            return refuse("This text is too long. Paste a part of it.");
        }
        let now = Utc::now();
        self.change_observation(id, |whole| {
            let Some(input) = whole.seen.plan.paste.clone() else {
                return refuse("This comparison takes no pasted texts.");
            };
            if whole.seen.stage != Stage::Running {
                return refuse("It takes no new texts now.");
            }
            if whole.items.len() >= MAX_ITEMS {
                return refuse("This comparison has as many items as it can hold.");
            }
            let first = text.lines().map(str::trim).find(|line| !line.is_empty());
            let name: String = first.unwrap_or("").chars().take(80).collect();
            let mut item = Item::new(name, now, whole.seen.version);
            item.inputs = whole.seen.plan.inputs.clone().into_iter().collect();
            item.inputs.insert(input.clone(), text.to_string());
            if let Some(kind) = kind_of_input(&input) {
                // A step reads it as a text of somebody else.
                item.inputs
                    .insert("watcherKind".into(), format!("{kind:?}"));
            }
            whole.fresh.push(item);
            Ok(())
        })?
        .map_or_else(|| refuse(GONE), Ok)?;
        self.glance_of(id)
    }
}

/// The automation that would bring this input. Its text is then marked as one
/// from outside, also when a person pastes it.
fn kind_of_input(input: &str) -> Option<WatcherKind> {
    Some(match input {
        "mailFrom" | "mailSubject" | "mailText" => WatcherKind::NewMail,
        "entryTitle" | "entryUrl" | "entryText" | "entries" | "entryList" => WatcherKind::NewEntry,
        "pageChanges" => WatcherKind::PageChanged,
        "fileNames" => WatcherKind::FolderChanged,
        _ => return None,
    })
}

fn delete_observation(conn: &rusqlite::Connection, id: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM alongside_items WHERE observation_id = ?1",
        [id],
    )?;
    conn.execute("DELETE FROM alongside WHERE id = ?1", [id])
}

/// What was deleted goes from the log of the database too.
fn clear_deleted(conn: &rusqlite::Connection) {
    // Someone else may be reading now. The next checkpoint does it then.
    let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
}

fn insert_item(conn: &rusqlite::Connection, id: &str, item: &Item) -> DbResult<()> {
    conn.execute(
        "INSERT INTO alongside_items (id, observation_id, definition, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![item.id, id, stored(item)?, item.at.to_rfc3339()],
    )?;
    Ok(())
}

/// The oldest first.
fn items_in(conn: &rusqlite::Connection, id: &str) -> DbResult<Vec<Item>> {
    let mut stmt = conn.prepare(
        "SELECT definition FROM alongside_items WHERE observation_id = ?1
         ORDER BY created_at, rowid",
    )?;
    let rows = stmt.query_map([id], |row| row.get::<_, String>(0))?;
    let rows = rows.collect::<Result<Vec<_>, _>>()?;
    rows.iter().map(|text| item_of(text)).collect()
}

/// An observation while it is changed.
pub(crate) struct Whole {
    pub seen: Observation,
    pub memory: look::Memory,
    /// The oldest first.
    pub items: Vec<Item>,
    /// New ones to add.
    pub fresh: Vec<Item>,
}

impl Whole {
    fn answer(&mut self, at: usize, say: &Say, now: DateTime<Utc>) -> DbResult<()> {
        let item = &self.items[at];
        if !matches!(item.state, ItemState::Ready | ItemState::Failed) {
            return refuse("The suggestion for this item is not there yet.");
        }
        let did = match say {
            Say::Same => Did {
                // What was found stays to be seen.
                deeds: item
                    .did
                    .as_ref()
                    .map(|did| did.deeds.clone())
                    .unwrap_or_default(),
                ..compare::said(true, None, now)
            },
            Say::Different { text } if text.len() > MAX_TEXT => {
                return refuse("This text is too long. Paste a part of it.");
            }
            Say::Different { text } => compare::said(false, Some(text), now),
            Say::Nothing => compare::said(false, None, now),
            Say::This { deed } => {
                let found = item.may.iter().chain(&self.seen.loose);
                let Some(found) = found.clone().find(|one| one.id == *deed).cloned() else {
                    return refuse("This is not there any more. Look again.");
                };
                self.take_away(&found.id);
                Did {
                    how: How::Chosen,
                    same: false,
                    deeds: vec![found],
                    at: now,
                }
            }
            Say::NoneOfThese if item.did.as_ref().is_some_and(|did| did.how != How::Said) => {
                let item = &mut self.items[at];
                let found = item.did.take().into_iter().flat_map(|did| did.deeds);
                // It can still be what they did for another one.
                for deed in found {
                    item.not.push(deed.id.clone());
                    self.seen.add_loose(deed);
                }
                self.sort_loose();
                return Ok(());
            }
            Say::NoneOfThese => {
                let loose = self.seen.loose.iter().map(|deed| deed.id.clone());
                let all: Vec<String> = item
                    .may
                    .iter()
                    .map(|deed| deed.id.clone())
                    .chain(loose)
                    .collect();
                let item = &mut self.items[at];
                item.may.clear();
                item.not.extend(all);
                return Ok(());
            }
            Say::Undo => {
                let item = &mut self.items[at];
                let found = item.did.take();
                // What was found is not lost, and can be chosen again.
                for deed in found.into_iter().flat_map(|did| did.deeds) {
                    if deed.kind != DeedKind::Told {
                        item.may.push(deed);
                    }
                }
                item.not.clear();
                return Ok(());
            }
        };
        let item = &mut self.items[at];
        // It was theirs, whichever of them it was.
        if !matches!(say, Say::This { .. }) {
            let left = std::mem::take(&mut item.may);
            item.not.extend(left.into_iter().map(|deed| deed.id));
        } else {
            item.may.clear();
        }
        item.did = Some(did);
        Ok(())
    }

    /// One thing that the person did belongs to one item only.
    pub(crate) fn take_away(&mut self, deed: &str) {
        self.seen.loose.retain(|one| one.id != deed);
        for item in &mut self.items {
            item.may.retain(|one| one.id != deed);
        }
    }

    pub(crate) fn stop(&mut self, now: DateTime<Utc>) {
        if self.seen.stage.is_open() {
            self.seen.end(Stage::Stopped, now);
        }
        self.drop_unfinished();
    }

    /// Items without a suggestion say nothing, and their texts need not stay.
    fn drop_unfinished(&mut self) {
        (self.items).retain(|item| matches!(item.state, ItemState::Ready | ItemState::Failed));
        self.fresh.clear();
    }

    /// The same for those whose turn did not come. One that is being prepared
    /// still comes to its own.
    fn drop_waiting(&mut self) {
        (self.items).retain(|item| item.state != ItemState::Waiting);
        self.fresh.clear();
    }

    /// The stage at this moment, by the clock alone.
    pub(crate) fn tick(&mut self, now: DateTime<Utc>) {
        let seen = &mut self.seen;
        if seen.stage == Stage::Running && seen.used_up() {
            seen.stage = Stage::Limit;
        }
        if seen.stage.collects() && now >= seen.until {
            // Nobody asked for the workflow as it is now, so nothing more is
            // prepared with it.
            if seen.stage == Stage::Changed {
                self.drop_waiting();
            }
            self.seen.stage = Stage::Comparing;
        } else if seen.stage == Stage::Limit && now >= seen.until {
            self.drop_waiting();
            self.seen.stage = Stage::Comparing;
        }
        if self.seen.stage == Stage::Comparing {
            // Nobody is asked after the end.
            let waits = |item: &&mut Item| item.state == ItemState::Waiting;
            for item in self.items.iter_mut().filter(waits) {
                item.state = ItemState::Failed;
                item.problem = TOO_LATE.into();
            }
        }
        if self.seen.stage == Stage::Comparing && self.is_over(now) {
            self.seen.end(Stage::Done, now);
        }
    }

    /// Nothing more can come by itself.
    fn is_over(&self, now: DateTime<Utc>) -> bool {
        self.items.iter().all(|item| {
            !matches!(
                judge(item, &self.seen, now).verdict,
                Verdict::Preparing | Verdict::Waiting
            )
        })
    }
}

/// The time that the person gave it, from now on.
pub(crate) fn until(plan: &Plan, now: DateTime<Utc>) -> DateTime<Utc> {
    now + Duration::days(i64::from(plan.days))
}

impl Plan {
    /// What this workflow gets of the new things that are watched here.
    pub(crate) fn takes(&self, workflow: &crate::workflow::Workflow) -> Takes {
        let is = |kind| self.watcher.as_ref().is_some_and(|one| one.kind == kind);
        Takes {
            contents: is(WatcherKind::FolderChanged) && !crate::lookout::names_only(workflow),
            attached: is(WatcherKind::NewMail)
                && crate::scheduler::workflow_consumes_input(workflow, "mailFiles"),
        }
    }

    /// Within the limits that hold for everyone. It always has an end.
    pub(crate) fn normalize(&mut self) {
        self.days = self.days.clamp(1, MAX_DAYS);
        self.wait_hours = self.wait_hours.clamp(1, MAX_WAIT_HOURS);
        self.max_attempts = self.max_attempts.clamp(1, MAX_ATTEMPTS);
        self.max_usd = self.max_usd.filter(|usd| usd.is_finite() && *usd > 0.0);
        let folder = |text: &mut Option<String>| {
            let clean = text.take().map(|text| {
                let path = crate::paths::with_slashes(std::path::Path::new(text.trim()));
                match path.trim_end_matches('/') {
                    "" if !path.is_empty() => "/".to_string(),
                    clean => clean.to_string(),
                }
            });
            *text = clean.filter(|text| !text.is_empty());
        };
        folder(&mut self.compare.folder);
        folder(&mut self.compare.table);
        self.paste = self.paste.take().filter(|name| !name.trim().is_empty());
        if let Some(watcher) = &mut self.watcher {
            watcher.workflow_id.clone_from(&self.workflow_id);
            // It is only a description, so nothing can start it.
            watcher.enabled = false;
            watcher.more = false;
            watcher.start_with_newest = false;
            watcher.approved_risks.clear();
            watcher.last_checked_at = None;
            watcher.last_result = None;
            watcher.normalize();
        }
    }
}

#[cfg(all(test, unix))]
#[path = "alongside/tests.rs"]
mod tests;
