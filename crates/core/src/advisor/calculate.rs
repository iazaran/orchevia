//! What an opportunity could bring, calculated from numbers whose origin is
//! always told: seen, typed by the person, measured in their own runs, or
//! assumed. Every step uses whole numbers, so the same answers give the same
//! result here and in `src/lib/advisor.ts`. `src/test/advisor.json` pins both.

use super::catalog::{Catalog, Next};
use super::{
    Answers, By, NextKind, Part, Per, ProcessStep, Rhythm, Same, Shape, Source, Task, Unknown, Why,
};
use crate::benefit::Value;
use serde::{Deserialize, Serialize};

/// Pieces of work that a measured share needs behind it.
pub const LEAST_MEASURED: u32 = 10;
/// Nothing is ever prepared completely.
pub const MOST_SHARE: u32 = 90;
/// Less than this in a month is not worth a workflow.
const LEAST_MINUTES: i64 = 15;
/// Months in which the time for setting it up should come back.
const PAID_BACK: i64 = 3;
/// Days without it after which work counts as over.
const OVER: u32 = 35;
/// To press a button, and to set up a time for it.
const START_MINUTES: Range = Range { low: 1, high: 2 };
const START_SETUP: Range = Range { low: 5, high: 15 };
/// Questions before the first result.
pub const FIRST_QUESTIONS: usize = 5;
/// A followed workflow needs this much time and work before it is compared.
const LEAST_DAYS: u32 = 14;
const LEAST_PIECES: u32 = 5;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Range {
    pub low: u32,
    pub high: u32,
}

/// The careful assumptions that count until somebody knows better. The person
/// can change them.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Numbers {
    /// The share that can be prepared, in percent: with rules alone,
    pub by_rules: Range,
    /// with an AI that reads and writes,
    pub by_ai: Range,
    /// and when it is different each time.
    pub different: Range,
    /// Hundredths of a minute to look at one result and correct it.
    pub review: Range,
    /// Minutes to set it up, once.
    pub setup: Range,
    /// Minutes by hand when nobody knows.
    pub minutes: Range,
}

impl Default for Numbers {
    fn default() -> Self {
        Self {
            by_rules: Range { low: 60, high: 90 },
            by_ai: Range { low: 40, high: 70 },
            different: Range { low: 20, high: 40 },
            review: Range {
                low: 100,
                high: 200,
            },
            setup: Range { low: 30, high: 90 },
            minutes: Range { low: 3, high: 6 },
        }
    }
}

impl Numbers {
    pub fn check(&self) -> Result<(), String> {
        let fits = |range: Range, most: u32| range.low <= range.high && range.high <= most;
        if ![self.by_rules, self.by_ai, self.different]
            .iter()
            .all(|share| fits(*share, MOST_SHARE))
        {
            return Err(format!(
                "Enter a share from 0 to {MOST_SHARE} percent, the lower one first."
            ));
        }
        if !fits(self.review, 48_000) || !fits(self.setup, 10_000) {
            return Err("Enter the minutes with the lower number first.".into());
        }
        if self.minutes.low == 0 || !fits(self.minutes, 1_440) {
            return Err("Enter from 1 to 1440 minutes, the lower number first.".into());
        }
        Ok(())
    }
}

/// What the person's own runs of the last months showed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    /// Pieces of work that came to an end.
    pub pieces: u32,
    pub finished: u32,
    /// Finished, and nobody had to correct anything.
    pub fine: u32,
    /// How often somebody had to look.
    pub looks: u32,
    pub cost_usd: f64,
    pub unknown_costs: u32,
    pub on_plan: u32,
}

/// Where a number comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Origin {
    Seen,
    You,
    Measured,
    Assumed,
}

/// From this to that, and who says so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Number {
    pub low: u32,
    pub high: u32,
    pub from: Origin,
}

impl Number {
    fn of(range: Range, from: Origin) -> Self {
        Self {
            low: range.low,
            high: range.high,
            from,
        }
    }
}

/// Minutes in a month. Less than nothing is time that it would cost.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub low: i64,
    pub high: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiCost {
    /// No AI takes part.
    None,
    /// It runs on a monthly plan or for free.
    Plan,
    /// US dollars in a month, as its own runs reported them.
    Known {
        low: f64,
        high: f64,
    },
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    Good,
    Fair,
    Weak,
}

/// What makes the result more or less sure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Seen only a few times, or for a short time.
    Few,
    Regular,
    Irregular,
    /// Nobody counted it: the person described it.
    Told,
    /// The look stopped before it saw everything.
    Limited,
    AssumedMinutes,
    AssumedShare,
    MeasuredShare,
    OneSource,
    SeveralSources,
}

/// What speaks against it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Against {
    /// It did not happen for weeks.
    Over,
    TooRare,
    /// Looking at the results takes as long as the work.
    ReviewEats,
    TooSmall,
    /// Setting it up could take longer than it saves in [`PAID_BACK`] months.
    PaidBackLate,
    /// No part of it can be prepared.
    OnlyPerson,
    TooDifferent,
    Sensitive,
    /// Somebody has to decide each time.
    Decision,
    /// Nobody answers it. It is only read.
    NothingDone,
    /// It saves no working time, only waiting.
    OnlyWaiting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Try,
    Maybe,
    /// Leave this as it is.
    Leave,
}

/// Mirrored by `Opportunity`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Opportunity {
    /// How often in 30 days. `None`: nobody knows yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub times: Option<Number>,
    pub minutes: Number,
    pub share: Number,
    /// Hundredths of a minute for one look.
    pub review: Number,
    pub setup: Number,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub month: Option<Span>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_month: Option<Span>,
    pub ai: AiCost,
    pub parts: Vec<Part>,
    pub level: Level,
    pub sure: Vec<Reason>,
    pub against: Vec<Against>,
    pub verdict: Verdict,
    pub next: Vec<Next>,
}

/// What a task needs beside itself.
#[derive(Debug, Clone, Copy, Default)]
pub struct Known<'a> {
    pub numbers: Numbers,
    /// All own runs.
    pub measured: Option<&'a Measured>,
    /// Those of the workflow that this task is about.
    pub own: Option<&'a Measured>,
    /// Minutes by hand that were typed for that workflow.
    pub by_hand: Option<u32>,
    /// Minutes for one look, as the person typed them.
    pub look_minutes: Option<f64>,
    /// The same topic was seen in another place too.
    pub elsewhere: bool,
}

fn times_of(task: &Task) -> Option<Number> {
    if let Some(typed) = task.answers.times {
        let count = typed.count;
        let range = match typed.per {
            // The working days of a month.
            Per::Day => Range {
                low: count.saturating_mul(20),
                high: count.saturating_mul(22),
            },
            Per::Week => Range {
                low: count.saturating_mul(30) / 7,
                high: count.saturating_mul(30).div_ceil(7),
            },
            Per::Month => Range {
                low: count,
                high: count,
            },
        };
        return Some(Number::of(range, Origin::You));
    }
    // A table without dates does not tell how often a row comes.
    let seen = task.seen.as_ref().filter(|seen| seen.window > 0)?;
    let range = Range {
        low: seen.low,
        high: seen.high,
    };
    Some(Number::of(range, Origin::Seen))
}

fn minutes_of(task: &Task, known: &Known) -> Number {
    let exactly = |minutes: u32| Number {
        low: minutes,
        high: minutes,
        from: Origin::You,
    };
    if let Some(minutes) = task.answers.minutes {
        return exactly(minutes);
    }
    match task.shape {
        Shape::Started => Number::of(START_MINUTES, Origin::Assumed),
        // The time by hand of the workflow is not the time to correct it.
        Shape::Corrected => match known.look_minutes.map(f64::ceil) {
            Some(minutes) if (1.0..=1_440.0).contains(&minutes) => exactly(minutes as u32),
            _ => Number::of(known.numbers.minutes, Origin::Assumed),
        },
        _ => known.by_hand.map_or_else(
            || Number::of(known.numbers.minutes, Origin::Assumed),
            exactly,
        ),
    }
}

/// How much of a process can be prepared, in halves of a step, and of how many.
fn prepared(steps: &[ProcessStep]) -> (u32, u32) {
    let units = |step: &ProcessStep| match (step.by, step.help) {
        (Some(By::Rule | By::Ai), _) => 2,
        (Some(By::Person), Some(_)) => 1,
        _ => 0,
    };
    let all = u32::try_from(steps.len()).unwrap_or(u32::MAX / 2);
    (steps.iter().map(units).sum(), all * 2)
}

fn parts_of(task: &Task) -> Vec<Part> {
    let catalog = Catalog::get();
    if task.shape != Shape::Process {
        return catalog.parts(task.shape, task.topic.as_deref());
    }
    let step = |step: &ProcessStep| Part {
        what: step.text.clone(),
        // What nobody can tell stays with the person.
        by: step.by.unwrap_or(By::Person),
        why: match step.by {
            None => Some(Why::Unclear),
            Some(By::Person) => step.why.or(Some(Why::Deciding)),
            _ => None,
        },
    };
    let mut parts: Vec<Part> = task.steps.iter().map(step).collect();
    if let Some(why) = task.topic.as_deref().and_then(|topic| catalog.care(topic)) {
        parts.push(Part {
            what: "judge".into(),
            by: By::Person,
            why: Some(why),
        });
    }
    parts
}

fn percent(part: u32, of: u32) -> u32 {
    let share = u64::from(part) * 100 / u64::from(of.max(1));
    u32::try_from(share).unwrap_or(100)
}

/// Assess one task. Mirrored by `assess` in `src/lib/advisor.ts`.
pub fn assess(task: &Task, known: &Known) -> Opportunity {
    let Known { numbers, .. } = known;
    let parts = parts_of(task);
    let uses_ai = parts.iter().any(|part| part.by == By::Ai)
        || task.steps.iter().any(|step| step.help == Some(By::Ai));
    let mixed = task.seen.as_ref().is_some_and(|seen| seen.mixed);
    let different = match task.answers.same {
        Some(same) => same == Same::Different,
        None => mixed,
    };
    let times = times_of(task);
    let minutes = minutes_of(task, known);

    // The share, and the time to look at the result.
    let measured = (known.own.filter(|own| own.pieces >= LEAST_MEASURED))
        .or(known.measured.filter(|all| all.pieces >= LEAST_MEASURED))
        .filter(|_| !matches!(task.shape, Shape::Started | Shape::Waiting));
    let whole = match measured {
        Some(own) if !different => Number {
            low: percent(own.fine, own.pieces).min(MOST_SHARE),
            high: percent(own.finished, own.pieces).min(MOST_SHARE),
            from: Origin::Measured,
        },
        _ if different => Number::of(numbers.different, Origin::Assumed),
        _ if uses_ai => Number::of(numbers.by_ai, Origin::Assumed),
        _ => Number::of(numbers.by_rules, Origin::Assumed),
    };
    let (part, all) = match task.shape {
        Shape::Process => prepared(&task.steps),
        _ => (1, 1),
    };
    let share = Number {
        low: whole.low * part / all.max(1),
        high: whole.high * part / all.max(1),
        from: whole.from,
    };
    let review = match (measured, known.look_minutes) {
        _ if task.shape == Shape::Started => Number::of(Range { low: 0, high: 0 }, Origin::Assumed),
        (Some(own), Some(each)) => {
            let hundredths = (each * 100.0).round() as u64 * u64::from(own.looks);
            let one = u32::try_from(hundredths.div_ceil(u64::from(own.pieces))).unwrap_or(48_000);
            Number {
                low: one,
                high: one,
                from: Origin::Measured,
            }
        }
        _ if uses_ai || different => Number::of(numbers.review, Origin::Assumed),
        // A rule makes the same thing each time, so a glance is enough.
        _ => Number::of(
            Range {
                low: 0,
                high: numbers.review.low,
            },
            Origin::Assumed,
        ),
    };
    let setup = match task.shape {
        Shape::Started => Number::of(START_SETUP, Origin::Assumed),
        _ => Number::of(numbers.setup, Origin::Assumed),
    };

    // In hundredths of a minute, rounded down at the end.
    let month = times.filter(|_| task.shape != Shape::Waiting).map(|times| {
        let each_low = i64::from(minutes.low) * i64::from(share.low) - i64::from(review.high);
        let each_high = i64::from(minutes.high) * i64::from(share.high) - i64::from(review.low);
        // A loss is larger when it happens more often.
        let low = if each_low < 0 { times.high } else { times.low };
        let high = if each_high < 0 { times.low } else { times.high };
        Span {
            low: (i64::from(low) * each_low).div_euclid(100),
            high: (i64::from(high) * each_high).div_euclid(100),
        }
    });
    let first_month = month.map(|month| Span {
        low: month.low - i64::from(setup.high),
        high: month.high - i64::from(setup.low),
    });
    let ai = ai_cost(uses_ai, known.own, times);

    let against = against(task, &parts, times, month, setup, part, different);
    let (level, sure) = sureness(task, known, minutes, share);
    let has = |one| against.contains(&one);
    let verdict = if task.answers.leave
        || [
            Against::Over,
            Against::TooRare,
            Against::ReviewEats,
            Against::TooSmall,
            Against::OnlyPerson,
        ]
        .into_iter()
        .any(has)
        || has(Against::TooDifferent) && has(Against::Sensitive)
    {
        Verdict::Leave
    } else if !against.is_empty() || times.is_none() || level == Level::Weak {
        Verdict::Maybe
    } else {
        Verdict::Try
    };
    let mut next = Catalog::get().next(task.shape, task.topic.as_deref());
    // They belong to a workflow that is there.
    next.retain(|one| {
        !matches!(
            one.kind,
            NextKind::WhatIf | NextKind::Alongside | NextKind::Schedule
        ) || task.workflow_id.is_some()
    });
    Opportunity {
        times,
        minutes,
        share,
        review,
        setup,
        month,
        first_month,
        ai,
        parts,
        level,
        sure,
        against,
        verdict,
        next,
    }
}

fn ai_cost(uses_ai: bool, own: Option<&Measured>, times: Option<Number>) -> AiCost {
    if !uses_ai {
        return AiCost::None;
    }
    let (Some(own), Some(times)) = (own.filter(|own| own.pieces > 0), times) else {
        return AiCost::Unknown;
    };
    if own.unknown_costs > 0 {
        return AiCost::Unknown;
    }
    if own.cost_usd == 0.0 {
        return match own.on_plan > 0 {
            true => AiCost::Plan,
            false => AiCost::Unknown,
        };
    }
    let each = own.cost_usd / f64::from(own.pieces);
    AiCost::Known {
        low: each * f64::from(times.low),
        high: each * f64::from(times.high),
    }
}

fn against(
    task: &Task,
    parts: &[Part],
    times: Option<Number>,
    month: Option<Span>,
    setup: Number,
    prepared: u32,
    different: bool,
) -> Vec<Against> {
    let mut found = Vec::new();
    let typed = task.answers.times.is_some();
    if !typed && (task.seen.as_ref()).is_some_and(|seen| seen.quiet >= OVER) {
        found.push(Against::Over);
    }
    if times.is_some_and(|times| times.high < 2) {
        found.push(Against::TooRare);
    }
    if prepared == 0 {
        found.push(Against::OnlyPerson);
    } else if let Some(month) = month {
        if month.high <= 0 {
            found.push(Against::ReviewEats);
        } else if month.high < LEAST_MINUTES {
            found.push(Against::TooSmall);
        } else if month.high * PAID_BACK < i64::from(setup.high) {
            found.push(Against::PaidBackLate);
        }
    }
    if different {
        found.push(Against::TooDifferent);
    }
    let (catalog, topic) = (Catalog::get(), task.topic.as_deref());
    if topic.is_some_and(|topic| catalog.care(topic).is_some()) {
        found.push(Against::Sensitive);
    }
    let persons = parts.iter().filter(|part| part.by == By::Person).count();
    let decides = match task.shape {
        Shape::Process => persons * 2 > parts.len(),
        _ => topic.is_some_and(|topic| catalog.decides(topic)),
    };
    if decides {
        found.push(Against::Decision);
    }
    if task.shape == Shape::Reading {
        found.push(Against::NothingDone);
    }
    if task.shape == Shape::Waiting {
        found.push(Against::OnlyWaiting);
    }
    found
}

fn sureness(task: &Task, known: &Known, minutes: Number, share: Number) -> (Level, Vec<Reason>) {
    let mut reasons = Vec::new();
    let mut doubts = 0;
    let mut regular = false;
    match &task.seen {
        None => {
            doubts += 1;
            reasons.push(Reason::Told);
        }
        Some(seen) => {
            if seen.count < 8 || seen.window < 30 {
                doubts += 1;
                reasons.push(Reason::Few);
            }
            match seen.rhythm {
                Rhythm::Few => {}
                Rhythm::Irregular => reasons.push(Reason::Irregular),
                _ => {
                    regular = true;
                    reasons.push(Reason::Regular);
                }
            }
            if seen.limited {
                doubts += 1;
                reasons.push(Reason::Limited);
            }
            reasons.push(match known.elsewhere {
                true => Reason::SeveralSources,
                false => Reason::OneSource,
            });
        }
    }
    if minutes.from == Origin::Assumed {
        doubts += 1;
        reasons.push(Reason::AssumedMinutes);
    }
    reasons.push(match share.from {
        Origin::Measured => Reason::MeasuredShare,
        _ => Reason::AssumedShare,
    });
    let level = match doubts {
        0 if regular || known.elsewhere => Level::Good,
        0 | 1 => Level::Fair,
        _ => Level::Weak,
    };
    (level, reasons)
}

// -- The questions ---------------------------------------------------------------------

/// A number that only the person knows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub task: String,
    pub what: Unknown,
}

/// The few questions that change the result the most, the most frequent work
/// first. The answer "I do not know" counts as an answer.
pub fn questions<'a>(
    tasks: impl IntoIterator<Item = (&'a str, &'a Task, &'a Opportunity)>,
) -> Vec<Question> {
    let mut open: Vec<_> = (tasks.into_iter())
        .filter(|(_, task, found)| {
            !task.answers.leave
                && task.followed.is_none()
                && !found.against.contains(&Against::Over)
                && !found.against.contains(&Against::TooRare)
                && !found.against.contains(&Against::OnlyPerson)
        })
        .collect();
    open.sort_by_key(|(id, _, found)| {
        let often = found.times.map_or(u32::MAX, |times| times.high);
        (std::cmp::Reverse(often), *id)
    });
    let mut asked = Vec::new();
    for what in [
        Unknown::Times,
        Unknown::Minutes,
        Unknown::Same,
        Unknown::Who,
    ] {
        for (id, task, found) in &open {
            let Answers { same, who, .. } = &task.answers;
            let missing = match what {
                Unknown::Times => found.times.is_none(),
                Unknown::Minutes => {
                    found.minutes.from == Origin::Assumed
                        && !matches!(task.shape, Shape::Started | Shape::Waiting)
                }
                Unknown::Same => {
                    same.is_none()
                        && matches!(task.source, Source::Folder | Source::Mail | Source::Process)
                }
                Unknown::Who => who.is_none() && !matches!(task.source, Source::Runs | Source::Ai),
            };
            if missing && !task.answers.unknown.contains(&what) {
                asked.push(Question {
                    task: (*id).to_string(),
                    what,
                });
            }
        }
    }
    asked.truncate(FIRST_QUESTIONS);
    asked
}

// -- All together ----------------------------------------------------------------------

/// What everything worth trying could bring in a month. Work on one topic that
/// was seen in two places counts once, with the larger result.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Total {
    pub month: Span,
    pub count: u32,
    /// Those that were left out because they are counted already.
    pub twice: u32,
}

pub fn total<'a>(tasks: impl IntoIterator<Item = (&'a Task, &'a Opportunity)>) -> Total {
    let mut counted: Vec<(&Task, Span)> = Vec::new();
    let mut total = Total::default();
    for (task, found) in tasks {
        let Some(month) = found.month else { continue };
        if found.verdict != Verdict::Try || task.followed.is_some() {
            continue;
        }
        let same = counted.iter_mut().find(|(other, _)| {
            task.topic.is_some() && other.topic == task.topic && other.source != task.source
        });
        match same {
            Some(known) => {
                total.twice += 1;
                if month.high > known.1.high {
                    *known = (task, month);
                }
            }
            None => counted.push((task, month)),
        }
    }
    total.count = u32::try_from(counted.len()).unwrap_or(u32::MAX);
    for (_, month) in counted {
        total.month.low += month.low.max(0);
        total.month.high += month.high.max(0);
    }
    total
}

// -- Later -----------------------------------------------------------------------------

/// How an estimate did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// Too little time or work to tell.
    Early,
    /// Nobody said how long it takes by hand.
    NoMinutes,
    /// The estimate had no number.
    NoEstimate,
    AsExpected,
    Less,
    More,
}

/// What the workflow did since the person began to follow it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Since {
    pub days: u32,
    pub pieces: u32,
    pub finished: u32,
    pub corrected: u32,
    /// The saved minutes as `benefit.rs` calculates them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    pub outcome: Outcome,
    /// Pieces of work in 30 days, as it went so far.
    pub times: u32,
    /// Saved minutes in 30 days, as it went so far.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub month: Option<i64>,
}

pub fn compare(estimate: Option<Span>, since: &Since) -> Compared {
    let days = since.days.max(1);
    let times = u64::from(since.finished) * 30 / u64::from(days);
    let month = (since.saved).map(|saved| (saved * 30.0 / f64::from(days)).floor() as i64);
    let outcome = if since.days < LEAST_DAYS || since.finished < LEAST_PIECES {
        Outcome::Early
    } else {
        match (month, estimate) {
            (None, _) => Outcome::NoMinutes,
            (_, None) => Outcome::NoEstimate,
            (Some(month), Some(estimate)) if month < estimate.low => Outcome::Less,
            (Some(month), Some(estimate)) if month > estimate.high => Outcome::More,
            _ => Outcome::AsExpected,
        }
    };
    Compared {
        outcome,
        times: u32::try_from(times).unwrap_or(u32::MAX),
        month,
    }
}

/// The saved time of a month in money, only with a value that was typed.
pub fn worth(minutes: i64, value: &Value) -> Option<f64> {
    value.hourly.map(|hourly| minutes as f64 / 60.0 * hourly)
}
