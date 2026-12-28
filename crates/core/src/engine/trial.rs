//! Goes through a workflow with the values and answers of past work. What an
//! example, a trial and a verdict are is in `examples.rs`.

use super::*;
use crate::examples::{
    self, Act, Allowed, Answer, Case, Contender, Example, Outcome, Trial, TrialRun, TrialState,
    Untested, Work,
};
use crate::rehearsal::Reason;
use crate::run_controls::FixtureResult;
use crate::workflow::Workflow;
use chrono::Utc;
use sha2::{Digest, Sha256};

/// Examples that ask an AI at the same time.
const LANES: usize = 3;
/// The longest text that is compared.
const MAX_TEXT: usize = 200_000;

/// Settings of a step that say how it runs, not what it does.
const MANNERS: &[&str] = &[
    "agentProfileId",
    "agentRole",
    "askQuestions",
    "checks",
    "contextMaxChars",
    "contextRefs",
    "exact",
    "extendOnOutput",
    "includeMemory",
    "inputRefs",
    "language",
    "maxQuestionRounds",
    "maxSubagents",
    "maxToolCalls",
    "maxVisits",
    "onlyReads",
    "publishes",
    "retry",
    "secondOpinion",
    "sessionGroup",
    "sessionMaxTurns",
    "staysLocal",
    "timeoutSecs",
];

/// Every text of a setting with the values of the run in it.
fn filled(value: &mut serde_json::Value, vars: &HashMap<String, String>) {
    match value {
        serde_json::Value::String(text) => {
            *text = crate::prompt::render_prompt_lenient(text, vars);
        }
        serde_json::Value::Array(all) => all.iter_mut().for_each(|one| filled(one, vars)),
        serde_json::Value::Object(all) => all.values_mut().for_each(|one| filled(one, vars)),
        _ => {}
    }
}

/// What a step asks, as a name. Two steps with the same one get the same
/// answer, whatever they are called and wherever they stand.
fn question(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    rows: &[StoredNodeResult],
    who: Who<'_>,
) -> String {
    let mut parts = parts_of(db, task, vars, rows, who);
    if let Some(setting) = crate::second_opinion::on(&task.node) {
        // Other AIs can lead to another answer.
        let by: Vec<_> = (setting.by.iter())
            .map(|id| who.ai(db, id, |then| then.checked_by(id)))
            .collect();
        parts["opinions"] = serde_json::json!([by, setting.rounds(), setting.when_open()]);
    }
    name_of(&parts)
}

/// The same for the AI that writes the answer, whoever checks it. `writer` is
/// not always the one that the step names (`second_choice.rs`).
pub(super) fn first_question(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    rows: &[StoredNodeResult],
    writer: &str,
) -> String {
    name_of(&parts_of(db, task, vars, rows, Who::By(writer)))
}

/// Beside an answer: which AI gave it, with the settings that it had then.
pub(crate) const AI: &str = "askedAi";
/// How the note of a started workflow begins when its answers are not all of the
/// AIs as they are set now.
pub(crate) const MIXED: &str = "mixed";

/// An AI as a name, without what only says how it is called.
pub(crate) fn mark_of(profile: &AgentProfile) -> String {
    let mut ai = serde_json::to_value(profile).unwrap_or_default();
    if let Some(all) = ai.as_object_mut() {
        for name in [
            "id",
            "name",
            "bestFor",
            "role",
            "defaultTimeoutSecs",
            "secondChoice",
        ] {
            all.remove(name);
        }
    }
    name_of(&ai)
}

/// Whose answer a question is about.
#[derive(Clone, Copy)]
enum Who<'a> {
    /// The AIs of the step as they are set now.
    Now,
    /// This one in the place of the first, as it is set now.
    By(&'a str),
    /// Those that gave an answer of an earlier run.
    Then(Then<'a>),
}

/// An answer, among the rows of its run.
#[derive(Clone, Copy)]
struct Then<'a> {
    row: &'a StoredNodeResult,
    all: &'a [StoredNodeResult],
    began: chrono::DateTime<Utc>,
}

impl Then<'_> {
    fn noted(&self) -> Option<String> {
        about(self.row)[AI].as_str().map(Into::into)
    }

    /// The one of another AI that checked this answer.
    fn checked_by(&self, id: &str) -> Option<String> {
        let marks = opinions_before(self.all, self.row).map(about);
        let mut marks = marks.map(|about| about[crate::second_opinion::KEY].clone());
        let own = marks.find(|mark| mark["by"] == id && mark[AI].is_string());
        own.and_then(|mark| mark[AI].as_str().map(Into::into))
    }
}

impl<'a> Who<'a> {
    /// The AI that wrote the answer. Another one than the step names can have
    /// done it.
    fn writer(self, node: &Node) -> String {
        let stood_in = match self {
            Self::Now => None,
            Self::By(id) => Some(id.to_string()),
            Self::Then(then) => {
                let mark = crate::no_answer::stood_in(&about(then.row));
                mark.map(|mark| mark.by.id)
            }
        };
        let own = || node.config.agent_profile_id.clone().unwrap_or_default();
        stood_in.unwrap_or_else(own)
    }

    fn ai(
        self,
        db: &SqliteDb,
        id: &str,
        noted: impl Fn(&Then<'a>) -> Option<String>,
    ) -> serde_json::Value {
        if let Self::Then(then) = self {
            if let Some(ai) = noted(&then) {
                return ai.into();
            }
            // A run of before did not note it. Its AI is the one of now only
            // when nobody changed that one since. The steps of a file name no
            // AI yet, and its answers count until the person chooses one. What
            // was taken over from an earlier run is older than this one.
            let changed = db.agent_changed_at(id).ok().flatten();
            let since =
                |changed: chrono::DateTime<Utc>| changed <= then.began && is_own(db, then.row);
            let known = id.is_empty() || changed.is_some_and(since);
            if !known {
                return serde_json::json!(["unknown", then.row.id]);
            }
        }
        let profile = db.get_effective_agent_profile(id).ok().flatten();
        profile.map_or(serde_json::Value::Null, |one| mark_of(&one).into())
    }
}

fn name_of(parts: &serde_json::Value) -> String {
    let mut hash = Sha256::new();
    hash.update(parts.to_string().as_bytes());
    (hash.finalize()[..16].iter())
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn parts_of(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    rows: &[StoredNodeResult],
    who: Who<'_>,
) -> serde_json::Value {
    let node = &task.node;
    let mut vars = vars.clone();
    // Every run has another one.
    vars.insert("run.id".into(), "run".into());
    let mut config = serde_json::to_value(&node.config).unwrap_or_default();
    if let Some(all) = config.as_object_mut() {
        all.retain(|name, _| !MANNERS.contains(&name.as_str()));
    }
    filled(&mut config, &vars);
    let folder = command_working_dir(task).map(str::to_string);
    let mut parts = serde_json::json!({ "kind": node.kind, "config": config, "folder": folder });
    if node.kind == NodeKind::Agent {
        let id = who.writer(node);
        let profile = db.get_effective_agent_profile(&id).ok().flatten();
        let prompt = node.config.prompt.as_deref().unwrap_or("");
        let prompt = crate::prompt::render_prompt_lenient(prompt, &vars);
        let whole = crate::prompt::compose_agent_context(
            &prompt,
            &node.config.context_refs,
            node.config.context_max_chars,
            rows,
            &task.origins,
        );
        let memory = (node.config.include_memory != Some(false))
            .then_some(task.execution.memory.as_ref())
            .flatten()
            .map(|memory| memory.text.clone());
        parts["ai"] = who.ai(db, &id, Then::noted);
        parts["prompt"] = serde_json::json!(whole.unwrap_or(prompt));
        parts["memory"] = serde_json::json!(memory);
        parts["last"] = serde_json::json!(task.final_step);
        if let Some(language) = task.language(db) {
            // The languages that it answers come from the texts above.
            parts["language"] = serde_json::json!(language.section(&[]).0);
        }
        // An answer can be tested against the other checks as it is.
        let told: Vec<_> = (crate::checks::on(node).into_iter())
            .filter(|check| !crate::checks::is_tested(check))
            .collect();
        if !told.is_empty() {
            parts["told"] = serde_json::json!(crate::checks::section(&told));
        }
        // With "Person 1" in its text an AI can answer something else.
        let privacy = task.privacy(db);
        let outside = profile.is_some_and(|ai| !crate::private_mode::provider(&ai).here);
        if privacy.hides() && outside {
            parts["shown"] = serde_json::json!(privacy.shown);
        }
    }
    if matches!(node.kind, NodeKind::Git | NodeKind::GitHub) {
        // What the step leaves empty comes from the workflow, such as the branch.
        parts["target"] = serde_json::json!(rehearse::target(db, task, &vars));
    }
    if let Some(id) = crate::nested::target(node) {
        let ais = match &who {
            // Also without any AI, what was taken over can be of another workflow.
            Who::Then(then) => (then.noted())
                .or_else(|| (!is_own(db, then.row)).then(|| format!("{MIXED} {}", then.row.id))),
            _ => None,
        };
        let below = below(db, &task.run_id);
        let ais = ais.unwrap_or_else(|| asked(db, &below, who));
        parts["below"] = serde_json::json!([id, below, ais]);
    }
    parts
}

/// The workflows that a run can start, with those below them: a change anywhere
/// can change what comes out.
fn below(db: &SqliteDb, run_id: &str) -> std::collections::BTreeMap<String, Workflow> {
    let kept = db
        .first_run(run_id)
        .and_then(|first| db.nested_definitions(&first));
    kept.unwrap_or_default().into_iter().collect()
}

/// Their AIs, with those that check an answer or can stand in for another one.
fn ais_of(
    db: &SqliteDb,
    below: &std::collections::BTreeMap<String, Workflow>,
) -> std::collections::BTreeSet<String> {
    let steps = below.values().flat_map(|one| &one.nodes);
    let mut ais: std::collections::BTreeSet<String> = steps
        .filter(|step| step.kind == NodeKind::Agent)
        .flat_map(|step| {
            // Those that check an answer can change it too.
            let checks = crate::second_opinion::on(step).map(|setting| setting.by.clone());
            let own = step.config.agent_profile_id.clone();
            own.into_iter().chain(checks.unwrap_or_default())
        })
        .collect();
    let seconds: Vec<_> = ais.iter().filter_map(|id| second_of(db, id)).collect();
    ais.extend(seconds);
    ais
}

fn second_of(db: &SqliteDb, id: &str) -> Option<String> {
    db.get_agent_profile(id).ok().flatten()?.second_choice
}

/// Their AIs as a name.
fn asked(
    db: &SqliteDb,
    below: &std::collections::BTreeMap<String, Workflow>,
    who: Who<'_>,
) -> String {
    let ais: Vec<_> = (ais_of(db, below).iter())
        .map(|id| serde_json::json!([id, second_of(db, id), who.ai(db, id, |_| None)]))
        .collect();
    name_of(&serde_json::json!(ais))
}

/// The AIs of the workflows below a run as they are set now. A step that starts
/// one of them notes it beside its answer (`AI`).
pub(crate) fn asked_below(db: &SqliteDb, run_id: &str) -> String {
    asked(db, &below(db, run_id), Who::Now)
}

/// The same when a step ends, unless somebody saved one of the AIs since it `began`
/// with this name, also when it is as before again, or something below it was taken
/// over from an earlier run, which can have asked another workflow or another AI.
pub(crate) fn answered_below(
    db: &SqliteDb,
    run_id: &str,
    (began, name): (chrono::DateTime<Utc>, &str),
    items: &[crate::nested::ItemResult],
) -> Option<String> {
    let below = below(db, run_id);
    let is_old = |id: &String| {
        let changed = db.agent_changed_at(id).ok().flatten();
        changed.is_some_and(|changed| changed < began)
    };
    let is_own = |run: &str| is_all_own(db, run);
    let same = ais_of(db, &below).iter().all(is_old)
        && (items.iter()).all(|item| !item.reused && item.run_id.as_deref().is_none_or(is_own));
    let now = asked(db, &below, Who::Now);
    (same && now == name).then_some(now)
}

/// Whether nothing of an answer was taken over from an earlier run, also not in
/// the workflows that it started.
fn is_own(db: &SqliteDb, row: &StoredNodeResult) -> bool {
    let about = about(row);
    let mixed = (about[AI].as_str()).is_some_and(|ais| ais.starts_with(MIXED));
    let items = about["nested"]["results"].as_array();
    about["reusedFrom"].is_null()
        && !mixed
        && items.into_iter().flatten().all(|item| {
            let run = item["runId"].as_str();
            item["reused"] != true && run.is_none_or(|run| is_all_own(db, run))
        })
}

fn is_all_own(db: &SqliteDb, run_id: &str) -> bool {
    let rows = db.list_node_results(run_id).unwrap_or_default();
    !rows.is_empty() && rows.iter().all(|row| is_own(db, row))
}

/// How long an answer took when the AI was asked, in milliseconds.
const TOOK: &str = "tookMs";

/// What the AI steps of a run took, with the answers of then as they were then.
fn work_of(workflow: &Workflow, rows: &[StoredNodeResult]) -> Work {
    let mut work = Work::default();
    // An answer that broke a check cost as much as the one after it.
    // So did the opinions of other AIs. The result after them cost nothing.
    let is_work = |row: &&StoredNodeResult| {
        let part = about(row)[crate::second_opinion::KEY]["part"].is_string();
        is_answer(row)
            || (row.status == "retrying" && !checking::broken_in(row).is_empty())
            || (row.status == "checked" && part)
    };
    for row in rows.iter().filter(is_work) {
        let ai = |node: &Node| node.id == row.node_id && node.kind == NodeKind::Agent;
        let about = about(row);
        if !workflow.nodes.iter().any(ai) || about["rehearsed"].is_object() {
            continue;
        }
        work.answers += usize::from(is_answer(row));
        if crate::second_opinion::is_result(&about) && about.get(TOOK).is_none() {
            continue;
        }
        work.duration_ms += about[TOOK].as_u64().unwrap_or(row.duration_ms);
        let cost = about["agentUsage"]["reported_cost_usd"].as_f64();
        match cost.filter(|cost| cost.is_finite() && *cost >= 0.0) {
            Some(cost) => work.cost_usd += cost,
            None => work.unknown_costs += 1,
        }
    }
    work
}

fn about(row: &StoredNodeResult) -> serde_json::Value {
    serde_json::from_str(&row.structured_json).unwrap_or_default()
}

/// Whether this row is an answer of its step that the run went on with.
fn is_answer(row: &StoredNodeResult) -> bool {
    matches!(row.status.as_str(), "succeeded" | "failed")
}

/// Kinds whose answer comes from outside this run, so an example keeps it.
fn is_kept(kind: NodeKind) -> bool {
    !matches!(
        kind,
        NodeKind::Start
            | NodeKind::End
            | NodeKind::Approval
            | NodeKind::Condition
            | NodeKind::Wait
            | NodeKind::Message
    )
}

/// A step that changes data and also reads files or mails for it. An optional
/// folder that `inputs` leaves empty is nothing to read.
fn reads_more<'a>(node: &Node, inputs: impl IntoIterator<Item = (&'a String, &'a String)>) -> bool {
    use crate::fact_check::{not_given, SourceFrom};
    let check = node.config.data.as_ref().and_then(|change| change.check());
    let Some(check) = check else {
        return false;
    };
    let vars = (inputs.into_iter())
        .map(|(name, value)| (format!("input.{name}"), value.clone()))
        .collect();
    let mut sources = check.sources.iter();
    sources.any(|source| source.from != SourceFrom::Text && !not_given(source, &vars))
}

/// The steps whose results this one uses, among `unknown`.
fn uses(node: &Node, unknown: &HashSet<String>) -> bool {
    if node.kind != NodeKind::Agent {
        return crate::rehearsal::depends(node, unknown);
    }
    let prompt = node.config.prompt.as_deref().unwrap_or("");
    let named = crate::prompt::referenced_variables(prompt);
    let named = (named.iter())
        .filter(|name| !unknown.contains(&crate::rehearsal::known(name)))
        .filter_map(|name| name.strip_prefix("node."));
    named
        .map(|name| name.split('.').next().unwrap_or(name))
        .chain(node.config.context_refs.iter().map(String::as_str))
        .any(|id| unknown.contains(id))
}

/// A step of a trial that is over, or `None` when it is really done now.
pub(super) fn answer(
    db: &SqliteDb,
    task: &TaskInput,
    trial: &TrialRun,
    reason: Option<Reason>,
) -> Option<TaskOutcome> {
    let node = &task.node;
    if matches!(node.kind, NodeKind::Start | NodeKind::End) {
        return None;
    }
    if node.kind == NodeKind::Condition {
        return reason.map(|reason| rehearse::show(db, task, reason));
    }
    let rows = db.list_node_results(&task.run_id).unwrap_or_default();
    let example = db.example(&trial.example_id).ok().flatten();
    if !is_kept(node.kind) {
        let answers = example.map(|example| example.answers).unwrap_or_default();
        if let Some(failed) = failed_then(db, task, trial, &answers, &rows) {
            return Some(stored(db, task, failed, None, &[]));
        }
        return Some(rehearse::show(db, task, reason.unwrap_or(Reason::Sends)));
    }
    if trial.portable {
        let answers = example.map(|example| example.answers).unwrap_or_default();
        return answer_from_file(db, task, &answers, &rows, reason);
    }
    let vars = rehearse::vars_of(db, task).unwrap_or_default();
    let asked = question(db, task, &vars, &rows, Who::Now);
    if let Some(from) = example.as_ref().and_then(|one| one.from_n8n.as_ref()) {
        if node.kind != NodeKind::Data {
            return Some(answer_of_n8n(db, task, from, &rows, reason));
        }
    }
    let target = rehearse::target(db, task, &vars);
    let judge = checking::Judge::of(node, vars, &task.origins);
    let broken = |answer: &Answer| {
        let ok = answer.result.status == "succeeded";
        let judge = judge.as_ref().filter(|_| ok);
        judge.map_or_else(Vec::new, |judge| judge.broken(&answer.result.stdout))
    };
    let expected = example.as_ref().map(|example| example.expected.clone());
    let answers = example.map(|example| example.answers).unwrap_or_default();
    let before = rows.iter().filter(|row| about(row)["asked"] == asked);
    let visit = before.count();
    let found = answers.iter().filter(|one| one.asked == asked).nth(visit);
    let acts = matches!(
        reason,
        Some(Reason::Sends | Reason::Changes | Reason::App | Reason::Waits | Reason::Asks)
    );
    if acts {
        // It did not work then, so the steps after it took the other way.
        if let Some(failed) = found.filter(|one| one.result.status == "failed") {
            if let Some(why) = recording::is_after_others(db, task, &answers, failed) {
                return Some(rehearse::untested(db, task, why));
            }
            return Some(stored(db, task, failed, None, &[]));
        }
        // The answer of then goes with the same words only. A step that just
        // confirms what it did says the same as last time, about the same thing.
        let stand_in = || {
            answers.iter().rfind(|one| {
                let same = one.node_id == node.id && one.target == target;
                target.is_some() && same && one.result.status == "succeeded"
            })
        };
        let found = found.or_else(stand_in);
        let shared = found.and_then(|one| recording::is_after_others(db, task, &answers, one));
        if let Some(why) = shared {
            return Some(rehearse::untested(db, task, why));
        }
        let found = found.map(|one| (&one.result, asked.as_str()));
        let look = match trial.allowed.may_read(&trial.example_id, &node.id) {
            true => rehearse::Look::Now,
            false => rehearse::Look::Not(READ_AGAIN),
        };
        let reason = reason.unwrap_or(Reason::Changes);
        return Some(rehearse::show_with(db, task, reason, found, look));
    }
    if let Some(found) = found {
        let broken = broken(found);
        // An answer that the person corrected then may break a check. The AI
        // writes another one with it, which nobody has seen yet.
        let accepted = expected.is_some_and(|then| has(&then, &found.result.stdout));
        if broken.is_empty() || accepted {
            return Some(stored(db, task, found, judge.as_ref(), &broken));
        }
    }
    let unknown = db
        .get_run_workflow(&task.run_id)
        .ok()
        .flatten()
        .map(|workflow| crate::rehearsal::unknown_answers(&workflow, &rows))
        .unwrap_or_default();
    let (example_id, id) = (&trial.example_id, &node.id);
    let why = if uses(node, &unknown) {
        USES_UNTESTED
    } else {
        match (node.kind, reason) {
            (NodeKind::Data, _) if !reads_more(node, &task.inputs) => return None,
            (NodeKind::Workflow, _) => {
                "It runs another workflow. Test that one with its own examples."
            }
            (NodeKind::Agent, Some(_)) => "This AI cannot be kept from changing things.",
            (NodeKind::Agent, None) if !trial.allowed.may_ask(example_id, id) => ASK_AGAIN,
            (NodeKind::Agent, None)
                if !examples::asked_by(node).all(|ai| is_still(db, trial, ai)) =>
            {
                AI_CHANGED
            }
            (NodeKind::Agent, None) => return None,
            _ if trial.allowed.may_read(example_id, id) => return None,
            _ => READ_AGAIN,
        }
    };
    Some(rehearse::untested(db, task, why))
}

/// A message that could not go out then, when this is the same one. The run went
/// the other way after it, and so does the test.
fn failed_then<'a>(
    db: &SqliteDb,
    task: &TaskInput,
    trial: &TrialRun,
    answers: &'a [Answer],
    rows: &[StoredNodeResult],
) -> Option<&'a Answer> {
    let id = &task.node.id;
    let before = rows.iter().filter(|row| row.node_id == *id);
    let visit = before.filter(|row| is_answer(row)).count();
    let mut own = answers.iter().filter(|one| one.node_id == *id);
    let found = own.nth(visit).filter(|one| one.result.status == "failed")?;
    let vars = rehearse::vars_of(db, task).unwrap_or_default();
    // A file names folders of another computer, so there the step counts.
    let same = trial.portable || found.asked == question(db, task, &vars, rows, Who::Now);
    same.then_some(found)
}

/// Whether an AI is set as it was when the person allowed to ask it.
fn is_still(db: &SqliteDb, trial: &TrialRun, id: &str) -> bool {
    let profile = db.get_effective_agent_profile(id).ok().flatten();
    // One that is gone gets nothing, and its step says so.
    profile.is_none_or(|profile| trial.allowed.is_still(id, &mark_of(&profile)))
}

/// The same right before the AI gets the texts. `None`: this is no test, or it
/// may go on.
pub(super) fn another_ai(task: &TaskInput, id: &str, mark: &str) -> Option<&'static str> {
    let trial = task.execution.trial.as_ref()?;
    (!trial.allowed.is_still(id, mark)).then_some(AI_CHANGED)
}

/// Whether an answer is part of what the person accepted then.
fn has(then: &Outcome, answer: &str) -> bool {
    let answer = answer.trim();
    let texts = then.actions.iter().map(|act| &act.text);
    !answer.is_empty() && texts.chain([&then.text]).any(|text| text.contains(answer))
}

/// The checks of the person that a test broke, with their steps.
fn broken_in(rows: &[StoredNodeResult]) -> Vec<examples::BrokenCheck> {
    let mut found: Vec<examples::BrokenCheck> = Vec::new();
    for row in rows.iter().filter(|row| row.status != "retrying") {
        for one in checking::broken_in(row) {
            let one = examples::BrokenCheck {
                node_id: row.node_id.clone(),
                says: one.says,
            };
            if !found.contains(&one) {
                found.push(one);
            }
        }
    }
    found
}

/// The same by their words.
fn broken_by(rows: &[StoredNodeResult]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for one in broken_in(rows) {
        if !found.contains(&one.says) {
            found.push(one.says);
        }
    }
    found
}

/// A step of an example that came in the file of a routine. The question of its
/// answer named folders and an AI of another computer, so the answer is found
/// by the step and how often it came. Nothing else is asked or read, whatever
/// the file says.
fn answer_from_file(
    db: &SqliteDb,
    task: &TaskInput,
    answers: &[Answer],
    rows: &[StoredNodeResult],
    reason: Option<Reason>,
) -> Option<TaskOutcome> {
    let node = &task.node;
    let visit = rows.iter().filter(|row| row.node_id == node.id).count();
    let found = answers
        .iter()
        .filter(|one| one.node_id == node.id)
        .nth(visit);
    let table = crate::file_step::keeps_records(node);
    if matches!(
        reason,
        Some(Reason::Sends | Reason::Changes | Reason::App | Reason::Waits | Reason::Asks)
    ) {
        // What it would add depends on a table that only the author has.
        if table && !found.is_some_and(|one| recording::noted(&one.result.structured).is_some()) {
            return Some(rehearse::untested(db, task, TABLE_ELSEWHERE));
        }
        let invoice = node.config.http.as_ref();
        let invoice = invoice.and_then(|http| http.invoice.as_deref());
        if invoice.is_some_and(|path| !path.trim().is_empty()) {
            return Some(rehearse::untested(db, task, INVOICE_ELSEWHERE));
        }
        if let Some(failed) = found.filter(|one| one.result.status == "failed") {
            return Some(stored(db, task, failed, None, &[]));
        }
        let shared = found.and_then(|one| recording::is_after_others(db, task, answers, one));
        if let Some(why) = shared {
            return Some(rehearse::untested(db, task, why));
        }
        let found = found.map(|one| (&one.result, one.asked.as_str()));
        let reason = reason.unwrap_or(Reason::Changes);
        let look = rehearse::Look::Not(LOOKUP_ELSEWHERE);
        return Some(rehearse::show_with(db, task, reason, found, look));
    }
    if let Some(found) = found {
        // Nobody asks an AI again here, so an answer that breaks a check of the
        // workflow goes on and says so.
        let vars = rehearse::vars_of(db, task).unwrap_or_default();
        let judge = checking::Judge::of(node, vars, &task.origins);
        let judge = judge.filter(|_| found.result.status == "succeeded");
        let broken = judge.as_ref();
        let broken = broken.map_or_else(Vec::new, |judge| judge.broken(&found.result.stdout));
        return Some(stored(db, task, found, judge.as_ref(), &broken));
    }
    let workflow = db.get_run_workflow(&task.run_id).ok().flatten();
    let unknown = workflow
        .map(|workflow| crate::rehearsal::unknown_answers(&workflow, rows))
        .unwrap_or_default();
    let why = match node.kind {
        _ if uses(node, &unknown) => USES_UNTESTED,
        NodeKind::Data if !reads_more(node, &task.inputs) => return None,
        NodeKind::Agent => NO_AI_ANSWER,
        _ => NO_OTHER_ANSWER,
    };
    Some(rehearse::untested(db, task, why))
}

/// What n8n got for a step, once: a step that comes again is another question.
fn gave<'a>(
    from: &'a crate::from_n8n::FromN8n,
    node: &Node,
    rows: &[StoredNodeResult],
) -> Option<&'a str> {
    if rows.iter().any(|row| row.node_id == node.id) {
        return None;
    }
    from.step(&node.id)?.gave.as_deref()
}

/// A step of an example from n8n. Nothing is asked for it, whatever the person
/// allows: the answer of n8n goes on, or the step is untested.
fn answer_of_n8n(
    db: &SqliteDb,
    task: &TaskInput,
    from: &crate::from_n8n::FromN8n,
    rows: &[StoredNodeResult],
    reason: Option<Reason>,
) -> TaskOutcome {
    let known = gave(from, &task.node, rows);
    let acts = !matches!(reason, None | Some(Reason::Depends | Reason::Program));
    match (known, reason) {
        (known, Some(reason)) if acts => {
            let result = known.map(|text| FixtureResult {
                status: "succeeded".into(),
                stdout: text.into(),
                stderr: String::new(),
                exit_code: Some(0),
                structured: serde_json::Value::Null,
            });
            let then = result.as_ref().map(|result| (result, "n8n"));
            let look = rehearse::Look::Not(match rehearse::opens(db, task, result.as_ref()) {
                Some(rehearse::Opens::Table) => NO_TABLE,
                Some(rehearse::Opens::Invoice) => NO_INVOICE,
                None => LOOKUP_ELSEWHERE,
            });
            rehearse::show_with(db, task, reason, then, look)
        }
        (Some(text), _) => went_on_with(db, task, text),
        (None, _) => {
            let why = from.step(&task.node.id).map(|step| step.why.as_str());
            let why = why.filter(|why| !why.is_empty());
            rehearse::untested(db, task, why.unwrap_or(crate::from_n8n::NO_ANSWER))
        }
    }
}

/// The run goes on with what n8n got for this step.
fn went_on_with(db: &SqliteDb, task: &TaskInput, text: &str) -> TaskOutcome {
    let way = (task.node.kind == NodeKind::Condition).then(|| text.trim() == "true");
    let mut about = serde_json::json!({ "asked": "n8n", "stored": true, "notDispatched": true });
    if let Some(way) = way {
        about["branch"] = serde_json::json!(way.to_string());
    }
    let recorded = db.record_node_result(NewNodeResult {
        stdout: text,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(&task.run_id, &task.node.id, "succeeded", Some(0), None)
    });
    match (recorded, way) {
        (Err(_), _) => TaskOutcome::Failed,
        (Ok(_), Some(way)) => TaskOutcome::ConditionBranch(way),
        (Ok(_), None) => TaskOutcome::Succeeded,
    }
}

/// For a step that is not finished: the answer of n8n, when the test has it.
/// Without one the run stops there, as every other run does.
pub(super) fn known_answer(
    db: &SqliteDb,
    task: &TaskInput,
    trial: &TrialRun,
) -> Option<TaskOutcome> {
    let example = db.example(&trial.example_id).ok().flatten()?;
    let rows = db.list_node_results(&task.run_id).ok()?;
    let text = gave(example.from_n8n.as_ref()?, &task.node, &rows)?;
    Some(went_on_with(db, task, text))
}

/// What a test did beside what n8n did, and what follows for the example.
fn beside_n8n(
    from: &crate::from_n8n::FromN8n,
    workflow: &Workflow,
    rows: &[StoredNodeResult],
    outcome: &mut Outcome,
) -> crate::from_n8n::Beside {
    use crate::from_n8n::{self, Did};
    let stopped = !outcome.problem.is_empty();
    let did = |id: &str| {
        let Some(node) = workflow.nodes.iter().find(|node| node.id == id) else {
            return Did::Gone;
        };
        let row = rows.iter().rev().find(|row| row.node_id == id);
        let Some(row) = row.filter(|row| row.status != "skipped" && row.status != "cancelled")
        else {
            return if stopped { Did::Stopped } else { Did::Nothing };
        };
        let about = about(row);
        let held = &about["rehearsed"];
        let missing = crate::unfinished::missing(node).is_some();
        if let Some(why) = held["untested"].as_str().or(held["open"].as_str()) {
            Did::Untested(why.into())
        } else if missing && about["stored"] == true {
            Did::Untested(from_n8n::UNFINISHED_USED.into())
        } else if about["stored"] == true {
            Did::Untested(from_n8n::ANSWER_USED.into())
        } else if row.status == "failed" && missing {
            Did::Untested(crate::unfinished::stopped(node))
        } else if row.status == "failed" {
            Did::Stopped
        } else if held["reason"] == serde_json::json!(Reason::Depends) {
            Did::Untested(USES_UNTESTED.into())
        } else if held["unknown"] == true {
            Did::Untested(from_n8n::ONLY_SHOWN.into())
        } else if node.kind == NodeKind::Approval {
            Did::Untested("A test does not ask you.".into())
        } else if node.kind == NodeKind::Wait {
            Did::Untested("A test does not wait.".into())
        } else {
            Did::Gave(row.stdout.clone())
        }
    };
    // Of several ways that end, the one that every run report shows counts,
    // whatever n8n ended with.
    let last = crate::run_report::end(workflow, rows).filter(|_| !stopped);
    let seen = from_n8n::beside(from, did, last.map(|row| row.node_id.as_str()));
    let more = from_n8n::untested(&seen, outcome);
    outcome.untested.extend(more);
    seen
}

/// Why a step was left out, when the person can allow it.
pub(crate) const ASK_AGAIN: &str = "The AI is asked something else now.";
pub(crate) const AI_CHANGED: &str =
    "The settings of its AI changed after your yes, so the AI was not asked.";
const TABLE_ELSEWHERE: &str = "It first looks into a table, and the file has no answer for that.";
const INVOICE_ELSEWHERE: &str = "It sends an e-invoice, and that file is not here.";
/// Nobody can allow it in such a test.
const LOOKUP_ELSEWHERE: &str = "It first looks up a name in its app, and this test asks no app.";
const NO_TABLE: &str = "It first looks into a table, and this test opens none.";
const NO_INVOICE: &str = "It sends an e-invoice, and this test does not open that file.";
const NO_AI_ANSWER: &str = "The file has no saved answer of the AI for it.";
const NO_OTHER_ANSWER: &str = "It reads something else, and the file has no saved answer for it.";
pub(super) const USES_UNTESTED: &str = "It uses the result of a step that this test could not try.";
pub(crate) const READ_AGAIN: &str = "It reads something else now.";

const FAILED_TOO: &str = "It failed then too.";

/// The answer of then, for the same question.
fn stored(
    db: &SqliteDb,
    task: &TaskInput,
    found: &Answer,
    judge: Option<&checking::Judge>,
    broken: &[crate::checks::Broken],
) -> TaskOutcome {
    let result = &found.result;
    let mut about = result.structured.clone();
    if !about.is_object() {
        about = serde_json::json!({});
    }
    // It costs nothing this time.
    about["asked"] = serde_json::json!(found.asked);
    about["stored"] = serde_json::json!(true);
    about["notDispatched"] = serde_json::json!(true);
    if let Some(all) = about.as_object_mut() {
        // It was tested against the checks of then.
        all.remove("checks");
    }
    if let Some(judge) = judge.filter(|_| result.status == "succeeded") {
        judge.mark(broken, &mut about);
    }
    let problem = format!("{FAILED_TOO} {}", found.problem);
    let recorded = db.record_node_result(NewNodeResult {
        stdout: &result.stdout,
        stderr: &result.stderr,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple(
            &task.run_id,
            &task.node.id,
            &result.status,
            result.exit_code,
            (result.status == "failed").then_some(problem.trim()),
        )
    });
    match recorded {
        Ok(_) if result.status == "succeeded" => TaskOutcome::Succeeded,
        _ => TaskOutcome::Failed,
    }
}

/// What a run got, asked and did.
pub(super) struct Seen {
    /// The names of the values it asks for, in their order.
    inputs: Vec<String>,
    pub answers: Vec<Answer>,
    pub outcome: Outcome,
    /// The same acts for a comparison with what a person did
    /// (`alongside.rs`). Empty in every other run.
    pub beside: Vec<super::alongside::Beside>,
}

/// Goes through the rows of a run that is over, with the values that every
/// step had at its time.
pub(super) fn look(
    db: &SqliteDb,
    cancel: &CancellationRegistry,
    run: &crate::db::StoredRun,
) -> Result<Seen, EngineError> {
    let workflow = db
        .get_run_workflow(&run.id)?
        .ok_or_else(|| EngineError::Validation("The workflow of this run is gone.".into()))?;
    let all = db.list_node_results(&run.id)?;
    let rows: Vec<StoredNodeResult> = (all.iter())
        .filter(|row| row.status != "checked" && !crate::questions::is_question_row(&row.status))
        .cloned()
        .collect();
    let corrections: HashSet<i64> = db
        .list_feedback(&run.id)?
        .into_iter()
        .flat_map(|one| one.correction_result_ids)
        .collect();
    let last = crate::workflow::result_step_ids(&workflow);
    // What a message says is worked out anew each time. That it could not go out
    // is not, and then each visit of its step counts.
    let failed: HashSet<&str> = (rows.iter())
        .filter(|row| row.status == "failed")
        .map(|row| row.node_id.as_str())
        .collect();
    let mut seen = Seen {
        inputs: workflow.inputs.iter().map(|one| one.name.clone()).collect(),
        answers: Vec::new(),
        outcome: Outcome::default(),
        beside: Vec::new(),
    };
    let mut acts: Vec<(usize, Act)> = Vec::new();
    let mut room = invoicing::ROOM;
    for (at, row) in rows.iter().enumerate() {
        let Some(node) = workflow.nodes.iter().find(|node| node.id == row.node_id) else {
            continue;
        };
        let next = rows[at + 1..].iter().find(|next| next.node_id == node.id);
        let again = next.is_some_and(|next| next.attempt > row.attempt);
        // The act of a result that a correction replaced is the later one.
        let over = again || next.is_some_and(|next| corrections.contains(&next.id));
        let step = sending::step_name(node);
        let held = &about(row)["rehearsed"];
        let untested = |why: &str| Untested {
            node_id: node.id.clone(),
            step: step.clone(),
            why: why.into(),
        };
        if let Some(why) = held["untested"].as_str() {
            seen.outcome.untested.push(untested(why));
            continue;
        }
        // Its words exist only in part, so nobody can say whether they are right.
        let unknown = crate::rehearsal::unknown_answers(&workflow, &rows[..at]);
        if held["reason"] == serde_json::json!(Reason::Depends) || uses(node, &unknown) {
            seen.outcome.untested.push(untested(USES_UNTESTED));
            continue;
        }
        // Its words are known, and whether its app takes them is not.
        if let Some(why) = held["open"].as_str() {
            seen.outcome.untested.push(untested(why));
        }
        if !is_answer(row) || matches!(node.kind, NodeKind::Start | NodeKind::End) {
            continue;
        }
        let Some(task) = exact::task_of(db, cancel, &workflow, run, &HashMap::new(), &node.id)
        else {
            continue;
        };
        let task = TaskInput {
            final_step: last.contains(&node.id),
            // Its own folder, as in the run. Another step may work elsewhere.
            workspace_dir: super::task_workspace(db, &workflow, node, &run.execution, false),
            ..task
        };
        let names = (&*workflow.id, &*workflow.name, &*run.id);
        let (day, told) = (Some(day_of(run)), task.language_of_results(db));
        let vars = vars_of_rows(names, day, &run.inputs, &rows[..at], told);
        let kept = is_kept(node.kind)
            || (node.kind == NodeKind::Message && failed.contains(node.id.as_str()));
        let kept = kept && !again && held["unknown"] != true;
        if kept && !corrections.contains(&row.id) {
            let mut structured = about(row);
            if let Some(all) = structured.as_object_mut() {
                for name in [
                    "rehearsed",
                    "asked",
                    "stored",
                    "notDispatched",
                    "exact",
                    // They say what an AI got then. Now none is asked.
                    crate::private_mode::TOLD,
                    crate::answer_language::KEY,
                ] {
                    all.remove(name);
                }
            }
            // An answer of then keeps the time that it took then.
            if node.kind == NodeKind::Agent && structured.get(TOOK).is_none() {
                let mut took = row.duration_ms;
                if crate::second_opinion::is_result(&structured) {
                    let (time, cost) = with_opinions(&all, row);
                    took = time;
                    if let Some(cost) = cost {
                        structured["agentUsage"]["reported_cost_usd"] = serde_json::json!(cost);
                    }
                }
                structured[TOOK] = serde_json::json!(took);
            }
            if row.status == "succeeded" {
                invoicing::keep(db, &task, &vars, &mut structured, &mut room);
            }
            let who = Who::Then(Then {
                row,
                all: &all,
                began: run.started_at,
            });
            let problem = row.error.as_deref().unwrap_or("");
            let problem = problem.strip_prefix(FAILED_TOO).unwrap_or(problem);
            let problem = match row.status.as_str() {
                "failed" => problem.trim().to_string(),
                _ => String::new(),
            };
            seen.answers.push(Answer {
                node_id: node.id.clone(),
                asked: question(db, &task, &vars, &rows[..at], who),
                target: rehearse::target(db, &task, &vars),
                problem,
                result: FixtureResult {
                    status: row.status.clone(),
                    stdout: row.stdout.clone(),
                    stderr: row.stderr.clone(),
                    exit_code: row.exit_code,
                    structured,
                },
                fresh: false,
            });
        }
        // A step that is not finished only took the answer of n8n.
        if over || row.status != "succeeded" || crate::unfinished::missing(node).is_some() {
            continue;
        }
        if let Some(act) = rehearse::act(db, &task, &vars, &rows[..at], row) {
            let act = Act {
                node_id: node.id.clone(),
                step,
                ..act
            };
            // A step that a correction ran again did it once in the end.
            if corrections.contains(&row.id) {
                acts.retain(|(_, one)| one.node_id != act.node_id);
            }
            if run.execution.alongside.is_some() {
                let found = super::alongside::beside(db, cancel, &task, &vars, row, &act)?;
                seen.outcome.untested.extend(found.untested);
                seen.beside.extend(found.beside);
            }
            acts.push((at, act));
        }
    }
    seen.outcome.actions = acts.into_iter().map(|(_, act)| act).collect();
    seen.outcome.text = crate::run_report::report(&workflow, &rows)
        .unwrap_or("")
        .chars()
        .take(MAX_TEXT)
        .collect();
    if run.status == RunStatus::Failed {
        // The row of the run itself says only which step it was.
        let failed = || rows.iter().rev().filter(|row| row.status == "failed");
        let step = failed().find_map(|row| {
            let node = workflow.nodes.iter().find(|node| node.id == row.node_id)?;
            let why = row.error.as_deref().unwrap_or("It failed.");
            Some(format!("“{}”: {why}", sending::step_name(node)))
        });
        seen.outcome.problem = step
            .or_else(|| failed().find_map(|row| row.error.clone()))
            .unwrap_or_else(|| "The run failed.".into());
    } else if run.status != RunStatus::Succeeded {
        seen.outcome.problem = "The run did not come to its end.".into();
    }
    Ok(seen)
}

/// What was asked for a result, in the visit of its step that ends with it.
fn opinions_before<'a>(
    all: &'a [StoredNodeResult],
    result: &'a StoredNodeResult,
) -> impl Iterator<Item = &'a StoredNodeResult> {
    let own = |row: &&StoredNodeResult| row.node_id == result.node_id && row.id < result.id;
    let before = all.iter().filter(own).rfind(|row| is_answer(row));
    let from = before.map_or(0, |row| row.id);
    all.iter().filter(move |row| {
        let own = row.node_id == result.node_id && row.id < result.id && row.id > from;
        own && row.status == "checked" && crate::second_opinion::part_of(&about(row)).is_some()
    })
}

/// What an answer took that other AIs checked, with everything that was asked for
/// it. The cost is only known when all of them say it.
fn with_opinions(all: &[StoredNodeResult], result: &StoredNodeResult) -> (u64, Option<f64>) {
    let asked: Vec<_> = opinions_before(all, result)
        .map(|row| (row.duration_ms, about(row)))
        .collect();
    let cost = |about: &serde_json::Value| {
        let cost = about["agentUsage"]["reported_cost_usd"].as_f64();
        cost.filter(|cost| cost.is_finite() && *cost >= 0.0)
    };
    (
        asked.iter().map(|(time, _)| time).sum(),
        asked.iter().map(|(_, about)| cost(about)).sum(),
    )
}

fn first_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty());
    let line = line.unwrap_or("");
    let mut short: String = line.chars().take(80).collect();
    if line.chars().count() > 80 {
        short.push('…');
    }
    short
}

/// The workflow before a change, and after it.
#[derive(Clone, Copy)]
struct Both<'a> {
    before: Option<&'a Workflow>,
    now: &'a Workflow,
}

impl Engine {
    /// An example made of a run that is over, not saved yet.
    pub fn example_of_run(&self, run_id: &str) -> Result<Example, EngineError> {
        let refuse = |text: &str| EngineError::Validation(text.to_string());
        let run = self
            .db
            .get_run(run_id)?
            .ok_or_else(|| refuse("This run is not there any more."))?;
        if run.execution.options.practice() {
            return Err(refuse(
                "Only a real run can become an example. This one was a rehearsal or a dry run.",
            ));
        }
        if !matches!(run.status, RunStatus::Succeeded | RunStatus::Failed) {
            return Err(refuse("Wait until this run is over."));
        }
        let seen = look(&self.db, &self.cancel, &run)?;
        let given: Vec<String> = seen
            .inputs
            .iter()
            .filter_map(|name| run.inputs.get(name))
            .map(|value| first_line(value))
            .filter(|value| !value.is_empty())
            .take(2)
            .collect();
        let name = (!given.is_empty())
            .then(|| given.join(" · "))
            .or_else(|| {
                let act = seen.outcome.actions.first();
                act.map(|act| first_line(&act.what))
            })
            .unwrap_or_else(|| {
                let day = run.started_at.with_timezone(&chrono::Local);
                format!("Run of {}", day.format("%Y-%m-%d %H:%M"))
            });
        Ok(Example {
            id: String::new(),
            workflow_id: run.workflow_id.clone(),
            name,
            inputs: run.inputs.clone().into_iter().collect(),
            at: run.started_at,
            zone: Some(examples::zone_here(run.started_at)),
            language: Some(super::app_language(&self.db, &run.execution).code().into()),
            answers: seen.answers,
            stored: Vec::new(),
            memory: run.execution.memory.clone(),
            expected: seen.outcome,
            from_n8n: None,
            apart: false,
            invented: false,
            enabled: true,
            note: String::new(),
            run_id: Some(run.id),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        })
    }

    /// Keep a run as an example. The same run twice stays one example.
    pub fn keep_example(&self, run_id: &str) -> Result<Example, EngineError> {
        let example = self.example_of_run(run_id)?;
        let known = self.db.examples_of(&example.workflow_id)?;
        if let Some(known) = known
            .iter()
            .find(|one| one.run_id.as_deref() == Some(run_id))
        {
            return Ok(known.clone().short());
        }
        Ok(self.db.save_example(example)?)
    }

    /// The settings of every AI as a name, for a yes to ask it (`Allowed`). Two
    /// that are the same have the same one.
    pub fn ai_marks(&self) -> Result<examples::Marks, EngineError> {
        let mut marks = examples::Marks::new();
        for profile in self.db.list_agent_profiles()? {
            if let Some(profile) = self.db.get_effective_agent_profile(&profile.id)? {
                marks.insert(profile.id.clone(), mark_of(&profile));
            }
        }
        Ok(marks)
    }

    /// Prepare the test of a changed workflow. `before` is what it was, to say
    /// what the change itself does. No `ids`: all examples that are on.
    pub fn new_trial(
        &self,
        before: Option<&Workflow>,
        now: &Workflow,
        ids: &[String],
        allowed: Allowed,
        contender: Option<Contender>,
    ) -> Result<Trial, EngineError> {
        let refuse = |text: String| EngineError::Validation(text);
        let name = contender.as_ref().map(|one| one.name.trim());
        if name.is_some_and(|name| name.is_empty() || name.chars().count() > 200) {
            return Err(refuse("Give each AI of the comparison a name.".into()));
        }
        let chosen: Vec<Example> = self
            .db
            .examples_of(&now.id)?
            .into_iter()
            .filter(|one| match ids.is_empty() {
                true => one.enabled,
                false => ids.contains(&one.id),
            })
            .collect();
        if chosen.is_empty() {
            return Err(refuse(
                "This workflow has no example yet. Open a run that went well and choose “Keep as an example”.".into(),
            ));
        }
        if chosen.len() > examples::MAX_CASES {
            return Err(refuse(format!(
                "One test goes through at most {} examples. Turn some off.",
                examples::MAX_CASES
            )));
        }
        allowed.check_seen(now, &self.ai_marks()?).map_err(refuse)?;
        let trial = Trial {
            id: format!("trial-{}", uuid::Uuid::new_v4().simple()),
            workflow_id: now.id.clone(),
            workflow: now.clone(),
            before: before.cloned(),
            allowed: allowed.named(now, &chosen),
            contender,
            state: TrialState::Running,
            round: 0,
            cases: chosen.iter().map(Case::of).collect(),
            created_at: Utc::now(),
            finished_at: None,
        };
        self.db.add_trial(&trial)?;
        Ok(trial)
    }

    /// Go on with the examples that could not be tested, now that the person
    /// allows more.
    pub fn allow_trial(&self, trial_id: &str, allowed: Allowed) -> Result<Trial, EngineError> {
        let gone = || EngineError::Validation("This test is gone.".into());
        let workflow = self.db.get_trial(trial_id)?.ok_or_else(gone)?.workflow;
        let seen = allowed.check_seen(&workflow, &self.ai_marks()?);
        seen.map_err(EngineError::Validation)?;
        let (trial, over) = (self.db.go_on_with_trial(trial_id, allowed)?).ok_or_else(gone)?;
        for run in over {
            // The test is on its way, and a run too many does no harm.
            let _ = self.db.delete_run(&run);
        }
        Ok(trial)
    }

    /// Go through the examples of a trial that have no verdict yet. `trial` is
    /// what [`Self::new_trial`] or [`Self::allow_trial`] gave: a worker does the
    /// round that it was started for, and none that began after it.
    pub async fn run_trial(&self, trial: &Trial) -> Result<Trial, EngineError> {
        let gone = || EngineError::Validation("This test is gone.".into());
        let open: std::collections::VecDeque<Case> = trial
            .cases
            .iter()
            .filter(|case| case.verdict.is_none())
            .cloned()
            .collect();
        let open = Mutex::new(open);
        let lane = || async {
            loop {
                let next = open.lock().unwrap_or_else(|e| e.into_inner()).pop_front();
                let Some(case) = next else { return };
                if !self.is_wanted(trial) {
                    return;
                }
                self.try_case(trial, case).await;
            }
        };
        let lanes: [_; LANES] = std::array::from_fn(|_| lane());
        let [one, two, three] = lanes;
        tokio::join!(one, two, three);
        self.db
            .change_trial(&trial.id, |now| {
                // The person stopped it and let it go on: others are at work.
                if now.round != trial.round {
                    return;
                }
                if now.state == TrialState::Running {
                    now.state = TrialState::Done;
                }
                now.finished_at = Some(Utc::now());
            })?
            .ok_or_else(gone)
    }

    fn is_wanted(&self, trial: &Trial) -> bool {
        let now = self.db.get_trial(&trial.id).ok().flatten();
        now.is_some_and(|now| now.state == TrialState::Running && now.round == trial.round)
    }

    /// Stop a trial. What it found out until now stays.
    pub fn stop_trial(&self, trial_id: &str) -> Result<Option<Trial>, EngineError> {
        let trial = self.db.change_trial(trial_id, |trial| {
            if trial.state == TrialState::Running {
                trial.state = TrialState::Stopped;
            }
        })?;
        for run in self.db.trial_runs(trial_id)? {
            self.cancel_run(&run)?;
        }
        Ok(trial)
    }

    async fn try_case(&self, trial: &Trial, case: Case) {
        let both = Both {
            before: trial.before.as_ref(),
            now: &trial.workflow,
        };
        let done = match self.db.example(&case.example_id) {
            Ok(Some(example)) => self.compare_on(trial, both, &example, case.clone()).await,
            _ => case.failed("This example was deleted."),
        };
        let run = done.run_id.clone();
        let mut late = false;
        let _ = self.db.change_trial(&trial.id, |now| {
            late = now.round != trial.round;
            let one = (now.cases.iter_mut()).find(|c| c.example_id == done.example_id);
            if let Some(one) = one.filter(|_| !late) {
                *one = done;
            }
        });
        if let Some(run) = run.filter(|_| late) {
            let _ = self.db.delete_run(&run);
        }
    }

    async fn compare_on(
        &self,
        trial: &Trial,
        both: Both<'_>,
        example: &Example,
        mut case: Case,
    ) -> Case {
        // What it did until now, from its answers alone.
        if let (Some(before), None) = (both.before, &case.was) {
            let free = Allowed::default();
            if let Ok((run, mut outcome)) = self.go_through(None, before, example, free).await {
                case.was = Some(match &example.from_n8n {
                    Some(from) => {
                        let rows = self.db.list_node_results(&run.id).unwrap_or_default();
                        let seen = beside_n8n(from, before, &rows, &mut outcome);
                        crate::from_n8n::verdict(&seen, &outcome)
                    }
                    None => {
                        let changes = examples::changes(&example.expected, &outcome);
                        let rows = self.db.list_node_results(&run.id).unwrap_or_default();
                        examples::verdict(&outcome, &changes, &broken_by(&rows))
                    }
                });
                case.before = Some(outcome);
                let _ = self.db.delete_run(&run.id);
            }
        }
        let start = std::time::Instant::now();
        // What n8n did is all that such an example compares with.
        let allowed = match example.from_n8n {
            Some(_) => Allowed::default(),
            None => trial.allowed.of(&example.id),
        };
        let tried = self
            .go_through(Some(&trial.id), both.now, example, allowed)
            .await;
        let (run, mut outcome) = match tried {
            Ok(done) => done,
            Err(problem) => return case.failed(&problem.to_string()),
        };
        if run.status == RunStatus::Cancelled {
            case.run_id = Some(run.id);
            return case;
        }
        let rows = self.db.list_node_results(&run.id).unwrap_or_default();
        let asks = |node: &Node| {
            is_kept(node.kind) && (node.kind != NodeKind::Data || reads_more(node, &run.inputs))
        };
        let asking: HashSet<&str> = (both.now.nodes.iter())
            .filter(|node| asks(node))
            .map(|node| node.id.as_str())
            .collect();
        case.stored.clear();
        case.asked.clear();
        case.checked.clear();
        for row in &rows {
            if row.status == "succeeded" && checking::was_tested(row) {
                case.checked.push(row.node_id.clone());
            }
            if about(row)["stored"] == true {
                case.stored.push(row.node_id.clone());
            } else if is_answer(row)
                && !about(row)["rehearsed"].is_object()
                && asking.contains(row.node_id.as_str())
            {
                case.asked.push(row.node_id.clone());
            }
        }
        let spend = run_controls::reported_spend(both.now, &rows, false);
        case.cost_usd = spend.reported_usd;
        case.unknown_costs = spend.unknown_attempts;
        case.duration_ms = start.elapsed().as_millis() as u64;
        case.work = Some(work_of(both.now, &rows));
        if let Some(from) = &example.from_n8n {
            let seen = beside_n8n(from, both.now, &rows, &mut outcome);
            case.changes = crate::from_n8n::changes(&seen);
            case.verdict = Some(crate::from_n8n::verdict(&seen, &outcome));
            case.n8n = Some(seen);
        } else {
            case.changes = examples::changes(&example.expected, &outcome);
            case.broken = broken_by(&rows);
            case.broken_in = broken_in(&rows);
            case.verdict = Some(examples::verdict(&outcome, &case.changes, &case.broken));
        }
        case.then = example.expected.clone();
        case.now = Some(outcome);
        case.run_id = Some(run.id.clone());
        if !case.asked.is_empty() {
            // The same question is never paid for twice.
            if let Ok(mut seen) = look(&self.db, &self.cancel, &run) {
                // Those that were there already stay as they are.
                seen.answers.iter_mut().for_each(|one| one.fresh = true);
                let _ = self.db.add_answers(&example.id, seen.answers);
            }
        }
        case
    }

    /// One run with the values of an example. Nothing is sent or changed.
    async fn go_through(
        &self,
        trial_id: Option<&str>,
        workflow: &Workflow,
        example: &Example,
        allowed: Allowed,
    ) -> Result<(crate::db::StoredRun, Outcome), EngineError> {
        let trial = TrialRun {
            trial_id: trial_id.unwrap_or("").to_string(),
            example_id: example.id.clone(),
            allowed,
            at: example.at,
            zone: example.zone,
            language: example.language.clone(),
            from_run: example.run_id.clone(),
            portable: false,
        };
        let (run, seen) = self.go_and_look(workflow, example, trial).await?;
        Ok((run, seen.outcome))
    }

    async fn go_and_look(
        &self,
        workflow: &Workflow,
        example: &Example,
        trial: TrialRun,
    ) -> Result<(crate::db::StoredRun, Seen), EngineError> {
        let run_id = format!("run-trial-{}", uuid::Uuid::new_v4().simple());
        let options = RunOptions {
            rehearsal: true,
            ..RunOptions::default()
        };
        let inputs: HashMap<String, String> = example.inputs.clone().into_iter().collect();
        let start = Start {
            trial: Some((&trial, example.memory.as_ref())),
            ..Start::default()
        };
        self.start(workflow, &run_id, &inputs, &options, start)?;
        self.execute_nested(workflow.clone(), run_id.clone()).await;
        let gone = || EngineError::Validation("The run of this test is gone.".into());
        let run = self.db.get_run(&run_id)?.ok_or_else(gone)?;
        let seen = look(&self.db, &self.cancel, &run)?;
        Ok((run, seen))
    }

    /// Goes through an example with its saved answers alone, and leaves no run
    /// behind. `portable`: the example came in a file (`routine.rs`).
    pub(crate) async fn go_free(
        &self,
        workflow: &Workflow,
        example: &Example,
        portable: bool,
    ) -> Result<Gone, EngineError> {
        let trial = TrialRun {
            trial_id: String::new(),
            example_id: example.id.clone(),
            allowed: Allowed::default(),
            at: example.at,
            zone: example.zone,
            language: example.language.clone(),
            from_run: example.run_id.clone(),
            portable,
        };
        let done = self.go_and_look(workflow, example, trial).await;
        let done = done.and_then(|(run, seen)| {
            let rows = self.db.list_node_results(&run.id)?;
            self.db.delete_run(&run.id)?;
            Ok((run, seen, rows))
        });
        let (run, seen, rows) = done?;
        let mut answers = seen.answers;
        // What is worked out anew each time needs no saved answer.
        answers.retain(|answer| {
            let node = (workflow.nodes.iter()).find(|node| node.id == answer.node_id);
            node.is_some_and(|node| node.kind != NodeKind::Data || reads_more(node, &run.inputs))
        });
        for answer in &mut answers {
            answer.fresh = (example.answers.iter()).any(|one| {
                one.fresh
                    && one.node_id == answer.node_id
                    && one.result.stdout == answer.result.stdout
            });
            keep_needed(&mut answer.result.structured);
        }
        let project = (workflow.defaults.as_ref())
            .and_then(|defaults| defaults.repo_dir.as_deref())
            .filter(|folder| !folder.trim().is_empty())
            .map(str::to_string);
        Ok(Gone {
            folder: project.or_else(|| run.execution.workspace.clone()),
            tested: tested(workflow, &rows, &answers),
            broken: broken_by(&rows),
            outcome: seen.outcome,
            answers,
            results: (rows.into_iter())
                .map(|row| (row.node_id, row.stdout))
                .collect(),
        })
    }
}

/// What later steps use of an answer, besides its text. The rest tells about
/// the computer and the AI that gave it.
const NEEDED: &[&str] = &[
    "severity",
    "recordsKept",
    super::invoicing::KEPT,
    "ticket",
    "facts",
    "branch",
    // The named values of an app, such as its number of a customer.
    super::business_step::ABOUT,
];

/// Without all the rest (`neededOf` in `mock-trials.ts`;
/// `src/test/shared-answers.json` pins both).
pub(crate) fn keep_needed(structured: &mut serde_json::Value) {
    if let Some(all) = structured.as_object_mut() {
        all.retain(|name, _| NEEDED.contains(&name.as_str()));
        super::business_step::forget_whose(all);
    }
    super::recording::forget_values(structured);
}

/// A run with an example and its saved answers, that is gone again.
pub(crate) struct Gone {
    pub outcome: Outcome,
    /// The answers that it used, in their order.
    pub answers: Vec<Answer>,
    /// The folder that its steps would work in.
    pub folder: Option<String>,
    pub tested: Vec<(String, Tested)>,
    /// The checks of the workflow that a saved answer breaks, by their words.
    pub broken: Vec<String>,
    /// What each step gave.
    pub results: std::collections::BTreeMap<String, String>,
}

/// How a test tried a step. What says less comes later.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Tested {
    /// Worked out again, on this computer.
    Worked,
    /// It waits or asks a person, so a test goes on without it.
    Passed,
    /// Only shown: its words were compared, and nothing was sent or changed.
    Held,
    /// It took the answer of the run that the example comes from.
    Saved,
    /// It took an answer that a test asked anew.
    Fresh,
    Not(String),
}

fn tested(
    workflow: &Workflow,
    rows: &[StoredNodeResult],
    answers: &[Answer],
) -> Vec<(String, Tested)> {
    let mut found = Vec::new();
    for row in rows {
        let Some(node) = workflow.nodes.iter().find(|node| node.id == row.node_id) else {
            continue;
        };
        if matches!(node.kind, NodeKind::Start | NodeKind::End)
            || matches!(row.status.as_str(), "skipped" | "cancelled")
        {
            continue;
        }
        let about = about(row);
        let held = &about["rehearsed"];
        let how = if let Some(why) = held["untested"].as_str().or(held["open"].as_str()) {
            Tested::Not(why.into())
        } else if held["reason"] == serde_json::json!(Reason::Depends) {
            Tested::Not(USES_UNTESTED.into())
        } else if crate::unfinished::missing(node).is_some() {
            Tested::Not(crate::unfinished::stopped(node))
        } else if matches!(node.kind, NodeKind::Approval | NodeKind::Wait) {
            Tested::Passed
        } else if held.is_object() {
            Tested::Held
        } else if about["stored"] == true {
            let fresh = |one: &Answer| one.node_id == node.id && one.fresh;
            if answers.iter().any(fresh) {
                Tested::Fresh
            } else {
                Tested::Saved
            }
        } else {
            Tested::Worked
        };
        found.push((node.id.clone(), how));
    }
    found
}
