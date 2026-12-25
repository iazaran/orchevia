//! What AI steps say, beside what was really tested, and where they do not
//! say the same.

use super::checks::{folder_of, not_real, since};
use super::said::{self, Said};
use super::{
    at, Check, CheckKind, Claim, Disagreement, One, Outcome, PersonSaid, Side, Statement,
    TestedValue, WentOn,
};
use crate::conditions::eval_condition_in;
use crate::db::StoredNodeResult;
use crate::workflow::{classify_edge_label, ConditionConfig, EdgeKind, Node, NodeKind};
use std::collections::{HashMap, HashSet};

/// Checks beside one sentence.
const MOST_BESIDE: usize = 5;
/// Disagreements of earlier rounds that are still shown.
const MOST_SETTLED: usize = 3;

/// One answer of an AI step.
struct Opinion<'a> {
    row: &'a StoredNodeResult,
    said: Said,
    /// It changed files itself, so what it says about them is no review.
    worked: bool,
}

impl Opinion<'_> {
    fn good(&self) -> Option<bool> {
        self.said.good.filter(|_| !self.worked)
    }
}

/// The answers of every AI step in the order of the run.
fn opinions<'a>(one: &'a One<'_>) -> Vec<Opinion<'a>> {
    (one.rows.iter())
        .filter(|row| row.status == "succeeded" && one.is_ai(&row.node_id) && one.is_result(row))
        .filter(|row| not_real(one, row).is_none() && !row.stdout.trim().is_empty())
        .map(|row| {
            let files = one.about(row)["agentDigest"]["files"].as_array();
            Opinion {
                row,
                said: said::read(&row.stdout, &one.step(&row.node_id)),
                worked: files.is_some_and(|files| !files.is_empty()),
            }
        })
        .collect()
}

/// The last answer of each step, in the order of the run.
fn latest<'a, 'b>(all: &'b [Opinion<'a>]) -> Vec<&'b Opinion<'a>> {
    let mut found: Vec<&Opinion> = Vec::new();
    for opinion in all.iter().rev() {
        if !found
            .iter()
            .any(|one| one.row.node_id == opinion.row.node_id)
        {
            found.push(opinion);
        }
    }
    found.reverse();
    found
}

pub(super) fn statements(one: &One<'_>, checks: &[Check]) -> Vec<Statement> {
    let opinions = opinions(one);
    latest(&opinions)
        .into_iter()
        .map(|opinion| {
            let row = opinion.row;
            let said = &opinion.said;
            let mut tests: Vec<&Check> = (checks.iter())
                .filter(|check| check.kind == CheckKind::Tests)
                .filter(|check| check.outcome != Outcome::Skipped && !check.superseded)
                .collect();
            // Those that it ran itself come first.
            tests.sort_by_key(|check| check.node_id != row.node_id);
            let beside: Vec<String> = (tests.iter())
                .take(MOST_BESIDE)
                .map(|check| check.key.clone())
                .collect();
            Statement {
                node_id: row.node_id.clone(),
                step: one.step(&row.node_id),
                at: at(row),
                good: opinion.good(),
                severity: said.severity.clone(),
                findings: said.findings.len(),
                words: said.words.clone(),
                claims: (said.claims.iter())
                    .map(|words| Claim {
                        words: words.clone(),
                        beside: beside.clone(),
                    })
                    .collect(),
                proposals: not_run(one, checks, &said.proposals),
                changed: folder_of(one.about(row))
                    .and_then(|tested| since(&tested).1)
                    .or_else(|| one.outdated.get(&row.node_id).cloned()),
            }
        })
        .collect()
}

/// The values that a check which really ran names in its command or its output.
fn tested(one: &One<'_>, checks: &[Check], values: &[String]) -> Vec<TestedValue> {
    let mut found = Vec::new();
    for value in values {
        let hit = checks.iter().rev().find_map(|check| {
            if check.kind != CheckKind::Tests || !check.ran() {
                return None;
            }
            let line = said::line_with(&check.what, value).or_else(|| {
                let row = (one.rows.iter()).find(|row| row.id.to_string() == check.key)?;
                said::line_with(&format!("{}\n{}", row.stdout, row.stderr), value)
            })?;
            Some(TestedValue {
                value: value.clone(),
                step: check.step.clone(),
                outcome: check.outcome,
                line,
            })
        });
        found.extend(hit);
    }
    found
}

/// The proposed tests whose values no check names.
fn not_run(one: &One<'_>, checks: &[Check], proposals: &[String]) -> Vec<String> {
    (proposals.iter())
        .filter(|words| {
            let values = said::values(words);
            values.is_empty() || tested(one, checks, &values).len() < values.len()
        })
        .cloned()
        .collect()
}

fn side(one: &One<'_>, opinion: &Opinion) -> Side {
    Side {
        node_id: opinion.row.node_id.clone(),
        step: one.step(&opinion.row.node_id),
        good: opinion.good(),
        severity: opinion.said.severity.clone(),
        words: opinion.said.words.clone(),
    }
}

/// Whether some say that it is fine and others that it is not.
fn differ(sides: &[&Opinion]) -> bool {
    let says = |good: bool| sides.iter().any(|side| side.good() == Some(good));
    says(true) && says(false)
}

pub(super) fn disagreements(one: &One<'_>, checks: &[Check]) -> Vec<Disagreement> {
    let all = opinions(one);
    let mut found = Vec::new();
    let now: Vec<&Opinion> = (latest(&all).into_iter())
        .filter(|opinion| opinion.good().is_some())
        .collect();
    let mut rounds: HashMap<&str, Vec<&Opinion>> = HashMap::new();
    for opinion in &all {
        let round = rounds.entry(&opinion.row.node_id).or_default();
        round.push(opinion);
    }
    // Earlier rounds, whose steps answered again.
    let most = rounds.values().map(Vec::len).max().unwrap_or_default();
    for round in 0..most.saturating_sub(1) {
        let mut sides: Vec<&Opinion> = (rounds.values())
            .filter(|answers| answers.len() > round + 1)
            .filter_map(|answers| answers.get(round).copied())
            .filter(|opinion| opinion.good().is_some())
            .collect();
        sides.sort_by_key(|opinion| opinion.row.id);
        if differ(&sides) {
            found.push(disagreement(one, checks, &sides, true));
        }
    }
    let settled = found.len().saturating_sub(MOST_SETTLED);
    found.drain(..settled);
    if differ(&now) {
        found.push(disagreement(one, checks, &now, repaired(&all, &now)));
    }
    found.extend(levels(one, &latest(&all)));
    found
}

/// Whether the work was changed after the last one that was not content, and
/// only those who looked after that say that it is fine.
fn repaired(all: &[Opinion], sides: &[&Opinion]) -> bool {
    let row = |good: bool| {
        let rows = sides.iter().filter(move |side| side.good() == Some(good));
        rows.map(|side| side.row.id)
    };
    let (Some(bad), Some(fine)) = (row(false).max(), row(true).max()) else {
        return false;
    };
    all.iter()
        .any(|opinion| opinion.worked && opinion.row.id > bad && opinion.row.id < fine)
}

fn disagreement(
    one: &One<'_>,
    checks: &[Check],
    sides: &[&Opinion],
    settled: bool,
) -> Disagreement {
    let against = || sides.iter().filter(|side| side.good() == Some(false));
    let place = against().find_map(|side| side.said.findings.iter().find(|one| one.file.is_some()));
    let mut values: Vec<String> = Vec::new();
    for side in against() {
        let mut texts = vec![side.said.words.clone()];
        for finding in &side.said.findings {
            texts.push(format!("{}\n{}", finding.title, finding.explanation));
        }
        for value in texts.iter().flat_map(|text| said::values(text)) {
            if !values.contains(&value) {
                values.push(value);
            }
        }
    }
    let mut proposals: Vec<String> = (sides.iter())
        .flat_map(|side| side.said.proposals.iter().cloned())
        .collect();
    proposals.dedup();
    let last = sides.iter().map(|side| side.row.id).max().unwrap_or(0);
    let person = (one.rows.iter())
        .filter(|row| row.id > last && !crate::standing::by_itself(row))
        .find(|row| matches!(row.status.as_str(), "approved" | "rejected"))
        .map(|row| PersonSaid {
            step: one.step(&row.node_id),
            approved: row.status == "approved",
        });
    Disagreement {
        only_level: false,
        file: place.and_then(|finding| finding.file.clone()),
        line: place.and_then(|finding| finding.line_start),
        sides: sides.iter().map(|opinion| side(one, opinion)).collect(),
        went_on: went_on(one, sides, last),
        person,
        tested: tested(one, checks, &values),
        proposals: not_run(one, checks, &proposals),
        settled,
    }
}

/// The step that a clause of a condition reads.
fn read_by(left: &str) -> Option<&str> {
    left.strip_prefix("node.")?.split('.').next()
}

/// The first step after them that chose a way, and whose answer led there.
fn went_on(one: &One<'_>, sides: &[&Opinion], last: i64) -> Option<WentOn> {
    let (row, node, condition) = (one.rows.iter())
        .filter(|row| row.id > last && row.status == "succeeded")
        .find_map(|row| {
            let node = one.node(&row.node_id)?;
            let condition = node.config.condition.as_ref()?;
            (node.kind == NodeKind::Condition).then_some((row, node, condition))
        })?;
    let answer = match one.about(row)["branch"].as_str()? {
        "true" => true,
        "false" => false,
        _ => return None,
    };
    let kind = if answer {
        EdgeKind::TrueBranch
    } else {
        EdgeKind::FalseBranch
    };
    let next = (one.workflow.edges.iter())
        .find(|edge| edge.source == node.id && classify_edge_label(edge.label.as_deref()) == kind)
        .map(|edge| one.step(&edge.target));
    Some(WentOn {
        step: one.step(&node.id),
        answer,
        with: followed(one, sides, node, condition, row.id, answer),
        next,
    })
}

/// Whose answer led there: that of the clauses which decided, or of the ones
/// that say the same as a step in between which summed them up.
fn followed(
    one: &One<'_>,
    sides: &[&Opinion],
    node: &Node,
    condition: &ConditionConfig,
    before: i64,
    answer: bool,
) -> Vec<String> {
    let mut vars = HashMap::new();
    let language = crate::engine::told_in(one.db, &one.run, &one.workflow);
    for row in one.rows.iter().filter(|row| row.id < before) {
        if one.is_result(row) {
            crate::engine::insert_row_vars(&mut vars, row, language);
        }
    }
    let mut steps: HashSet<&str> = HashSet::new();
    for clause in &condition.clauses {
        let alone = ConditionConfig {
            clauses: vec![clause.clone()],
            ..condition.clone()
        };
        if eval_condition_in(&alone, &vars, language) == Ok(answer) {
            steps.extend(read_by(&clause.left));
        }
    }
    let direct: Vec<String> = (sides.iter())
        .filter(|side| steps.contains(side.row.node_id.as_str()))
        .map(|side| one.step(&side.row.node_id))
        .collect();
    if !direct.is_empty() {
        return direct;
    }
    let summed = (one.rows.iter().rev())
        .filter(|row| row.id < before && row.node_id != node.id)
        .find(|row| steps.contains(row.node_id.as_str()) && one.is_ai(&row.node_id));
    let Some(good) = summed.and_then(|row| said::read(&row.stdout, "").good) else {
        return Vec::new();
    };
    (sides.iter())
        .filter(|side| side.good() == Some(good))
        .map(|side| one.step(&side.row.node_id))
        .collect()
}

/// Findings at the same place with another level.
fn levels(one: &One<'_>, sides: &[&Opinion]) -> Vec<Disagreement> {
    let mut places: Vec<((String, i64), Vec<Side>)> = Vec::new();
    for opinion in sides {
        for finding in &opinion.said.findings {
            let Some((file, line)) = finding.file.clone().zip(finding.line_start) else {
                continue;
            };
            let place = (file, line);
            let told = Side {
                severity: Some(finding.severity.clone()),
                words: finding.title.clone(),
                ..side(one, opinion)
            };
            match places.iter_mut().find(|(known, _)| *known == place) {
                Some((_, told_before)) => told_before.push(told),
                None => places.push((place, vec![told])),
            }
        }
    }
    (places.into_iter())
        .filter(|(_, sides)| {
            sides
                .iter()
                .any(|a| (sides.iter()).any(|b| a.node_id != b.node_id && a.severity != b.severity))
        })
        .map(|((file, line), sides)| Disagreement {
            only_level: true,
            file: Some(file),
            line: Some(line),
            sides,
            went_on: None,
            person: None,
            tested: Vec::new(),
            proposals: Vec::new(),
            settled: false,
        })
        .collect()
}
