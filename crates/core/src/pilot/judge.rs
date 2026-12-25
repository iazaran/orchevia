//! What a pilot shows, with simple rules that a reader can calculate again in
//! a spreadsheet. The guide `docs/what-if-and-benefit.md` and every saved
//! report say how. Mirrored in `src/lib/pilot.ts`; both sides read the cases in
//! `src/test/pilot.json`.

use super::{Pilot, Timed, Way, LEAST_BY_HAND};
use crate::benefit::{sum, Ended, Piece, Sums, Value};
use crate::what_if::Range;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// How far the average of a few times can be off: the values of Student's t
/// for 5 percent on each side, from 2 times on.
const DOUBT: [f64; 29] = [
    6.314, 2.920, 2.353, 2.132, 2.015, 1.943, 1.895, 1.860, 1.833, 1.812, 1.796, 1.782, 1.771,
    1.761, 1.753, 1.746, 1.740, 1.734, 1.729, 1.725, 1.721, 1.717, 1.714, 1.711, 1.708, 1.706,
    1.703, 1.701, 1.699,
];
/// The same for a share.
const SHARE_DOUBT: f64 = 1.645;
/// Times are noted down in minutes, and nobody works like a clock.
const LEAST_DOUBT: f64 = 0.1;
const LEAST_MINUTES: f64 = 0.5;
/// Nobody works by hand in no time. The shortest time that can be noted down.
pub(super) const SHORTEST: f64 = 0.1;

/// The average of times with its range.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    pub count: usize,
    pub typed: usize,
    #[serde(flatten)]
    pub minutes: Range,
}

/// How many of the pieces, with the range of the share from 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub count: u32,
    pub of: u32,
    #[serde(flatten)]
    pub share: Range,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GoalKind {
    Pieces,
    LessTime,
    Failed,
    Corrected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Met {
    Yes,
    No,
    /// The range reaches over the goal.
    Unclear,
    /// It was not measured.
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Goal {
    pub kind: GoalKind,
    /// Pieces, or percent.
    pub wanted: u32,
    pub met: Met,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Conclusion {
    /// Everything that was written down before was reached.
    Helped,
    /// People needed no less time than before.
    DidNotHelp,
    /// It saved time, but a goal was clearly not reached.
    Missed,
    /// The numbers go both ways.
    Unclear,
    /// Too little work, or nobody timed their own part.
    NotEnough,
}

/// Something that the result does not say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GapKind {
    /// How often work by hand went wrong.
    ErrorsByHand,
    /// The person chose which pieces to time.
    Chosen,
    /// Fewer than three times of the person's own part.
    OwnPart,
    /// Times that were typed, and not measured with the stopwatch.
    Typed,
    TakenOut,
    /// The time of people for work that failed or was turned down.
    FailedWork,
    Stopped,
    Open,
    UnknownCosts,
    OnPlan,
    PlanChanged,
    WorkflowChanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub kind: GapKind,
    pub count: usize,
}

/// Mirrored by `Judged`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Judged {
    /// Counted from the runs. It has no estimate of time.
    pub sums: Sums,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by_hand: Option<Measured>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub with: Option<Measured>,
    /// Minutes for one piece, and for all that were finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_each: Option<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_all: Option<Range>,
    /// The share of the time by hand, from 0 to 1. Less than 0: it took longer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub less_time: Option<Range>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<Share>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrected: Option<Share>,
    /// The saved time in the currency of the person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worth: Option<Range>,
    pub goals: Vec<Goal>,
    pub conclusion: Conclusion,
    pub gaps: Vec<Gap>,
}

/// The average, and how far it can be off.
fn measured<'a>(times: impl Iterator<Item = &'a Timed>) -> Option<Measured> {
    let times: Vec<&Timed> = times.collect();
    let count = times.len();
    if count < LEAST_BY_HAND {
        return None;
    }
    let many = count as f64;
    let mean = times.iter().map(|timed| timed.minutes).sum::<f64>() / many;
    let squares: f64 = (times.iter())
        .map(|timed| (timed.minutes - mean) * (timed.minutes - mean))
        .sum();
    let spread = (squares / (many - 1.0)).sqrt();
    let doubt = DOUBT.get(count - 2).copied().unwrap_or(SHARE_DOUBT);
    let off = (doubt * spread / many.sqrt())
        .max(mean * LEAST_DOUBT)
        .max(LEAST_MINUTES);
    Some(Measured {
        count,
        typed: times.iter().filter(|timed| timed.typed).count(),
        minutes: Range {
            low: (mean - off).max(0.0),
            mid: mean,
            high: mean + off,
        },
    })
}

/// A share with the range of Wilson, which also works for 0 of 10.
fn share(count: u32, of: u32) -> Option<Share> {
    if of == 0 {
        return None;
    }
    let (many, part) = (f64::from(of), f64::from(count) / f64::from(of));
    let square = SHARE_DOUBT * SHARE_DOUBT;
    let middle = part + square / (2.0 * many);
    let off = SHARE_DOUBT * (part * (1.0 - part) / many + square / (4.0 * many * many)).sqrt();
    let whole = 1.0 + square / many;
    Some(Share {
        count,
        of,
        share: Range {
            low: ((middle - off) / whole).clamp(0.0, part),
            mid: part,
            high: ((middle + off) / whole).clamp(part, 1.0),
        },
    })
}

fn at_most(share: Option<Share>, wanted: u32) -> Met {
    let wanted = f64::from(wanted) / 100.0;
    match share {
        None => Met::Unknown,
        Some(share) if share.share.high <= wanted => Met::Yes,
        Some(share) if share.share.low > wanted => Met::No,
        Some(_) => Met::Unclear,
    }
}

fn conclude(goals: &[Goal], saved: Option<Range>) -> Conclusion {
    let any = |met: Met| goals.iter().any(|goal| goal.met == met);
    if saved.is_some_and(|saved| saved.mid <= 0.0) {
        return Conclusion::DidNotHelp;
    }
    let clear = |goal: &Goal| goal.kind != GoalKind::Pieces && goal.met == Met::No;
    if goals.iter().any(clear) {
        return Conclusion::Missed;
    }
    if any(Met::No) || any(Met::Unknown) {
        return Conclusion::NotEnough;
    }
    if any(Met::Unclear) {
        return Conclusion::Unclear;
    }
    Conclusion::Helped
}

/// Everything about a pilot comes from the times, the plan and these pieces of
/// work.
pub fn judge(pilot: &Pilot, pieces: &[Piece], value: &Value, versions: usize) -> Judged {
    let plan = &pilot.plan;
    let sums = sum(pieces, &BTreeMap::new(), value);
    let by_hand = measured(pilot.times_of(Way::ByHand));
    let with = measured(pilot.times_of(Way::With));
    let both = by_hand.zip(with);
    // The two ranges against each other are wider than needed, on purpose.
    let saved_each = both.map(|(before, now)| Range {
        low: before.minutes.low - now.minutes.high,
        mid: before.minutes.mid - now.minutes.mid,
        high: before.minutes.high - now.minutes.low,
    });
    let less_time = both.map(|(before, now)| {
        // Only a low end that reaches zero is moved, never an average.
        let less = |now: f64, before: f64| 1.0 - now / before.max(SHORTEST);
        Range {
            low: less(now.minutes.high, before.minutes.low),
            mid: less(now.minutes.mid, before.minutes.mid),
            high: less(now.minutes.low, before.minutes.high),
        }
    });
    let times = |range: Range, by: f64| Range {
        low: range.low * by,
        mid: range.mid * by,
        high: range.high * by,
    };
    let saved_all = saved_each.map(|each| times(each, f64::from(sums.finished)));
    let worth = (saved_all.zip(value.hourly)).map(|(saved, hourly)| times(saved, hourly / 60.0));

    let gone = sums.failed + sums.declined;
    let over = sums.finished + gone;
    // Work that failed was also corrected at times, so all of it is the whole.
    let corrected = (pieces.iter())
        .filter(|piece| {
            matches!(
                piece.ended,
                Ended::Finished | Ended::Failed | Ended::Declined
            )
        })
        .filter(|piece| piece.corrected())
        .count();
    let failed = share(gone, over);
    let corrected = share(u32::try_from(corrected).unwrap_or(u32::MAX), over);

    let mut goals = vec![
        Goal {
            kind: GoalKind::Pieces,
            wanted: plan.least_pieces,
            met: if sums.finished >= plan.least_pieces {
                Met::Yes
            } else {
                Met::No
            },
        },
        Goal {
            kind: GoalKind::LessTime,
            wanted: plan.less_time,
            met: match less_time {
                None => Met::Unknown,
                Some(less) if less.low >= f64::from(plan.less_time) / 100.0 => Met::Yes,
                Some(less) if less.high < f64::from(plan.less_time) / 100.0 => Met::No,
                Some(_) => Met::Unclear,
            },
        },
    ];
    let shares = [
        (GoalKind::Failed, plan.most_failed, failed),
        (GoalKind::Corrected, plan.most_corrected, corrected),
    ];
    for (kind, wanted, share) in shares {
        if let Some(wanted) = wanted {
            let met = at_most(share, wanted);
            goals.push(Goal { kind, wanted, met });
        }
    }

    let typed = pilot.times.iter().filter(|timed| timed.typed).count();
    let own = pilot.times_of(Way::With).count();
    let gaps = [
        (GapKind::OwnPart, usize::from(with.is_none()) * (own + 1)),
        (GapKind::FailedWork, gone as usize),
        (GapKind::Stopped, sums.stopped as usize),
        (GapKind::Open, sums.open as usize),
        (GapKind::UnknownCosts, sums.unknown_costs as usize),
        (GapKind::OnPlan, sums.on_plan as usize),
        (GapKind::WorkflowChanged, versions.saturating_sub(1)),
        (GapKind::PlanChanged, pilot.changes.len()),
        (GapKind::TakenOut, pilot.taken_out.len()),
        (GapKind::Typed, typed),
        (GapKind::Chosen, 1),
        (GapKind::ErrorsByHand, 1),
    ];
    Judged {
        conclusion: conclude(&goals, saved_each),
        sums,
        by_hand,
        with,
        saved_each,
        saved_all,
        less_time,
        failed,
        corrected,
        worth,
        goals,
        gaps: (gaps.into_iter())
            .filter(|(_, count)| *count > 0)
            .map(|(kind, count)| Gap { kind, count })
            .collect(),
    }
}
