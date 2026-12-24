//! The checks of a run: those that really ran with how they ended, and those
//! that did not run with the reason.

use super::{at, folder, short, Changed, Check, CheckKind, One, Outcome, RanOn, Skipped};
use crate::agent_output::{is_check_command, test_counts, tests_in};
use crate::db::{RunStatus, StoredNodeResult};
use crate::workflow::{classify_edge_label, EdgeKind, GitHubOp, Node, NodeKind, Workflow};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

const MOST_WORDS: usize = 240;

/// The command of a step as it is written, for one that has not run.
fn written(node: &Node) -> String {
    let config = &node.config;
    let mut words = vec![config.executable.clone().unwrap_or_default()];
    words.extend(config.args.iter().cloned());
    words.join(" ")
}

/// A command counts as a check when it runs tests or looks for mistakes, or
/// when the workflow goes another way after it fails.
pub(crate) fn is_check(workflow: &Workflow, node: &Node, command: &str) -> bool {
    let own_way = (workflow.edges.iter()).any(|edge| {
        edge.source == node.id && classify_edge_label(edge.label.as_deref()) == EdgeKind::Failure
    });
    let read = format!("node.{}.exitCode", node.id);
    let is_read = (workflow.nodes.iter())
        .filter_map(|other| other.config.condition.as_ref())
        .any(|condition| condition.clauses.iter().any(|clause| clause.left == read));
    own_way || is_read || is_check_command(command)
}

fn kind_of(one: &One<'_>, node: &Node) -> Option<CheckKind> {
    match node.kind {
        NodeKind::Command => {
            let command = written(node);
            if tests_in(&command) {
                Some(CheckKind::Tests)
            } else {
                is_check(&one.workflow, node, &command).then_some(CheckKind::Command)
            }
        }
        NodeKind::Condition => Some(CheckKind::Condition),
        NodeKind::Data => {
            let check = node.config.data.as_ref().and_then(|data| data.check());
            check.map(|_| CheckKind::Facts)
        }
        NodeKind::File if crate::file_step::reads_invoices(node) => Some(CheckKind::Invoices),
        NodeKind::File => crate::file_step::keeps_records(node).then_some(CheckKind::Records),
        NodeKind::GitHub => matches!(
            node.config.github_op,
            Some(GitHubOp::PrChecks { .. } | GitHubOp::WaitChecks { .. })
        )
        .then_some(CheckKind::Online),
        _ => None,
    }
}

fn question(node: &Node, command: &str) -> String {
    match node.kind {
        NodeKind::Condition => (node.config.condition.as_ref())
            .map(crate::conditions::render_condition)
            .unwrap_or_default(),
        NodeKind::Command if command.is_empty() => written(node),
        NodeKind::Command => command.into(),
        _ => String::new(),
    }
}

fn empty(one: &One<'_>, node: &Node, kind: CheckKind, key: String) -> Check {
    Check {
        key,
        node_id: node.id.clone(),
        step: one.step(&node.id),
        kind,
        what: short(&question(node, ""), MOST_WORDS),
        outcome: Outcome::Skipped,
        at: String::new(),
        exit_code: None,
        tests: None,
        by_ai: false,
        reads_ai: false,
        earlier: false,
        skipped: None,
        detail: String::new(),
        repaired_at: None,
        superseded: false,
        ran_on: None,
        changed: None,
        invoices: Invoices::default(),
    }
}

/// One invoice, as the check of it wrote it down.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Seen {
    /// Its supplier and its number, when it has both.
    called: Option<(String, String)>,
    file: String,
    is_good: bool,
}

impl Seen {
    fn is_same(&self, other: &Self) -> bool {
        match (&self.called, &other.called) {
            (Some(own), Some(other)) => own == other,
            _ => !self.file.is_empty() && self.file == other.file,
        }
    }
}

/// What a check of invoices looked at.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct Invoices {
    seen: Vec<Seen>,
    /// It failed, and the step tried it again.
    is_retried: bool,
    /// Which round of the step it belongs to, with all its tries.
    round: usize,
}

impl Invoices {
    fn of(one: &One<'_>, row: &StoredNodeResult) -> Self {
        let json: Value = serde_json::from_str(&row.stdout).unwrap_or_default();
        let seen = (json["invoices"].as_array().into_iter().flatten()).map(|one| {
            let text = |name: &str| one[name].as_str().unwrap_or_default();
            let called = [text("supplier"), text("number")].map(crate::values::alike);
            let file = [text("file"), text("source")];
            Seen {
                called: (called.iter().all(|part| !part.is_empty())).then(|| {
                    let [supplier, number] = called;
                    (supplier, number)
                }),
                file: file
                    .into_iter()
                    .find(|name| !name.is_empty())
                    .unwrap_or_default()
                    .into(),
                is_good: text("result") == "good",
            }
        });
        Self {
            seen: seen.collect(),
            is_retried: row.status == "retrying",
            round: (one.rows.iter())
                .filter(|other| other.node_id == row.node_id && other.attempt <= 1)
                .filter(|first| first.id <= row.id)
                .count(),
        }
    }

    /// Whether a later check looked again at each invoice that was not good, or
    /// at all of them when they were.
    fn are_in(&self, later: &Self, same_step: bool) -> bool {
        if self.seen.is_empty() {
            return self.is_retried && same_step && self.round == later.round;
        }
        let all_good = self.seen.iter().all(|one| one.is_good);
        (self.seen.iter())
            .filter(|one| all_good || !one.is_good)
            .all(|one| later.seen.iter().any(|other| one.is_same(other)))
    }
}

/// How GitHub said that its checks ended.
fn online(about: &Value) -> (Outcome, String) {
    let text = |value: &Value, name: &str| value[name].as_str().unwrap_or_default().to_string();
    let ci = &about["ci"];
    if ci.is_object() {
        let outcome = match ci["conclusion"].as_str() {
            Some("success") => Outcome::Passed,
            Some("failure") => Outcome::Failed,
            _ => Outcome::Unknown,
        };
        let failed: Vec<String> = (ci["checks"].as_array().into_iter().flatten())
            .filter(|check| check["bucket"] == "fail")
            .map(|check| text(check, "name"))
            .collect();
        return (outcome, failed.join(", "));
    }
    let checks = about["checks"].as_array().cloned().unwrap_or_default();
    let ended = |words: &[&str]| -> Vec<String> {
        (checks.iter())
            .filter(|check| {
                let says = format!("{} {}", text(check, "state"), text(check, "conclusion"));
                let says = says.to_lowercase();
                words.iter().any(|word| says.contains(word))
            })
            .map(|check| text(check, "name"))
            .collect()
    };
    let failed = ended(&["fail", "error", "cancel", "timed", "action_required"]);
    if !failed.is_empty() {
        return (Outcome::Failed, failed.join(", "));
    }
    let passed = ended(&["success", "pass", "neutral", "skip"]);
    if !checks.is_empty() && passed.len() == checks.len() {
        (Outcome::Passed, String::new())
    } else {
        (Outcome::Unknown, String::new())
    }
}

/// The line of a failed command that says most: one that names a failure.
fn why_failed(row: &StoredNodeResult) -> String {
    let output = format!("{}\n{}", row.stdout, row.stderr);
    let telling = output.lines().map(str::trim).find(|line| {
        let line = line.to_lowercase();
        ["assert", "error", "failed", "panicked", "expected"]
            .iter()
            .any(|word| line.contains(word))
    });
    let words = telling.map(str::to_string).or_else(|| row.error.clone());
    short(&words.unwrap_or_default(), MOST_WORDS)
}

/// Why a step did nothing real. In a dry run none does, also one that had no
/// sample to use.
pub(super) fn not_real(one: &One<'_>, row: &StoredNodeResult) -> Option<Skipped> {
    let about = one.about(row);
    if about["simulated"] == true || one.run.execution.options.dry_run {
        Some(Skipped::Sample)
    } else if about["rehearsed"].is_object() {
        Some(Skipped::OnlyShown)
    } else {
        None
    }
}

/// Whether the run ended with a failure on the way to a step, so that it was
/// not another way that left it out.
fn cut_off(one: &One<'_>, latest: &HashMap<&str, &StoredNodeResult>, node: &str) -> bool {
    if one.run.status == RunStatus::Succeeded {
        return false;
    }
    let mut seen: HashSet<&str> = HashSet::from([node]);
    let mut next = vec![node];
    while let Some(node) = next.pop() {
        for edge in one.workflow.edges.iter().filter(|edge| edge.target == node) {
            let status = latest.get(edge.source.as_str()).map(|row| &*row.status);
            let on_failure = classify_edge_label(edge.label.as_deref()) == EdgeKind::Failure;
            match status {
                Some("failed" | "cancelled" | "rejected") if !on_failure => return true,
                Some("skipped") if seen.insert(&edge.source) => next.push(&edge.source),
                _ => {}
            }
        }
    }
    false
}

fn is_earlier(about: &Value) -> bool {
    about["stored"] == true || about.get("reusedFrom").is_some()
}

fn of_row(one: &One<'_>, node: &Node, kind: CheckKind, row: &StoredNodeResult) -> Option<Check> {
    let about = one.about(row);
    let command = about["command"].as_str().unwrap_or_default();
    let mut check = Check {
        what: short(&question(node, command), MOST_WORDS),
        at: at(row),
        earlier: is_earlier(about),
        ..empty(one, node, kind, row.id.to_string())
    };
    if row.status == "skipped" {
        let left_out = row.error.as_deref() == Some(crate::run_controls::LEFT_OUT);
        // A way that is not taken asks no question.
        if kind == CheckKind::Condition && !left_out {
            return None;
        }
        check.skipped = Some(if left_out {
            Skipped::LeftOut
        } else if cut_off(one, &one.latest(), &node.id) {
            Skipped::NotReached
        } else {
            Skipped::OtherWay
        });
        return Some(check);
    }
    if let Some(why) = not_real(one, row) {
        check.skipped = Some(why);
        return Some(check);
    }
    let failed = match row.status.as_str() {
        "succeeded" => false,
        "failed" | "retrying" => true,
        // It is still at work, or somebody stopped it.
        "cancelled" => {
            check.outcome = Outcome::Unknown;
            return Some(check);
        }
        _ => return None,
    };
    check.outcome = if failed {
        Outcome::Failed
    } else {
        Outcome::Passed
    };
    match kind {
        CheckKind::Tests | CheckKind::Command => {
            check.exit_code = row.exit_code;
            check.tests = test_counts(&format!("{}\n{}", row.stdout, row.stderr));
            if check.tests.is_some() {
                check.kind = CheckKind::Tests;
            }
            // What the runner counted wins over an exit code of 0.
            if check.tests.is_some_and(|tests| tests.failed > 0) {
                check.outcome = Outcome::Failed;
            }
            if check.outcome == Outcome::Failed {
                check.detail = why_failed(row);
            }
        }
        CheckKind::Condition => {
            if failed {
                check.detail = short(row.error.as_deref().unwrap_or_default(), MOST_WORDS);
            } else {
                check.outcome = match about["branch"].as_str() {
                    Some("true") => Outcome::Yes,
                    Some("false") => Outcome::No,
                    _ => Outcome::Unknown,
                };
            }
            check.reads_ai = reads_ai(one, node);
        }
        CheckKind::Facts => {
            let report: Option<crate::claims::Report> =
                serde_json::from_value(about["facts"]["report"].clone()).ok();
            match report {
                Some(report) => {
                    if !report.pass {
                        check.outcome = Outcome::Failed;
                    }
                    check.detail = report.summary;
                }
                None => check.detail = short(row.error.as_deref().unwrap_or_default(), MOST_WORDS),
            }
        }
        CheckKind::Records => {
            check.detail = about["recordsKept"]["summary"]
                .as_str()
                .or(row.error.as_deref())
                .map(|words| short(words, MOST_WORDS))
                .unwrap_or_default();
        }
        CheckKind::Invoices => {
            check.invoices = Invoices::of(one, row);
            let told = &about[crate::engine::INVOICES_CHECKED];
            if told["problems"].as_u64().is_some_and(|count| count > 0) {
                check.outcome = Outcome::Failed;
            }
            check.detail = (told["summary"].as_str())
                .or(row.error.as_deref())
                .map(|words| short(words, MOST_WORDS))
                .unwrap_or_default();
        }
        // They belong to the answers of AI steps ([`yours`]).
        CheckKind::Yours => return None,
        CheckKind::Online => {
            if about.get("ci").is_some() || about.get("checks").is_some() {
                let (outcome, names) = online(about);
                check.outcome = outcome;
                check.detail = names;
            } else {
                // GitHub was not reached, so nobody knows how they ended.
                check.outcome = Outcome::Unknown;
                check.detail = short(row.error.as_deref().unwrap_or_default(), MOST_WORDS);
            }
        }
    }
    Some(check)
}

/// Whether a condition only compares what AI steps wrote.
fn reads_ai(one: &One<'_>, node: &Node) -> bool {
    let Some(condition) = &node.config.condition else {
        return false;
    };
    !condition.clauses.is_empty()
        && condition.clauses.iter().all(|clause| {
            let mut parts = clause.left.split('.');
            let step = (parts.next() == Some("node"))
                .then(|| parts.next())
                .flatten();
            let number = matches!(parts.next(), Some("exitCode" | "visits" | "status"));
            step.is_some_and(|step| one.is_ai(step)) && !number
        })
}

/// The tests that an AI's program ran, as that program reported them. What the
/// AI wrote about them is not used.
fn by_ai(one: &One<'_>, node: &Node, row: &StoredNodeResult) -> Vec<Check> {
    let about = one.about(row);
    if row.status == "skipped" || not_real(one, row).is_some() {
        return Vec::new();
    }
    (about["agentDigest"]["commands"]
        .as_array()
        .into_iter()
        .flatten())
    .enumerate()
    .filter(|(_, command)| command["test"] == true)
    .map(|(index, command)| {
        let exit_code = command["exitCode"].as_i64();
        Check {
            what: short(command["command"].as_str().unwrap_or_default(), MOST_WORDS),
            at: at(row),
            by_ai: true,
            earlier: is_earlier(about),
            outcome: match command["status"].as_str() {
                Some("succeeded") => Outcome::Passed,
                Some("failed") => Outcome::Failed,
                _ => Outcome::Unknown,
            },
            exit_code: exit_code.and_then(|code| i32::try_from(code).ok()),
            ..empty(one, node, CheckKind::Tests, format!("{}.{index}", row.id))
        }
    })
    .collect()
}

/// The checks that the person made from corrections, as Orchevia tested them on
/// an answer. A rule that the AI was only told is no check.
fn yours(one: &One<'_>, node: &Node, row: &StoredNodeResult) -> Vec<Check> {
    let about = one.about(row);
    if row.status == "skipped" || not_real(one, row).is_some() {
        return Vec::new();
    }
    let kept = (about["checks"]["kept"].as_array().into_iter().flatten())
        .filter_map(|says| Some((says.as_str()?.to_string(), None)));
    let broken = (crate::engine::broken_in(row).into_iter()).map(|one| (one.says, Some(one.why)));
    (kept.chain(broken).enumerate())
        .map(|(index, (says, why))| Check {
            what: short(&says, MOST_WORDS),
            at: at(row),
            earlier: is_earlier(about),
            outcome: if why.is_some() {
                Outcome::Failed
            } else {
                Outcome::Passed
            },
            detail: short(&why.unwrap_or_default(), MOST_WORDS),
            ..empty(one, node, CheckKind::Yours, format!("{}~{index}", row.id))
        })
        .collect()
}

fn latest_ids<'a>(one: &'a One<'_>) -> HashMap<&'a str, i64> {
    (one.latest().into_iter())
        .map(|(id, row)| (id, row.id))
        .collect()
}

pub(super) fn of(one: &One<'_>) -> Vec<Check> {
    let mut all = recorded(one);
    compare(one, &mut all, &latest_ids(one));
    all
}

/// How many checks of the workflow itself failed first and passed later. What
/// an AI tried inside its step is its own work, and facts are counted apart.
pub(super) fn repaired(one: &One<'_>) -> usize {
    let own = |check: &&Check| {
        !check.by_ai
            && matches!(
                check.kind,
                CheckKind::Tests
                    | CheckKind::Command
                    | CheckKind::Online
                    | CheckKind::Yours
                    | CheckKind::Invoices
            )
    };
    // Two failures before it passed are one problem.
    let steps: HashSet<String> = (recorded(one).iter())
        .filter(own)
        .filter(|check| check.repaired_at.is_some())
        .map(|check| check.node_id.clone())
        .collect();
    steps.len()
}

/// The checks as the run wrote them down, without a look at the files.
fn recorded(one: &One<'_>) -> Vec<Check> {
    let mut all: Vec<Check> = Vec::new();
    let latest = latest_ids(one);
    for row in one.rows.iter().filter(|row| one.is_result(row)) {
        let Some(node) = one.node(&row.node_id) else {
            continue;
        };
        if node.kind == NodeKind::Agent {
            all.extend(by_ai(one, node, row));
            all.extend(yours(one, node, row));
            continue;
        }
        let Some(kind) = kind_of(one, node) else {
            continue;
        };
        let is_latest = latest.get(node.id.as_str()) == Some(&row.id);
        let Some(mut check) = of_row(one, node, kind, row) else {
            continue;
        };
        // A round of a loop that did not come to a check again.
        if check.outcome == Outcome::Skipped && !is_latest {
            continue;
        }
        // Another round can be about another invoice, so [`settle`] decides.
        check.superseded = !is_latest && kind != CheckKind::Invoices;
        all.push(check);
    }
    let reached: Vec<&str> = latest.keys().copied().collect();
    if one.is_over() {
        for node in &one.workflow.nodes {
            let Some(kind) = kind_of(one, node).filter(|kind| *kind != CheckKind::Condition) else {
                continue;
            };
            if !reached.contains(&node.id.as_str()) {
                all.push(Check {
                    skipped: Some(Skipped::NotReached),
                    ..empty(one, node, kind, format!("{}/{}", one.run.id, node.id))
                });
            }
        }
    }
    settle(&mut all);
    all
}

/// Which failures a later try of the same check repaired. The same command
/// counts as the same check, also when an AI ran it first and a step later.
fn settle(all: &mut [Check]) {
    for index in 0..all.len() {
        let (before, after) = all.split_at_mut(index + 1);
        let Some(check) = before.last_mut() else {
            continue;
        };
        let same = |later: &&Check| {
            let words = !check.what.is_empty() && later.what == check.what;
            let step = later.node_id == check.node_id;
            later.ran()
                && later.kind == check.kind
                && match check.kind {
                    CheckKind::Yours => words && step,
                    CheckKind::Invoices => check.invoices.are_in(&later.invoices, step),
                    _ => words || (!later.by_ai && step),
                }
        };
        let Some(last) = after.iter().rev().find(same) else {
            continue;
        };
        check.superseded = true;
        if check.outcome == Outcome::Failed && last.outcome == Outcome::Passed {
            check.repaired_at = Some(last.at.clone());
        }
    }
}

/// The folder that a step worked in, as it was then.
pub(super) fn folder_of(about: &Value) -> Option<folder::Tested> {
    serde_json::from_value(about.get(folder::KEY)?.clone()).ok()
}

/// When these files were saved last.
fn saved(folder: &str, names: &[String]) -> Option<String> {
    (names.iter())
        .filter_map(|name| {
            let meta = std::fs::metadata(Path::new(folder).join(name)).ok()?;
            meta.modified().ok()
        })
        .max()
        .map(|at| chrono::DateTime::<chrono::Utc>::from(at).to_rfc3339())
}

/// How the files of a folder are now, beside those of then.
pub(super) fn since(tested: &folder::Tested) -> (RanOn, Option<Changed>) {
    let mut ran_on = RanOn {
        commit: tested.before.commit.clone(),
        files: tested.before.files.len(),
        now_commit: None,
    };
    let changed = match folder::compare(tested) {
        folder::Now::Same { commit } => {
            ran_on.now_commit = commit.filter(|commit| *commit != ran_on.commit);
            None
        }
        folder::Now::Unknown => None,
        folder::Now::Changed { files, commit } => Some(Changed {
            at: saved(&tested.before.folder, &files),
            revision: if commit == tested.before.commit {
                String::new()
            } else {
                commit
            },
            names: files.into_iter().take(5).collect(),
            gone: false,
        }),
    };
    (ran_on, changed)
}

/// Compare the files of each check that still counts with those of now.
fn compare(one: &One<'_>, all: &mut [Check], latest: &HashMap<&str, i64>) {
    let mut known: HashMap<i64, Option<(RanOn, Option<Changed>)>> = HashMap::new();
    for check in all.iter_mut().filter(|check| !check.superseded) {
        if check.outcome == Outcome::Skipped {
            continue;
        }
        let Some(row) = latest.get(check.node_id.as_str()) else {
            continue;
        };
        let seen = known.entry(*row).or_insert_with(|| {
            let row = one.rows.iter().find(|other| other.id == *row)?;
            folder_of(one.about(row)).map(|tested| since(&tested))
        });
        if let Some((ran_on, changed)) = seen {
            if matches!(check.kind, CheckKind::Tests | CheckKind::Command) {
                check.ran_on = Some(ran_on.clone());
                check.changed.clone_from(changed);
            }
        }
        if check.changed.is_none() && check.kind == CheckKind::Facts {
            check.changed = one.outdated.get(&check.node_id).cloned();
        }
    }
}
