//! What people decided in a run, and what is still open.

use super::{
    Answered, Check, CheckKind, Decision, DecisionKind, Disagreement, LetThrough, One, Open,
    OpenKind, Outcome, Skipped, Statement,
};
use crate::actions::{Action, Proof, State};
use crate::db::{DbResult, RunStatus, StoredNodeResult};
use crate::decided_from::What;
use crate::exact::{exact_in, Exact};
use crate::feedback;
use crate::questions;
use std::collections::HashMap;
use std::path::Path;

fn decision(kind: DecisionKind, step: String, at: String) -> Decision {
    Decision {
        kind,
        step,
        at,
        words: String::new(),
        changed_words: Vec::new(),
        allowed: Vec::new(),
        broken: Vec::new(),
        answers: Vec::new(),
        result: String::new(),
        again: Vec::new(),
        count: None,
        device: None,
    }
}

fn allowed(exact: &Exact) -> Vec<LetThrough> {
    (exact.actions.iter())
        .flat_map(|action| &action.checks)
        .flat_map(|check| &check.allowed)
        .map(|allowed| LetThrough {
            words: allowed.words.clone(),
            why: allowed.why.clone(),
            note: allowed.note.clone(),
        })
        .collect()
}

fn approval(one: &One<'_>, row: &StoredNodeResult) -> Decision {
    let by_itself = crate::standing::by_itself(row);
    let kind = match row.status.as_str() {
        _ if by_itself => DecisionKind::ByItself,
        "approved" => DecisionKind::Approved,
        _ => DecisionKind::Rejected,
    };
    let exact = exact_in(&row.structured_json);
    let edited = exact.iter().flat_map(|exact| &exact.actions);
    Decision {
        words: row.stdout.trim().to_string(),
        changed_words: (edited.filter(|action| action.edited))
            .map(|action| action.does.clone())
            .collect(),
        allowed: exact.as_ref().map(allowed).unwrap_or_default(),
        device: one.devices.get(What::Result, row.id).filter(|_| !by_itself),
        ..decision(kind, one.step(&row.node_id), super::at(row))
    }
}

/// Questions of an AI step with what the person said.
fn answers(one: &One<'_>, row: &StoredNodeResult) -> Option<Decision> {
    let answers = questions::answers_of(row)?;
    let asked = one.about(row)["questionsResultId"].as_i64()?;
    let round = one.rows.iter().find(|other| other.id == asked)?;
    // The points of other AIs stand beside their answer (`opinions.rs`).
    let short = questions::is_second_opinion(round);
    let said: HashMap<&str, String> = (answers.iter())
        .map(|answer| {
            let mut words = answer.choices.clone();
            words.push(answer.text.trim().to_string());
            words.retain(|word| !word.is_empty());
            (answer.id.as_str(), words.join(", "))
        })
        .collect();
    Some(Decision {
        answers: (questions::round_of(round)?.items.into_iter())
            .map(|item| Answered {
                answer: said.get(item.id.as_str()).cloned().unwrap_or_default(),
                question: match item.question.split_once('\n') {
                    Some((first, _)) if short => first.to_string(),
                    _ => item.question,
                },
            })
            .collect(),
        device: one.devices.get(What::Result, row.id),
        ..decision(
            DecisionKind::Answered,
            one.step(&row.node_id),
            super::at(row),
        )
    })
}

/// The steps that a round of corrections did again.
fn again(one: &One<'_>, round: u32) -> Vec<String> {
    let marks = (one.rows.iter()).filter(|row| row.node_id == feedback::ROUND_NODE);
    let mark = marks
        .map(|row| &one.about(row)["feedbackRound"])
        .find(|mark| mark["round"].as_u64() == Some(round.into()));
    let ids = mark.and_then(|mark| mark["affected"].as_array());
    (ids.into_iter().flatten())
        .filter_map(|id| Some(one.step(id.as_str()?)))
        .collect()
}

/// An entry of a table that a person decided about, or that waits.
struct Entry {
    id: i64,
    step: String,
    place: String,
    state: String,
    decided_at: String,
}

fn entries(one: &One<'_>) -> DbResult<Vec<Entry>> {
    let conn = one.db.connection()?;
    let mut found = conn.prepare(
        "SELECT id, node_id, place, state, decided_at FROM record_entries
         WHERE run_id = ?1 ORDER BY decided_at, id",
    )?;
    let rows = found.query_map([&one.run.id], |row| {
        Ok(Entry {
            id: row.get(0)?,
            step: one.step(&row.get::<_, String>(1)?),
            place: row.get(2)?,
            state: row.get(3)?,
            decided_at: row.get(4)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// The person went on with an answer that a check of theirs had stopped. The
/// result of the earlier run says it, and this run uses it.
fn let_pass(one: &One<'_>, row: &StoredNodeResult) -> Option<Decision> {
    let mark = &one.about(row)["checks"]["letPass"];
    let read = |name: &str| -> Option<Vec<LetThrough>> {
        let rules: Vec<crate::checks::Broken> = serde_json::from_value(mark[name].clone()).ok()?;
        let rules = rules.into_iter().map(|rule| LetThrough {
            words: rule.says,
            why: rule.why,
            note: String::new(),
        });
        Some(rules.collect())
    };
    let rules = read("rules")?;
    // Without `before` the rules are those that stopped the words of the AI.
    let (allowed, broken) = match read("before") {
        Some(before) => (before, rules),
        None => (rules, Vec::new()),
    };
    Some(Decision {
        allowed,
        broken,
        result: match mark["edited"] == true {
            true => "edited".into(),
            false => String::new(),
        },
        device: Some(crate::decided_from::Device {
            browser: mark["browser"].as_str().map(str::to_string),
        }),
        ..decision(
            DecisionKind::LetPass,
            one.step(&row.node_id),
            super::at(row),
        )
    })
}

pub(super) fn decisions(one: &One<'_>, sent: &[Action]) -> DbResult<Vec<Decision>> {
    let mut all: Vec<Decision> = Vec::new();
    for row in &one.rows {
        all.extend(let_pass(one, row));
        // The answer of an earlier run is told there.
        if one.about(row).get("reusedFrom").is_some() {
            continue;
        }
        let simulated = super::checks::not_real(one, row).is_some();
        match row.status.as_str() {
            "approved" | "rejected" if !simulated => all.push(approval(one, row)),
            questions::ANSWERED => all.extend(answers(one, row)),
            "skipped" if row.error.as_deref() == Some(crate::run_controls::LEFT_OUT) => {
                all.push(decision(
                    DecisionKind::LeftOut,
                    one.step(&row.node_id),
                    super::at(row),
                ));
            }
            _ => {}
        }
    }
    for item in one.db.list_feedback(&one.run.id)? {
        if item.carried_from.is_some() {
            continue;
        }
        all.push(Decision {
            words: item.text.clone(),
            result: item.status.clone(),
            again: item
                .round
                .map(|round| again(one, round))
                .unwrap_or_default(),
            device: one.devices.get(What::Feedback, item.id),
            ..decision(
                DecisionKind::Feedback,
                one.step(&item.node_id),
                item.created_at.clone(),
            )
        });
    }
    // Entries that were decided the same way for the same table are one line.
    for entry in entries(one)? {
        if entry.state == "waiting" {
            continue;
        }
        let device = one.devices.get(What::Entry, entry.id);
        let name = crate::record_table::name_of(Path::new(&entry.place));
        let same = all.iter_mut().find(|one| {
            one.kind == DecisionKind::Entries
                && one.result == entry.state
                && one.words == name
                && one.device == device
        });
        match same {
            Some(line) => {
                line.count = line.count.map(|count| count + 1);
                line.at = entry.decided_at;
            }
            None => all.push(Decision {
                words: name,
                result: entry.state,
                count: Some(1),
                device,
                ..decision(DecisionKind::Entries, entry.step, entry.decided_at)
            }),
        }
    }
    for action in sent.iter().filter(|action| action.proof == Proof::Person) {
        all.push(Decision {
            words: action.target.clone(),
            result: match action.state {
                State::Confirmed => "sent".into(),
                _ => "notSent".into(),
            },
            device: one.devices.get(What::Action, action.id),
            ..decision(
                DecisionKind::Looked,
                one.step(&action.node_id),
                action.updated_at.to_rfc3339(),
            )
        });
    }
    // Times of the same form, so the order of the words is that of the time.
    all.sort_by(|a, b| a.at.cmp(&b.at));
    Ok(all)
}

pub(super) fn open(
    one: &One<'_>,
    checks: &[Check],
    statements: &[Statement],
    disagreements: &[Disagreement],
    sent: &[Action],
) -> DbResult<Vec<Open>> {
    let mut all: Vec<Open> = Vec::new();
    let paused = one.run.status == RunStatus::Paused;
    for action in sent {
        let kind = match action.state {
            State::Uncertain => OpenKind::Unknown,
            // The step is still at it, unless the run is over.
            State::Pending if one.is_over() => OpenKind::Unknown,
            State::Failed => OpenKind::NotSent,
            _ => continue,
        };
        all.push(Open {
            note: action.problem.clone(),
            ..Open::new(kind, &one.step(&action.node_id), action.target.clone())
        });
    }
    let mut waiting: Vec<(String, String, usize)> = Vec::new();
    for entry in entries(one)? {
        if entry.state != "waiting" {
            continue;
        }
        let same = (waiting.iter_mut())
            .find(|(step, place, _)| *step == entry.step && *place == entry.place);
        match same {
            Some((_, _, count)) => *count += 1,
            None => waiting.push((entry.step, entry.place, 1)),
        }
    }
    all.extend(waiting.into_iter().map(|(step, place, count)| Open {
        count: Some(count),
        ..Open::new(
            OpenKind::Entries,
            &step,
            crate::record_table::name_of(Path::new(&place)),
        )
    }));
    let latest = one.latest();
    let mut steps: Vec<&&StoredNodeResult> = latest.values().collect();
    steps.sort_by_key(|row| row.id);
    let asked = questions::open_questions(&one.rows);
    if !one.is_over() {
        for id in one.workflow.nodes.iter().map(|node| &node.id) {
            if asked.contains(id) {
                all.push(Open::new(OpenKind::Questions, &one.step(id), ""));
            }
        }
    }
    let mut whole_run = String::new();
    let mut stopped = false;
    for row in steps {
        if one.node(&row.node_id).is_none() {
            // A line about the run itself. The step says more, if one failed.
            if row.status == "failed" {
                whole_run = super::short(row.error.as_deref().unwrap_or_default(), 240);
            }
            continue;
        }
        let step = one.step(&row.node_id);
        match row.status.as_str() {
            "paused" if paused => all.push(Open::new(OpenKind::Approval, &step, "")),
            "failed" | "cancelled" => {
                stopped = true;
                // A check that failed is told as a check.
                let own = format!("{}~", row.id);
                let told = (checks.iter()).any(|check| {
                    check.key == row.id.to_string()
                        || (check.outcome == Outcome::Failed && check.key.starts_with(&own))
                });
                if !told {
                    let why = super::short(row.error.as_deref().unwrap_or_default(), 240);
                    all.push(Open {
                        note: why,
                        ..Open::new(OpenKind::Step, &step, "")
                    });
                }
            }
            _ => {}
        }
    }
    if !stopped && !whole_run.is_empty() {
        all.push(Open {
            note: whole_run,
            ..Open::new(OpenKind::Step, "", "")
        });
    }
    if one.is_over() && one.run.status != RunStatus::Succeeded {
        let missing: Vec<String> = (one.workflow.nodes.iter())
            .filter(|node| !latest.contains_key(node.id.as_str()))
            .filter(|node| !checks.iter().any(|check| check.node_id == node.id))
            .filter(|node| {
                use crate::workflow::NodeKind;
                !matches!(node.kind, NodeKind::Start | NodeKind::End)
            })
            .map(|node| one.step(&node.id))
            .collect();
        if !missing.is_empty() {
            all.push(Open {
                count: Some(missing.len()),
                note: missing.join(", "),
                ..Open::new(OpenKind::Step, "", "")
            });
        }
    }
    all.extend(of_checks(one, checks));
    let mut rows: Vec<&&StoredNodeResult> = latest.values().collect();
    rows.sort_by_key(|row| row.id);
    for row in rows {
        // Words that the person wrote are not those that broke the check, but
        // they can break one themselves.
        let through = let_pass(one, row).map(|one| match one.result.is_empty() {
            true => one.allowed,
            false => one.broken,
        });
        all.extend(through.into_iter().flatten().map(|rule| Open {
            ..Open::new(
                OpenKind::Allowed,
                &one.step(&row.node_id),
                format!("{} {}", rule.words, rule.why),
            )
        }));
    }
    all.extend(facts(one));
    for item in one.db.list_feedback(&one.run.id)? {
        let unsolved = [
            feedback::NEEDS_ATTENTION,
            feedback::NOT_PROCESSED,
            feedback::LATE,
        ];
        let in_work = feedback::OPEN.contains(&item.status.as_str());
        if in_work || unsolved.contains(&item.status.as_str()) {
            all.push(Open {
                note: item.decision.clone(),
                ..Open::new(
                    OpenKind::Feedback,
                    &one.step(&item.node_id),
                    super::short(&item.text, 240),
                )
            });
        }
    }
    for statement in statements {
        if let Some(claim) = (statement.claims.iter()).find(|claim| claim.beside.is_empty()) {
            all.push(Open::new(
                OpenKind::Claim,
                &statement.step,
                claim.words.clone(),
            ));
        }
    }
    for disagreement in disagreements {
        // A person who said yes or no after it decided.
        if !disagreement.settled && !disagreement.only_level && disagreement.person.is_none() {
            let steps: Vec<&str> = (disagreement.sides.iter())
                .map(|side| side.step.as_str())
                .collect();
            all.push(Open::new(OpenKind::Disagreement, "", steps.join(", ")));
        }
    }
    Ok(all)
}

fn of_checks(one: &One<'_>, checks: &[Check]) -> Vec<Open> {
    let mut all = Vec::new();
    for check in checks.iter().filter(|check| !check.superseded) {
        let kind = match (check.outcome, check.skipped) {
            // Its facts and its entries are told one by one.
            (Outcome::Failed, _) if check.kind != CheckKind::Facts => OpenKind::CheckFailed,
            (Outcome::Unknown, _) if one.is_over() => OpenKind::CheckFailed,
            (Outcome::Skipped, Some(Skipped::OtherWay)) => continue,
            // A practice run does nothing real, which its label says once.
            (Outcome::Skipped, Some(Skipped::Sample | Skipped::OnlyShown)) => continue,
            (Outcome::Skipped, _) => OpenKind::CheckSkipped,
            _ if check.changed.is_some() => {
                let names = check.changed.as_ref().map(|one| one.names.join(", "));
                all.push(Open {
                    note: names.unwrap_or_default(),
                    ..Open::new(OpenKind::Changed, &check.step, check.what.clone())
                });
                continue;
            }
            _ => continue,
        };
        all.push(Open {
            note: check.detail.clone(),
            ..Open::new(kind, &check.step, check.what.clone())
        });
    }
    all
}

/// Facts without a source that nobody decided about, and those that a person
/// let through.
fn facts(one: &One<'_>) -> Vec<Open> {
    let mut all: Vec<Open> = Vec::new();
    let mut decided: Vec<String> = Vec::new();
    let latest = one.latest();
    let mut rows: Vec<&&StoredNodeResult> = latest.values().collect();
    rows.sort_by_key(|row| row.id);
    for row in &rows {
        if row.status != "approved" {
            continue;
        }
        let Some(exact) = exact_in(&row.structured_json) else {
            continue;
        };
        for action in &exact.actions {
            for check in &action.checks {
                // The person saw the facts of these words, also changed ones.
                decided.push(check.node_id.clone());
                for problem in check.open() {
                    all.push(Open {
                        note: problem.why,
                        ..Open::new(OpenKind::Fact, &action.step, problem.words)
                    });
                }
                for allowed in &check.allowed {
                    let note = if allowed.note.trim().is_empty() {
                        allowed.why.clone()
                    } else {
                        allowed.note.clone()
                    };
                    all.push(Open {
                        note,
                        ..Open::new(OpenKind::Allowed, &action.step, allowed.words.clone())
                    });
                }
            }
        }
    }
    for row in rows {
        let facts = &one.about(row)["facts"];
        if decided.contains(&row.node_id) || super::checks::not_real(one, row).is_some() {
            continue;
        }
        let Ok(report) = serde_json::from_value::<crate::claims::Report>(facts["report"].clone())
        else {
            continue;
        };
        let pass = (one.node(&row.node_id))
            .and_then(|node| node.config.data.as_ref()?.check())
            .map(|check| check.pass.clone())
            .unwrap_or_default();
        let step = one.step(&row.node_id);
        all.extend((report.problems(&pass).into_iter()).map(|problem| Open {
            note: problem.why,
            ..Open::new(OpenKind::Fact, &step, problem.words)
        }));
    }
    all
}
