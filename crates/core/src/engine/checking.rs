//! Tests the answers of an AI step against the checks that the person made
//! from earlier corrections (`checks.rs`).

use super::*;
use crate::checks::{self, Broken, Check, Given};
use crate::outside::Origins;
use serde_json::{json, Value};

/// The mark of a row: which checks its answer kept, and which not.
const MARK: &str = "checks";

/// What tests the answers of one step.
pub(super) struct Judge {
    checks: Vec<Check>,
    given: Given,
    /// Whether the AI may write its answer once more. Not when it sends or
    /// changes something by itself, or could do so again meanwhile: that would
    /// happen twice.
    again: bool,
}

impl Judge {
    /// `None` for a step without checks that are on.
    pub fn of(node: &Node, vars: HashMap<String, String>, origins: &Origins) -> Option<Self> {
        let checks: Vec<Check> = checks::on(node).into_iter().cloned().collect();
        (!checks.is_empty()).then(|| {
            let mails = origins.mails(&vars);
            Self {
                checks,
                given: Given::of(node, origins.rules_of(node), vars, mails),
                again: false,
            }
        })
    }

    /// The AI writes a wrong answer once more, when it can be held to that.
    pub fn with_writer(self, node: &Node, writer: Option<&AgentProfile>) -> Self {
        Self {
            again: writer.is_some() && sending::kind_of(node).is_none(),
            ..self
        }
    }

    pub fn may_ask_again(&self) -> bool {
        self.again
    }

    pub fn broken(&self, answer: &str) -> Vec<Broken> {
        checks::broken(&self.checks.iter().collect::<Vec<_>>(), answer, &self.given)
    }

    /// The answer keeps to no more than this: what a fixed rule tested, and
    /// what the AI was only told.
    pub fn mark(&self, broken: &[Broken], metadata: &mut Value) {
        let is_broken = |check: &Check| broken.iter().any(|one| one.says == check.says.trim());
        let says = |tested: bool| -> Vec<&str> {
            (self.checks.iter())
                .filter(|check| checks::is_tested(check) == tested && !is_broken(check))
                .map(|check| check.says.trim())
                .collect()
        };
        let mut mark = json!({ "kept": says(true), "told": says(false) });
        if !broken.is_empty() {
            mark["broken"] = json!(broken);
        }
        metadata[MARK] = mark;
    }
}

impl Judge {
    /// The mark of words that the person goes on with. They count, also when
    /// they break a check.
    pub fn accept(&self, words: &str, metadata: &mut Value) {
        if !self.broken(words).is_empty() {
            self.pass(words, &[], None, metadata);
        } else {
            self.mark(&[], metadata);
        }
    }

    /// `before` stopped the answer that these words replace.
    fn pass(&self, words: &str, before: &[Broken], from: Option<String>, metadata: &mut Value) {
        let broken = self.broken(words);
        self.mark(&broken, metadata);
        if let Some(mark) = metadata[MARK].as_object_mut() {
            mark.remove("broken");
            mark.insert(
                "letPass".into(),
                json!({ "before": before, "rules": broken, "edited": true, "browser": from }),
            );
        }
    }
}

/// Whether the checks of its step looked at the answer of this row.
pub(crate) fn was_tested(row: &StoredNodeResult) -> bool {
    let about: Value = serde_json::from_str(&row.structured_json).unwrap_or_default();
    about[MARK].is_object()
}

/// The checks that the answer of this row broke.
pub(crate) fn broken_in(row: &StoredNodeResult) -> Vec<Broken> {
    let about: Value = serde_json::from_str(&row.structured_json).unwrap_or_default();
    serde_json::from_value(about[MARK]["broken"].clone()).unwrap_or_default()
}

/// The AI was asked to write its answer again, and the run waited before it
/// did: the answer that broke a check.
pub(super) fn left_open(db: &SqliteDb, run_id: &str, node_id: &str) -> Option<StoredNodeResult> {
    let rows = db.list_node_results(run_id).ok()?;
    let last = rows.into_iter().rev().find(|row| row.node_id == node_id)?;
    (last.status == "retrying" && !broken_in(&last).is_empty()).then_some(last)
}

/// What the AI is told then.
pub(super) fn again(row: &StoredNodeResult) -> String {
    checks::again(&broken_in(row), &row.stdout)
}

/// Nobody can write that answer again, so the person decides about it.
pub(super) fn give_up(db: &SqliteDb, row: &StoredNodeResult) {
    let _ = db.record_node_result(NewNodeResult {
        run_id: &row.run_id,
        node_id: &row.node_id,
        status: "failed",
        exit_code: row.exit_code,
        stdout: &row.stdout,
        stderr: &row.stderr,
        error: Some(&checks::stopped(&broken_in(row))),
        attempt: row.attempt,
        duration_ms: 0,
        structured_json: &row.structured_json,
    });
}

/// A sample answer of a dry run is tested like a real one.
pub(super) fn of_sample(
    db: &SqliteDb,
    task: &TaskInput,
    answer: &str,
    metadata: &mut Value,
) -> Option<String> {
    let vars = rehearse::vars_of(db, task).ok()?;
    let judge = Judge::of(&task.node, vars, &task.origins)?;
    let broken = judge.broken(answer);
    judge.mark(&broken, metadata);
    (!broken.is_empty()).then(|| checks::stopped(&broken))
}

/// The answer that a check stopped, with the words that the person goes on
/// with. Other words are tested again, so that the result tells about them.
/// `None` when no check stopped this step.
pub(super) fn let_pass(
    row: &StoredNodeResult,
    words: &str,
    judge: Option<&Judge>,
) -> Option<StoredNodeResult> {
    if row.status != "failed" {
        return None;
    }
    let broken = broken_in(row);
    if broken.is_empty() {
        return None;
    }
    let mut about: Value = serde_json::from_str(&row.structured_json).ok()?;
    let edited = words.trim() != row.stdout.trim();
    let from = crate::decided_from::here();
    if let Some(judge) = judge.filter(|_| edited) {
        judge.pass(words, &broken, from, &mut about);
    } else {
        let mark = about[MARK].as_object_mut()?;
        mark.remove("broken");
        mark.insert(
            "letPass".into(),
            json!({ "rules": broken, "edited": edited, "browser": from }),
        );
    }
    // The severity and the like were read from the old words.
    if let Some(severity) = crate::review::reported_severity(words) {
        about["severity"] = json!(severity);
    } else if let Some(all) = about.as_object_mut() {
        all.remove("severity");
    }
    Some(StoredNodeResult {
        status: "succeeded".into(),
        stdout: words.to_string(),
        error: None,
        structured_json: about.to_string(),
        ..row.clone()
    })
}
