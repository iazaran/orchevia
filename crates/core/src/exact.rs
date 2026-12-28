//! An approval that shows exactly what happens next (v1.2.0).
//!
//! Before it asks, Orchevia prepares what the steps after it are about to
//! send: where it goes, as whom, and the finished words. The person can change
//! the words. Their yes stands for this text and nothing else: the step sends
//! it as it is, without asking an AI again.
//!
//! Right before that, everything is looked at once more. When the pull request
//! got a new commit, a file is not as it was read, somebody else would get it,
//! or the yes is too old, nothing is sent and the approval asks again.
//!
//! This part holds the rules and what is kept. `engine/exact.rs` prepares the
//! actions.

use crate::actions::{digest, Kind};
use crate::db::StoredNodeResult;
use crate::fact_check::{Allow, Allowed, Evidence, NotReady, TextCheck};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;

/// How long a yes counts.
pub const VALID_HOURS: i64 = 24;
/// The longest text that a person can put in.
const MAX_TEXT: usize = 100_000;
/// The longest reason for letting something through.
const MAX_NOTE: usize = 2_000;
const LOOK_AGAIN: &str =
    "What will be sent changed since you opened this. Look at it again, then decide.";
/// A larger file is only recognised by its size and time.
const MAX_READ: u64 = 32 * 1024 * 1024;

/// One value of an app's tool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    pub value: String,
}

/// What a look says about an earlier try.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Found {
    There,
    NotThere,
    NobodyKnows,
    /// Once more changes nothing when it is there already.
    Harmless,
    /// Another run does it right now.
    AtWork,
}

/// An earlier try of an action that got no answer. Mirrored by `EarlierTry` in
/// `src/lib/exact.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Earlier {
    /// Its line in the record.
    pub line: i64,
    pub found: Found,
    /// Who it was for, when the action has several receivers.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub target: String,
    /// Why nobody can tell, in words.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub why: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub url: String,
}

impl Earlier {
    /// Whether the step would stop because of it.
    pub(crate) fn holds(&self) -> bool {
        matches!(self.found, Found::NobodyKnows | Found::AtWork)
    }
}

/// One action as it will happen. Mirrored by `PlannedAction` in
/// `src/lib/exact.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Planned {
    pub node_id: String,
    pub step: String,
    pub kind: Kind,
    /// "Comment on pull request 42".
    pub does: String,
    /// Where it goes, in words.
    pub target: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub target_url: String,
    /// What must still be the same when it is sent.
    pub place: String,
    /// As whom, in words.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub account: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<Field>,
    /// Whether the person can change the words.
    pub editable: bool,
    /// The person changed them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    /// Then this names the words before that.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub was: String,
    /// The words as the step made them, so that a correction can become a check.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub before: String,
    /// The text must stay valid JSON.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub json: bool,
    /// The most characters that the text can have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub most: Option<usize>,
    /// The version that it is about, such as a commit.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub revision: String,
    /// `open`, `closed` or `merged`, for what can be over.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub standing: String,
    /// What the service cannot promise, in words.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub limits: Vec<String>,
    /// It only happens when the run takes that way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only_if: Option<String>,
    /// An earlier try did it already, so it is not done again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    /// The lines in the record of earlier tries that did it with other words. A
    /// yes means one more beside these, and says nothing about any other.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub second: Vec<i64>,
    /// What became of earlier tries that got no answer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub earlier: Vec<Earlier>,
    /// The facts in these words, compared with the sources (`fact_check.rs`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checks: Vec<TextCheck>,
}

impl Planned {
    pub(crate) fn new(kind: Kind) -> Self {
        Self {
            node_id: String::new(),
            step: String::new(),
            kind,
            does: String::new(),
            target: String::new(),
            target_url: String::new(),
            place: String::new(),
            account: String::new(),
            title: None,
            content: String::new(),
            fields: Vec::new(),
            editable: true,
            edited: false,
            was: String::new(),
            before: String::new(),
            json: false,
            most: None,
            revision: String::new(),
            standing: String::new(),
            limits: Vec::new(),
            only_if: None,
            done: false,
            second: Vec::new(),
            earlier: Vec::new(),
            checks: Vec::new(),
        }
    }

    /// Everything that somebody will read, as one text. A value that is only a
    /// number or a word needs its name to mean something. Mirrored by
    /// `outgoingParts` in `src/lib/fact-check.ts`.
    pub(crate) fn outgoing(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        parts.extend(self.title.clone().filter(|title| !title.trim().is_empty()));
        if self.fields.is_empty() {
            let values = self.json.then(|| serde_json::from_str(&self.content).ok());
            match values.flatten() {
                Some(value) => values_in("", &value, &mut parts),
                None => parts.push(self.content.clone()),
            }
        }
        for field in &self.fields {
            parts.push(with_name(&field.name, &field.value));
        }
        parts.join("\n\n")
    }

    /// The words as one text: the content, or every value with its name. For
    /// people: two actions with other values can read alike.
    pub(crate) fn words(&self) -> String {
        if self.fields.is_empty() {
            return self.content.clone();
        }
        let lines: Vec<String> = (self.fields.iter())
            .map(|field| format!("{}: {}", field.name, field.value))
            .collect();
        lines.join("\n")
    }

    /// A name for the words that the step itself made.
    pub(crate) fn made(&self) -> String {
        if self.was.is_empty() {
            let mut parts = vec![self.title.as_deref().unwrap_or(""), &self.content];
            for field in &self.fields {
                parts.extend([field.name.as_str(), field.value.as_str()]);
            }
            digest(&parts)
        } else {
            self.was.clone()
        }
    }
}

fn with_name(name: &str, value: &str) -> String {
    if name.is_empty() || value.trim().contains(char::is_whitespace) {
        value.to_string()
    } else {
        format!("{name}: {value}")
    }
}

/// The texts and numbers in JSON, as a person reads them.
fn values_in(name: &str, value: &serde_json::Value, into: &mut Vec<String>) {
    match value {
        serde_json::Value::String(text) => into.push(with_name(name, text)),
        serde_json::Value::Number(number) => into.push(with_name(name, &number.to_string())),
        serde_json::Value::Array(items) => {
            items.iter().for_each(|item| values_in(name, item, into));
        }
        serde_json::Value::Object(items) => {
            items
                .iter()
                .for_each(|(name, item)| values_in(name, item, into));
        }
        _ => {}
    }
}

/// A step after the approval that cannot be shown exactly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Later {
    pub node_id: String,
    pub step: String,
    pub why: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SourceKind {
    Commit,
    File,
}

/// Something that a step read, in the version that it saw.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub kind: SourceKind,
    /// "Pull request 42" or the name of the file.
    pub name: String,
    /// The address or the path.
    pub place: String,
    /// The commit, or a fingerprint of the file.
    pub version: String,
}

/// A source with what it is now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    #[serde(flatten)]
    pub source: Source,
    /// The step that read it; empty for what the run began with.
    pub node_id: String,
    pub step: String,
    /// What it is now. `None`: it could not be looked at.
    pub now: Option<String>,
}

impl Checked {
    pub fn changed(&self) -> bool {
        self.now
            .as_ref()
            .is_some_and(|now| *now != self.source.version)
    }
}

/// The steps that run again when the person wants the new version checked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Again {
    /// Where it starts again.
    pub node_ids: Vec<String>,
    /// What runs again before the approval, by name.
    pub steps: Vec<String>,
    /// How many of them ask an AI.
    pub ai_steps: usize,
}

/// What an exact approval shows. Mirrored by `ExactApproval`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exact {
    pub actions: Vec<Planned>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Checked>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub later: Vec<Later>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub again: Option<Again>,
    /// Why nothing can be approved now, in words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
    /// Why an earlier yes did not count any more.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    /// Why this cannot go out as it is, for the lists of what waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_ready: Option<NotReady>,
    /// A name for all of it, so that a yes is for what the person saw.
    pub seen: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decided_at: Option<DateTime<Utc>>,
}

/// A value that a person changed. Two can have the same name, so the place in
/// the list says which one it is. An older page does not send that.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldEdit {
    pub name: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<usize>,
}

/// The words that a person changed in one action.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Edit {
    pub node_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub fields: Option<Vec<FieldEdit>>,
}

/// What a person decided while looking at one exact version.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Reviewed {
    /// The name of what they saw.
    pub seen: String,
    #[serde(default)]
    pub edits: Vec<Edit>,
    /// What they let through although no source says it.
    #[serde(default)]
    pub allow: Vec<Allow>,
}

/// Whether this approval shows the exact actions.
pub fn is_exact(node: &Node) -> bool {
    node.kind == NodeKind::Approval && node.config.exact == Some(true)
}

pub(crate) fn has_exact(workflow: &Workflow) -> bool {
    workflow.nodes.iter().any(is_exact)
}

impl Exact {
    /// Give it its name, after everything else is filled in.
    pub(crate) fn named(mut self) -> Self {
        let mut plain = self.clone();
        plain.seen = String::new();
        plain.notice = None;
        plain.again = None;
        // A new file that changes no answer is no news.
        for check in plain.actions.iter_mut().flat_map(|one| &mut one.checks) {
            check.evidence = String::new();
        }
        self.seen = digest(&[&serde_json::to_string(&plain).unwrap_or_default()]);
        self
    }

    fn checks(&self) -> impl Iterator<Item = &TextCheck> {
        self.actions.iter().flat_map(|action| &action.checks)
    }

    /// The source that takes back what a text says, when nobody allowed it.
    pub(crate) fn taken_back(&self) -> Option<&crate::claims::TakenBack> {
        self.checks().find_map(|check| {
            let back = check.report.taken_back.as_ref()?;
            let open = check.open();
            open.iter().any(|one| one.key == back.key).then_some(back)
        })
    }

    pub(crate) fn why_not_ready(&self) -> Option<NotReady> {
        if let Some(back) = self.taken_back() {
            return Some(NotReady {
                why: back.why.clone(),
                passage: Some(back.passage.clone()),
            });
        }
        if let Some(why) = &self.blocked {
            return Some(NotReady {
                why: why.clone(),
                passage: None,
            });
        }
        self.checks()
            .find_map(|check| crate::fact_check::why_not(&check.report, &check.open()))
    }

    pub(crate) fn changed_source(&self) -> Option<&Checked> {
        self.sources.iter().find(|source| source.changed())
    }
}

fn short(version: &str) -> &str {
    version.get(..7).unwrap_or(version)
}

/// Why something that was read is over, in words.
pub(crate) fn why_changed(source: &Checked) -> String {
    let name = &source.source.name;
    match (source.source.kind, source.now.as_deref()) {
        (SourceKind::Commit, Some(now)) => format!(
            "{name} has a new commit since it was read: {} is now {}.",
            short(&source.source.version),
            short(now)
        ),
        (SourceKind::File, Some("")) => format!("{name} is not there any more."),
        _ => format!("{name} was changed since it was read."),
    }
}

/// The question of an exact approval, as its row keeps it.
pub(crate) fn exact_in(metadata: &str) -> Option<Exact> {
    let about: serde_json::Value = serde_json::from_str(metadata).ok()?;
    serde_json::from_value(about.get("exact")?.clone()).ok()
}

/// What the yes of a person stands for, or why it does not count.
pub(crate) fn decide(
    mut exact: Exact,
    reviewed: Option<&Reviewed>,
    now: DateTime<Utc>,
    kept: Kept,
) -> Result<Exact, String> {
    let Some(reviewed) = reviewed else {
        return Err("This approval shows the exact text that is sent, and this version of the page cannot show it. Update Orchevia here, or decide on the computer.".into());
    };
    if reviewed.seen != exact.seen {
        return Err(LOOK_AGAIN.into());
    }
    if let Some(blocked) = &exact.blocked {
        return Err(blocked.clone());
    }
    for Planned { step, earlier, .. } in &exact.actions {
        // The step would only stop.
        if earlier.iter().any(|one| one.found == Found::AtWork) {
            return Err(format!(
                "Another run is doing “{step}” right now. Wait until it is finished, then look again."
            ));
        }
        if earlier.iter().any(Earlier::holds) {
            return Err(format!(
                "Nobody can tell yet whether an earlier try already did “{step}”. Say whether it is there, then look again."
            ));
        }
    }
    // The person typed it before somebody saw that this is there already.
    let done = exact.actions.iter().filter(|action| action.done);
    let done: HashSet<String> = done.map(|action| action.node_id.clone()).collect();
    for edit in &reviewed.edits {
        if done.contains(&edit.node_id) {
            continue;
        }
        let action = exact
            .actions
            .iter_mut()
            .find(|action| action.node_id == edit.node_id)
            .ok_or("One of the changed texts belongs to no action of this approval.")?;
        if change(action, edit)? {
            check_again(action, kept)?;
        }
    }
    for allow in &reviewed.allow {
        if done.contains(&allow.node_id) {
            continue;
        }
        let known = |action: &&mut Planned| action.node_id == allow.node_id;
        let action = exact.actions.iter_mut().find(known);
        let checks = action.into_iter().flat_map(|action| &mut action.checks);
        let mut found = checks.filter_map(|check| {
            let is_its = allow.check.is_empty() || allow.check == check.node_id;
            let mut open = check.open().into_iter().filter(|_| is_its);
            Some((open.find(|one| one.key == allow.key)?, check))
        });
        let (problem, check) = (found.next())
            .ok_or("You allowed something that this text does not say. Look at it again.")?;
        if found.next().is_some() {
            return Err(format!(
                "Several checks stop “{}”, and each one needs its own reason. Load this page again, then decide.",
                problem.words
            ));
        }
        let note = allow.note.trim();
        if note.is_empty() {
            return Err(format!(
                "Write why “{}” may go out although it is not supported.",
                problem.words
            ));
        }
        check.allowed.push(Allowed {
            key: problem.key,
            words: problem.words,
            why: problem.why,
            note: note.chars().take(MAX_NOTE).collect(),
        });
    }
    let open = (exact.actions.iter().filter(|action| !action.done)).find_map(|action| {
        let checks = action.checks.iter();
        let mut open =
            checks.filter_map(|check| crate::fact_check::why_not(&check.report, &check.open()));
        Some((action, open.next()?))
    });
    if let Some((action, open)) = open {
        return Err(format!(
            "The text for “{}” is not ready. {} Change the words, or allow it this one time and write why.",
            action.step, open.why
        ));
    }
    exact.notice = None;
    exact.again = None;
    exact.not_ready = None;
    exact.decided_at = Some(now);
    Ok(exact)
}

/// Gives back what a check compared its text with, by the step and the name.
pub(crate) type Kept<'a> = &'a dyn Fn(&TextCheck) -> Option<Evidence>;

/// Compare the changed words with the same sources that the person sees.
pub(crate) fn check_again(action: &mut Planned, kept: Kept) -> Result<(), String> {
    let words = action.outgoing();
    for check in &mut action.checks {
        let evidence = kept(check).ok_or_else(|| {
            format!(
                "The sources of “{}” are not kept any more. Look again, then decide.",
                check.step
            )
        })?;
        check.report = evidence.check(&words);
        check.allowed.clear();
    }
    Ok(())
}

/// Which value of an action a change is about. Mirrored by `placeOf` in
/// `src/lib/exact.ts`.
fn place_of(action: &Planned, edit: &FieldEdit) -> Result<usize, String> {
    let step = &action.step;
    let fields = action.fields.iter().enumerate();
    let same = fields.filter(|(_, field)| field.name == edit.name);
    let same: Vec<usize> = same.map(|(at, _)| at).collect();
    match (edit.at, same.as_slice()) {
        (_, []) => Err(format!("“{step}” has no value {}.", edit.name)),
        (Some(at), _) if same.contains(&at) => Ok(at),
        (Some(_), _) => Err(LOOK_AGAIN.into()),
        (None, [at]) => Ok(*at),
        (None, _) => Err(format!("“{step}” has more than one value “{}”, and this version of the page does not say which one you changed. Update Orchevia here, or decide on the computer.", edit.name)),
    }
}

/// A title of a message. Services refuse or cut longer ones.
pub(crate) const MAX_MESSAGE_TITLE: usize = 150;

/// Put in the words of the person. Whether that changed anything.
pub(crate) fn change(action: &mut Planned, edit: &Edit) -> Result<bool, String> {
    let before = action.clone();
    let most = before.most.unwrap_or(MAX_TEXT).min(MAX_TEXT);
    let too_long = |text: &str| {
        (text.chars().count() > most).then(|| {
            format!(
                "The text for “{}” is too long. It can have {most} characters.",
                before.step
            )
        })
    };
    let new = |text: &str, old: &str| (text != old).then(|| text.to_string());
    if let Some(content) = edit
        .content
        .as_deref()
        .and_then(|t| new(t, &before.content))
    {
        if content.trim().is_empty() {
            return Err(format!(
                "The text for “{}” is empty. Write what to send, or reject it.",
                before.step
            ));
        }
        if let Some(problem) = too_long(&content) {
            return Err(problem);
        }
        if before.json && serde_json::from_str::<serde_json::Value>(&content).is_err() {
            return Err(format!(
                "The text for “{}” is not valid JSON any more. Check the quotes and brackets.",
                before.step
            ));
        }
        action.content = content;
    }
    if let (Some(title), Some(old)) = (&edit.title, &before.title) {
        if title != old {
            if title.trim().is_empty() {
                return Err(format!("The title for “{}” is empty.", before.step));
            }
            if let Some(problem) = too_long(title) {
                return Err(problem);
            }
            let message = before.kind == crate::actions::Kind::Message;
            if message && title.chars().count() > MAX_MESSAGE_TITLE {
                return Err(format!(
                    "The title for “{}” is too long. It can have {MAX_MESSAGE_TITLE} characters.",
                    before.step
                ));
            }
            action.title = Some(title.split_whitespace().collect::<Vec<_>>().join(" "));
        }
    }
    for field in edit.fields.iter().flatten() {
        let at = place_of(action, field)?;
        let old = &mut action.fields[at];
        if let Some(problem) = too_long(&field.value) {
            return Err(problem);
        }
        if field.value != old.value {
            let place = &before.place;
            let wrong = crate::business::changed_problem(place, &field.name, &field.value);
            if let Some(problem) = wrong {
                return Err(format!("“{}”: {problem}", before.step));
            }
        }
        old.value.clone_from(&field.value);
    }
    if *action != before {
        if !before.editable {
            return Err(format!(
                "The text of “{}” cannot be changed here. Reject it and change the step.",
                before.step
            ));
        }
        action.edited = true;
        action.was = before.made();
        if before.before.is_empty() {
            action.before = before.words();
        }
        return Ok(true);
    }
    Ok(false)
}

/// The words that an edit would put into an action, without those that are
/// there already. One that cannot be made puts in nothing.
pub(crate) fn new_words(action: &Planned, edit: &Edit) -> Vec<String> {
    let mut after = action.clone();
    if !matches!(change(&mut after, edit), Ok(true)) {
        return Vec::new();
    }
    let fields = after.fields.into_iter().zip(&action.fields);
    let fields = fields.filter(|(now, before)| now.value != before.value);
    let title = after.title.filter(|now| Some(now) != action.title.as_ref());
    (Some(after.content).filter(|now| *now != action.content))
        .into_iter()
        .chain(title)
        .chain(fields.map(|(now, _)| now.value))
        .collect()
}

/// An action that the person said yes to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Approved {
    /// The step that asked, and the row of its answer.
    pub approval: String,
    pub row: i64,
    pub at: DateTime<Utc>,
    pub action: Planned,
    /// What it was made from, as it was then.
    pub sources: Vec<Checked>,
}

/// Whether a step of a run was part of an exact approval.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Standing {
    /// No exact approval showed it.
    Free,
    Approved(Box<Approved>),
    /// The yes of this step was for one time, and that one is over.
    Used(String),
}

/// What the person last said about this step, in the order of the run.
pub(crate) fn standing(rows: &[StoredNodeResult], node_id: &str) -> Standing {
    let after = crate::run_controls::superseded_by_corrections(rows);
    let current = |row: &&StoredNodeResult| after.get(&row.node_id).is_none_or(|at| row.id > *at);
    let found = rows
        .iter()
        .filter(|row| row.status == "approved")
        .filter(current)
        .rev()
        .find_map(|row| {
            let exact = exact_in(&row.structured_json)?;
            let at = exact.decided_at.or(row.finished_at)?;
            let action = exact.actions.into_iter().find(|a| a.node_id == node_id)?;
            Some(Approved {
                approval: row.node_id.clone(),
                row: row.id,
                at,
                action,
                sources: exact.sources,
            })
        });
    let Some(found) = found else {
        return Standing::Free;
    };
    let used = rows
        .iter()
        .any(|row| row.node_id == node_id && row.id > found.row && row.status == "succeeded");
    if used {
        return Standing::Used(found.approval);
    }
    Standing::Approved(Box::new(found))
}

/// Why a yes does not count for the action as it would happen now.
pub(crate) fn no_longer(
    approved: &Approved,
    now: &Planned,
    sources: &[Checked],
    time: DateTime<Utc>,
) -> Option<String> {
    let then = &approved.action;
    if time - approved.at > Duration::hours(VALID_HOURS) || approved.at - time > Duration::hours(1)
    {
        return Some(format!(
            "Your yes is older than {VALID_HOURS} hours, so it does not count any more."
        ));
    }
    if let Some(source) = sources.iter().find(|source| source.changed()) {
        return Some(why_changed(source));
    }
    if then.revision != now.revision {
        return Some(match then.kind {
            Kind::Comment | Kind::PullRequest | Kind::Program => format!(
                "{} has a new commit since you looked at it: {} is now {}.",
                then.target,
                short(&then.revision),
                short(&now.revision)
            ),
            _ => format!("{} was changed since you looked at it.", then.target),
        });
    }
    if then.standing != now.standing {
        return Some(format!(
            "{} was {} when you looked at it, and is {} now.",
            then.target, then.standing, now.standing
        ));
    }
    if then.account != now.account {
        return Some(format!(
            "“{}” would now run as {} instead of {}.",
            then.step,
            if now.account.is_empty() {
                "somebody else"
            } else {
                &now.account
            },
            then.account
        ));
    }
    if then.place != now.place {
        return Some(if then.target == now.target {
            format!("Where “{}” goes was changed after your yes.", then.step)
        } else {
            format!(
                "“{}” would now go to {} instead of {}.",
                then.step, now.target, then.target
            )
        });
    }
    None
}

/// A file as it is now: its size and content, or its size and time when it is
/// large. Empty when it is not there.
pub(crate) fn fingerprint(path: &Path) -> String {
    let Ok(meta) = std::fs::metadata(path) else {
        return String::new();
    };
    if !meta.is_file() {
        return String::new();
    }
    let size = meta.len();
    if size > MAX_READ {
        let changed = meta.modified().ok();
        let changed = changed.and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok());
        return format!("{size}:{}", changed.map_or(0, |at| at.as_nanos()));
    }
    match std::fs::read(path) {
        Ok(bytes) => format!("{size}:{}", crate::actions::digest_bytes(&bytes)),
        Err(_) => String::new(),
    }
}

pub(crate) fn file_source(path: &Path) -> Option<Source> {
    let version = fingerprint(path);
    (!version.is_empty()).then(|| Source {
        kind: SourceKind::File,
        name: path
            .file_name()
            .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
        place: crate::paths::with_slashes(path),
        version,
    })
}

/// Something that a step read, with the row that says so.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Seen {
    pub node_id: String,
    pub row: i64,
    pub source: Source,
}

/// What the current results of these steps were made from.
pub(crate) fn sources_of(
    workflow: &Workflow,
    rows: &[StoredNodeResult],
    before: impl Fn(&str) -> bool,
) -> Vec<Seen> {
    let after = crate::run_controls::superseded_by_corrections(rows);
    let mut latest: std::collections::BTreeMap<&str, &StoredNodeResult> =
        std::collections::BTreeMap::new();
    for row in rows {
        if before(&row.node_id)
            && row.status == "succeeded"
            && after.get(&row.node_id).is_none_or(|at| row.id > *at)
        {
            latest.insert(&row.node_id, row);
        }
    }
    let mut found: Vec<Seen> = Vec::new();
    for node in &workflow.nodes {
        let Some(row) = latest.get(node.id.as_str()) else {
            continue;
        };
        let about: serde_json::Value =
            serde_json::from_str(&row.structured_json).unwrap_or_default();
        let read: Vec<Source> =
            serde_json::from_value(about["sources"].clone()).unwrap_or_default();
        found.extend(read.into_iter().map(|source| Seen {
            node_id: node.id.clone(),
            row: row.id,
            source,
        }));
    }
    found
}

#[cfg(test)]
#[path = "exact_tests.rs"]
mod tests;
