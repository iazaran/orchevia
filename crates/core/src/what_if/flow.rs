//! The calculation. Nobody knows the real shares and times of a process, only
//! what was seen. So it is gone through in many possible worlds that would all
//! explain what was seen, with many pieces of work in each. The answer is the
//! range in which most of these worlds lie: wide after a few runs, narrow
//! after many. Mirrored in `src/lib/what-if-flow.ts`.

use super::chance::{between, key, part_of, unit, Amount, Drawn, For, Share};
use super::Range;
use crate::engine::simulate::{Part, Visit, Ways, Went};
use crate::workflow::{ItemFailure, Node, NodeKind};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

const WORLDS: usize = 40;
const PIECES: usize = 50;
/// Step visits that one calculation goes through before it takes fewer worlds.
const MOST_VISITS: usize = 400_000;
/// Pieces of work that one world puts into the queue.
const MOST_ARRIVALS: f64 = 3_000.0;
const DAY_MS: f64 = 86_400_000.0;
const WEEK_MS: f64 = 7.0 * DAY_MS;
const SEED: u32 = 20_261_224;

/// What is known of one step, ready to be drawn from.
#[derive(Debug, Clone)]
pub(crate) struct Step {
    pub mark: u32,
    pub took: Amount,
    pub took_failed: Amount,
    pub fails: Share,
    /// After a failure. Unknown means that it was never tried again.
    pub fails_again: Share,
    pub yes: Share,
    pub yes_again: Share,
    pub cost: Amount,
    /// An AI does it, so it has a price, also when that is nothing.
    pub is_ai: bool,
    /// How often it asks a person, and how long that takes.
    pub asked: Share,
    pub wait: Amount,
    pub rejected: Share,
    pub attempts: u32,
    pub delay_ms: f64,
    pub backoff: bool,
    /// Where a wait for its person is counted, in [`Process::places`].
    pub place: usize,
    /// The workflow it runs, in [`Process::flows`], and for how many items.
    pub child: Option<usize>,
    pub items: Option<Amount>,
    pub on_item_failure: ItemFailure,
    /// Nobody finished it, so work ends here.
    pub unfinished: bool,
    pub approval: bool,
}

pub(crate) struct Flow {
    pub ways: Ways,
    pub steps: HashMap<String, Step>,
    /// How often a run stops at a limit, and how long it stands there.
    pub limited: Share,
    pub limit_wait: Amount,
    pub limit_place: usize,
    pub mark: u32,
}

/// When pieces of work come in.
#[derive(Debug, Clone)]
pub(crate) enum Arrivals {
    /// The moments of each day that was seen, in milliseconds from midnight,
    /// day after day. `times` is how much more or less comes in now.
    Seen {
        days: Vec<Vec<f64>>,
        times: (f64, f64),
    },
    /// This many in a week, on working days between nine and five.
    Typed(f64, f64),
    Unknown,
}

pub(crate) struct Process {
    pub flows: Vec<Flow>,
    pub arrivals: Arrivals,
    /// The next one starts when the one before is over.
    pub in_turn: bool,
    /// How long a person works on one decision, in milliseconds.
    pub minutes: Amount,
    /// Where something can wait: the workflow and the step.
    pub places: usize,
    /// Steps and approvals that can go wrong, in all flows.
    pub can_fail: usize,
}

/// A step in one world.
struct Known<'a> {
    step: &'a Step,
    took: Drawn<'a>,
    took_failed: Drawn<'a>,
    fails: f64,
    fails_again: f64,
    yes: f64,
    yes_again: f64,
    cost: Drawn<'a>,
    asked: f64,
    wait: Drawn<'a>,
    rejected: f64,
    items: Drawn<'a>,
}

struct KnownFlow<'a> {
    flow: &'a Flow,
    steps: HashMap<&'a str, Known<'a>>,
    limited: f64,
    limit_wait: Drawn<'a>,
}

/// One piece of work on its own.
#[derive(Debug, Clone, Default)]
struct Piece {
    went: Went,
    cost: f64,
    /// How often a person was asked, at each place.
    asked: Vec<usize>,
    /// Where it ended early: the flow and the step.
    failed_at: Option<(usize, String)>,
    /// Runs of other workflows that it started, with those that these started.
    runs: usize,
}

/// What came out in one world.
#[derive(Debug, Clone, Default)]
pub(crate) struct World {
    pub typical: Option<f64>,
    pub slow: Option<f64>,
    pub work: f64,
    /// Mean time that a piece waits at each place, and before it starts.
    pub waits: Vec<f64>,
    pub start_wait: Option<f64>,
    /// Pieces that stand at each place at any moment, and before the start.
    pub standing: Option<Vec<f64>>,
    pub start_standing: Option<f64>,
    /// The share of pieces that come to each place.
    pub come: Vec<f64>,
    pub decisions: f64,
    pub minutes: f64,
    pub cost: f64,
    pub fails: f64,
    pub rejected: f64,
    pub per_week: Option<f64>,
    /// How much of its time the queue is taken; from 1 on it only grows.
    pub load: Option<f64>,
    pub fails_at: HashMap<(usize, String), f64>,
}

pub(crate) struct Outcome {
    pub worlds: Vec<World>,
    /// The steps that at least one piece came to.
    pub reached: HashSet<(usize, String)>,
}

impl Flow {
    fn known<'a>(&'a self, world: u32, rare: f64) -> KnownFlow<'a> {
        let steps = self.steps.iter().map(|(id, step)| {
            let for_what = |what: For| key(&[SEED, world, step.mark, what as u32]);
            let fails = (step.fails.draw(for_what(For::Fails), rare)).unwrap_or(0.0);
            // Nobody has seen whether trying again helps: anything between
            // "never" and "as if nothing had happened".
            let helps = unit(for_what(For::Helps));
            let again = step.fails_again.draw(for_what(For::FailsAgain), 0.5);
            let yes = step.yes.draw(for_what(For::Yes), 0.5);
            let yes = yes.unwrap_or_else(|| unit(for_what(For::Yes)));
            let yes_again = step.yes_again.draw(for_what(For::YesAgain), 0.5);
            let known = Known {
                step,
                took: step.took.draw(for_what(For::Took)),
                took_failed: step.took_failed.draw(for_what(For::TookFailed)),
                fails,
                fails_again: again.unwrap_or(fails + helps * (1.0 - fails)),
                yes,
                yes_again: yes_again.unwrap_or(yes),
                cost: step.cost.draw(for_what(For::Cost)),
                asked: step.asked.draw(for_what(For::Asked), 0.5).unwrap_or(0.0),
                wait: step.wait.draw(for_what(For::Wait)),
                rejected: (step.rejected.draw(for_what(For::Rejected), rare)).unwrap_or(0.0),
                items: match &step.items {
                    Some(items) => items.draw(for_what(For::Items)),
                    None => Drawn::Fixed(1.0),
                },
            };
            (id.as_str(), known)
        });
        let for_what = |what: For| key(&[SEED, world, self.mark, what as u32]);
        KnownFlow {
            flow: self,
            steps: steps.collect(),
            limited: (self.limited.draw(for_what(For::Limit), rare)).unwrap_or(0.0),
            limit_wait: self.limit_wait.draw(for_what(For::LimitWait)),
        }
    }
}

/// One run after another within one piece of work.
struct Walk<'a, 'b> {
    known: &'b [KnownFlow<'a>],
    reached: &'b mut HashSet<(usize, String)>,
    visits: &'b mut usize,
    piece: Piece,
}

impl Walk<'_, '_> {
    fn wait(&mut self, place: usize) {
        if let Some(count) = self.piece.asked.get_mut(place) {
            *count += 1;
        }
    }

    fn go(&mut self, index: usize, base: u32, depth: usize) -> Result<Went, String> {
        // Workflows that run each other in a circle never start.
        let found = self.known.get(index);
        let Some(known) = found.filter(|_| depth <= crate::nested::MAX_DEPTH) else {
            return Ok(Went {
                ok: true,
                ..Went::default()
            });
        };
        let mut trouble = None;
        let mut went = known.flow.ways.go(&mut |node, number| match self.visit(
            (index, base, depth),
            node,
            number,
        ) {
            Ok(visit) => visit,
            Err(error) => {
                trouble.get_or_insert(error);
                Visit::default()
            }
        })?;
        if let Some(trouble) = trouble {
            return Err(trouble);
        }
        // The first one that ended is the one that ended all.
        if let (false, None, Some(id)) = (went.ok, &self.piece.failed_at, &went.failed_at) {
            self.piece.failed_at = Some((index, id.clone()));
        }
        let luck = |what: For| unit(key(&[base, known.flow.mark, what as u32]));
        if luck(For::Limit) < known.limited {
            let ms = known.limit_wait.at(luck(For::LimitWait));
            self.wait(known.flow.limit_place);
            went.stretches.push(crate::engine::simulate::Stretch {
                ms,
                waits: Some(known.flow.limit_place),
            });
        }
        Ok(went)
    }

    fn visit(
        &mut self,
        (index, base, depth): (usize, u32, usize),
        node: &Node,
        number: u32,
    ) -> Result<Visit, String> {
        *self.visits += 1;
        let place = (index, node.id.clone());
        if !self.reached.contains(&place) {
            self.reached.insert(place);
        }
        let known = (self.known.get(index)).and_then(|flow| flow.steps.get(node.id.as_str()));
        let Some(known) = known else {
            return Ok(Visit {
                ok: true,
                ..Visit::default()
            });
        };
        let step = known.step;
        if step.unfinished {
            return Ok(Visit::default());
        }
        let luck =
            |attempt: u32, what: For| unit(key(&[base, step.mark, number, attempt, what as u32]));
        let mut parts = Vec::new();
        if node.kind == NodeKind::Approval {
            if luck(0, For::Asked) >= known.asked {
                return Ok(Visit {
                    ok: true,
                    ..Visit::default()
                });
            }
            self.wait(step.place);
            parts.push(Part {
                ms: known.wait.at(luck(0, For::Wait)),
                waits: Some(step.place),
            });
            let ok = luck(0, For::Rejected) >= known.rejected;
            return Ok(Visit {
                parts,
                ok,
                yes: None,
            });
        }
        if let Some(child) = step.child {
            let items = known.items.at(luck(0, For::Items)).round().max(0.0) as u32;
            let mut failed = 0;
            for item in 0..items {
                let base = key(&[base, step.mark, number, item]);
                // One more does not start, and that counts as a failure.
                let mut ok = self.piece.runs < crate::nested::MAX_RUNS;
                if ok {
                    self.piece.runs += 1;
                    let went = self.go(child, base, depth + 1)?;
                    parts.extend(went.stretches.iter().map(|stretch| Part {
                        ms: stretch.ms,
                        waits: stretch.waits,
                    }));
                    ok = went.ok;
                }
                if !ok {
                    failed += 1;
                    if step.on_item_failure == ItemFailure::Stop {
                        break;
                    }
                }
            }
            let stops = step.on_item_failure == ItemFailure::Stop || step.items.is_none();
            let ok = failed == 0 || (!stops && failed < items);
            if ok {
                self.piece.failed_at = None;
            }
            return Ok(Visit {
                parts,
                ok,
                yes: None,
            });
        }
        let mut ms = 0.0;
        let mut ok = false;
        for attempt in 1..=step.attempts.max(1) {
            let fails = if attempt == 1 {
                known.fails
            } else {
                known.fails_again
            };
            ok = luck(attempt, For::Fails) >= fails;
            let took = if ok { known.took } else { known.took_failed };
            ms += took.at(luck(attempt, For::Took));
            self.piece.cost += known.cost.at(luck(attempt, For::Cost));
            if ok {
                break;
            }
            if attempt < step.attempts {
                let doubled = if step.backoff {
                    f64::from(1_u32 << (attempt - 1).min(6))
                } else {
                    1.0
                };
                ms += (step.delay_ms * doubled).min(60_000.0);
            }
        }
        parts.push(Part { ms, waits: None });
        if luck(0, For::Asked) < known.asked {
            self.wait(step.place);
            parts.push(Part {
                ms: known.wait.at(luck(0, For::Wait)),
                waits: Some(step.place),
            });
        }
        let first = number == 1;
        let share = if first { known.yes } else { known.yes_again };
        let yes = (node.kind == NodeKind::Condition).then(|| luck(0, For::Yes) < share);
        Ok(Visit { parts, ok, yes })
    }
}

/// How much comes in during a week in one world, and when.
struct Coming {
    per_week: f64,
    moments: Vec<f64>,
}

impl Arrivals {
    fn draw(&self, world: u32) -> Option<Coming> {
        let luck = |what: For, a: u32, b: u32| key(&[SEED, world, what as u32, a, b]);
        let horizon = |per_week: f64| {
            let per_day = per_week / 7.0;
            let days = (PIECES as f64 / per_day).ceil().clamp(28.0, 364.0);
            let days = days.min((MOST_ARRIVALS / per_day).floor().max(1.0));
            // Whole weeks, so that each day of the week counts the same.
            if days >= 7.0 {
                (days / 7.0).floor() * 7.0
            } else {
                days
            }
        };
        let mut moments = Vec::new();
        let per_week = match self {
            Self::Unknown => return None,
            Self::Typed(low, high) => {
                let per_week = between(luck(For::PerWeek, 0, 0), *low, *high);
                if per_week <= 0.0 {
                    return None;
                }
                let days = horizon(per_week);
                let count = (per_week * days / 7.0).round() as u32;
                for piece in 0..count {
                    // The first five days of each week, from nine to five.
                    let day = (unit(luck(For::Day, piece, 0)) * days).floor();
                    let day = if day % 7.0 >= 5.0 {
                        day - day % 7.0 + (day % 5.0)
                    } else {
                        day
                    };
                    let hour = 9.0 + 8.0 * unit(luck(For::Moment, piece, 0));
                    moments.push((day + hour / 24.0) * DAY_MS);
                }
                per_week
            }
            Self::Seen { days: seen, times } => {
                let all: usize = seen.iter().map(Vec::len).sum();
                let times = between(luck(For::PerWeek, 0, 0), times.0, times.1);
                let per_week = all as f64 / seen.len().max(1) as f64 * 7.0 * times;
                if per_week <= 0.0 {
                    return None;
                }
                let days = horizon(per_week);
                let mut copies_of = 0;
                for day in 0..days as usize {
                    // A day like one that was seen, on the same day of the
                    // week when there are enough of them.
                    let weeks = seen.len() / 7;
                    let pick = unit(luck(For::Day, day as u32, 0));
                    let source = if weeks >= 3 {
                        (pick * weeks as f64) as usize * 7 + day % 7
                    } else {
                        (pick * seen.len() as f64) as usize
                    };
                    for moment in seen.get(source).into_iter().flatten() {
                        copies_of += 1;
                        let part = unit(luck(For::Copies, copies_of, 0));
                        let copies = times.floor() as u32 + u32::from(part < times.fract());
                        for copy in 0..copies {
                            // The others come within the hour after it.
                            let later = if copy == 0 {
                                0.0
                            } else {
                                unit(luck(For::Moment, copies_of, copy)) * 3_600_000.0
                            };
                            moments.push(day as f64 * DAY_MS + moment + later);
                        }
                    }
                }
                moments.len() as f64 / days * 7.0
            }
        };
        moments.sort_by(f64::total_cmp);
        Some(Coming { per_week, moments })
    }
}

/// What a queue of pieces does: the one that starts, the moments of a wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Next {
    /// A stretch of this piece begins.
    Goes(usize, usize),
    /// The person could turn to it now.
    Asks(usize, usize),
}

struct Queue {
    /// From coming in to the end, for each piece.
    took: Vec<f64>,
    start_wait: f64,
    waits: Vec<f64>,
}

/// Lets the pieces go through one after another, or beside each other, with
/// one person who takes one decision at a time.
fn queue(pieces: &[Piece], coming: &Coming, in_turn: bool, minutes: f64, places: usize) -> Queue {
    let count = coming.moments.len();
    let piece = |number: usize| pieces.get(number % pieces.len().max(1));
    let mut result = Queue {
        took: vec![0.0; count],
        start_wait: 0.0,
        waits: vec![0.0; places],
    };
    // Whole microseconds, so that the order is the same everywhere.
    let at = |ms: f64| (ms * 1000.0).round() as u64;
    let ms = |at: u64| at as f64 / 1000.0;
    let mut heap: BinaryHeap<Reverse<(u64, usize, Next)>> = BinaryHeap::new();
    let mut order = 0;
    let mut push = |heap: &mut BinaryHeap<_>, when: u64, next: Next| {
        order += 1;
        heap.push(Reverse((when, order, next)));
    };
    let come: Vec<u64> = coming.moments.iter().map(|moment| at(*moment)).collect();
    if in_turn {
        if let Some(first) = come.first() {
            push(&mut heap, *first, Next::Goes(0, 0));
        }
    } else {
        for (number, moment) in come.iter().enumerate() {
            push(&mut heap, *moment, Next::Goes(number, 0));
        }
    }
    let mut person_free = 0;
    let mut asked_at: HashMap<usize, u64> = HashMap::new();
    while let Some(Reverse((now, _, next))) = heap.pop() {
        let (number, index) = match next {
            Next::Goes(number, index) | Next::Asks(number, index) => (number, index),
        };
        let stretch = piece(number).and_then(|piece| piece.went.stretches.get(index));
        let Some(stretch) = stretch else {
            let came = come.get(number).copied().unwrap_or(now);
            if let Some(took) = result.took.get_mut(number) {
                *took = ms(now.saturating_sub(came));
            }
            if let (true, Some(moment)) = (in_turn, come.get(number + 1)) {
                push(&mut heap, now.max(*moment), Next::Goes(number + 1, 0));
            }
            continue;
        };
        if index == 0 && matches!(next, Next::Goes(..)) {
            let came = come.get(number).copied().unwrap_or(now);
            result.start_wait += ms(now.saturating_sub(came));
        }
        match (next, stretch.waits) {
            (Next::Goes(..), None) => {
                push(
                    &mut heap,
                    now + at(stretch.ms),
                    Next::Goes(number, index + 1),
                );
            }
            (Next::Goes(..), Some(_)) => {
                asked_at.insert(number, now);
                let works = minutes.min(stretch.ms);
                push(
                    &mut heap,
                    now + at(stretch.ms - works),
                    Next::Asks(number, index),
                );
            }
            (Next::Asks(..), place) => {
                let over = now.max(person_free) + at(minutes);
                person_free = over;
                let since = asked_at.remove(&number).unwrap_or(now);
                if let Some(waited) = place.and_then(|place| result.waits.get_mut(place)) {
                    *waited += ms(over - since);
                }
                push(&mut heap, over, Next::Goes(number, index + 1));
            }
        }
    }
    result
}

fn mean(values: impl Iterator<Item = f64>, count: usize) -> f64 {
    values.sum::<f64>() / count.max(1) as f64
}

impl Process {
    /// How many worlds and pieces there is time for. A workflow with many
    /// items or loops goes through fewer.
    pub fn size(&self) -> Result<(usize, usize), String> {
        let mut visits = 0;
        let probe = 10;
        self.world(0, probe, &mut HashSet::new(), &mut visits)?;
        let each = (visits / probe).max(1);
        if each * WORLDS * PIECES <= MOST_VISITS {
            return Ok((WORLDS, PIECES));
        }
        Ok((25, (MOST_VISITS / each / 25).clamp(15, PIECES)))
    }

    pub fn run(&self, (worlds, pieces): (usize, usize)) -> Result<Outcome, String> {
        let mut reached = HashSet::new();
        let mut visits = 0;
        let worlds = (0..worlds as u32)
            .map(|world| self.world(world, pieces, &mut reached, &mut visits))
            .collect::<Result<_, _>>()?;
        Ok(Outcome { worlds, reached })
    }

    fn world(
        &self,
        world: u32,
        count: usize,
        reached: &mut HashSet<(usize, String)>,
        visits: &mut usize,
    ) -> Result<World, String> {
        // One doubt about a whole run, shared by all that can go wrong in it.
        let rare = 0.5 / self.can_fail.max(1) as f64;
        let known: Vec<KnownFlow> = (self.flows.iter())
            .map(|flow| flow.known(world, rare))
            .collect();
        let mut pieces = Vec::with_capacity(count);
        for number in 0..count {
            let mut walk = Walk {
                known: &known,
                reached: &mut *reached,
                visits: &mut *visits,
                piece: Piece {
                    asked: vec![0; self.places],
                    ..Piece::default()
                },
            };
            let went = walk.go(0, key(&[SEED, world, number as u32]), 0)?;
            let mut piece = walk.piece;
            if went.ok {
                piece.failed_at = None;
            }
            piece.went = went;
            pieces.push(piece);
        }
        let minutes = match &self.minutes {
            Amount::Seen(..) | Amount::Unknown => 0.0,
            typed => typed.draw(key(&[SEED, world, For::Minutes as u32])).at(0.5),
        };
        let coming = self.arrivals.draw(world);
        let queued = (coming.as_ref()).map(|coming| {
            (
                coming,
                queue(&pieces, coming, self.in_turn, minutes, self.places),
            )
        });
        let ok =
            |number: usize| (pieces.get(number % pieces.len().max(1))).is_some_and(|p| p.went.ok);
        let mut took: Vec<f64> = match &queued {
            Some((_, queue)) => (queue.took.iter().enumerate())
                .filter(|(number, _)| ok(*number))
                .map(|(_, took)| *took)
                .collect(),
            None => (pieces.iter())
                .filter(|piece| piece.went.ok)
                .map(|piece| piece.went.ms())
                .collect(),
        };
        took.sort_by(f64::total_cmp);
        let alone = |place: Option<usize>| {
            let of = |piece: &Piece| -> f64 {
                let there = piece.went.stretches.iter().filter(|s| s.waits == place);
                there.map(|stretch| stretch.ms).sum()
            };
            mean(pieces.iter().map(of), count)
        };
        let waits: Vec<f64> = match &queued {
            Some((_, queue)) => (queue.waits.iter())
                .map(|ms| ms / queue.took.len().max(1) as f64)
                .collect(),
            None => (0..self.places).map(|place| alone(Some(place))).collect(),
        };
        let arrivals = |coming: &Coming| coming.per_week / WEEK_MS;
        let start_wait =
            (queued.as_ref()).map(|(_, queue)| queue.start_wait / queue.took.len().max(1) as f64);
        let decisions: f64 = mean(
            (pieces.iter()).map(|piece| piece.asked.iter().sum::<usize>() as f64),
            count,
        );
        let mut fails_at: HashMap<(usize, String), f64> = HashMap::new();
        for at in pieces.iter().filter_map(|piece| piece.failed_at.as_ref()) {
            *fails_at.entry(at.clone()).or_default() += 1.0 / count as f64;
        }
        let refused = |piece: &Piece| {
            let at = piece.failed_at.as_ref();
            let step = at.and_then(|(flow, id)| self.flows.get(*flow)?.steps.get(id));
            step.is_some_and(|step| step.approval)
        };
        let share = |test: &dyn Fn(&Piece) -> bool| {
            pieces.iter().filter(|piece| test(piece)).count() as f64 / count as f64
        };
        let whole = mean(pieces.iter().map(|piece| piece.went.ms()), count);
        Ok(World {
            typical: part_of(&took, 0.5),
            slow: part_of(&took, 0.9),
            work: alone(None),
            standing: (queued.as_ref())
                .map(|(coming, _)| waits.iter().map(|ms| ms * arrivals(coming)).collect()),
            start_standing: (queued.as_ref())
                .zip(start_wait)
                .map(|((coming, _), ms)| ms * arrivals(coming)),
            load: (queued.as_ref())
                .filter(|_| self.in_turn)
                .map(|(coming, _)| whole * arrivals(coming)),
            waits,
            start_wait,
            come: (0..self.places)
                .map(|place| share(&|piece| piece.asked.get(place).is_some_and(|n| *n > 0)))
                .collect(),
            decisions,
            minutes: decisions * minutes,
            cost: mean(pieces.iter().map(|piece| piece.cost), count),
            fails: share(&|piece| !piece.went.ok && !refused(piece)),
            rejected: share(&|piece| !piece.went.ok && refused(piece)),
            per_week: queued.as_ref().map(|(coming, _)| coming.per_week),
            fails_at,
        })
    }
}

/// Where most of the worlds lie: a tenth is below, a tenth above.
pub(crate) fn range(worlds: &[World], of: impl Fn(&World) -> Option<f64>) -> Option<Range> {
    let mut values: Vec<f64> = worlds.iter().filter_map(&of).collect();
    // Some worlds without an answer are no answer.
    if values.len() * 2 < worlds.len() || values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    Some(Range {
        low: part_of(&values, 0.1)?,
        mid: part_of(&values, 0.5)?,
        high: part_of(&values, 0.9)?,
    })
}

/// The difference in each world, so that the same luck stands on both sides.
pub(crate) fn difference(
    before: &[World],
    after: &[World],
    of: impl Fn(&World) -> Option<f64>,
) -> Option<Range> {
    let mut values: Vec<f64> = (before.iter().zip(after))
        .filter_map(|(before, after)| Some(of(after)? - of(before)?))
        .collect();
    if values.len() * 2 < before.len().min(after.len()) || values.is_empty() {
        return None;
    }
    values.sort_by(f64::total_cmp);
    Some(Range {
        low: part_of(&values, 0.1)?,
        mid: part_of(&values, 0.5)?,
        high: part_of(&values, 0.9)?,
    })
}
