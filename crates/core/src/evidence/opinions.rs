//! What other AIs said about the answers of a run, and what is still open of
//! it (`second_opinion.rs`).

use super::{checks, One, Open, OpenKind, Opinion};
use crate::decided_from::What;
use crate::second_opinion::{self as second, State, ASKS};

/// The last result of each step that other AIs checked, or the question to the
/// person when the run waits there.
pub(super) fn of(one: &One<'_>) -> Vec<Opinion> {
    let mut found = Vec::new();
    for node in &one.workflow.nodes {
        let rows = one.rows.iter().rev();
        let mut rows = rows.filter(|row| row.node_id == node.id && row.status != "checked");
        let Some(last) = rows.next() else { continue };
        let waits = second::part_of(one.about(last)) == Some(ASKS) && !one.is_over();
        let row = match waits {
            true => Some(last),
            false => one.latest().get(node.id.as_str()).copied(),
        };
        let Some(row) = row else { continue };
        // Nobody is asked in a dry run, which its label says once.
        if checks::not_real(one, row).is_some_and(|why| why == super::Skipped::Sample) {
            continue;
        }
        let Some(said) = second::opinions_in(one.about(row)) else {
            continue;
        };
        let device = said.decided.as_ref().and_then(|_| {
            let answered = one.rows.iter().rev().find(|other| {
                other.id < row.id
                    && other.node_id == node.id
                    && other.status == crate::questions::ANSWERED
            })?;
            one.devices.get(What::Result, answered.id)
        });
        found.push(Opinion {
            node_id: node.id.clone(),
            step: one.step(&node.id),
            at: super::at(row),
            waits,
            failed: row.status == "failed",
            earlier: one.about(row).get("reusedFrom").is_some(),
            device,
            said,
        });
    }
    found
}

/// What nobody settled, and who did not check. While the run waits, the
/// question to the person says it.
pub(super) fn open(opinions: &[Opinion]) -> Vec<Open> {
    let mut all = Vec::new();
    for one in opinions.iter().filter(|one| !one.waits) {
        if one.said.decided.is_none() {
            all.extend(one.said.open().into_iter().map(|point| {
                let said = point.now();
                Open {
                    note: format!(
                        "{}: {}",
                        one.said.name(&point.by),
                        super::short(&said.why, 240)
                    ),
                    ..Open::new(OpenKind::Opinion, &one.step, super::short(&said.words, 240))
                }
            }));
        }
        let missing: Vec<&str> = (one.said.by.iter())
            .filter(|by| by.state != State::Checked)
            .map(|by| by.name.as_str())
            .collect();
        if !missing.is_empty() {
            all.push(Open {
                count: Some(missing.len()),
                ..Open::new(OpenKind::NotChecked, &one.step, missing.join(", "))
            });
        }
    }
    all
}
