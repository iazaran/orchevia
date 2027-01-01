//! Durable local scheduling (Milestone 5).
//!
//! Schedules persist in SQLite and are evaluated against an injected `now`
//! (fake clocks in tests — never sleeps). Supported kinds: one-time,
//! fixed interval, daily, weekly (any set of weekdays), and 5-field cron.
//! Timezones are explicit: `utc`, `local` (system zone), a fixed `±HH:MM`
//! offset, or an IANA name such as `Europe/Brussels` (see [`Zone`]).
//!
//! Daylight saving: a wall-clock time that does not exist that day runs at the
//! first valid moment after it, and one that exists twice runs once, the first
//! time. `src/lib/schedule-times.ts` computes the same slots for the browser
//! mock; `src/test/schedule-times.json` pins both to the same answers.
//!
//! Missed-run semantics (documented, no catch-up storms): a schedule fires at
//! most once per evaluation; when the app was offline past a fire time, the
//! policy decides — `Skip` jumps to the next future slot, `RunOnce` runs a
//! single catch-up then advances.

use chrono::{DateTime, Datelike, NaiveDateTime, Offset, TimeZone, Timelike, Utc, Weekday};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub workflow_id: String,
    /// Only explicit workflow input overrides. Omitted inputs follow live defaults.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub inputs: HashMap<String, String>,
    pub kind: ScheduleKind,
    /// `utc`, `local`, `±HH:MM`, or an IANA name (`Europe/Brussels`).
    #[serde(default = "default_tz")]
    pub timezone: String,
    #[serde(default = "enabled_default")]
    pub enabled: bool,
    /// User opt-in for write-capable workflows (see trust.rs).
    #[serde(default)]
    pub trusted: bool,
    /// What the person was shown and approved; the workflows run by its steps
    /// may do no more than this (see `trust::may_run_nested`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub approved_risks: Vec<crate::trust::RiskCategory>,
    #[serde(default)]
    pub missed_policy: MissedPolicy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_run_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_status: Option<String>,
    /// A due slot held back by the run limit or an active run. It still runs
    /// when capacity frees, however late, because Orchevia was running when
    /// it came due; the missed-run policy is only for closed or asleep time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deferred_slot: Option<DateTime<Utc>>,
}

fn default_tz() -> String {
    "local".to_string()
}

fn enabled_default() -> bool {
    // New schedules start DISABLED until reviewed (imported or created).
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MissedPolicy {
    #[default]
    Skip,
    RunOnce,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ScheduleKind {
    OneTime {
        at: DateTime<Utc>,
    },
    Interval {
        #[serde(rename = "everySecs", alias = "every_secs")]
        every_secs: u64,
    },
    Daily {
        hour: u32,
        minute: u32,
    },
    Weekly {
        weekday: WeekdayDto,
        hour: u32,
        minute: u32,
    },
    Cron {
        expr: String,
    },
}

/// A weekly schedule on several days is stored as a plain cron, so that every
/// version runs it on all of them. The days (Monday first), hour and minute of
/// such a cron; mirrors `weeklyTimes` in `src/lib/schedule-times.ts`.
pub fn several_days(expr: &str) -> Option<(Vec<Weekday>, u32, u32)> {
    let fields: Vec<&str> = expr.split(' ').collect();
    let [minute, hour, "*", "*", list] = fields.as_slice() else {
        return None;
    };
    let chosen = list
        .split(',')
        .map(|day| match day.as_bytes() {
            [digit @ b'0'..=b'6'] => Some(u32::from(digit - b'0')),
            _ => None,
        })
        .collect::<Option<Vec<u32>>>()?;
    let (hour, minute) = (hour.parse().ok()?, minute.parse().ok()?);
    if chosen.len() < 2 || hour > 23 || minute > 59 {
        return None;
    }
    let days = (0..7u8)
        .filter_map(|day| Weekday::try_from(day).ok())
        .filter(|day| chosen.contains(&day.num_days_from_sunday()))
        .collect();
    Some((days, hour, minute))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WeekdayDto {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl WeekdayDto {
    fn weekday(self) -> Weekday {
        match self {
            WeekdayDto::Mon => Weekday::Mon,
            WeekdayDto::Tue => Weekday::Tue,
            WeekdayDto::Wed => Weekday::Wed,
            WeekdayDto::Thu => Weekday::Thu,
            WeekdayDto::Fri => Weekday::Fri,
            WeekdayDto::Sat => Weekday::Sat,
            WeekdayDto::Sun => Weekday::Sun,
        }
    }
}

impl ScheduleKind {
    pub fn problem(&self) -> Option<String> {
        let fits = |hour: u32, minute: u32| hour <= 23 && minute <= 59;
        match self {
            Self::Interval { every_secs } if !(60..=86400 * 30).contains(every_secs) => {
                Some("Interval must be 60 s – 30 days.".into())
            }
            Self::Daily { hour, minute } if !fits(*hour, *minute) => {
                Some("Daily time must be a valid HH:MM.".into())
            }
            Self::Weekly { hour, minute, .. } if !fits(*hour, *minute) => {
                Some("Weekly time must be a valid HH:MM.".into())
            }
            Self::Cron { expr } => {
                let problem = parse_cron(expr).err()?;
                Some(format!("Invalid cron: {problem}"))
            }
            _ => None,
        }
    }
}

impl Schedule {
    /// Scheduler bookkeeping is not an edit. Mirror sameSettings in scheduler.ts.
    pub(crate) fn same_settings(&self, expected: &Self) -> bool {
        let mut before = expected.clone();
        before.last_run_at = self.last_run_at;
        before.next_run_at = self.next_run_at;
        before.last_status = self.last_status.clone();
        before.deferred_slot = self.deferred_slot;
        self == &before
    }

    pub fn validate(&self) -> Vec<String> {
        let mut errors = Vec::new();
        if self.id.trim().is_empty() {
            errors.push("Schedule id must not be empty.".to_string());
        }
        if self.name.trim().is_empty() {
            errors.push("Schedule name must not be empty.".to_string());
        }
        if self.workflow_id.trim().is_empty() {
            errors.push("Schedule needs a workflow.".to_string());
        }
        if Zone::parse(&self.timezone).is_none() {
            errors.push(
                "Timezone must be 'utc', 'local', '±HH:MM', or a name such as 'Europe/Brussels'."
                    .to_string(),
            );
        }
        errors.extend(self.kind.problem());
        errors
    }

    /// Why this one-time schedule cannot be turned on as it is: it already ran
    /// at its time, or the time passed (beyond the 15-minute late grace) and
    /// the policy skips missed runs. Mirrors `oneTimeSpent` in
    /// `src/lib/scheduler.ts`.
    pub fn one_time_spent(&self, now: DateTime<Utc>) -> Option<&'static str> {
        let ScheduleKind::OneTime { at } = &self.kind else {
            return None;
        };
        if self.one_time_completed() {
            return Some("This one-time schedule already ran. Pick a new time to run it again.");
        }
        if self.missed_policy == MissedPolicy::Skip
            && now.signed_duration_since(*at) > chrono::Duration::minutes(15)
        {
            return Some("This one-time schedule's time has passed. Pick a new time.");
        }
        None
    }

    /// A one-time schedule that ran at or after its time.
    pub fn one_time_completed(&self) -> bool {
        match &self.kind {
            ScheduleKind::OneTime { at } => self.last_run_at.is_some_and(|last| last >= *at),
            _ => false,
        }
    }

    /// Timing is the kind and timezone: name, workflow, trust and policy edits
    /// keep the stored slot.
    pub fn same_timing(&self, other: &Self) -> bool {
        self.kind == other.kind && self.timezone == other.timezone
    }

    /// Normalize a schedule submitted by the editor or a card toggle. Run
    /// bookkeeping comes from the stored copy (the form may be stale). The
    /// next slot is kept only while the schedule stays enabled with the same
    /// timing, so a pending (deferred) slot survives a rename; changed timing
    /// or re-enabling recomputes it from `now`, and a paused schedule has none.
    pub fn prepare_save(&mut self, previous: Option<&Self>, now: DateTime<Utc>) {
        if let Some(previous) = previous {
            self.last_run_at = previous.last_run_at;
            self.last_status = previous.last_status.clone();
        }
        let kept = previous
            .filter(|previous| self.enabled && previous.enabled && self.same_timing(previous));
        self.next_run_at = kept.and_then(|previous| previous.next_run_at);
        self.deferred_slot = kept.and_then(|previous| previous.deferred_slot);
        if !self.enabled {
            return;
        }
        if self.next_run_at.is_none() {
            let (_, next) = evaluate(self, now);
            self.next_run_at = next;
        }
    }
}

/// Where a schedule's wall clock is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Zone {
    /// Seconds east of UTC, the whole year: `utc` and `±HH:MM`.
    Fixed(i32),
    /// The computer's own zone, whatever it is when the slot is computed.
    Local,
    /// A named zone with its own daylight-saving rules.
    Named(chrono_tz::Tz),
}

impl Zone {
    /// `utc`, `local`, `±HH:MM`, or an IANA name in any letter case. Names
    /// need a `/`: short ones such as `EST` or `Turkey` are not the same
    /// everywhere. Mirrors `parseZone` in `src/lib/schedule-times.ts`.
    pub fn parse(name: &str) -> Option<Self> {
        let name = name.trim();
        if name.eq_ignore_ascii_case("utc") {
            return Some(Self::Fixed(0));
        }
        if name.eq_ignore_ascii_case("local") {
            return Some(Self::Local);
        }
        if name.contains('/') {
            return chrono_tz::TZ_VARIANTS
                .iter()
                .find(|zone| zone.name().eq_ignore_ascii_case(name))
                .map(|zone| Self::Named(*zone));
        }
        let (sign, rest) = match name.strip_prefix('-') {
            Some(rest) => (-1, rest),
            None => (1, name.strip_prefix('+').unwrap_or(name)),
        };
        let (hours, minutes) = rest.split_once(':')?;
        let digits = |text: &str| -> Option<i32> {
            (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit()))
                .then(|| text.parse().ok())
                .flatten()
        };
        let (hours, minutes) = (digits(hours)?, digits(minutes)?);
        (hours <= 23 && minutes <= 59).then_some(Self::Fixed(sign * (hours * 3600 + minutes * 60)))
    }

    /// Seconds east of UTC at an instant. Everything else is derived from
    /// this, so all zones (and the TypeScript twin) follow the same rules.
    fn offset_at(self, instant: DateTime<Utc>) -> i32 {
        let naive = instant.naive_utc();
        match self {
            Self::Fixed(seconds) => seconds,
            Self::Local => chrono::Local
                .offset_from_utc_datetime(&naive)
                .fix()
                .local_minus_utc(),
            Self::Named(zone) => zone
                .offset_from_utc_datetime(&naive)
                .fix()
                .local_minus_utc(),
        }
    }

    /// What the zone's clock shows at an instant.
    fn wall(self, instant: DateTime<Utc>) -> NaiveDateTime {
        instant.naive_utc() + chrono::Duration::seconds(i64::from(self.offset_at(instant)))
    }

    /// The instant a wall-clock time stands for: its first occurrence when the
    /// clocks go back over it, and the first valid moment after it when the
    /// clocks jump over it.
    fn instant(self, wall: NaiveDateTime) -> DateTime<Utc> {
        let middle = wall.and_utc();
        // Offsets go from -12 to +14 hours, so a day on each side is enough to
        // see the zone before and after a change near `wall`.
        let day = chrono::Duration::hours(26);
        let (mut before, mut after) = (middle - day, middle + day);
        let exact = [before, after]
            .into_iter()
            .map(|side| middle - chrono::Duration::seconds(i64::from(self.offset_at(side))))
            .filter(|instant| self.wall(*instant) == wall)
            .min();
        if let Some(instant) = exact {
            return instant;
        }
        // Skipped: find the second the clock jumps past `wall`.
        while after - before > chrono::Duration::seconds(1) {
            let probe = before + chrono::Duration::seconds((after - before).num_seconds() / 2);
            if self.wall(probe) < wall {
                before = probe;
            } else {
                after = probe;
            }
        }
        after
    }

    /// Standard-time offset in `year`: the smaller of the January and July
    /// offsets (daylight saving time only ever adds).
    fn standard_offset(self, year: i32) -> i32 {
        [1, 7]
            .into_iter()
            .filter_map(|month| Utc.with_ymd_and_hms(year, month, 1, 12, 0, 0).single())
            .map(|instant| self.offset_at(instant))
            .min()
            .unwrap_or(0)
    }
}

/// Next fire time strictly after `now`. Pure function of (schedule, now).
/// `local` and named zones follow their daylight-saving rules for each daily,
/// weekly and cron slot; fixed offsets never shift. Interval slots are exactly
/// N seconds apart on a grid aligned to the zone's (standard-time) midnight:
/// a 15-minute interval fires on the quarter hours.
pub fn next_run(kind: &ScheduleKind, timezone: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let zone = Zone::parse(timezone)?;
    match kind {
        ScheduleKind::OneTime { at } => (*at > now).then_some(*at),
        ScheduleKind::Interval { every_secs } => {
            if *every_secs == 0 {
                return None;
            }
            next_interval(*every_secs, zone.standard_offset(now.year()), now)
        }
        ScheduleKind::Daily { hour, minute } => {
            next_on(zone, now, 3, &[(*hour, *minute)], |_| true)
        }
        ScheduleKind::Weekly {
            weekday,
            hour,
            minute,
        } => next_on(zone, now, 15, &[(*hour, *minute)], |date| {
            date.weekday() == weekday.weekday()
        }),
        ScheduleKind::Cron { expr } => next_cron(&parse_cron(expr).ok()?, zone, now),
    }
}

/// The first of `times` (in clock order) after `now`, on the dates that
/// `matches` accepts, looking `days` days ahead from today in the zone.
fn next_on(
    zone: Zone,
    now: DateTime<Utc>,
    days: u64,
    times: &[(u32, u32)],
    matches: impl Fn(chrono::NaiveDate) -> bool,
) -> Option<DateTime<Utc>> {
    let today = zone.wall(now).date();
    (0..days)
        .filter_map(|ahead| today.checked_add_days(chrono::Days::new(ahead)))
        .filter(|date| matches(*date))
        .find_map(|date| {
            times.iter().find_map(|(hour, minute)| {
                let slot = zone.instant(date.and_hms_opt(*hour, *minute, 0)?);
                (slot > now).then_some(slot)
            })
        })
}

/// Interval slots are exactly `secs` apart in real time, on a grid aligned to
/// midnight at `offset_secs` (standard time, so a daylight-saving change never
/// shortens, doubles or drifts the grid).
fn next_interval(secs: u64, offset_secs: i32, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let secs = secs.max(60) as i64;
    let offset = i64::from(offset_secs);
    let shifted = now.timestamp() + offset;
    DateTime::from_timestamp(shifted.div_euclid(secs) * secs + secs - offset, 0)
}

// -- Minimal 5-field cron --------------------------------------------------------

#[derive(Debug, Clone)]
struct CronSpec {
    minutes: Vec<u32>,
    hours: Vec<u32>,
    days: Vec<u32>,
    months: Vec<u32>,
    weekdays: Vec<u32>, // 0 = Sunday
    /// Day-of-month / day-of-week fields that start with `*`. As in standard
    /// cron, when both are restricted a date matching either one runs.
    days_any: bool,
    weekdays_any: bool,
}

impl CronSpec {
    fn date_matches(&self, date: chrono::NaiveDate) -> bool {
        if !self.months.contains(&date.month()) {
            return false;
        }
        let day = self.days.contains(&date.day());
        let weekday = self
            .weekdays
            .contains(&date.weekday().num_days_from_sunday());
        match (self.days_any, self.weekdays_any) {
            (false, false) => day || weekday,
            _ => day && weekday,
        }
    }

    /// No date can ever match: only day-of-month is restricted and none of
    /// its days exists in any chosen month (`0 0 31 2 *`). Mirrors
    /// `cronNeverMatches` in `src/lib/scheduler.ts`.
    fn never_matches(&self) -> bool {
        !self.days_any
            && self.weekdays_any
            && self.months.iter().all(|month| {
                let longest = match month {
                    2 => 29,
                    4 | 6 | 9 | 11 => 30,
                    _ => 31,
                };
                self.days.iter().all(|day| *day > longest)
            })
    }
}

fn parse_cron_field(text: &str, min: u32, max: u32) -> Result<Vec<u32>, String> {
    let mut values = Vec::new();
    for part in text.split(',') {
        let part = part.trim();
        // A dangling comma must never make a schedule run at every minute.
        if part.is_empty() {
            return Err(format!("Bad value '{part}' in '{text}'."));
        }
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (
                range,
                Some(
                    step.parse::<u32>()
                        .map_err(|_| format!("Bad step '{step}' in '{text}'."))?,
                ),
            ),
            None => (part, None),
        };
        if step == Some(0) {
            return Err(format!("Step must be >= 1 in '{text}'."));
        }
        let (low, high) = if range == "*" || range.is_empty() {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            let a: u32 = a
                .parse()
                .map_err(|_| format!("Bad value '{a}' in '{text}'."))?;
            let b: u32 = b
                .parse()
                .map_err(|_| format!("Bad value '{b}' in '{text}'."))?;
            if a > b {
                return Err(format!("Reversed range '{range}' in '{text}'."));
            }
            (a, b)
        } else {
            let v: u32 = range
                .parse()
                .map_err(|_| format!("Bad value '{range}' in '{text}'."))?;
            // As in other crons, `5/15` goes on from 5 to the end.
            (v, if step.is_some() { max.max(v) } else { v })
        };
        if low < min || high > max {
            return Err(format!("Value out of range {min}-{max} in '{text}'."));
        }
        let step = step.unwrap_or(1);
        let mut v = low;
        while v <= high {
            values.push(v);
            // A huge step ends the field instead of wrapping around.
            let Some(next) = v.checked_add(step) else {
                break;
            };
            v = next;
        }
    }
    values.sort_unstable();
    values.dedup();
    Ok(values)
}

fn parse_cron(expr: &str) -> Result<CronSpec, String> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err("Cron needs 5 fields: minute hour day month weekday.".to_string());
    }
    let spec = CronSpec {
        minutes: parse_cron_field(fields[0], 0, 59)?,
        hours: parse_cron_field(fields[1], 0, 23)?,
        days: parse_cron_field(fields[2], 1, 31)?,
        months: parse_cron_field(fields[3], 1, 12)?,
        weekdays: parse_cron_field(fields[4], 0, 7).map(|mut days| {
            // Normalize Sunday 7 -> 0.
            days.iter_mut().for_each(|d| {
                if *d == 7 {
                    *d = 0;
                }
            });
            days.sort_unstable();
            days.dedup();
            days
        })?,
        days_any: fields[2].starts_with('*'),
        weekdays_any: fields[4].starts_with('*'),
    };
    if spec.never_matches() {
        return Err("Cron never matches: no chosen month has that day.".to_string());
    }
    Ok(spec)
}

/// How far ahead a cron may fire: enough for 29 February.
const CRON_DAYS: u64 = 5 * 366;

/// A cron restricted to certain hours follows the same daylight-saving rules
/// as a daily schedule. One with a `*` hour field runs in every real hour
/// (standard cron): nothing in a skipped hour, and again in a repeated one.
fn next_cron(spec: &CronSpec, zone: Zone, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if spec.hours.len() < 24 {
        let times: Vec<(u32, u32)> = spec
            .hours
            .iter()
            .flat_map(|hour| spec.minutes.iter().map(|minute| (*hour, *minute)))
            .collect();
        return next_on(zone, now, CRON_DAYS, &times, |date| spec.date_matches(date));
    }
    // Walk real time minute by minute, skipping whole days that cannot match.
    let mut cursor = (now + chrono::Duration::minutes(1))
        .with_second(0)?
        .with_nanosecond(0)?;
    let limit = cursor + chrono::Duration::days(CRON_DAYS as i64);
    while cursor < limit {
        let wall = zone.wall(cursor);
        if !spec.date_matches(wall.date()) {
            let midnight = wall.date().succ_opt()?.and_hms_opt(0, 0, 0)?;
            cursor = zone
                .instant(midnight)
                .max(cursor + chrono::Duration::minutes(1));
            continue;
        }
        if spec.minutes.contains(&wall.minute()) {
            return Some(cursor);
        }
        cursor += chrono::Duration::minutes(1);
    }
    None
}

// -- Evaluation -----------------------------------------------------------------

/// How late a slot may be noticed and still count as on time when the
/// scheduler cannot tell how long it was away: the first check after launch,
/// or the first check after the computer slept.
pub fn default_missed_grace() -> chrono::Duration {
    chrono::Duration::minutes(5)
}

/// What the scheduler should do about a schedule at `now`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScheduleDecision {
    /// Not due.
    Wait,
    /// Due: run exactly once, then advance past `now`.
    Fire,
    /// A slot passed while Orchevia was closed or asleep and the `Skip`
    /// policy drops it: advance past `now` without running.
    SkipMissed,
    /// One-time elapsed long ago / misconfigured: retire without running.
    Retire,
}

/// Decide + compute the stored `next_run_at` afterwards, with the default
/// grace for late slots. Pure and total.
pub fn evaluate(
    schedule: &Schedule,
    now: DateTime<Utc>,
) -> (ScheduleDecision, Option<DateTime<Utc>>) {
    evaluate_with_grace(schedule, now, default_missed_grace())
}

/// [`evaluate`] with an explicit `grace`: how late a slot may be noticed and
/// still count as on time. The scheduler widens it to cover the time since its
/// previous check, so a slot that came due while Orchevia was running is never
/// treated as one missed while it was closed, however long the check interval.
pub fn evaluate_with_grace(
    schedule: &Schedule,
    now: DateTime<Utc>,
    grace: chrono::Duration,
) -> (ScheduleDecision, Option<DateTime<Utc>>) {
    if !schedule.enabled {
        return (ScheduleDecision::Wait, schedule.next_run_at);
    }
    // Older versions could store a next slot for a malformed cron list.
    if schedule.kind.problem().is_some() {
        return (ScheduleDecision::Retire, None);
    }
    match &schedule.kind {
        ScheduleKind::OneTime { at } => {
            // Complete once it ran at or after its time. A manual run before
            // it, or a time moved later, leaves it armed.
            if schedule.last_run_at.is_some_and(|last| last >= *at) {
                return (ScheduleDecision::Retire, None);
            }
            if *at > now {
                return (ScheduleDecision::Wait, Some(*at));
            }
            // One-time within a grace window still fires once (late boot);
            // ancient ones retire instead of surprising the user.
            if schedule.deferred_slot == Some(*at)
                || now.signed_duration_since(*at) <= grace.max(chrono::Duration::minutes(15))
            {
                return (ScheduleDecision::Fire, None);
            }
            match schedule.missed_policy {
                MissedPolicy::RunOnce => (ScheduleDecision::Fire, None),
                MissedPolicy::Skip => (ScheduleDecision::Retire, None),
            }
        }
        _ => {
            let due_at = schedule
                .next_run_at
                .or_else(|| next_run(&schedule.kind, &schedule.timezone, now));
            match due_at {
                None => (ScheduleDecision::Wait, None),
                Some(slot) if slot > now => (ScheduleDecision::Wait, Some(slot)),
                Some(slot) => {
                    let advance = next_run(&schedule.kind, &schedule.timezone, now);
                    if schedule.deferred_slot == Some(slot)
                        || now.signed_duration_since(slot) <= grace
                    {
                        return (ScheduleDecision::Fire, advance);
                    }
                    // Missed while closed or asleep: the policy decides, and
                    // either way at most one run (no catch-up storm).
                    match schedule.missed_policy {
                        MissedPolicy::Skip => (ScheduleDecision::SkipMissed, advance),
                        MissedPolicy::RunOnce => (ScheduleDecision::Fire, advance),
                    }
                }
            }
        }
    }
}

/// What the scheduler knows about the time since its previous check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckWindow {
    /// How late a slot may be noticed and still run as on time.
    pub grace: chrono::Duration,
    /// Orchevia ran and the computer stayed awake since the previous check.
    /// When false (first check after launch, or after sleep), held-back slots
    /// lose their place and the missed-run policy decides about them.
    pub continuous: bool,
}

/// The window for the scheduler's next check: the grace is the time since its
/// previous check (plus a minute of slack), never below
/// [`default_missed_grace`]. When the wall clock moved more than a minute
/// further than the monotonic clock, the computer slept (or the clock was
/// changed): slots in that gap were missed while asleep, so the default
/// applies and the window is not continuous. `previous` is the wall time of
/// the previous check and `monotonic_elapsed` the monotonic time since it.
pub fn check_window(
    previous: Option<DateTime<Utc>>,
    monotonic_elapsed: std::time::Duration,
    now: DateTime<Utc>,
) -> CheckWindow {
    let interrupted = CheckWindow {
        grace: default_missed_grace(),
        continuous: false,
    };
    let Some(previous) = previous else {
        return interrupted;
    };
    let wall = now.signed_duration_since(previous);
    let Ok(monotonic) = chrono::Duration::from_std(monotonic_elapsed) else {
        return interrupted;
    };
    if wall < chrono::Duration::zero() || wall - monotonic > chrono::Duration::minutes(1) {
        return interrupted;
    }
    CheckWindow {
        grace: default_missed_grace().max(wall + chrono::Duration::minutes(1)),
        continuous: true,
    }
}

/// The grace part of [`check_window`].
pub fn check_grace(
    previous: Option<DateTime<Utc>>,
    monotonic_elapsed: std::time::Duration,
    now: DateTime<Utc>,
) -> chrono::Duration {
    check_window(previous, monotonic_elapsed, now).grace
}

/// The next slot of a repeating schedule that was planned while the clock was
/// ahead: without it, nothing would run until that time comes. `None` when the
/// plan is right, and when the schedule ran for this slot already.
pub fn planned_too_late(schedule: &Schedule, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if !schedule.enabled || matches!(schedule.kind, ScheduleKind::OneTime { .. }) {
        return None;
    }
    let planned = schedule.next_run_at?;
    let next = next_run(&schedule.kind, &schedule.timezone, now)?;
    // The last run was for this slot when no other one is between them. A run
    // further ahead says nothing: the clock was wrong by more than a day.
    let after = next_run(&schedule.kind, &schedule.timezone, next);
    let ran = schedule.last_run_at.is_some_and(|last| {
        last >= next
            && after.is_none_or(|after| last < after)
            && last - now < chrono::Duration::days(1)
    });
    (next < planned && !ran).then_some(next)
}

/// The slot a `Fire` decision is about: the one-time instant, or the stored
/// next slot of a recurring schedule.
pub fn due_slot(schedule: &Schedule) -> Option<DateTime<Utc>> {
    match &schedule.kind {
        ScheduleKind::OneTime { at } => Some(*at),
        _ => schedule.next_run_at,
    }
}

/// Advance `next_run_at` after any evaluation (idempotent bookkeeping).
pub fn refresh_next(schedule: &mut Schedule, now: DateTime<Utc>) {
    let (_, next) = evaluate(schedule, now);
    schedule.next_run_at = next;
}

/// Upcoming fire times for display (next N slots, best effort).
pub fn upcoming(
    kind: &ScheduleKind,
    timezone: &str,
    now: DateTime<Utc>,
    count: usize,
) -> Vec<DateTime<Utc>> {
    let mut out = Vec::new();
    let mut cursor = now;
    for _ in 0..count.min(8) {
        match next_run(kind, timezone, cursor) {
            Some(slot) => {
                out.push(slot);
                cursor = slot + chrono::Duration::seconds(1);
            }
            None => break,
        }
    }
    out
}

/// Small display map for schedule rows (id + computed next run).
pub fn describe_next(schedule: &Schedule, now: DateTime<Utc>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    map.insert("id".to_string(), schedule.id.clone());
    if let Some(next) = schedule
        .next_run_at
        .or_else(|| next_run(&schedule.kind, &schedule.timezone, now))
    {
        map.insert("nextRunAt".to_string(), next.to_rfc3339());
    }
    map
}

// -- Watchers ------------------------------------------------------------------

/// A watcher: looks at GitHub or at a local folder from time to time and runs
/// a workflow for what is new. Stored disabled until reviewed; triggers never
/// embed credentials.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Watcher {
    pub id: String,
    pub name: String,
    pub workflow_id: String,
    /// Only explicit workflow input overrides. Omitted inputs follow live defaults.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub inputs: HashMap<String, String>,
    pub kind: WatcherKind,
    /// Local repository directory the watcher inspects via `gh`, or the folder
    /// a FolderChanged watcher looks through.
    pub repo_dir: String,
    /// Pinned PR for PrUpdated/Feedback kinds; None = all requested reviews.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_number: Option<u64>,
    /// ChecksFailed: the branch to follow; None = the person's own open PRs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// NewIssue: only issues with this label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// FolderChanged: file name patterns such as `*.pdf, *.docx`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    /// NewEntry, PageChanged: the site, feed or page to look at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// NewEntry, PageChanged, NewMail, NewMessage: only what has one of these
    /// words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<String>,
    /// NewMail. Its files go to `repo_dir`, when that is a folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mailbox: Option<crate::mailbox::Mailbox>,
    /// NewMessage: whose messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<ChatRule>,
    /// WorkflowFailed, WorkflowFinished: the workflow to follow; None = all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after_workflow: Option<String>,
    /// The first check also takes the newest that is there already, so a
    /// person sees at once what happens.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub start_with_newest: bool,
    /// More was found than could start: look again soon.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub more: bool,
    #[serde(default)]
    pub enabled: bool,
    /// What the person was shown and approved; the workflows run by its steps
    /// may do no more than this (see `trust::may_run_nested`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub approved_risks: Vec<crate::trust::RiskCategory>,
    /// Poll interval, at least [`WatcherKind::min_interval_secs`].
    #[serde(default = "default_check_interval")]
    pub check_interval_secs: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_head_sha: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_checked_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_result: Option<String>,
}

fn default_check_interval() -> u64 {
    900
}

/// Mirrored by `UNSAFE_FOLDER` in `src/lib/watch.ts`.
pub(crate) const UNSAFE_FOLDER: &str =
    "The folder path has characters that are not safe in a workflow, such as quotes or $.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WatcherKind {
    ReviewRequested,
    PrUpdated,
    Feedback,
    /// Checks failed on a branch or on the person's own open PRs (v1.1.0).
    ChecksFailed,
    /// Someone opened an issue (v1.1.0).
    NewIssue,
    /// New or changed files in a local folder (v1.1.0).
    FolderChanged,
    /// A new entry of a news site, blog, podcast or channel (v1.2.0).
    NewEntry,
    /// New text on a page (v1.2.0).
    PageChanged,
    /// A new mail in a mailbox (v1.2.0).
    NewMail,
    /// A message of a customer on Slack, WhatsApp, Telegram, Discord or Teams
    /// (v1.5.0).
    NewMessage,
    /// Another workflow failed, or was done (v1.2.0).
    WorkflowFailed,
    WorkflowFinished,
}

/// Whose messages start a workflow.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatRule {
    /// The id of the app, such as `telegram`, and the name of the connection.
    pub app: String,
    pub account: String,
    pub from: ChatFrom,
    /// Only this channel: its number in the service, and the name for people.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_name: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChatFrom {
    /// Only private messages.
    Direct,
    /// Private messages, and those in a channel that name the bot.
    #[default]
    Mentions,
    /// Every message that the bot can see.
    All,
}

impl ChatRule {
    fn normalize(&mut self) {
        self.app = self.app.trim().into();
        self.account = self.account.trim().into();
        self.channel = filled(self.channel.as_deref()).map(String::from);
        self.channel_name = filled(self.channel_name.as_deref())
            .filter(|_| self.channel.is_some())
            .map(String::from);
        if self.channel.is_some() && self.from == ChatFrom::Direct {
            self.from = ChatFrom::Mentions;
        }
    }

    fn problem(&self) -> Option<&'static str> {
        let known = crate::business::app(&self.app).is_some_and(crate::business::App::has_messages);
        (!known || self.account.trim().is_empty()).then_some("Choose where the messages come from.")
    }
}

/// How soon to look again when more was found than could start.
const MORE_SECS: u64 = 30;

impl WatcherKind {
    /// GitHub limits how often it answers; a local folder does not.
    pub fn min_interval_secs(self) -> u64 {
        match self {
            Self::FolderChanged
            | Self::NewMessage
            | Self::WorkflowFailed
            | Self::WorkflowFinished => 30,
            Self::NewMail => 60,
            _ => 300,
        }
    }

    /// Whether it looks at a repository on GitHub.
    pub fn is_github(self) -> bool {
        matches!(
            self,
            Self::ReviewRequested
                | Self::PrUpdated
                | Self::Feedback
                | Self::ChecksFailed
                | Self::NewIssue
        )
    }

    /// Whether a run gets the place it looks at, as `repoDir`.
    pub fn gives_place(self) -> bool {
        self.is_github() || self == Self::FolderChanged
    }

    /// The kinds whose first check only records what is already there. The
    /// older kinds start a run for what they find first.
    pub fn records_first(self) -> bool {
        !matches!(
            self,
            Self::ReviewRequested | Self::PrUpdated | Self::Feedback
        )
    }
}

fn filled(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

impl Watcher {
    /// A poll can finish between the last read and pressing Pause.
    pub(crate) fn same_settings(&self, expected: &Self) -> bool {
        let mut before = expected.clone();
        before.last_head_sha = self.last_head_sha.clone();
        before.last_checked_at = self.last_checked_at;
        before.last_result = self.last_result.clone();
        before.more = self.more;
        if self.enabled && self.last_checked_at.is_some() {
            before.start_with_newest = self.start_with_newest;
        }
        self == &before
    }

    /// Keep only the details this kind uses, without stray spaces.
    pub fn normalize(&mut self) {
        let keep = |value: &Option<String>, used: bool| {
            filled(value.as_deref()).filter(|_| used).map(String::from)
        };
        self.branch = keep(&self.branch, self.kind == WatcherKind::ChecksFailed);
        self.label = keep(&self.label, self.kind == WatcherKind::NewIssue);
        self.pattern = keep(&self.pattern, self.kind == WatcherKind::FolderChanged);
        let web = matches!(self.kind, WatcherKind::NewEntry | WatcherKind::PageChanged);
        let mail = self.kind == WatcherKind::NewMail;
        self.address = keep(&self.address, web);
        let chat = self.kind == WatcherKind::NewMessage;
        self.words = keep(&self.words, web || mail || chat);
        self.after_workflow = keep(&self.after_workflow, self.follows_runs());
        self.mailbox = self.mailbox.take().filter(|_| mail);
        if let Some(mailbox) = &mut self.mailbox {
            mailbox.normalize();
        }
        self.chat = self.chat.take().filter(|_| chat);
        if let Some(rule) = &mut self.chat {
            rule.normalize();
            // Messages come by themselves (`chats/collect.rs`).
            self.check_interval_secs = self.kind.min_interval_secs();
        }
        self.start_with_newest &= web || mail;
        if web || chat || self.follows_runs() {
            self.repo_dir.clear();
        }
        if self.kind.records_first() {
            self.pr_number = None;
        }
    }

    /// The connected Outlook mailbox that it waits for, if it is one.
    pub(crate) fn outlook_account(&self) -> Option<&str> {
        let mailbox = self
            .mailbox
            .as_ref()
            .filter(|_| self.kind == WatcherKind::NewMail)?;
        mailbox.is_outlook().then(|| mailbox.account.trim())
    }

    pub fn follows_runs(&self) -> bool {
        matches!(
            self.kind,
            WatcherKind::WorkflowFailed | WatcherKind::WorkflowFinished
        )
    }

    /// Seconds between two checks, never below what the kind allows.
    pub fn interval_secs(&self) -> u64 {
        if self.more {
            return MORE_SECS;
        }
        self.source_interval_secs()
    }

    /// Seconds between two looks at the source itself.
    pub fn source_interval_secs(&self) -> u64 {
        self.check_interval_secs.max(self.kind.min_interval_secs())
    }

    pub fn validate(&self) -> Vec<String> {
        let mut errors = Vec::new();
        if self.id.trim().is_empty() {
            errors.push("Automation id must not be empty.".to_string());
        }
        if self.name.trim().is_empty() {
            errors.push("Automation name must not be empty.".to_string());
        }
        if self.workflow_id.trim().is_empty() {
            errors.push("Automation needs a workflow.".to_string());
        }
        let folder = self.kind == WatcherKind::FolderChanged;
        let mail = self.kind == WatcherKind::NewMail;
        if self.repo_dir.trim().is_empty() {
            if folder {
                errors.push("Automation needs a folder to watch.".to_string());
            } else if self.kind.is_github() {
                errors.push("Automation needs a repository directory.".to_string());
            }
        } else if folder || mail {
            if !std::path::Path::new(&self.repo_dir).is_absolute() {
                errors.push(
                    if folder {
                        "The folder to watch must be a full path."
                    } else {
                        "The folder for attached files must be a full path."
                    }
                    .to_string(),
                );
            } else if mail
                && !crate::watch::safe_value(&crate::watch::full_path(&self.repo_dir, ""))
            {
                // For a watched folder this depends on what its workflow
                // reads: see `validate_watcher_definition`.
                errors.push(UNSAFE_FOLDER.to_string());
            }
        }
        if self.pr_number == Some(0) {
            errors.push("PR number must be above 0.".to_string());
        }
        if self.check_interval_secs < self.kind.min_interval_secs()
            || self.check_interval_secs > 2_592_000
        {
            let least = self.kind.min_interval_secs();
            errors.push(if self.kind.is_github() {
                format!("Automation interval must be {least} s to 30 days (be kind to the API).")
            } else {
                format!("Automation interval must be {least} s to 30 days.")
            });
        }
        if self.kind == WatcherKind::ChecksFailed {
            if let Some(branch) = filled(self.branch.as_deref()) {
                errors.extend(crate::watch::branch_problem(branch));
            }
        }
        if self.kind == WatcherKind::NewIssue {
            if let Some(label) = filled(self.label.as_deref()) {
                errors.extend(crate::watch::label_problem(label).map(String::from));
            }
        }
        if folder {
            if let Some(pattern) = filled(self.pattern.as_deref()) {
                errors.extend(crate::watch::pattern_problem(pattern).map(String::from));
            }
        }
        if matches!(self.kind, WatcherKind::PrUpdated | WatcherKind::Feedback)
            && self.pr_number.is_none()
        {
            errors.push("Automations for one PR need a PR number.".to_string());
        }
        if matches!(self.kind, WatcherKind::NewEntry | WatcherKind::PageChanged) {
            match filled(self.address.as_deref()) {
                None => errors.push("Enter the address of the site or page.".to_string()),
                Some(address) => errors.extend(crate::watch::address_problem(address)),
            }
        }
        if mail {
            errors.extend(self.mailbox.clone().unwrap_or_default().problems());
        }
        if self.kind == WatcherKind::NewMessage {
            let rule = self.chat.clone().unwrap_or_default();
            errors.extend(rule.problem().map(String::from));
        }
        if let Some(words) = filled(self.words.as_deref()) {
            errors.extend(crate::watch::words_problem(words).map(String::from));
        }
        let after = filled(self.after_workflow.as_deref());
        if self.follows_runs() && after.is_some_and(|after| after == self.workflow_id.trim()) {
            errors.push("A workflow cannot wait for itself. Choose another one.".to_string());
        }
        errors
    }

    /// Scope excludes display name, interval and enabled state: edits to those
    /// must retain handled revisions. A change in what is watched, or in the
    /// workflow, resets them.
    pub fn same_scope(&self, other: &Self) -> bool {
        self.workflow_id == other.workflow_id && self.same_place(other)
    }

    /// Whether both look at the same place for the same things, whatever they
    /// are called and whatever they give their workflow. Mirrors `samePlace` in
    /// `src/lib/scheduler.ts`; `src/test/alongside.json` pins both.
    pub(crate) fn same_place(&self, other: &Self) -> bool {
        let same_mailbox = match (&self.mailbox, &other.mailbox) {
            (Some(one), Some(other)) => one.same_place(other),
            (one, other) => one == other,
        };
        self.repo_dir == other.repo_dir
            && self.kind == other.kind
            && self.pr_number == other.pr_number
            && self.branch == other.branch
            && self.label == other.label
            && self.pattern == other.pattern
            && self.address == other.address
            && self.words == other.words
            && same_mailbox
            && self.chat == other.chat
            && self.after_workflow == other.after_workflow
    }

    /// The same as one value: what is watched, and what the person set for it.
    pub(crate) fn scope(&self) -> serde_json::Value {
        let mut scope = serde_json::json!([
            self.kind,
            self.repo_dir,
            self.pr_number,
            self.branch,
            self.label,
            self.pattern,
            self.address,
            self.words,
            self.mailbox,
            self.after_workflow,
            self.inputs
                .iter()
                .collect::<std::collections::BTreeMap<_, _>>(),
        ]);
        // Only for the new kind, so that the events of the others stay the same.
        if let (Some(chat), Some(scope)) = (&self.chat, scope.as_array_mut()) {
            scope.push(serde_json::json!(chat));
        }
        scope
    }

    pub fn prepare_save(&mut self, previous: Option<&Self>) {
        self.normalize();
        if let Some(previous) = previous {
            if self.same_scope(previous) {
                self.last_head_sha = previous.last_head_sha.clone();
                self.last_checked_at = previous.last_checked_at;
                self.last_result = previous.last_result.clone();
                self.more = previous.more;
                if self.enabled && !previous.enabled {
                    self.more = false;
                    self.last_checked_at = None;
                    self.last_result = Some("waiting: first check after enabling".into());
                } else if previous.enabled && previous.last_checked_at.is_some() {
                    // Only a first check starts with the newest one. A page that
                    // did not hear of it yet must not ask for that again.
                    self.start_with_newest = previous.start_with_newest;
                }
            } else {
                self.last_head_sha = None;
                self.last_checked_at = None;
                self.last_result = None;
                self.more = false;
            }
        }
    }

    /// Whether the watcher is due for a poll at `now`.
    pub fn poll_due(&self, now: DateTime<Utc>) -> bool {
        if !self.enabled {
            return false;
        }
        match self.last_checked_at {
            None => true,
            // A check in the future: the clock was set back since then.
            Some(last) => {
                last > now
                    || now.signed_duration_since(last)
                        >= chrono::Duration::seconds(self.interval_secs() as i64)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interval_accepts_frontend_seconds_field() {
        let kind: ScheduleKind = serde_json::from_value(serde_json::json!({
            "kind": "interval", "everySecs": 3600
        }))
        .expect("frontend interval parses");
        assert_eq!(kind, ScheduleKind::Interval { every_secs: 3600 });
    }

    #[test]
    fn interval_legacy_seconds_field_serializes_as_camel_case() {
        let kind: ScheduleKind = serde_json::from_value(serde_json::json!({
            "kind": "interval", "every_secs": 3600
        }))
        .expect("saved interval remains compatible");
        assert_eq!(
            serde_json::to_value(kind).expect("serialize interval"),
            serde_json::json!({ "kind": "interval", "everySecs": 3600 })
        );
    }

    fn utc(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
        chrono::NaiveDate::from_ymd_opt(y, mo, d)
            .expect("date")
            .and_hms_opt(h, mi, 0)
            .expect("time")
            .and_utc()
    }

    #[test]
    fn interval_aligns_to_grid() {
        let now = utc(2026, 3, 4, 10, 7);
        let next =
            next_run(&ScheduleKind::Interval { every_secs: 3600 }, "utc", now).expect("next");
        assert_eq!(next, utc(2026, 3, 4, 11, 0));
    }

    #[test]
    fn daily_today_or_tomorrow() {
        let now = utc(2026, 3, 4, 10, 0);
        let next = next_run(
            &ScheduleKind::Daily {
                hour: 9,
                minute: 30,
            },
            "utc",
            now,
        )
        .expect("next");
        assert_eq!(next, utc(2026, 3, 5, 9, 30));
        let next = next_run(
            &ScheduleKind::Daily {
                hour: 11,
                minute: 0,
            },
            "utc",
            now,
        )
        .expect("next");
        assert_eq!(next, utc(2026, 3, 4, 11, 0));
    }

    #[test]
    fn daily_respects_offset() {
        // 10:00 UTC with +02:00 is 12:00 local; 11:00 local already passed.
        let now = utc(2026, 3, 4, 10, 0);
        let next = next_run(
            &ScheduleKind::Daily {
                hour: 11,
                minute: 0,
            },
            "+02:00",
            now,
        )
        .expect("next");
        assert_eq!(next, utc(2026, 3, 5, 9, 0));
    }

    fn daily(hour: u32, minute: u32) -> ScheduleKind {
        ScheduleKind::Daily { hour, minute }
    }

    fn weekly(weekday: WeekdayDto, hour: u32, minute: u32) -> ScheduleKind {
        ScheduleKind::Weekly {
            weekday,
            hour,
            minute,
        }
    }

    fn cron(expr: &str) -> ScheduleKind {
        ScheduleKind::Cron { expr: expr.into() }
    }

    #[test]
    fn slots_reject_an_out_of_range_offset() {
        let now = utc(2026, 3, 4, 10, 0);
        for zone in ["+24:00", "-24:00", "+01:60", "1", "+:30", "+1:", "++1:00"] {
            assert_eq!(next_run(&daily(11, 0), zone, now), None, "{zone}");
            assert_eq!(
                next_run(&weekly(WeekdayDto::Fri, 11, 0), zone, now),
                None,
                "{zone}"
            );
        }
    }

    #[test]
    fn weekly_finds_next_weekday() {
        // 2026-03-04 is a Wednesday.
        assert_eq!(utc(2026, 3, 4, 0, 0).weekday(), Weekday::Wed);
        let now = utc(2026, 3, 4, 10, 0);
        let next = next_run(
            &ScheduleKind::Weekly {
                weekday: WeekdayDto::Fri,
                hour: 9,
                minute: 0,
            },
            "utc",
            now,
        )
        .expect("next");
        assert_eq!(next, utc(2026, 3, 6, 9, 0));
    }

    #[test]
    fn several_weekdays_are_a_cron_that_every_version_runs() {
        let kind = cron("0 9 * * 1,3,5");
        // Wednesday after 09:00: Friday, Monday, then Wednesday again.
        assert_eq!(
            upcoming(&kind, "utc", utc(2026, 3, 4, 10, 0), 4),
            [
                utc(2026, 3, 6, 9, 0),
                utc(2026, 3, 9, 9, 0),
                utc(2026, 3, 11, 9, 0),
                utc(2026, 3, 13, 9, 0),
            ]
        );
        use Weekday::{Mon, Sun, Wed};
        assert_eq!(
            several_days("5 9 * * 3,1,0"),
            Some((vec![Mon, Wed, Sun], 9, 5))
        );
        for other in [
            "5 9 * * 1",
            "5 9 * * 1-5",
            "5 9 1 * 1,3",
            "*/5 9 * * 1,3",
            "5 24 * * 1,3",
            "5 9 * * 1,7",
            "5 9 * * 01,3",
            "5 9 * *",
        ] {
            assert_eq!(several_days(other), None, "{other}");
        }
    }

    #[test]
    fn cron_every_15_minutes() {
        let now = utc(2026, 3, 4, 10, 7);
        let next = next_run(
            &ScheduleKind::Cron {
                expr: "*/15 * * * *".into(),
            },
            "utc",
            now,
        )
        .expect("next");
        assert_eq!(next, utc(2026, 3, 4, 10, 15));
    }

    #[test]
    fn cron_weekday_morning() {
        let now = utc(2026, 3, 4, 10, 7); // Wednesday
        let next = next_run(
            &ScheduleKind::Cron {
                expr: "0 9 * * 1".into(),
            },
            "utc",
            now,
        )
        .expect("next");
        // Next Monday 09:00.
        assert_eq!(next, utc(2026, 3, 9, 9, 0));
    }

    #[test]
    fn cron_validation_rejects_garbage() {
        assert!(parse_cron("*/15 * * *").is_err());
        assert!(parse_cron("99 * * * *").is_err());
        assert!(parse_cron("*/0 * * * *").is_err());
        assert!(parse_cron("0 9 * * mon").is_err());
    }

    #[test]
    fn one_time_fires_once_then_retires() {
        let at = utc(2026, 3, 4, 10, 0);
        let schedule = Schedule {
            approved_risks: Vec::new(),
            id: "s".into(),
            name: "S".into(),
            workflow_id: "w".into(),
            inputs: Default::default(),
            kind: ScheduleKind::OneTime { at },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: Some(at),
            last_status: None,
            deferred_slot: None,
        };
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 9, 0)).0,
            ScheduleDecision::Wait
        );
        // Within grace: fires.
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 10, 5)).0,
            ScheduleDecision::Fire
        );
        // Ancient with Skip: retires, never storms.
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 5, 10, 0)).0,
            ScheduleDecision::Retire
        );
    }

    #[test]
    fn completed_one_time_schedule_never_refires() {
        let now = utc(2026, 3, 4, 10, 0);
        let schedule = Schedule {
            approved_risks: Vec::new(),
            id: "once".into(),
            name: "Once".into(),
            workflow_id: "wf".into(),
            inputs: Default::default(),
            kind: ScheduleKind::OneTime { at: now },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::RunOnce,
            last_run_at: Some(now),
            next_run_at: None,
            last_status: Some("started run".into()),
            deferred_slot: None,
        };
        assert_eq!(
            evaluate(&schedule, now + chrono::Duration::minutes(1)).0,
            ScheduleDecision::Retire
        );
    }

    #[test]
    fn stale_interval_skips_without_storm() {
        let schedule = Schedule {
            approved_risks: Vec::new(),
            id: "s".into(),
            name: "S".into(),
            workflow_id: "w".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: Some(utc(2026, 3, 1, 0, 0)), // days stale
            last_status: None,
            deferred_slot: None,
        };
        let (decision, next) = evaluate(&schedule, utc(2026, 3, 4, 10, 7));
        assert_eq!(decision, ScheduleDecision::SkipMissed);
        assert_eq!(next, Some(utc(2026, 3, 4, 11, 0)));
    }

    #[test]
    fn disabled_never_fires() {
        let schedule = Schedule {
            approved_risks: Vec::new(),
            id: "s".into(),
            name: "S".into(),
            workflow_id: "w".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: false,
            trusted: false,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: Some(utc(2026, 3, 4, 9, 0)),
            last_status: None,
            deferred_slot: None,
        };
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 10, 0)).0,
            ScheduleDecision::Wait
        );
    }

    #[test]
    fn validation_bounds_intervals_and_cron() {
        let mut schedule = Schedule {
            approved_risks: Vec::new(),
            id: "s".into(),
            name: "S".into(),
            workflow_id: "w".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 10 },
            timezone: "utc".into(),
            enabled: true,
            trusted: false,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: None,
            last_status: None,
            deferred_slot: None,
        };
        assert!(!schedule.validate().is_empty());
        schedule.kind = ScheduleKind::Interval { every_secs: 300 };
        assert!(schedule.validate().is_empty());
        schedule.timezone = "Mars/Olympus".into();
        assert_eq!(
            schedule.validate(),
            ["Timezone must be 'utc', 'local', '±HH:MM', or a name such as 'Europe/Brussels'."]
        );
        schedule.timezone = "Europe/Brussels".into();
        assert!(schedule.validate().is_empty());
    }

    /// The slots the TypeScript twin must compute as well: weekdays, zones and
    /// both daylight-saving changes. Read by `src/lib/schedule-times.test.ts`.
    #[test]
    fn slots_match_the_shared_fixture() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            name: String,
            kind: ScheduleKind,
            timezone: String,
            now: DateTime<Utc>,
            next: Vec<DateTime<Utc>>,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            valid_zones: Vec<String>,
            invalid_zones: Vec<String>,
            slots: Vec<Case>,
        }
        let fixture: Fixture =
            serde_json::from_str(include_str!("../../../src/test/schedule-times.json"))
                .expect("fixture parses");
        for zone in &fixture.valid_zones {
            assert!(Zone::parse(zone).is_some(), "{zone} is a time zone");
        }
        for zone in &fixture.invalid_zones {
            assert!(Zone::parse(zone).is_none(), "{zone} is not a time zone");
        }
        assert!(fixture.slots.len() > 20);
        for case in fixture.slots {
            assert_eq!(
                upcoming(&case.kind, &case.timezone, case.now, case.next.len()),
                case.next,
                "{}",
                case.name
            );
        }
    }

    #[test]
    fn the_computer_zone_follows_the_same_rules() {
        // Whatever zone this machine uses: each slot shows the wanted time
        // unless the clocks jumped over it, and never comes twice a day.
        let mut now = utc(2026, 1, 1, 0, 0);
        let mut dates = Vec::new();
        for _ in 0..400 {
            let slot = next_run(&daily(2, 30), "local", now).expect("slot");
            assert!(slot > now);
            let wall = Zone::Local.wall(slot);
            assert!((wall.hour(), wall.minute()) == (2, 30) || wall.hour() != 2);
            dates.push(wall.date());
            now = slot;
        }
        let days = dates.len();
        dates.dedup();
        assert_eq!(dates.len(), days);
    }

    #[test]
    fn a_skipped_day_runs_at_the_first_moment_after_it() {
        // Samoa went from 29 to 31 December 2011: the slot of the missing
        // Friday runs as Saturday starts.
        let zone = Zone::parse("Pacific/Apia").expect("zone");
        let friday = chrono::NaiveDate::from_ymd_opt(2011, 12, 30)
            .and_then(|date| date.and_hms_opt(9, 0, 0))
            .expect("date");
        assert_eq!(zone.instant(friday), utc(2011, 12, 30, 10, 0));
    }

    #[test]
    fn intervals_stay_exact_across_daylight_saving() {
        let zone = Zone::parse("Europe/Berlin").expect("zone");
        assert_eq!(zone.standard_offset(2026), 3600, "CET is the standard time");
        // A daily interval: midnight CET, 01:00 during CEST, always 24 h apart.
        let kind = ScheduleKind::Interval { every_secs: 86_400 };
        let mut slot = utc(2026, 10, 23, 23, 0);
        for _ in 0..4 {
            let next = next_run(&kind, "Europe/Berlin", slot).expect("next");
            assert_eq!(next - slot, chrono::Duration::hours(24));
            slot = next;
        }
    }

    #[test]
    fn frequent_cron_keeps_running_through_the_repeated_hour() {
        // 02:45 CEST, then the clocks go back to 02:00 CET.
        let next = next_run(
            &cron("*/15 * * * *"),
            "Europe/Berlin",
            utc(2026, 10, 25, 0, 45),
        );
        assert_eq!(next, Some(utc(2026, 10, 25, 1, 0)), "02:00 CET, no gap");
    }

    #[test]
    fn cron_day_fields_combine_like_standard_cron() {
        // Restricted day and weekday: either one matches (Monday 26 Oct).
        let next = next_run(
            &ScheduleKind::Cron {
                expr: "0 9 1 * 1".into(),
            },
            "utc",
            utc(2026, 10, 22, 12, 0),
        );
        assert_eq!(next, Some(utc(2026, 10, 26, 9, 0)));
        // A starred weekday leaves the day of month in charge.
        let next = next_run(
            &ScheduleKind::Cron {
                expr: "0 9 1 * *".into(),
            },
            "utc",
            utc(2026, 10, 22, 12, 0),
        );
        assert_eq!(next, Some(utc(2026, 11, 1, 9, 0)));
        // Leap day, more than a year ahead.
        let next = next_run(
            &ScheduleKind::Cron {
                expr: "0 0 29 2 *".into(),
            },
            "utc",
            utc(2026, 10, 22, 12, 0),
        );
        assert_eq!(next, Some(utc(2028, 2, 29, 0, 0)));
    }

    #[test]
    fn cron_errors_match_the_typescript_mirror() {
        // Pinned in src/lib/scheduler.test.ts as well.
        let error = |expr: &str| parse_cron(expr).err().unwrap_or_default();
        assert_eq!(
            error("*/15 * * *"),
            "Cron needs 5 fields: minute hour day month weekday."
        );
        assert_eq!(error("99 * * * *"), "Value out of range 0-59 in '99'.");
        assert_eq!(error("*/0 * * * *"), "Step must be >= 1 in '*/0'.");
        assert_eq!(error("0 9 * * mon"), "Bad value 'mon' in 'mon'.");
        assert_eq!(error("1-2-3 * * * *"), "Bad value '2-3' in '1-2-3'.");
        assert_eq!(error("5-1 * * * *"), "Reversed range '5-1' in '5-1'.");
        assert_eq!(
            error("0 0 31 2 *"),
            "Cron never matches: no chosen month has that day."
        );
    }

    /// The same cases as in `schedule-times.test.ts`.
    #[test]
    fn a_cron_step_after_one_number_goes_on_to_the_end() {
        for (field, min, max, all) in [
            ("5/15", 0, 59, vec![5, 20, 35, 50]),
            ("9/4", 0, 23, vec![9, 13, 17, 21]),
            ("20/5", 1, 31, vec![20, 25, 30]),
            ("5", 0, 59, vec![5]),
            ("5,30/20", 0, 59, vec![5, 30, 50]),
        ] {
            assert_eq!(parse_cron_field(field, min, max), Ok(all), "{field}");
        }
        assert!(parse_cron_field("70/5", 0, 59).is_err());
    }

    #[test]
    fn a_clock_that_was_ahead_does_not_stop_a_schedule() {
        let at = |text: &str| -> DateTime<Utc> { text.parse().expect("time") };
        let mut daily = interval(60, None);
        daily.kind = ScheduleKind::Daily { hour: 9, minute: 0 };
        daily.timezone = "utc".into();
        let now = at("2026-03-04T08:00:00Z");
        // Planned while the clock was a year ahead, also when it ran then.
        daily.next_run_at = Some(at("2027-03-05T09:00:00Z"));
        let today = Some(at("2026-03-04T09:00:00Z"));
        assert_eq!(planned_too_late(&daily, now), today);
        daily.last_run_at = Some(at("2027-03-04T09:00:01Z"));
        assert_eq!(planned_too_late(&daily, now), today);
        // The clock was corrected by an hour, and the run of today is over.
        daily.next_run_at = Some(at("2026-03-05T09:00:00Z"));
        daily.last_run_at = Some(at("2026-03-04T09:00:01Z"));
        assert_eq!(planned_too_late(&daily, now), None);
        // Nothing was wrong.
        daily.last_run_at = Some(at("2026-03-03T09:00:01Z"));
        daily.next_run_at = today;
        assert_eq!(planned_too_late(&daily, now), None);
    }

    #[test]
    fn a_clock_that_was_hours_ahead_holds_back_only_the_slot_that_ran() {
        let at =
            |text: &str| -> DateTime<Utc> { format!("2026-03-04T{text}Z").parse().expect("time") };
        let quarter = interval(900, None).kind;
        let cron = |expr: &str| ScheduleKind::Cron { expr: expr.into() };
        for kind in [quarter, cron("*/15 * * * *"), cron("0/15 8-20 * * *")] {
            let mut often = interval(900, Some(at("16:15:00")));
            often.kind = kind;
            often.last_run_at = Some(at("16:00:02"));
            // The clock said 16:00, and it is 10:00.
            assert_eq!(
                planned_too_late(&often, at("10:00:00")),
                Some(at("10:15:00"))
            );
            assert_eq!(
                planned_too_late(&often, at("15:40:00")),
                Some(at("15:45:00"))
            );
            // Only a few minutes ahead: the slot of 16:00 is over.
            assert_eq!(planned_too_late(&often, at("15:50:00")), None);
            assert_eq!(planned_too_late(&often, at("16:01:00")), None);
        }
    }

    #[test]
    fn a_huge_cron_step_matches_only_its_start() {
        // Wrapping around u32 used to turn this into "every minute"; the
        // TypeScript preview gives [59].
        assert_eq!(parse_cron_field("59/4294967295", 0, 59).unwrap(), vec![59]);
        assert_eq!(parse_cron_field("*/4294967295", 0, 59).unwrap(), vec![0]);
    }

    #[test]
    fn a_missing_cron_entry_does_not_add_every_slot() {
        for expr in ["5, 9 * * *", "5,,20 9 * * *", "0 9 * * ,1"] {
            let kind = ScheduleKind::Cron { expr: expr.into() };
            assert!(kind.problem().is_some(), "{expr}");
            assert_eq!(next_run(&kind, "utc", utc(2026, 4, 9, 8, 0)), None);
        }
    }

    #[test]
    fn an_invalid_saved_cron_cannot_fire_its_cached_slot() {
        let now = utc(2026, 4, 9, 8, 0);
        let mut saved = interval(3600, Some(now));
        saved.kind = ScheduleKind::Cron {
            expr: "0 8 * * 1,".into(),
        };
        assert_eq!(evaluate(&saved, now), (ScheduleDecision::Retire, None));
        assert!(parse_cron("/15 * * * *").is_ok());
    }

    #[test]
    fn cron_that_never_matches_is_invalid() {
        assert!(parse_cron("0 0 31 2 *").is_err());
        assert!(parse_cron("0 0 30,31 2 *").is_err());
        assert!(parse_cron("0 0 31 4,6 *").is_err());
        assert!(
            parse_cron("0 0 31 2 1").is_ok(),
            "Mondays in February still match"
        );
        assert!(parse_cron("0 0 31 1-3 *").is_ok());
    }

    #[test]
    fn interval_grid_follows_the_timezone() {
        let now = utc(2026, 3, 4, 10, 7);
        // 15:37 at +05:30: the next hourly slot is 16:00 local.
        let next = next_run(&ScheduleKind::Interval { every_secs: 3600 }, "+05:30", now);
        assert_eq!(next, Some(utc(2026, 3, 4, 10, 30)));
        // Daily interval at -08:00 lands on local midnight.
        let next = next_run(
            &ScheduleKind::Interval { every_secs: 86_400 },
            "-08:00",
            now,
        );
        assert_eq!(next, Some(utc(2026, 3, 5, 8, 0)));
    }

    fn interval(every_secs: u64, next_run_at: Option<DateTime<Utc>>) -> Schedule {
        Schedule {
            approved_risks: Vec::new(),
            id: "s".into(),
            name: "Review PRs".into(),
            workflow_id: "w".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs },
            timezone: "local".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at,
            last_status: None,
            deferred_slot: None,
        }
    }

    #[test]
    fn slot_noticed_late_while_running_still_fires() {
        // Hourly checks noticed the 20:00 slot at 20:23; the app was running
        // the whole time, so the grace covers the gap and the slot runs.
        let schedule = interval(3600, Some(utc(2026, 10, 22, 20, 0)));
        let now = utc(2026, 10, 22, 20, 23);
        assert_eq!(
            evaluate(&schedule, now).0,
            ScheduleDecision::SkipMissed,
            "default grace alone treats it as missed"
        );
        let grace = chrono::Duration::minutes(61);
        let (decision, next) = evaluate_with_grace(&schedule, now, grace);
        assert_eq!(decision, ScheduleDecision::Fire);
        assert_eq!(next, Some(utc(2026, 10, 22, 21, 0)));
    }

    #[test]
    fn run_once_policy_catches_up_a_single_missed_slot() {
        let mut schedule = interval(3600, Some(utc(2026, 3, 1, 0, 0)));
        schedule.missed_policy = MissedPolicy::RunOnce;
        let (decision, next) = evaluate(&schedule, utc(2026, 3, 4, 10, 7));
        assert_eq!(decision, ScheduleDecision::Fire);
        assert_eq!(next, Some(utc(2026, 3, 4, 11, 0)));
    }

    #[test]
    fn check_grace_covers_awake_gaps_only() {
        let now = utc(2026, 10, 22, 20, 23);
        let hour = std::time::Duration::from_secs(3600);
        assert_eq!(check_grace(None, hour, now), default_missed_grace());
        // Awake for the whole hour since the previous check.
        assert_eq!(
            check_grace(Some(now - chrono::Duration::hours(1)), hour, now),
            chrono::Duration::minutes(61)
        );
        // A quick re-check never shrinks below the default.
        assert_eq!(
            check_grace(
                Some(now - chrono::Duration::seconds(30)),
                std::time::Duration::from_secs(30),
                now
            ),
            default_missed_grace()
        );
        // Asleep for most of the gap: monotonic time stood still.
        assert_eq!(
            check_grace(
                Some(now - chrono::Duration::hours(1)),
                std::time::Duration::from_secs(600),
                now
            ),
            default_missed_grace()
        );
        // Clock set backwards.
        assert_eq!(
            check_grace(Some(now + chrono::Duration::minutes(5)), hour, now),
            default_missed_grace()
        );
    }

    #[test]
    fn editing_the_interval_recomputes_the_next_slot() {
        // Stored hourly with the 21:00 slot; edited to every 5 minutes at
        // 20:42 with the stale slot still in the form.
        let stored = interval(3600, Some(utc(2026, 10, 22, 21, 0)));
        let mut edited = interval(300, stored.next_run_at);
        edited.prepare_save(Some(&stored), utc(2026, 10, 22, 20, 42));
        assert_eq!(edited.next_run_at, Some(utc(2026, 10, 22, 20, 45)));
    }

    #[test]
    fn saving_without_timing_changes_keeps_a_pending_slot() {
        // A slot deferred by the run limit is still due; a rename keeps it.
        let mut stored = interval(300, Some(utc(2026, 10, 22, 20, 45)));
        stored.last_run_at = Some(utc(2026, 10, 22, 20, 40));
        stored.last_status = Some("deferred: run limit reached".into());
        let mut edited = stored.clone();
        edited.name = "Review requested PRs".into();
        edited.last_run_at = None;
        edited.last_status = None;
        edited.prepare_save(Some(&stored), utc(2026, 10, 22, 20, 47));
        assert_eq!(edited.next_run_at, Some(utc(2026, 10, 22, 20, 45)));
        assert_eq!(
            edited.last_run_at, stored.last_run_at,
            "bookkeeping is kept"
        );
        assert_eq!(edited.last_status, stored.last_status);
    }

    #[test]
    fn pausing_clears_and_resuming_recomputes_the_slot() {
        let stored = interval(300, Some(utc(2026, 10, 22, 9, 0)));
        let mut paused = stored.clone();
        paused.enabled = false;
        paused.prepare_save(Some(&stored), utc(2026, 10, 22, 9, 2));
        assert_eq!(paused.next_run_at, None);
        // Resumed hours later: no stale slot from before the pause.
        let mut resumed = paused.clone();
        resumed.enabled = true;
        resumed.prepare_save(Some(&paused), utc(2026, 10, 22, 14, 1));
        assert_eq!(resumed.next_run_at, Some(utc(2026, 10, 22, 14, 5)));
        // A new schedule gets its first slot.
        let mut created = interval(300, None);
        created.prepare_save(None, utc(2026, 10, 22, 14, 1));
        assert_eq!(created.next_run_at, Some(utc(2026, 10, 22, 14, 5)));
    }

    #[test]
    fn only_a_first_check_can_start_with_the_newest() {
        let new: Watcher = serde_json::from_value(serde_json::json!({
            "id": "w", "name": "News", "workflowId": "flow", "repoDir": "", "kind": "newEntry",
            "address": "https://example.org/feed", "startWithNewest": true, "enabled": true,
        }))
        .unwrap();
        let checked = Watcher {
            start_with_newest: false,
            last_checked_at: Some(utc(2026, 12, 28, 9, 0)),
            ..new.clone()
        };
        let saved = |mut page: Watcher, stored: &Watcher| {
            page.prepare_save(Some(stored));
            page.start_with_newest
        };
        let paused = |watcher: &Watcher| Watcher {
            enabled: false,
            ..watcher.clone()
        };
        // The page still shows it as it was before the first check.
        assert!(!saved(new.clone(), &checked));
        assert!(!saved(paused(&new), &checked));
        // Then the person can choose it once more, also before it is on again.
        assert!(saved(new.clone(), &paused(&checked)));
        assert!(saved(paused(&new), &paused(&checked)));
        assert!(saved(new.clone(), &new));
        let elsewhere = Watcher {
            address: Some("https://example.org/other".into()),
            ..new
        };
        assert!(saved(elsewhere, &checked));
    }

    #[test]
    fn one_time_stays_armed_after_an_earlier_manual_run() {
        let at = utc(2026, 3, 4, 10, 0);
        let mut schedule = Schedule {
            kind: ScheduleKind::OneTime { at },
            next_run_at: Some(at),
            ..interval(300, None)
        };
        // "Run now" an hour before the scheduled time.
        schedule.last_run_at = Some(utc(2026, 3, 4, 9, 0));
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 9, 30)).0,
            ScheduleDecision::Wait
        );
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 10, 0)).0,
            ScheduleDecision::Fire
        );
        // After the scheduled run it is complete.
        schedule.last_run_at = Some(utc(2026, 3, 4, 10, 0));
        assert_eq!(
            evaluate(&schedule, utc(2026, 3, 4, 10, 1)).0,
            ScheduleDecision::Retire
        );
    }
}
