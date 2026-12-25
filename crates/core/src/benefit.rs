//! What the work on this computer brought (v1.2.0): finished pieces of work,
//! the time that they saved, what AI steps cost, problems that were caught
//! before they went out, and how often people had to correct a result.
//!
//! Two kinds of numbers never mix. What the runs wrote down is counted. What
//! rests on a number that the person typed is an estimate: the minutes by hand
//! (`by_hand.rs`) and the values here. Without them there is no estimate.
//! Nothing is started, saved or sent. The sums are mirrored in
//! `src/lib/benefit.ts`.

mod pieces;
#[cfg(test)]
mod tests;

pub(crate) use pieces::Reader;

use crate::db::SqliteDb;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// What the person typed about the value of work. It stays on this computer.
pub const SETTING: &str = "work.value";
pub const MAX_BYTES: usize = 400;
/// The runs behind the numbers that are given out, newest first. The numbers
/// count all of them.
const MOST_PIECES: usize = 1_000;

/// Mirrored by `WorkValue`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Value {
    /// What an hour of work costs, in the currency of the person.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hourly: Option<f64>,
    /// `EUR`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub currency: String,
    /// What one US dollar costs in that currency. AI programs report dollars.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_usd: Option<f64>,
    /// How many minutes the person needs for one look: to approve, to answer,
    /// to correct or to decide about an entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub look_minutes: Option<f64>,
}

/// An empty text means that nothing was typed.
pub fn parse(value: &str) -> Result<Value, String> {
    if value.trim().is_empty() {
        return Ok(Value::default());
    }
    // A list would be read as the fields in their order.
    let fields: Result<serde_json::Map<String, serde_json::Value>, _> = serde_json::from_str(value);
    let value: Value = fields
        .and_then(|fields| serde_json::from_value(fields.into()))
        .map_err(|_| "This is not what Orchevia knows about the value of work.".to_string())?;
    let between = |number: Option<f64>, least: f64, most: f64| {
        number.is_none_or(|number| number.is_finite() && (least..=most).contains(&number))
    };
    if !between(value.hourly, 0.01, 100_000.0) {
        return Err("Enter what an hour costs, from 0.01 to 100000.".into());
    }
    let code = value.currency.len() == 3 && value.currency.bytes().all(|b| b.is_ascii_uppercase());
    if !(code || value.currency.is_empty() && value.hourly.is_none() && value.per_usd.is_none()) {
        return Err("Enter a currency with three letters, such as EUR.".into());
    }
    if !between(value.per_usd, 0.000_001, 1_000_000.0) {
        return Err("Enter what one US dollar costs in your currency.".into());
    }
    if !between(value.look_minutes, 0.0, 480.0) {
        return Err("Enter the minutes for one look, from 0 to 480.".into());
    }
    Ok(value)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub from: DateTime<Utc>,
    /// Not included.
    pub to: DateTime<Utc>,
    /// Empty: every workflow.
    #[serde(default)]
    pub workflow_ids: Vec<String>,
}

/// How a piece of work ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ended {
    Finished,
    /// There was nothing new, so it had nothing to do.
    Nothing,
    /// It ran to its end, but a person said no to the result.
    Declined,
    Failed,
    Stopped,
    #[default]
    Open,
}

/// One piece of work: a run that a person, a schedule or a watcher started,
/// with the runs that its steps started and those that went on with it after a
/// failure. Mirrored by `Piece`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    /// The last run of it.
    pub run_id: String,
    /// The runs before that one, which it goes on with.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub earlier: Vec<String>,
    pub workflow_id: String,
    pub started_at: DateTime<Utc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<DateTime<Utc>>,
    pub ended: Ended,
    /// What AI steps reported, without those on a monthly plan or free use.
    pub cost_usd: f64,
    /// AI steps that did not say what they cost.
    pub unknown_costs: u32,
    /// AI steps on a monthly plan or free use.
    pub on_plan: u32,
    /// Entries that a table had already, so they were not written twice.
    pub duplicates: u32,
    /// Facts and promises without a source, or against one, that were held up.
    pub facts: u32,
    /// Those that a person let through all the same.
    pub let_through: u32,
    /// Checks that failed first and passed later.
    pub repaired: u32,
    /// Approvals that a person said no to, and texts that a person changed.
    pub rejected: u32,
    pub reworded: u32,
    /// How often a person asked for a correction in their own words.
    pub corrections: u32,
    /// How often a person had to look: approvals, answers, corrections and
    /// entries to decide about.
    pub looks: u32,
}

impl Piece {
    /// A person had to change something about the result.
    pub fn corrected(&self) -> bool {
        self.corrections + self.reworded + self.rejected > 0
    }
}

/// Mirrored by `Sums`. The options are estimates; the others are counted.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sums {
    pub finished: u32,
    pub nothing: u32,
    pub declined: u32,
    pub failed: u32,
    pub stopped: u32,
    pub open: u32,
    pub cost_usd: f64,
    pub unknown_costs: u32,
    pub on_plan: u32,
    pub duplicates: u32,
    pub facts: u32,
    pub let_through: u32,
    pub repaired: u32,
    pub rejected: u32,
    pub reworded: u32,
    pub corrections: u32,
    /// Pieces of work with at least one correction.
    pub corrected: u32,
    pub looks: u32,
    /// Finished pieces of the workflows with minutes by hand.
    pub estimated: u32,
    /// What those would have taken by hand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_hand_minutes: Option<f64>,
    /// What people needed to look at the work of the same workflows. `None`:
    /// nobody said how long a look takes, so nothing is taken off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look_minutes: Option<f64>,
    /// The first without the second. It can be less than nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_minutes: Option<f64>,
    /// The saved time in the currency of the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worth: Option<f64>,
    /// The costs of AI in the same currency.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
}

/// Whether the same work was done again on day 8 to 14 after the first result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SecondWeek {
    Used,
    /// Used again, but a person had to change each result.
    Corrected,
    Unused,
    /// It is not over yet.
    Early,
}

/// How a workflow began in the period. Mirrored by `Beginning`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Beginning {
    /// Pieces of work until the first one that was finished, with that one.
    pub tries: u32,
    /// When the first finished one began. `None`: none was finished yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second_week: Option<SecondWeek>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfWorkflow {
    pub workflow_id: String,
    pub workflow: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_hand: Option<u32>,
    pub sums: Sums,
    /// Counted from all of its work, also from what the list leaves out.
    /// `None`: it only looked, or its first piece still runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beginning: Option<Beginning>,
}

/// Mirrored by `Benefit`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Benefit {
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
    pub value: Value,
    pub all: Sums,
    /// Those with the most finished work first.
    pub workflows: Vec<OfWorkflow>,
    /// Newest first.
    pub pieces: Vec<Piece>,
    /// Older ones that count above and are not in the list.
    pub left_out: usize,
}

/// Minutes by hand by workflow, as the person typed them.
pub(crate) fn by_hand(db: &SqliteDb) -> BTreeMap<String, u32> {
    let stored = db.get_setting(crate::by_hand::SETTING).ok().flatten();
    stored
        .filter(|text| crate::by_hand::validate(text).is_ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub(crate) fn value(db: &SqliteDb) -> Value {
    let stored = db.get_setting(SETTING).ok().flatten().unwrap_or_default();
    parse(&stored).unwrap_or_default()
}

/// Add up pieces of work. An advisor can use it for a workflow of its own.
pub fn sum<'a>(
    pieces: impl IntoIterator<Item = &'a Piece>,
    by_hand: &BTreeMap<String, u32>,
    value: &Value,
) -> Sums {
    let mut sums = Sums::default();
    let (mut minutes, mut looks, mut known) = (0.0, 0.0, false);
    for piece in pieces {
        let count = match piece.ended {
            Ended::Finished => &mut sums.finished,
            Ended::Nothing => &mut sums.nothing,
            Ended::Declined => &mut sums.declined,
            Ended::Failed => &mut sums.failed,
            Ended::Stopped => &mut sums.stopped,
            Ended::Open => &mut sums.open,
        };
        *count += 1;
        sums.cost_usd += piece.cost_usd;
        sums.unknown_costs += piece.unknown_costs;
        sums.on_plan += piece.on_plan;
        sums.duplicates += piece.duplicates;
        sums.facts += piece.facts;
        sums.let_through += piece.let_through;
        sums.repaired += piece.repaired;
        sums.rejected += piece.rejected;
        sums.reworded += piece.reworded;
        sums.corrections += piece.corrections;
        sums.corrected += u32::from(piece.corrected());
        sums.looks += piece.looks;
        let Some(each) = by_hand.get(&piece.workflow_id) else {
            continue;
        };
        known = true;
        if piece.ended == Ended::Finished {
            sums.estimated += 1;
            minutes += f64::from(*each);
        }
        // Also for work that failed: the person looked at it all the same.
        looks += f64::from(piece.looks);
    }
    if known {
        sums.by_hand_minutes = Some(minutes);
        sums.look_minutes = value.look_minutes.map(|each| looks * each);
        let saved = minutes - sums.look_minutes.unwrap_or(0.0);
        sums.saved_minutes = Some(saved);
        sums.worth = value.hourly.map(|hourly| saved / 60.0 * hourly);
    }
    sums.cost = if value.currency == "USD" {
        Some(sums.cost_usd)
    } else {
        value.per_usd.map(|rate| sums.cost_usd * rate)
    };
    sums
}

/// `pieces` are all of one workflow, newest first.
fn beginning(pieces: &[&Piece], now: DateTime<Utc>) -> Option<Beginning> {
    // A look that found nothing new and work that still runs were no tries.
    let mut tried: Vec<&Piece> = (pieces.iter().rev().copied())
        .filter(|piece| !matches!(piece.ended, Ended::Nothing | Ended::Open))
        .collect();
    tried.sort_by_key(|piece| piece.started_at);
    let count = |tries: usize| u32::try_from(tries).unwrap_or(u32::MAX);
    let finished = |piece: &&&Piece| piece.ended == Ended::Finished;
    let Some(first) = tried.iter().find(finished).map(|piece| piece.started_at) else {
        return (!tried.is_empty()).then(|| Beginning {
            tries: count(tried.len()),
            first: None,
            second_week: None,
        });
    };
    let tries = tried
        .iter()
        .take_while(|piece| piece.ended != Ended::Finished);
    let day = |number: i64| first + chrono::Duration::days(number);
    let mut later = (tried.iter().filter(finished))
        .filter(|piece| piece.started_at >= day(7) && piece.started_at < day(14))
        .peekable();
    let again = later.peek().is_some();
    let second_week = if later.any(|piece| !piece.corrected()) {
        SecondWeek::Used
    } else if now < day(14) {
        SecondWeek::Early
    } else if again {
        SecondWeek::Corrected
    } else {
        SecondWeek::Unused
    };
    Some(Beginning {
        tries: count(tries.count() + 1),
        first: Some(first),
        second_week: Some(second_week),
    })
}

pub fn what_it_brought(db: &SqliteDb, request: &Request) -> Result<Benefit, String> {
    if request.from >= request.to {
        return Err("The period has to end after it begins.".into());
    }
    let failed = |error: crate::db::DbError| error.to_string();
    let reader = Reader::new(db).map_err(failed)?;
    let mut pieces =
        (reader.pieces(request.from, request.to, &request.workflow_ids)).map_err(failed)?;
    pieces.reverse();
    let (by_hand, value) = (by_hand(db), value(db));
    let mut by_workflow: HashMap<&str, Vec<&Piece>> = HashMap::new();
    for piece in &pieces {
        let list = by_workflow.entry(&piece.workflow_id).or_default();
        list.push(piece);
    }
    let mut workflows: Vec<OfWorkflow> = (by_workflow.into_iter())
        .map(|(id, pieces)| OfWorkflow {
            workflow_id: id.to_string(),
            workflow: reader.name_of(id, pieces.first().map(|piece| piece.run_id.as_str())),
            by_hand: by_hand.get(id).copied(),
            beginning: beginning(&pieces, request.to),
            sums: sum(pieces, &by_hand, &value),
        })
        .collect();
    workflows.sort_by(|a, b| {
        (b.sums.finished.cmp(&a.sums.finished))
            .then_with(|| a.workflow.cmp(&b.workflow))
            .then_with(|| a.workflow_id.cmp(&b.workflow_id))
    });
    let all = sum(&pieces, &by_hand, &value);
    let left_out = pieces.len().saturating_sub(MOST_PIECES);
    pieces.truncate(MOST_PIECES);
    Ok(Benefit {
        from: request.from,
        to: request.to,
        value,
        all,
        workflows,
        pieces,
        left_out,
    })
}
