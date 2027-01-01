//! Background evaluation: schedules + watchers (Milestone 5). What the newer
//! watcher kinds do is in `watch_poll.rs`.
//!
//! The runner is deliberately thin: pure decision functions (tested with
//! fake clocks and fixture PRs) plus a small async driver that claims due
//! work in SQLite, starts runs through a [`RunStarter`] seam, and notifies.
//! Concurrency is bounded (default 2 scheduled runs); failures back off
//! watcher polls instead of hammering `gh`.

use crate::db::SqliteDb;
use crate::github::{PrComment, PullRequest};
use crate::run_controls::StartEvent;
use crate::schedule::{CheckWindow, Schedule, ScheduleDecision, Watcher, WatcherKind};
use crate::workflow::Workflow;
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Seam for starting runs (real engine in the app, fake in tests).
pub trait RunStarter: Send + Sync {
    fn start_workflow_run(
        &self,
        workflow_id: &str,
        inputs: &HashMap<String, String>,
    ) -> Result<String, String>;

    /// Start the run of an event, and note `event` with it. After a crash that
    /// tells whether the event had its run.
    fn start_event_run(
        &self,
        workflow_id: &str,
        inputs: &HashMap<String, String>,
        _event: &StartEvent,
    ) -> Result<String, String> {
        self.start_workflow_run(workflow_id, inputs)
    }

    /// A watcher of this workflow found something new. Texts of it that wait
    /// for a yes may be over now, so they are looked at again. This does not
    /// hold up the watcher.
    fn look_at_waiting(&self, _workflow_id: &str) {}
}

/// What a watcher poll decided.
#[derive(Debug, Clone, PartialEq)]
pub enum WatcherAction {
    /// Nothing new.
    Quiet,
    /// Run the workflow for these PR revisions/keys.
    Trigger {
        pr_numbers: Vec<u64>,
        head_shas: HashMap<u64, String>,
        reason: String,
    },
}

/// Pure: which PRs need (re-)review. New PRs and new head SHAs trigger;
/// unchanged revisions never re-trigger.
pub fn review_requested_updates<'a>(
    prs: &'a [PullRequest],
    known_shas: &HashMap<u64, String>,
    own_login: Option<&str>,
) -> Vec<&'a PullRequest> {
    prs.iter()
        .filter(|pr| {
            if pr.is_draft {
                return false;
            }
            if let Some(own) = own_login {
                if pr.author.eq_ignore_ascii_case(own) {
                    return false;
                }
            }
            match known_shas.get(&pr.number) {
                None => true,
                Some(sha) => sha != &pr.head_sha,
            }
        })
        .collect()
}

/// Pure: new actionable feedback since last handled state.
/// `handled` has the keys of [`comment_key`]; own comments
/// (by login or Orchevia marker) are ignored to avoid bot loops.
pub fn feedback_updates<'a>(
    comments: &'a [PrComment],
    since: Option<DateTime<Utc>>,
    handled: &HashSet<String>,
    own_login: Option<&str>,
    orchevia_marker: &str,
) -> Vec<&'a PrComment> {
    comments
        .iter()
        .filter(|comment| {
            if let Some(login) = own_login {
                if comment.author.eq_ignore_ascii_case(login) {
                    return false;
                }
            }
            if comment.body.contains(orchevia_marker) {
                return false;
            }
            !is_handled(comment, handled) && is_after(comment, since)
        })
        .collect()
}

fn is_handled(comment: &PrComment, handled: &HashSet<String>) -> bool {
    handled.contains(&comment_key(comment)) || handled.contains(&text_key(comment))
}

fn is_after(comment: &PrComment, since: Option<DateTime<Utc>>) -> bool {
    match (since, parse_time(&comment.created_at)) {
        (Some(since), Some(at)) => at > since,
        (Some(_), None) => false,
        (None, _) => true,
    }
}

/// Its id, which stays the same when somebody edits it.
fn comment_key(comment: &PrComment) -> String {
    if comment.id.is_empty() {
        text_key(comment)
    } else {
        comment.id.clone()
    }
}

/// How feedback was noted before 1.2.0.
fn text_key(comment: &PrComment) -> String {
    let head: String = comment.body.chars().take(80).collect();
    format!("{}|{}|{}", comment.author, comment.created_at, head)
}

fn parse_time(raw: &str) -> Option<DateTime<Utc>> {
    raw.parse::<DateTime<Utc>>().ok()
}

/// Longest the app loop sleeps between checks. Due times are computed, so
/// this only bounds clock changes and sleep/resume.
pub const MAX_CHECK_WAIT_SECS: u64 = 60;
/// Re-check delay for work that is due but waiting (run limit, active run).
pub const DUE_RECHECK_SECS: u64 = 30;
/// Feedback is looked at again for this long: GitHub gives its time in whole
/// seconds and by another clock. What was handled is known by its id.
const OVERLAP: chrono::Duration = chrono::Duration::minutes(5);
/// Handled feedback that a watcher remembers, next to all that can show up again.
const MAX_HANDLED: usize = 500;
/// After this time the other watchers wait for the next check.
const MAX_WATCHING: std::time::Duration = std::time::Duration::from_secs(40);

/// Pure core of [`Scheduler::next_wait`].
pub fn next_wait_for(
    schedules: &[crate::schedule::Schedule],
    watchers: &[Watcher],
    now: DateTime<Utc>,
) -> std::time::Duration {
    let schedule_due = schedules
        .iter()
        .filter(|schedule| schedule.enabled)
        .filter_map(|schedule| schedule.next_run_at);
    let watcher_due =
        watchers
            .iter()
            .filter(|watcher| watcher.enabled)
            .map(|watcher| match watcher.last_checked_at {
                Some(last) if last <= now => {
                    last + chrono::Duration::seconds(watcher.interval_secs() as i64)
                }
                // Never, or before the clock was set back ([`Watcher::poll_due`]).
                _ => now,
            });
    let wait_secs = schedule_due
        .chain(watcher_due)
        .map(|due| {
            let until = due.signed_duration_since(now);
            if until <= chrono::Duration::zero() {
                DUE_RECHECK_SECS
            } else {
                // Round up so the check lands on or just after the slot.
                let millis = u64::try_from(until.num_milliseconds()).unwrap_or(u64::MAX);
                millis.div_ceil(1000)
            }
        })
        .min()
        .unwrap_or(MAX_CHECK_WAIT_SECS);
    std::time::Duration::from_secs(wait_secs.clamp(1, MAX_CHECK_WAIT_SECS))
}

/// Trigger data wins over both workflow defaults and saved overrides. At
/// watcher setup, GitHub has not supplied the revision yet. Only those fields
/// wait until dispatch for validation.
fn automation_inputs(
    workflow: &Workflow,
    overrides: &HashMap<String, String>,
    mut trigger: HashMap<String, String>,
    pending: &[&str],
) -> Result<HashMap<String, String>, String> {
    let declared = workflow
        .inputs
        .iter()
        .filter(|field| !pending.contains(&field.name.as_str()));
    for field in declared.clone() {
        if let Some(value) = overrides.get(&field.name) {
            trigger
                .entry(field.name.clone())
                .or_insert_with(|| value.clone());
        }
    }
    let (mut values, issues) =
        crate::engine::Engine::resolve_run_inputs(declared.clone(), &trigger, false);
    if let Some(issue) = issues.first() {
        return Err(format!(
            "{} Edit the automation or update the workflow.",
            issue.message
        ));
    }
    if crate::motif::enabled(workflow) {
        crate::motif::validate(workflow, &values)?;
    }
    // A usual path goes as it is saved: the run looks once more for its file, in
    // the folders of its steps.
    for field in declared.filter(|field| field.path_kind().is_some()) {
        if let (Some(usual), false) = (&field.default, trigger.contains_key(&field.name)) {
            values.insert(field.name.clone(), usual.clone());
        }
    }
    Ok(values)
}

/// The editor, Run now, and timer use the same current workflow and trust gate.
pub fn schedule_inputs(
    db: &SqliteDb,
    schedule: &Schedule,
    manual: bool,
) -> Result<HashMap<String, String>, String> {
    let workflow = db
        .get_workflow(&schedule.workflow_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown workflow '{}'.", schedule.workflow_id))?
        .definition;
    schedule_inputs_for_definition(db, &workflow, schedule, manual)
}

fn schedule_inputs_for_definition(
    db: &SqliteDb,
    workflow: &Workflow,
    schedule: &Schedule,
    manual: bool,
) -> Result<HashMap<String, String>, String> {
    let profiles = db
        .list_effective_agent_profiles()
        .map_err(|e| e.to_string())?;
    let below = crate::nested::below(db, workflow);
    crate::trust::may_enable_schedule(workflow, &below, &profiles, schedule.trusted)?;
    crate::trust::may_run_nested(&below, &profiles, &schedule.approved_risks)?;
    automation_inputs(
        workflow,
        &schedule.inputs,
        HashMap::from([
            ("automationKind".into(), "schedule".into()),
            ("automationId".into(), schedule.id.clone()),
            (
                "automationTrigger".into(),
                if manual { "manual" } else { "scheduled" }.into(),
            ),
        ]),
        &[],
    )
}

/// Recheck the exact definition about to start. A save between preflight
/// and admission must not leak a removed input or bypass updated trust.
pub fn validate_dispatch_inputs(
    db: &SqliteDb,
    workflow: &Workflow,
    inputs: &HashMap<String, String>,
) -> Result<(), String> {
    let Some(kind) = inputs.get("automationKind") else {
        return Ok(());
    };
    let id = inputs
        .get("automationId")
        .ok_or("Automation dispatch needs automationId.")?;
    let expected = match kind.as_str() {
        "schedule" => {
            let manual = inputs
                .get("automationTrigger")
                .is_some_and(|value| value == "manual");
            let schedule = db
                .get_schedule(id)
                .map_err(|e| e.to_string())?
                .ok_or("Schedule was removed during dispatch.")?;
            if (!manual && !schedule.enabled) || schedule.workflow_id != workflow.id {
                return Err("Schedule was paused or changed during dispatch.".into());
            }
            schedule_inputs_for_definition(db, workflow, &schedule, manual)?
        }
        "watcher" => {
            let watcher = db
                .get_watcher(id)
                .map_err(|e| e.to_string())?
                .ok_or("Automation was removed during dispatch.")?;
            if !watcher.enabled
                || watcher.workflow_id != workflow.id
                || (watcher.kind.gives_place() && inputs.get("repoDir") != Some(&watcher.repo_dir))
            {
                return Err(WATCHER_CHANGED.into());
            }
            validate_watcher_definition(db, workflow, &watcher)?;
            watcher_inputs(workflow, &watcher, Some(inputs))?
        }
        _ => return Err("Unknown automation kind.".into()),
    };
    if expected != *inputs {
        return Err(
            "Automation inputs changed during dispatch. Review the automation and try again."
                .into(),
        );
    }
    Ok(())
}

/// The person paused or changed a watcher in the moment it started a run.
pub(crate) const WATCHER_CHANGED: &str = "Automation was disabled or changed during dispatch.";

/// Whether the run of an event may begin, in the step that creates it: the
/// watcher still looks for that, and nobody paused it since it looked.
pub(crate) fn still_wanted(watcher: &Watcher, workflow_id: &str, event: &StartEvent) -> bool {
    watcher.enabled
        && watcher.workflow_id == workflow_id
        && crate::standing::digest(&watcher.scope()) == event.scope
}

/// The last look at the workflows below, on the copies the run keeps: one of
/// them may have been saved since [`validate_dispatch_inputs`].
pub(crate) fn check_nested_approval(
    db: &SqliteDb,
    inputs: &HashMap<String, String>,
    below: &crate::nested::Tree,
) -> Result<(), String> {
    let (Some(kind), Some(id)) = (inputs.get("automationKind"), inputs.get("automationId")) else {
        return Ok(());
    };
    if below.is_empty() {
        return Ok(());
    }
    let approved = match kind.as_str() {
        "schedule" => db.get_schedule(id).map(|s| s.map(|s| s.approved_risks)),
        "watcher" => db.get_watcher(id).map(|w| w.map(|w| w.approved_risks)),
        _ => return Ok(()),
    }
    .map_err(|e| e.to_string())?;
    let profiles = db
        .list_effective_agent_profiles()
        .map_err(|e| e.to_string())?;
    match approved {
        Some(approved) => crate::trust::may_run_nested(below, &profiles, &approved),
        // Started by hand with a value of that name.
        None => Ok(()),
    }
}

/// Save a schedule from the editor or a card switch. It is normalized against
/// the stored row (`Schedule::prepare_save`) and written only if that row did
/// not change meanwhile (retried), so a save racing the scheduler never puts
/// back a slot that just ran.
pub fn save_schedule(
    db: &SqliteDb,
    schedule: &crate::schedule::Schedule,
    now: DateTime<Utc>,
) -> Result<crate::schedule::Schedule, String> {
    save_schedule_if_unchanged(db, schedule, now, None)
}

/// An editor can supply the row it checked, including when a paired browser
/// has asked to replace a newer version. Check it on every retry.
pub fn save_schedule_if_unchanged(
    db: &SqliteDb,
    schedule: &crate::schedule::Schedule,
    now: DateTime<Utc>,
    expected: Option<&crate::schedule::Schedule>,
) -> Result<crate::schedule::Schedule, String> {
    for _ in 0..5 {
        let previous = db.get_schedule(&schedule.id).map_err(|e| e.to_string())?;
        if expected.is_some_and(|old| {
            previous
                .as_ref()
                .is_none_or(|current| !current.same_settings(old))
        }) {
            return Err("This automation was changed meanwhile. Try again.".into());
        }
        let mut prepared = schedule.clone();
        prepared.prepare_save(previous.as_ref(), now);
        // Only turning a schedule on is refused; an enabled one-time schedule
        // that is held back, or ran moments ago, can still be renamed.
        let turning_on = !previous.as_ref().is_some_and(|previous| previous.enabled);
        if prepared.enabled && turning_on {
            if let Some(reason) = prepared.one_time_spent(now) {
                return Err(reason.into());
            }
        }
        // A person can still pause an older, malformed schedule. This does not
        // allow a new invalid time or a change to any other setting.
        if !prepared.enabled && prepared.kind.problem().is_some() {
            if let Some(old) = previous.as_ref() {
                let mut paused = old.clone();
                paused.enabled = false;
                if paused.same_settings(&prepared) {
                    if db
                        .record_schedule_check(old, &prepared)
                        .map_err(|e| e.to_string())?
                    {
                        return Ok(prepared);
                    }
                    continue;
                }
            }
        }
        let errors = prepared.validate();
        if !errors.is_empty() {
            return Err(format!("Invalid schedule: {}", errors.join("; ")));
        }
        if prepared.enabled {
            schedule_inputs(db, &prepared, false)?;
        }
        let saved = match &previous {
            None => db.upsert_schedule(&prepared).map(|()| true),
            Some(previous) => db.record_schedule_check(previous, &prepared),
        }
        .map_err(|e| e.to_string())?;
        if saved {
            return Ok(prepared);
        }
    }
    Err("The schedule kept changing while saving; try again.".into())
}

/// Record a manual "Run now" on the stored schedule without overwriting a
/// concurrent save or scheduler check (compare-and-swap, retried).
pub fn record_manual_run(
    db: &SqliteDb,
    schedule_id: &str,
    run_id: &str,
    now: DateTime<Utc>,
) -> Result<(), String> {
    for _ in 0..3 {
        let Some(current) = db.get_schedule(schedule_id).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let mut updated = current.clone();
        updated.last_run_at = Some(now);
        updated.last_status = Some(format!("manually started {run_id}"));
        // The manual run serves a slot that is due or held back, so it does
        // not start again automatically once this run ends.
        updated.deferred_slot = None;
        if !matches!(updated.kind, crate::schedule::ScheduleKind::OneTime { .. })
            && updated.next_run_at.is_some_and(|slot| slot <= now)
        {
            updated.next_run_at = crate::schedule::next_run(&updated.kind, &updated.timezone, now);
        }
        if db
            .record_schedule_check(&current, &updated)
            .map_err(|e| e.to_string())?
        {
            return Ok(());
        }
    }
    Err("The schedule kept changing; the run started but was not recorded on it.".into())
}

/// The time zone of this computer at the last check.
const LOCAL_ZONE: &str = "scheduler.localZone";

/// How long a single date that cannot start tries again, before it is turned
/// off. One that was noticed late has this time too. It goes on while the
/// computer sleeps and while Orchevia is closed.
const ONE_TIME_TRIES: chrono::Duration = chrono::Duration::minutes(15);

/// The date that could not start, and since when. A setting, because the time
/// has to outlive a restart.
pub(crate) fn trying_key(schedule_id: &str) -> String {
    format!("schedule.{schedule_id}.trying")
}

fn is_one_time(schedule: &Schedule) -> bool {
    matches!(schedule.kind, crate::schedule::ScheduleKind::OneTime { .. })
}

/// Scheduler driver state (cloned into the background task).
pub struct Scheduler {
    pub db: Arc<SqliteDb>,
    pub max_concurrent_runs: usize,
}

impl Scheduler {
    pub fn new(db: Arc<SqliteDb>) -> Self {
        Self {
            db,
            max_concurrent_runs: 2,
        }
    }

    /// Since when this single date could not start.
    fn trying_since(&self, schedule: &Schedule, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
        let slot = crate::schedule::due_slot(schedule)?;
        let noted = self.db.get_setting(&trying_key(&schedule.id)).ok()??;
        let (date, since): (DateTime<Utc>, DateTime<Utc>) = serde_json::from_str(&noted).ok()?;
        // Noted for another date, or by a clock that was ahead.
        (date == slot && since <= now).then_some(since)
    }

    fn stop_trying(&self, schedule: &Schedule) {
        let key = trying_key(&schedule.id);
        if is_one_time(schedule) && matches!(self.db.get_setting(&key), Ok(Some(_))) {
            let _ = self.db.delete_settings(&key);
        }
    }

    /// A single date could not start. It tries again at the next checks, and
    /// after some time it is turned off: its card tells why.
    fn give_up_later(&self, schedule: &mut Schedule, now: DateTime<Utc>) {
        let Some(slot) = crate::schedule::due_slot(schedule).filter(|_| is_one_time(schedule))
        else {
            return;
        };
        match self.trying_since(schedule, now) {
            Some(since) if now - since >= ONE_TIME_TRIES => {
                schedule.enabled = false;
                self.stop_trying(schedule);
            }
            Some(_) => {}
            None => {
                if let Ok(noted) = serde_json::to_string(&(slot, now)) {
                    let _ = self.db.set_setting(&trying_key(&schedule.id), &noted);
                }
            }
        }
    }

    /// One poll pass with the default grace for late slots, as part of a
    /// continuous run (see [`Scheduler::tick`]).
    pub async fn tick_once(
        &self,
        starter: &Arc<dyn RunStarter>,
        now: DateTime<Utc>,
    ) -> Vec<String> {
        let window = CheckWindow {
            grace: crate::schedule::default_missed_grace(),
            continuous: true,
        };
        self.tick(starter, now, window).await
    }

    /// One poll pass: schedules first, then due watchers. `window` says how
    /// late a schedule slot may be and still run as on time, and whether the
    /// app stayed awake since the previous check (the app loop passes
    /// [`crate::schedule::check_window`]). Returns human summaries for logging
    /// (never secrets).
    pub async fn tick(
        &self,
        starter: &Arc<dyn RunStarter>,
        now: DateTime<Utc>,
        window: CheckWindow,
    ) -> Vec<String> {
        let mut notes = Vec::new();
        let mut budget = self.free_places().unwrap_or(0);
        notes.extend(self.tick_schedules(starter, now, window, &mut budget).await);
        notes.extend(self.tick_watchers(starter, now, &mut budget).await);
        notes
    }

    /// How long the app loop may sleep before the next check: until the
    /// earliest enabled schedule slot or watcher poll, at most
    /// [`MAX_CHECK_WAIT_SECS`]. Work that is already due but waiting (run
    /// limit, active workflow) is re-checked after [`DUE_RECHECK_SECS`], so
    /// deferrals never spin. Saves wake the loop early.
    pub fn next_wait(&self, now: DateTime<Utc>) -> std::time::Duration {
        let schedules = self.db.list_schedules().unwrap_or_default();
        let watchers = self.db.list_watchers().unwrap_or_default();
        next_wait_for(&schedules, &watchers, now)
    }

    /// `local` schedules follow the computer to another time zone. Their next
    /// slot was planned in the zone before, so plan it again. The first check does
    /// that too: nobody knows which zone an older version planned in. A slot that
    /// is already due stays: the usual rules decide about it.
    fn follow_zone(&self, zone: &str, now: DateTime<Utc>) {
        if matches!(self.db.get_setting(LOCAL_ZONE), Ok(Some(before)) if before == zone) {
            return;
        }
        let Ok(schedules) = self.db.list_schedules() else {
            return;
        };
        let mut saved = true;
        for schedule in schedules {
            let planned = schedule.enabled
                && schedule.timezone.eq_ignore_ascii_case("local")
                && schedule.next_run_at.is_some_and(|slot| slot > now);
            if !planned {
                continue;
            }
            let mut moved = schedule.clone();
            moved.next_run_at = crate::schedule::next_run(&moved.kind, &moved.timezone, now);
            if moved != schedule {
                saved &= self.db.record_schedule_check(&schedule, &moved).is_ok();
            }
        }
        // Otherwise the next check does it again.
        if saved {
            let _ = self.db.set_setting(LOCAL_ZONE, zone);
        }
    }

    async fn tick_schedules(
        &self,
        starter: &Arc<dyn RunStarter>,
        now: DateTime<Utc>,
        window: CheckWindow,
        budget: &mut usize,
    ) -> Vec<String> {
        let mut notes = Vec::new();
        if let Ok(zone) = iana_time_zone::get_timezone() {
            self.follow_zone(&zone, now);
        }
        let schedules = self.db.list_schedules().unwrap_or_default();
        for mut schedule in schedules {
            let before = schedule.clone();
            // A slot held back before Orchevia quit or the computer slept is
            // a missed slot now: the policy decides, not its old place.
            // A used-up budget can hold a slot for weeks, so that one stays.
            let held = schedule
                .last_status
                .as_deref()
                .is_some_and(|status| status.ends_with(crate::budget::HELD));
            if !window.continuous {
                if !held {
                    schedule.deferred_slot = None;
                }
                if let Some(slot) = crate::schedule::planned_too_late(&schedule, now) {
                    schedule.next_run_at = Some(slot);
                }
            }
            let (decision, next) =
                crate::schedule::evaluate_with_grace(&schedule, now, window.grace);
            if decision != ScheduleDecision::Fire {
                self.stop_trying(&schedule);
            }
            match decision {
                ScheduleDecision::Wait | ScheduleDecision::Retire => {
                    schedule.next_run_at = next;
                    if decision == ScheduleDecision::Retire {
                        schedule.enabled = false;
                        schedule.deferred_slot = None;
                        if schedule.kind.problem().is_some() {
                            let message = "Check the time of this schedule.";
                            schedule.last_status = Some(format!("blocked: {message}"));
                            // Exactly the tick that turns it off owns the notice.
                            if self
                                .db
                                .record_schedule_check(&before, &schedule)
                                .unwrap_or(false)
                            {
                                self.notify(
                                    "schedule-blocked",
                                    "A schedule could not start",
                                    &format!("Schedule '{}': {message}", schedule.name),
                                    None,
                                );
                                notes.push(format!(
                                    "schedule '{}' paused: {message}",
                                    schedule.name
                                ));
                            }
                            continue;
                        }
                    }
                    self.record_schedule(&before, &schedule, false);
                }
                ScheduleDecision::SkipMissed => {
                    // Visible on the card, so a skipped slot is never silent.
                    schedule.next_run_at = next;
                    schedule.deferred_slot = None;
                    schedule.last_status =
                        Some("skipped: a run was due while Orchevia was closed or asleep".into());
                    self.record_schedule(&before, &schedule, false);
                    notes.push(format!(
                        "schedule '{}' skipped a missed slot",
                        schedule.name
                    ));
                }
                ScheduleDecision::Fire => {
                    // Its time to try ended while nobody looked. Hours later is
                    // no time to start. One that was held back did not fail.
                    let failed = is_one_time(&schedule) && before.deferred_slot.is_none();
                    let since = self.trying_since(&schedule, now).filter(|_| failed);
                    if since.is_some_and(|since| now - since > ONE_TIME_TRIES) {
                        schedule.next_run_at = next;
                        schedule.enabled = false;
                        self.stop_trying(&schedule);
                        self.record_schedule(&before, &schedule, false);
                        continue;
                    }
                    // Held back slots keep their place and run once capacity
                    // frees, however long that takes (see `deferred_slot`).
                    let defer = |schedule: &mut crate::schedule::Schedule, reason: &str| {
                        schedule.deferred_slot = crate::schedule::due_slot(schedule);
                        schedule.last_status = Some(format!("deferred: {reason}"));
                    };
                    if *budget == 0 {
                        defer(&mut schedule, "run limit reached");
                        self.record_schedule(&before, &schedule, false);
                        continue;
                    }
                    if crate::budget::holds(&self.db, &schedule.workflow_id, now) {
                        // The Inbox has said so once for all of them. A single
                        // date keeps its place, a repeating one moves on.
                        if next.is_none() {
                            defer(&mut schedule, crate::budget::HELD);
                        } else {
                            schedule.next_run_at = next;
                            schedule.deferred_slot = None;
                            schedule.last_status =
                                Some(format!("blocked: {}", crate::budget::HELD));
                        }
                        self.record_schedule(&before, &schedule, false);
                        continue;
                    }
                    let inputs = match schedule_inputs(&self.db, &schedule, false) {
                        Ok(inputs) => inputs,
                        Err(message) => {
                            // This slot cannot run: move on, and notify once per
                            // change instead of on every check.
                            schedule.next_run_at = next;
                            schedule.deferred_slot = None;
                            schedule.last_status = Some(format!("blocked: {message}"));
                            self.give_up_later(&mut schedule, now);
                            let changed = before.last_status != schedule.last_status;
                            self.record_schedule(&before, &schedule, false);
                            if changed {
                                self.notify(
                                    "schedule-blocked",
                                    "A schedule could not start",
                                    &format!("Schedule '{}': {message}", schedule.name),
                                    None,
                                );
                            }
                            continue;
                        }
                    };
                    if self.overlaps(&schedule.workflow_id, None).unwrap_or(true) {
                        defer(&mut schedule, "workflow already active");
                        self.record_schedule(&before, &schedule, false);
                        continue;
                    }
                    if !self.refresh_budget(budget).unwrap_or(false) {
                        defer(&mut schedule, "run limit reached");
                        self.record_schedule(&before, &schedule, false);
                        continue;
                    }
                    match starter.start_workflow_run(&schedule.workflow_id, &inputs) {
                        Ok(run_id) => {
                            *budget -= 1;
                            schedule.next_run_at = next;
                            schedule.deferred_slot = None;
                            schedule.last_run_at = Some(now);
                            schedule.last_status = Some(format!("started {run_id}"));
                            self.stop_trying(&schedule);
                            self.record_schedule(&before, &schedule, true);
                            notes.push(format!("schedule '{}' started {run_id}", schedule.name));
                        }
                        Err(e) if e == crate::engine::UPDATE_INSTALLING => {
                            // The app restarts in a moment: the slot keeps its
                            // place and runs after the restart.
                            defer(&mut schedule, "an update is installing");
                            self.record_schedule(&before, &schedule, false);
                        }
                        Err(e) if e == crate::engine::STARTS_BUSY => {
                            defer(&mut schedule, "another run is starting");
                            self.record_schedule(&before, &schedule, false);
                        }
                        Err(e) if e.contains(crate::engine::WORKSPACE_BUSY) => {
                            // A run started by hand took the folder after the
                            // overlap check: wait for it, as an overlap does.
                            defer(&mut schedule, "a run is still open in its workspace folder");
                            self.record_schedule(&before, &schedule, false);
                        }
                        Err(e) => {
                            // No retry storm: this slot is spent; the next one
                            // tries again.
                            schedule.next_run_at = next;
                            schedule.deferred_slot = None;
                            schedule.last_status = Some(format!("failed to start: {e}"));
                            self.give_up_later(&mut schedule, now);
                            let changed = before.last_status != schedule.last_status;
                            self.record_schedule(&before, &schedule, false);
                            notes.push(format!("schedule '{}' failed: {e}", schedule.name));
                            if changed {
                                self.notify(
                                    "schedule-failed",
                                    "A schedule could not start",
                                    &format!("Schedule '{}': {e}", schedule.name),
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        }
        notes
    }

    /// Persist schedule bookkeeping; unchanged rows are not rewritten. A save
    /// that lands between this tick's read and write wins, except that a run
    /// this tick started is merged into the saved row so its slot is not
    /// started twice.
    fn record_schedule(
        &self,
        before: &crate::schedule::Schedule,
        after: &crate::schedule::Schedule,
        started: bool,
    ) {
        if before == after
            || self
                .db
                .record_schedule_check(before, after)
                .unwrap_or(false)
        {
            return;
        }
        if !started {
            return;
        }
        if let Ok(Some(current)) = self.db.get_schedule(&after.id) {
            let mut merged = current.clone();
            merged.last_run_at = after.last_run_at;
            merged.last_status = after.last_status.clone();
            if merged.next_run_at == before.next_run_at {
                merged.next_run_at = after.next_run_at;
                merged.deferred_slot = None;
            }
            let _ = self.db.record_schedule_check(&current, &merged);
        }
    }

    async fn tick_watchers(
        &self,
        starter: &Arc<dyn RunStarter>,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Vec<String> {
        let mut notes = Vec::new();
        let mut watchers = self.db.list_watchers().unwrap_or_default();
        // The one that waited longest first, so that none is left out when a
        // site is slow.
        watchers.sort_by_key(|watcher| watcher.last_checked_at);
        let began = std::time::Instant::now();
        for mut watcher in watchers {
            if !watcher.poll_due(now) && !self.messages_wait(&watcher) {
                continue;
            }
            // A schedule may be due by now. The others stay due.
            if began.elapsed() > MAX_WATCHING {
                break;
            }
            // A person can look at the same place at this moment.
            let mut _held = None;
            if crate::lookout::remembers(watcher.kind) {
                _held = Some(crate::lookout::hold(&self.db, &watcher.id).await);
                match self.db.get_watcher(&watcher.id) {
                    Ok(Some(current)) if current.poll_due(now) => watcher = current,
                    _ => continue,
                }
            }
            // last_checked_at also advances on failures for backoff. Preserve
            // the successful feedback watermark separately in the existing
            // watcher-scoped settings before a poll can overwrite that field.
            let mut before = watcher.clone();
            let feedback_since_key = watcher_setting_key(&watcher, "feedbackSince");
            if watcher.kind.records_first() {
                // Just created, resumed or pointed elsewhere: what is there
                // now is known, it is not news. That is noted before the first
                // look: whatever happens during it, nothing starts over again.
                if watcher.last_checked_at.is_none() {
                    match self.start_over(&watcher) {
                        // Something waits already, so nothing needs to be there
                        // to begin with.
                        Ok(true) => watcher.start_with_newest = false,
                        Ok(false) => {}
                        Err(e) => {
                            // It stays due.
                            eprintln!("[scheduler] automation '{}': {e}", watcher.name);
                            continue;
                        }
                    }
                    watcher.last_checked_at = Some(now);
                    if !matches!(self.db.record_watcher_check(&before, &watcher), Ok(true)) {
                        continue;
                    }
                    before = watcher.clone();
                }
            } else {
                let noted = self.remember(&watcher, &HashMap::new(), Vec::new(), None);
                if noted.is_err() {
                    // It could not tell what is new. It stays due.
                    continue;
                }
            }
            if watcher.kind == WatcherKind::Feedback {
                let since = self
                    .feedback_since(&watcher)
                    .map(|since| since.to_rfc3339())
                    .unwrap_or_default();
                let _ = self.db.set_setting(&feedback_since_key, &since);
            }
            if crate::budget::holds(&self.db, &watcher.workflow_id, now) {
                // Look at nothing while it may not start: what happens now is
                // still new to the first check after that.
                watcher.last_checked_at = Some(now);
                watcher.last_result = Some(format!("waiting: {}", crate::budget::HELD));
                watcher.more = false;
                let _ = self.db.record_watcher_check(&before, &watcher);
                continue;
            }
            let outcome = self.poll_watcher(starter, &watcher, now, budget).await;
            if let Err(e) = self.put_back(&watcher) {
                eprintln!("[scheduler] automation '{}': {e}", watcher.name);
            }
            watcher.more = self.keeps_waiting(&watcher);
            if outcome.is_ok() {
                watcher.start_with_newest = false;
            }
            match outcome {
                Ok((action, detail)) => {
                    if watcher.kind == WatcherKind::Feedback && !detail.starts_with("deferred:") {
                        let _ = self.db.set_setting(&feedback_since_key, &now.to_rfc3339());
                    }
                    watcher.last_checked_at = Some(now);
                    watcher.last_result = Some(detail.clone());
                    if let WatcherAction::Trigger { head_shas, .. } = &action {
                        // Remember handled revisions so they never re-fire.
                        if let Some((number, sha)) = head_shas.iter().next() {
                            let _ = number;
                            watcher.last_head_sha = Some(sha.clone());
                        }
                    }
                    self.record_watcher(&before, &watcher);
                    if !detail.starts_with("quiet") {
                        notes.push(detail);
                    }
                }
                Err(e)
                    if e.contains(crate::engine::UPDATE_INSTALLING)
                        || e.contains(crate::engine::STARTS_BUSY) =>
                {
                    // Over in a moment. Without a new check time the watcher
                    // stays due, so it looks again soon instead of after its
                    // whole interval.
                    let reason = if e.contains(crate::engine::STARTS_BUSY) {
                        "another run is starting"
                    } else {
                        "an update is installing"
                    };
                    watcher.last_result = Some(format!("waiting: {reason}"));
                    self.record_watcher(&before, &watcher);
                }
                Err(e) if e.contains(crate::engine::WORKSPACE_BUSY) => {
                    // The workflow's folder is busy: check again next time,
                    // without an error.
                    watcher.last_checked_at = Some(now);
                    watcher.last_result =
                        Some("waiting: a run is still open in its workspace folder".into());
                    self.record_watcher(&before, &watcher);
                }
                // The person paused or changed it while it looked. What it was
                // about to start waits for the next check.
                Err(_) if self.changed_since(&before) => {}
                Err(e) => {
                    // Back off: push next check out instead of hammering.
                    watcher.last_checked_at = Some(now);
                    watcher.last_result = Some(format!("error: {e}"));
                    let changed = before.last_result != watcher.last_result;
                    self.record_watcher(&before, &watcher);
                    notes.push(format!("automation '{}' error: {e}", watcher.name));
                    // Failures must be visible: the Inbox shows this with
                    // details, once per new error rather than every poll.
                    if changed {
                        self.notify(
                            "watcher-error",
                            "Automation failed",
                            &format!("Automation '{}': {e}", watcher.name),
                            None,
                        );
                    }
                }
            }
        }
        notes
    }

    /// Note what a check did. The person can give the watcher another name or
    /// interval meanwhile: that stays, and the note still arrives.
    fn record_watcher(&self, before: &Watcher, after: &Watcher) {
        if !matches!(self.db.record_watcher_check(before, after), Ok(false)) {
            return;
        }
        if let Ok(Some(current)) = self.db.get_watcher(&after.id) {
            if !current.same_scope(after) || current.last_checked_at != before.last_checked_at {
                return;
            }
            let noted = Watcher {
                last_checked_at: after.last_checked_at,
                last_result: after.last_result.clone(),
                last_head_sha: after.last_head_sha.clone(),
                more: after.more,
                start_with_newest: after.start_with_newest,
                ..current.clone()
            };
            let _ = self.db.record_watcher_check(&current, &noted);
        }
    }

    async fn poll_watcher(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Result<(WatcherAction, String), String> {
        if !watcher.enabled {
            return Ok((WatcherAction::Quiet, "quiet".to_string()));
        }
        // Invalid input or repository edits should surface before contacting GitHub.
        validate_watcher_workflow(&self.db, watcher)?;
        if watcher.kind.records_first() {
            self.recover_dispatch(watcher)?;
        } else {
            self.recover_seen(watcher)?;
        }
        match watcher.kind {
            WatcherKind::FolderChanged => {
                return self.poll_folder(starter, watcher, now, budget);
            }
            WatcherKind::NewEntry => {
                return self.poll_entries(starter, watcher, now, budget).await;
            }
            WatcherKind::PageChanged => {
                return self.poll_page(starter, watcher, now, budget).await;
            }
            WatcherKind::NewMail => {
                return self.poll_mail(starter, watcher, now, budget).await;
            }
            WatcherKind::NewMessage => {
                return self.poll_messages(starter, watcher, now, budget).await;
            }
            WatcherKind::WorkflowFailed | WatcherKind::WorkflowFinished => {
                return self.poll_runs(starter, watcher, budget);
            }
            _ => {}
        }
        let runner = crate::github::GhRunner::default();
        // Auth once for own-login filtering (bot-loop guard).
        let auth = crate::github::auth_status(&runner);
        if !auth.authenticated {
            return Err("The GitHub program is not signed in, or it did not answer. Sign in with `gh auth login`.".into());
        }
        match watcher.kind {
            WatcherKind::ChecksFailed => self.poll_checks(starter, watcher, &runner, budget),
            WatcherKind::NewIssue => {
                self.poll_issues(starter, watcher, &runner, auth.user.as_deref(), budget)
            }
            WatcherKind::ReviewRequested => {
                let prs = crate::github::list_requested_reviews(&runner, &watcher.repo_dir)?;
                let mut known_all = self.known_shas(watcher)?;
                if let (Some(number), Some(sha)) =
                    (watcher.pr_number, watcher.last_head_sha.clone())
                {
                    // From before it knew each pull request. It can be older.
                    known_all.entry(number).or_insert(sha);
                }
                let fresh: Vec<_> =
                    review_requested_updates(&prs, &known_all, auth.user.as_deref())
                        .into_iter()
                        .filter(|pr| watcher.pr_number.is_none_or(|number| number == pr.number))
                        .collect();
                if fresh.is_empty() {
                    return Ok((
                        WatcherAction::Quiet,
                        "quiet: no new requested revisions".to_string(),
                    ));
                }
                let workflow = self
                    .db
                    .get_workflow(&watcher.workflow_id)
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?;
                let scoped = workflow_consumes_pr_number(&workflow.definition);
                let mut shas = HashMap::new();
                let mut runs = Vec::new();
                if scoped {
                    for pr in &fresh {
                        if *budget == 0
                            || !self.watcher_current(watcher)?
                            || self.overlaps(&watcher.workflow_id, Some(pr.number))?
                            || !self.refresh_budget(budget)?
                        {
                            continue;
                        }
                        let mut inputs = HashMap::new();
                        inputs.insert("prNumber".into(), pr.number.to_string());
                        inputs.insert("prHeadSha".into(), pr.head_sha.clone());
                        let revision = HashMap::from([(pr.number, pr.head_sha.clone())]);
                        let run = self.start_seen(starter, watcher, inputs, &revision, &[])?;
                        *budget -= 1;
                        shas.extend(revision);
                        runs.push(format!("#{}/{} → {run}", pr.number, pr.head_sha));
                    }
                } else if *budget > 0
                    && self.watcher_current(watcher)?
                    && !self.overlaps(&watcher.workflow_id, None)?
                    && self.refresh_budget(budget)?
                {
                    let mut inputs = HashMap::new();
                    inputs.insert(
                        "prNumbers".into(),
                        fresh
                            .iter()
                            .map(|pr| pr.number.to_string())
                            .collect::<Vec<_>>()
                            .join(","),
                    );
                    inputs.insert(
                        "prHeadShas".into(),
                        serde_json::to_string(
                            &fresh
                                .iter()
                                .map(|pr| (pr.number, &pr.head_sha))
                                .collect::<HashMap<_, _>>(),
                        )
                        .map_err(|e| e.to_string())?,
                    );
                    shas.extend(fresh.iter().map(|pr| (pr.number, pr.head_sha.clone())));
                    let run = self.start_seen(starter, watcher, inputs, &shas, &[])?;
                    *budget -= 1;
                    runs.push(format!("repository scan → {run}"));
                }
                if shas.is_empty() {
                    return Ok((WatcherAction::Quiet, "deferred: run limit or workflow already active; requested revisions remain eligible".into()));
                }
                let mut numbers: Vec<_> = shas.keys().copied().collect();
                numbers.sort_unstable();
                let detail = format!(
                    "automation '{}' triggered {} ({} revision(s) deferred)",
                    watcher.name,
                    runs.join(", "),
                    fresh.len() - shas.len()
                );
                Ok((
                    WatcherAction::Trigger {
                        pr_numbers: numbers,
                        head_shas: shas,
                        reason: "review requested".into(),
                    },
                    detail,
                ))
            }
            // `PrUpdated` and `Feedback`: the others need no GitHub.
            _ => {
                let number = watcher
                    .pr_number
                    .ok_or_else(|| "An automation for one PR needs a PR number.".to_string())?;
                if *budget == 0
                    || !self.watcher_current(watcher)?
                    || self.overlaps(&watcher.workflow_id, Some(number))?
                {
                    return Ok((
                        WatcherAction::Quiet,
                        "deferred: run limit or PR workflow already active".into(),
                    ));
                }
                let pr = crate::github::pr_details(&runner, &watcher.repo_dir, number)?;
                let known = self.known_shas(watcher)?;
                let changed = known
                    .get(&number)
                    .map(|sha| sha != &pr.head_sha)
                    .unwrap_or(true);
                if watcher.kind == WatcherKind::PrUpdated {
                    if !changed {
                        return Ok((WatcherAction::Quiet, "quiet".to_string()));
                    }
                    let mut inputs = HashMap::new();
                    inputs.insert("prNumber".to_string(), number.to_string());
                    inputs.insert("prHeadSha".to_string(), pr.head_sha.clone());
                    if !self.watcher_current(watcher)? || !self.refresh_budget(budget)? {
                        return Ok((
                            WatcherAction::Quiet,
                            "deferred: automation disabled, removed or scope changed during check"
                                .into(),
                        ));
                    }
                    let shas = HashMap::from([(number, pr.head_sha.clone())]);
                    let run_id = self.start_seen(starter, watcher, inputs, &shas, &[])?;
                    *budget -= 1;
                    return Ok((
                        WatcherAction::Trigger {
                            pr_numbers: vec![number],
                            head_shas: shas,
                            reason: "new PR revision".to_string(),
                        },
                        format!(
                            "automation '{}' triggered for new revision of #{number}: {run_id}",
                            watcher.name
                        ),
                    ));
                }
                // Feedback: comments newer than the last handled state.
                let comments = crate::github::pr_comments(&runner, &watcher.repo_dir, number)?;
                let handled = self.handled_comments(watcher)?.into_iter().collect();
                // The clock can have been set back since then.
                let since = self.feedback_since(watcher).map(|at| at.min(now) - OVERLAP);
                let fresh = feedback_updates(
                    &comments,
                    since,
                    &handled,
                    auth.user.as_deref(),
                    crate::github::OWN_MARKER,
                );
                // A new commit alone is no feedback.
                if fresh.is_empty() {
                    return Ok((WatcherAction::Quiet, "quiet".to_string()));
                }
                let mut inputs = HashMap::new();
                inputs.insert("prNumber".to_string(), number.to_string());
                inputs.insert("prHeadSha".to_string(), pr.head_sha.clone());
                inputs.insert("feedbackCount".to_string(), fresh.len().to_string());
                if !self.watcher_current(watcher)? || !self.refresh_budget(budget)? {
                    return Ok((
                        WatcherAction::Quiet,
                        "deferred: automation disabled, removed or scope changed during check"
                            .into(),
                    ));
                }
                let shas = HashMap::from([(number, pr.head_sha.clone())]);
                // The next check can get the handled ones of this time again.
                let again = |one: &&PrComment| is_after(one, since) && is_handled(one, &handled);
                let mut seen = fresh.clone();
                seen.extend(comments.iter().filter(again));
                let run_id = self.start_seen(starter, watcher, inputs, &shas, &seen)?;
                *budget -= 1;
                Ok((
                    WatcherAction::Trigger {
                        pr_numbers: vec![number],
                        head_shas: shas,
                        reason: crate::watch_poll::count(
                            fresh.len(),
                            "new comment",
                            "new comments",
                        ),
                    },
                    format!(
                        "automation '{}' triggered: {} on #{number}: {run_id}",
                        watcher.name,
                        crate::watch_poll::count(fresh.len(), "new comment", "new comments")
                    ),
                ))
            }
        }
    }

    pub(crate) fn refresh_budget(&self, budget: &mut usize) -> Result<bool, String> {
        *budget = (*budget).min(self.free_places()?);
        Ok(*budget > 0)
    }

    /// A run and the runs its steps started take one place together: they
    /// work one after another, and none may wait for a place its parent has.
    fn free_places(&self) -> Result<usize, String> {
        let runs = self.db.list_active_runs().map_err(|e| e.to_string())?;
        // An answer to a customer that waits for a yes holds up nobody else.
        let waits = |run: &&crate::db::StoredRun| {
            run.status == crate::db::RunStatus::Paused && run.inputs.contains_key("chatId")
        };
        let active = (runs.iter())
            .filter(|run| run.execution.nested.is_none())
            .filter(|run| !waits(run));
        Ok(self.max_concurrent_runs.saturating_sub(active.count()))
    }

    pub(crate) fn watcher_current(&self, watcher: &Watcher) -> Result<bool, String> {
        // Looking at GitHub takes a while: the budget may be used up since.
        Ok(self.is_as_it_was(watcher)?
            && !crate::budget::holds(&self.db, &watcher.workflow_id, Utc::now()))
    }

    fn is_as_it_was(&self, watcher: &Watcher) -> Result<bool, String> {
        let current = (self.db.get_watcher(&watcher.id)).map_err(|e| e.to_string())?;
        Ok(current.is_some_and(|current| {
            current.enabled && current.same_scope(watcher) && current.inputs == watcher.inputs
        }))
    }

    fn changed_since(&self, watcher: &Watcher) -> bool {
        matches!(self.is_as_it_was(watcher), Ok(false))
    }

    pub(crate) fn start_watcher(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        event: HashMap<String, String>,
        id: &str,
    ) -> Result<String, String> {
        let workflow = self
            .db
            .get_workflow(&watcher.workflow_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?
            .definition;
        validate_watcher_definition(&self.db, &workflow, watcher)?;
        let inputs = watcher_inputs(&workflow, watcher, Some(&event))?;
        let event = event_of(id, &workflow, watcher);
        starter.start_event_run(&watcher.workflow_id, &inputs, &event)
    }

    /// Start the run of new revisions and comments, and remember them once it
    /// began. A note goes first: when the app ends in between,
    /// [`Self::recover_seen`] still knows what the run was about, so that no
    /// second one starts for it.
    fn start_seen(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        inputs: HashMap<String, String>,
        shas: &HashMap<u64, String>,
        comments: &[&PrComment],
    ) -> Result<String, String> {
        let key = watcher_setting_key(watcher, "seen");
        let seen = Seen {
            id: uuid::Uuid::new_v4().to_string(),
            shas: shas.clone(),
            comments: comments
                .iter()
                .map(|comment| comment_key(comment))
                .collect(),
        };
        let raw = serde_json::to_string(&seen).map_err(|e| e.to_string())?;
        self.db.set_setting(&key, &raw).map_err(|e| e.to_string())?;
        let started = self.start_watcher(starter, watcher, inputs, &seen.id);
        if started.is_ok() {
            // The note stays when this fails, and the next check reads it.
            self.remember(watcher, &seen.shas, seen.comments, Some(&key))
                .map_err(|error| {
                    format!("Its run began, but Orchevia could not note it: {error}")
                })?;
        } else {
            // Left behind, it does no harm: the next check looks whether it began.
            let _ = self.db.delete_settings(&key);
        }
        started
    }

    /// The app ended while it started a run for a pull request.
    fn recover_seen(&self, watcher: &Watcher) -> Result<(), String> {
        let key = watcher_setting_key(watcher, "seen");
        let Some(raw) = self.db.get_setting(&key).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        if let Ok(seen) = serde_json::from_str::<Seen>(&raw) {
            let began = self.db.has_event_run(&seen.id);
            if began.map_err(|e| e.to_string())? {
                return self.remember(watcher, &seen.shas, seen.comments, Some(&key));
            }
        }
        self.db.delete_settings(&key).map_err(|e| e.to_string())
    }

    pub(crate) fn overlaps(
        &self,
        workflow_id: &str,
        pr_number: Option<u64>,
    ) -> Result<bool, String> {
        let runs = self.db.list_active_runs().map_err(|e| e.to_string())?;
        // A workflow working in its workspace folder takes one open run at a
        // time, whatever PR it is for: wait for it instead of failing.
        let shared_folder = self
            .db
            .get_workflow(workflow_id)
            .ok()
            .flatten()
            .is_some_and(|stored| {
                crate::workspace::workflow_uses_workspace(
                    &stored.definition,
                    &self.db.list_agent_profiles().unwrap_or_default(),
                )
            });
        let pr_number = if shared_folder { None } else { pr_number };
        Ok(runs.iter().any(|run| {
            run.workflow_id == workflow_id
                && match pr_number {
                    None => true,
                    Some(number) => run
                        .inputs
                        .get("prNumber")
                        .is_none_or(|value| value == &number.to_string()),
                }
        }))
    }

    /// Inbox entry, plus a desktop notification when system notifications
    /// are on and the failure preference allows it. Routine starts stay in Runs.
    pub(crate) fn notify(&self, kind: &str, title: &str, body: &str, run_id: Option<&str>) {
        let _ = self.db.push_notification(kind, title, body, run_id);
        let prefs = self.db.get_notification_prefs().unwrap_or_default();
        if prefs.on_failure {
            crate::notify::announce(&self.db, kind, title, body, run_id);
        }
    }

    /// Successful feedback watermark, persisted with other watcher settings.
    fn feedback_since(&self, watcher: &Watcher) -> Option<DateTime<Utc>> {
        self.db
            .get_setting(&watcher_setting_key(watcher, "feedbackSince"))
            .ok()
            .flatten()
            .or_else(|| {
                (watcher.last_checked_at.is_some() || watcher.last_head_sha.is_some())
                    .then(|| {
                        self.db
                            .get_setting(&format!("watcher.{}.feedbackSince", watcher.id))
                            .ok()
                            .flatten()
                    })
                    .flatten()
            })
            .and_then(|raw| parse_time(&raw))
            .or_else(|| {
                // Preserve the existing baseline when upgrading a successful
                // watcher. An errored watcher has no trustworthy last-handled
                // timestamp, so recover unhandled comments through dedupe.
                watcher.last_checked_at.filter(|_| {
                    !watcher
                        .last_result
                        .as_deref()
                        .is_some_and(|result| result.starts_with("error:"))
                })
            })
    }

    /// What this watcher noted under `name`, also before its notes had the
    /// scope of the watcher in their name.
    fn noted(&self, watcher: &Watcher, name: &str) -> Result<Option<String>, String> {
        let read = |key: &str| self.db.get_setting(key).map_err(|e| e.to_string());
        let own = read(&watcher_setting_key(watcher, name))?;
        let is_new = watcher.last_checked_at.is_none() && watcher.last_head_sha.is_none();
        if own.is_some() || is_new {
            return Ok(own);
        }
        read(&format!("watcher.{}.{name}", watcher.id))
    }

    /// Known head SHAs, persisted as settings (watcher-scoped).
    fn known_shas(&self, watcher: &Watcher) -> Result<HashMap<u64, String>, String> {
        Ok(self
            .noted(watcher, "shas")?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default())
    }

    /// The feedback that runs were started for, the oldest first.
    fn handled_comments(&self, watcher: &Watcher) -> Result<Vec<String>, String> {
        Ok(self
            .noted(watcher, "handled")?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default())
    }

    /// Note revisions and feedback as handled, all or nothing, and remove the
    /// setting `done` with it. `comments` has all that can show up again.
    fn remember(
        &self,
        watcher: &Watcher,
        shas: &HashMap<u64, String>,
        comments: Vec<String>,
        done: Option<&str>,
    ) -> Result<(), String> {
        let mut known = self.known_shas(watcher)?;
        known.extend(shas.clone());
        let mut handled = self.handled_comments(watcher)?;
        if !comments.is_empty() {
            let again: HashSet<&String> = comments.iter().collect();
            handled.retain(|key| !again.contains(key));
            handled.drain(..handled.len().saturating_sub(MAX_HANDLED));
            handled.extend(comments);
        }
        let notes = [
            (
                watcher_setting_key(watcher, "shas"),
                serde_json::to_string(&known).map_err(|e| e.to_string())?,
            ),
            (
                watcher_setting_key(watcher, "handled"),
                serde_json::to_string(&handled).map_err(|e| e.to_string())?,
            ),
        ];
        self.db
            .replace_settings(&notes, done)
            .map_err(|e| e.to_string())
    }
}

/// What a run on its way is about ([`Scheduler::start_seen`]).
#[derive(serde::Serialize, serde::Deserialize)]
struct Seen {
    /// The run carries it (`RunExecution::event`).
    id: String,
    shas: HashMap<u64, String>,
    comments: Vec<String>,
}

/// Validate declared execution directories against the repository being polled.
/// Inputs do not override working directories in the engine.
pub fn validate_watcher_workflow(db: &SqliteDb, watcher: &Watcher) -> Result<(), String> {
    let workflow = db
        .get_workflow(&watcher.workflow_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?
        .definition;
    validate_watcher_definition(db, &workflow, watcher)?;
    watcher_inputs(&workflow, watcher, None).map(|_| ())
}

/// The folder that an AI works in when its step has this one.
fn place_of<'a>(
    profile: &'a crate::agents::AgentProfile,
    of_step: Option<&'a str>,
) -> Option<&'a str> {
    use crate::agents::WorkingDirMode;
    match profile.working_dir_mode {
        WorkingDirMode::Node => of_step,
        WorkingDirMode::Profile => profile.working_dir.as_deref(),
        WorkingDirMode::Inherit => None,
    }
}

pub fn validate_watcher_definition(
    db: &SqliteDb,
    workflow: &crate::workflow::Workflow,
    watcher: &Watcher,
) -> Result<(), String> {
    use crate::workflow::NodeKind;
    let below = crate::nested::below(db, workflow);
    if !below.is_empty() {
        let effective = db
            .list_effective_agent_profiles()
            .map_err(|e| e.to_string())?;
        crate::trust::may_run_nested(&below, &effective, &watcher.approved_risks)?;
    }
    let origins = crate::outside::Origins::of_watcher(workflow, watcher.kind);
    for node in &workflow.nodes {
        origins
            .check_script(node)
            .map_err(|problem| format!("Step '{}': {problem}", node.id))?;
    }
    // Only the names of the files reach the steps, so the folder may have any
    // name as well.
    let reads_place =
        !crate::lookout::names_only(workflow) || workflow_consumes_input(workflow, "repoDir");
    if watcher.kind == WatcherKind::FolderChanged
        && reads_place
        && !crate::watch::safe_value(&crate::watch::full_path(&watcher.repo_dir, ""))
    {
        return Err(crate::schedule::UNSAFE_FOLDER.into());
    }
    // Only a repository says where the steps must work.
    if !watcher.kind.is_github() {
        return Ok(());
    }
    let mut roots: HashMap<String, String> = HashMap::new();
    let mut scope = |directory: &str| -> Result<String, String> {
        if let Some(root) = roots.get(directory) {
            return Ok(root.clone());
        }
        let root = crate::git::discover_root(directory).unwrap_or_else(|| directory.into());
        let scope = crate::memory::project_scope(&root)?;
        roots.insert(directory.to_string(), scope.clone());
        Ok(scope)
    };
    let expected = scope(&watcher.repo_dir)?;
    let profiles = db.list_agent_profiles().map_err(|e| e.to_string())?;
    let nodes = std::iter::once(workflow)
        .chain(below.values())
        .flat_map(|workflow| workflow.nodes.iter().map(move |node| (workflow, node)));
    for (workflow, node) in nodes {
        let explicit = node
            .config
            .working_dir
            .as_deref()
            .map(str::trim)
            .filter(|dir| !dir.is_empty());
        let fallback = workflow
            .defaults
            .as_ref()
            .and_then(|defaults| defaults.repo_dir.as_deref())
            .map(str::trim)
            .filter(|dir| !dir.is_empty());
        let directories: Vec<&str> = match node.kind {
            NodeKind::Git | NodeKind::GitHub | NodeKind::Command => {
                explicit.or(fallback).into_iter().collect()
            }
            NodeKind::Agent => {
                let id = node.config.agent_profile_id.as_deref();
                let first = profiles.iter().find(|one| Some(one.id.as_str()) == id);
                // Its second choice can do the step as well.
                let second = first.and_then(|first| crate::no_answer::second_of(first, &profiles));
                let usual = explicit.or(fallback);
                let both = first.into_iter().chain(second);
                both.filter_map(|profile| place_of(profile, usual))
                    .collect()
            }
            _ => Vec::new(),
        };
        for directory in &directories {
            if scope(directory)? != expected {
                return Err(format!("The step '{}' works in another folder than the one that is watched. Choose the watched folder there, or in the settings of the workflow.", node.id));
            }
        }
        if directories.is_empty() && matches!(node.kind, NodeKind::Git | NodeKind::GitHub) {
            return Err(format!("The step '{}' needs the watched folder. Choose it there, or in the settings of the workflow.", node.id));
        }
    }
    Ok(())
}

pub(crate) fn watcher_setting_key(watcher: &Watcher, suffix: &str) -> String {
    if let Some(chat) = &watcher.chat {
        let scope = (&watcher.workflow_id, &watcher.words, chat);
        return format!("watcher.{}.scope.{scope:?}.{suffix}", watcher.id);
    }
    // Include the actual scope so an old in-flight check cannot consume a
    // revision in a newly edited watcher scope with the same id.
    if !watcher.kind.gives_place() {
        return format!(
            "watcher.{}.scope.{:?}.{suffix}",
            watcher.id,
            (
                watcher.kind,
                &watcher.workflow_id,
                &watcher.address,
                &watcher.words,
                watcher.mailbox.as_ref().map(|mailbox| (
                    if mailbox.is_outlook() {
                        &mailbox.account
                    } else {
                        &mailbox.host
                    },
                    &mailbox.user,
                    &mailbox.folder
                )),
                &watcher.after_workflow
            )
        );
    }
    if watcher.kind.records_first() {
        return format!(
            "watcher.{}.scope.{:?}.{suffix}",
            watcher.id,
            (
                watcher.kind,
                &watcher.repo_dir,
                &watcher.workflow_id,
                &watcher.branch,
                &watcher.label,
                &watcher.pattern
            )
        );
    }
    format!(
        "watcher.{}.scope.{:?}.{suffix}",
        watcher.id,
        (
            watcher.kind,
            &watcher.repo_dir,
            &watcher.workflow_id,
            watcher.pr_number
        )
    )
}

/// The inputs that hold what this watcher found, so that they are other ones
/// with every event. What the person set in the watcher is not among them, such
/// as the one pull request that it follows.
pub(crate) fn brought_by_event(workflow: &Workflow, watcher: &Watcher) -> &'static [&'static str] {
    match watcher.kind {
        WatcherKind::ReviewRequested if !workflow_consumes_pr_number(workflow) => {
            &["prNumbers", "prHeadShas"]
        }
        WatcherKind::ReviewRequested => &["prNumber", "prHeadSha"],
        WatcherKind::Feedback => &["prHeadSha", "feedbackCount"],
        WatcherKind::PrUpdated => &["prHeadSha"],
        WatcherKind::ChecksFailed if watcher.branch.is_some() => &["headSha", "failedCount"],
        WatcherKind::ChecksFailed => &["prNumber", "prHeadSha", "branch", "headSha", "failedCount"],
        WatcherKind::NewIssue => &["issueNumber", "issueUrl"],
        WatcherKind::FolderChanged => {
            let reads = |input| workflow_consumes_input(workflow, input);
            match (reads("fileNames"), reads("filePath"), reads("filePaths")) {
                (false, true, _) => &["filePath"],
                (false, false, _) => &["filePaths"],
                (true, true, _) => &["filePath", "fileNames"],
                (true, false, true) => &["filePaths", "fileNames"],
                (true, false, false) => &["fileNames"],
            }
        }
        WatcherKind::NewEntry if workflow_consumes_input(workflow, "entryList") => &["entryList"],
        WatcherKind::NewEntry if workflow_consumes_input(workflow, "entries") => &["entries"],
        WatcherKind::NewEntry => &["entryTitle", "entryUrl", "entryText"],
        WatcherKind::PageChanged => &["pageUrl", "pageChanges"],
        WatcherKind::NewMail if watcher.outlook_account().is_some() => &[
            "mailFrom",
            "mailSubject",
            "mailText",
            "mailFiles",
            "mailId",
            "mailThread",
        ],
        WatcherKind::NewMail => &["mailFrom", "mailSubject", "mailText", "mailFiles"],
        WatcherKind::NewMessage => &[
            "chatId",
            "chatApp",
            "chatFrom",
            "chatText",
            "chatHistory",
            "chatFiles",
            "chatLastAnswer",
        ],
        WatcherKind::WorkflowFailed | WatcherKind::WorkflowFinished => {
            &["endedWorkflow", "endedRunId", "endedResult"]
        }
    }
}

/// What is noted with the run that it starts.
pub(crate) fn event_of(id: &str, workflow: &Workflow, watcher: &Watcher) -> StartEvent {
    StartEvent {
        id: id.to_string(),
        scope: crate::standing::digest(&watcher.scope()),
        brought: (brought_by_event(workflow, watcher).iter())
            .map(|name| (*name).to_string())
            .collect(),
    }
}

/// The values that a watcher gives by itself, whatever it finds.
pub(crate) fn watcher_trigger(watcher: &Watcher) -> Result<HashMap<String, String>, String> {
    let mut trigger = HashMap::from([
        ("automationKind".into(), "watcher".into()),
        ("automationId".into(), watcher.id.clone()),
        ("automationTrigger".into(), "watcher".into()),
        ("watcherKind".into(), format!("{:?}", watcher.kind)),
    ]);
    if watcher.kind.gives_place() {
        trigger.insert("repoDir".into(), watcher.repo_dir.clone());
    }
    match (watcher.kind, &watcher.branch) {
        (WatcherKind::Feedback | WatcherKind::PrUpdated, _) => {
            let number = watcher
                .pr_number
                .ok_or("An automation for one PR needs a PR number.")?;
            trigger.insert("prNumber".into(), number.to_string());
        }
        (WatcherKind::ChecksFailed, Some(branch)) => {
            trigger.insert("branch".into(), branch.clone());
        }
        _ => {}
    }
    // The person's own choice: a step can write a reply draft there.
    if let Some(account) = watcher.outlook_account() {
        trigger.insert("mailAccount".into(), account.into());
    }
    Ok(trigger)
}

/// At enable time only known values (including a pinned PR) are checked.
/// At dispatch require the full event matching the current workflow's scope.
pub(crate) fn watcher_inputs(
    workflow: &Workflow,
    watcher: &Watcher,
    event: Option<&HashMap<String, String>>,
) -> Result<HashMap<String, String>, String> {
    let mut trigger = watcher_trigger(watcher)?;
    let dynamic = brought_by_event(workflow, watcher);
    if let Some(event) = event {
        for &key in dynamic {
            let value = event
                .get(key)
                .ok_or("Automation scope changed during dispatch.")?;
            if watcher.kind.records_first() && !crate::watch::safe_event_value(key, value) {
                return Err(format!(
                    "The {key} value has characters that are not safe in a workflow."
                ));
            }
            trigger.insert(key.into(), value.clone());
        }
    }
    automation_inputs(
        workflow,
        &watcher.inputs,
        trigger,
        if event.is_none() { dynamic } else { &[] },
    )
}

/// A declared input alone is insufficient: the workflow must consume it.
/// Native PR operations resolve number 0; templates use input.prNumber.
pub fn workflow_consumes_pr_number(workflow: &crate::workflow::Workflow) -> bool {
    workflow_consumes_input(workflow, "prNumber")
}

/// Whether a step reads `{{input.<input>}}`.
pub(crate) fn workflow_consumes_input(workflow: &crate::workflow::Workflow, input: &str) -> bool {
    use crate::workflow::{GitHubOp, NodeKind};
    let wanted = format!("input.{input}");
    let reachable = workflow
        .nodes
        .iter()
        .find(|node| node.kind == NodeKind::Start)
        .map(|start| crate::workflow::reachable_from(workflow, &start.id))
        .unwrap_or_default();
    workflow
        .nodes
        .iter()
        .filter(|node| reachable.contains(&node.id))
        .any(|node| {
            let config = &node.config;
            if input == "prNumber"
                && node.kind == NodeKind::GitHub
                && matches!(
                    config.github_op,
                    Some(
                        GitHubOp::PrDetails { number: 0 }
                            | GitHubOp::PrFiles { number: 0 }
                            | GitHubOp::PrChecks { number: 0 }
                            | GitHubOp::PostComment { number: 0, .. }
                            | GitHubOp::AskReview { number: 0, .. }
                            | GitHubOp::WaitReview { number: 0, .. }
                            | GitHubOp::AnswerConversations { number: 0, .. }
                    )
                )
            {
                return true;
            }
            if node.kind == NodeKind::Condition {
                return config.condition.as_ref().is_some_and(|condition| {
                    (condition.clauses.iter())
                        .any(|clause| clause.left == wanted || clause.named() == Some(&wanted))
                });
            }
            crate::workflow::templates_of(node)
                .iter()
                .map(String::as_str)
                .chain(crate::ai_rules::of(workflow.defaults.as_ref(), node))
                .any(|template| crate::prompt::referenced_variables(template).contains(&wanted))
        })
}

/// Scheduled-run starter trait object helper.
pub type StarterArc = Arc<dyn RunStarter>;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::PrComment;

    fn pr(number: u64, sha: &str, author: &str, draft: bool) -> PullRequest {
        PullRequest {
            number,
            title: format!("PR {number}"),
            state: "open".into(),
            author: author.into(),
            head_branch: format!("b-{number}"),
            base_branch: "main".into(),
            head_sha: sha.into(),
            url: String::new(),
            is_draft: draft,
            review_requests: vec![],
            labels: vec![],
        }
    }

    #[test]
    fn new_and_changed_revisions_trigger() {
        let prs = vec![pr(1, "aaa", "bob", false), pr(2, "bbb", "carol", false)];
        let fresh = review_requested_updates(&prs, &HashMap::new(), Some("alice"));
        assert_eq!(fresh.len(), 2);
        let mut known = HashMap::new();
        known.insert(1u64, "aaa".to_string());
        known.insert(2u64, "bbb".to_string());
        assert!(review_requested_updates(&prs, &known, Some("alice")).is_empty());
        // New head SHA re-triggers.
        let prs = vec![pr(1, "zzz", "bob", false), pr(2, "bbb", "carol", false)];
        let fresh = review_requested_updates(&prs, &known, Some("alice"));
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].number, 1);
    }

    #[test]
    fn drafts_and_own_prs_ignored() {
        let prs = vec![pr(1, "a", "alice", false), pr(2, "b", "bob", true)];
        assert!(review_requested_updates(&prs, &HashMap::new(), Some("alice")).is_empty());
    }

    fn comment(author: &str, body: &str, at: &str) -> PrComment {
        PrComment {
            id: String::new(),
            author: author.into(),
            body: body.into(),
            path: String::new(),
            line: -1,
            created_at: at.into(),
            source: "comment".into(),
        }
    }

    #[test]
    fn feedback_filters_handled_own_and_marker() {
        let comments = vec![
            comment("alice", "my own note", "2026-03-04T10:00:00Z"),
            comment("bob", "please fix", "2026-03-04T10:00:00Z"),
            comment("bot", "posted by Orchevia: draft", "2026-03-04T10:00:00Z"),
            comment("carol", "old news", "2026-03-01T10:00:00Z"),
        ];
        let since: DateTime<Utc> = "2026-03-04T09:00:00Z".parse().expect("time");
        let fresh = feedback_updates(
            &comments,
            Some(since),
            &HashSet::new(),
            Some("alice"),
            "posted by Orchevia",
        );
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].author, "bob");
    }

    #[test]
    fn feedback_that_was_edited_does_not_refire() {
        let mut one = comment("bot", "Looking at it", "2026-03-04T10:00:00Z");
        one.id = "IC_1".into();
        let handled = HashSet::from([comment_key(&one)]);
        one.body = "Two problems".into();
        let comments = [one];
        assert!(feedback_updates(&comments, None, &handled, None, "by Orchevia").is_empty());
    }

    #[test]
    fn handled_ids_never_refire() {
        let comments = vec![comment("bob", "please fix", "2026-03-04T10:00:00Z")];
        let mut handled = HashSet::new();
        handled.insert("bob|2026-03-04T10:00:00Z|please fix".to_string());
        let fresh = feedback_updates(&comments, None, &handled, None, "posted by Orchevia");
        assert!(fresh.is_empty());
    }

    #[test]
    fn watcher_poll_due_respects_interval_and_flag() {
        use crate::schedule::{Watcher, WatcherKind};
        let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
        let watcher = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            approved_risks: Vec::new(),
            id: "w".into(),
            name: "W".into(),
            workflow_id: "wf".into(),
            inputs: Default::default(),
            kind: WatcherKind::ReviewRequested,
            repo_dir: "/tmp".into(),
            pr_number: None,
            branch: None,
            label: None,
            pattern: None,
            enabled: false,
            check_interval_secs: 900,
            last_head_sha: None,
            last_checked_at: None,
            last_result: None,
        };
        assert!(!watcher.poll_due(now));
        let watcher = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            enabled: true,
            ..watcher
        };
        assert!(watcher.poll_due(now));
        let watcher = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            last_checked_at: Some(now),
            ..watcher
        };
        assert!(!watcher.poll_due(now));
    }
}

#[cfg(test)]
mod tick_tests {
    use super::*;
    use crate::schedule::{MissedPolicy, Schedule, ScheduleKind};
    use crate::workflow::{Node, NodeConfig, NodeKind, Position, Workflow, CURRENT_SCHEMA_VERSION};
    use std::sync::Mutex;

    struct FakeStarter {
        started: Mutex<Vec<(String, HashMap<String, String>)>>,
    }

    impl RunStarter for FakeStarter {
        fn start_workflow_run(
            &self,
            workflow_id: &str,
            inputs: &HashMap<String, String>,
        ) -> Result<String, String> {
            let id = format!("run-fake-{}", self.started.lock().expect("lock").len());
            self.started
                .lock()
                .expect("lock")
                .push((workflow_id.to_string(), inputs.clone()));
            Ok(id)
        }
    }

    fn linear_workflow(id: &str) -> Workflow {
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: id.to_string(),
            name: id.to_string(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes: vec![
                Node {
                    id: "start".into(),
                    kind: NodeKind::Start,
                    position: Position::default(),
                    config: NodeConfig::default(),
                    label: None,
                },
                Node {
                    id: "end".into(),
                    kind: NodeKind::End,
                    position: Position::default(),
                    config: NodeConfig::default(),
                    label: None,
                },
            ],
            edges: Vec::new(),
        }
    }

    #[tokio::test]
    async fn automation_inputs_follow_defaults_and_recheck_changes_on_each_slot() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let mut workflow = linear_workflow("wf-1");
        workflow.inputs = serde_json::from_value(serde_json::json!([
            {"name":"tone", "options":["Brief","Long"], "required":true},
            {"name":"topic", "default":"News"},
            {"name":"automationId", "default":"pretend"}
        ]))
        .expect("inputs");
        db.upsert_workflow(&workflow).expect("workflow");
        let now = Utc::now();
        let legacy = skip_schedule("s1", now);
        let mut raw = serde_json::to_value(&legacy).expect("encode");
        assert!(raw.get("inputs").is_none());
        let mut draft: Schedule = serde_json::from_value(raw.clone()).expect("old schedule");
        draft.enabled = false;
        save_schedule(&db, &draft, now).expect("disabled draft");
        draft.enabled = true;
        assert!(save_schedule(&db, &draft, now)
            .expect_err("required")
            .contains("tone"));

        raw["inputs"] = serde_json::json!({"tone":" Brief ","removed":"old","automationId":"wrong","automationTrigger":"manual"});
        let due: Schedule = serde_json::from_value(raw).expect("overrides");
        db.upsert_schedule(&due).expect("save");
        let fake = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        let starter: Arc<dyn RunStarter> = fake.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        scheduler.tick_once(&starter, now).await;
        let started = fake.started.lock().expect("started").clone();
        assert_eq!(started.len(), 1);
        let inputs = &started[0].1;
        assert_eq!(inputs["tone"], "Brief");
        assert_eq!(inputs["topic"], "News");
        assert_eq!(inputs["automationId"], "s1");
        assert_eq!(inputs["automationTrigger"], "scheduled");
        assert!(!inputs.contains_key("removed"));

        let mut manual = schedule_inputs(&db, &due, true).expect("Run now");
        assert_eq!(
            manual
                .insert("automationTrigger".into(), "scheduled".into())
                .as_deref(),
            Some("manual")
        );
        assert_eq!(&manual, inputs, "Run now and timer share all user values");

        workflow.inputs[0].options = vec!["Long".into()];
        db.upsert_workflow(&workflow).expect("change choices");
        assert!(schedule_inputs(&db, &due, true)
            .expect_err("Run now")
            .contains("tone"));
        let next = db
            .get_schedule("s1")
            .expect("get")
            .expect("row")
            .next_run_at
            .expect("next");
        scheduler.tick_once(&starter, next).await;
        assert_eq!(fake.started.lock().expect("starts").len(), 1);
        let last = db
            .get_schedule("s1")
            .expect("get")
            .expect("row")
            .last_status
            .expect("status");
        assert!(last.contains("tone") && last.contains("Long"), "{last}");
    }

    /// Schedules and watchers both get their answers here.
    #[test]
    fn automation_inputs_never_take_the_file_without_the_space() {
        let dir = tempfile::tempdir().expect("folder");
        let folder = crate::paths::real(dir.path()).expect("folder");
        let near = crate::paths::with_slashes(&folder.join("report.txt"));
        std::fs::write(&near, "x").expect("file");
        let mut workflow = linear_workflow("wf-1");
        workflow.inputs =
            serde_json::from_value(serde_json::json!([{"name":"doc", "kind":"file"}]))
                .expect("inputs");
        let given = |path: &str| {
            let answers = HashMap::from([("doc".to_string(), path.to_string())]);
            automation_inputs(&workflow, &answers, HashMap::new(), &[])
        };
        assert_eq!(given(&near).expect("the file is there")["doc"], near);
        for path in [format!("{near} "), format!("'{near} '")] {
            let refused = given(&path).expect_err("another file");
            assert!(
                refused.contains("“report.txt ” begins or ends"),
                "{refused}"
            );
        }
        // Only the run knows the folders in which it looks for a usual answer.
        workflow.inputs[0].default = Some("report.txt ".into());
        let usual = automation_inputs(&workflow, &HashMap::new(), HashMap::new(), &[]);
        assert_eq!(usual.expect("it may be there")["doc"], "report.txt ");
    }

    #[test]
    fn automation_inputs_are_rechecked_on_the_definition_entering_the_engine() {
        let db = SqliteDb::open_in_memory().expect("db");
        let mut workflow = linear_workflow("wf-1");
        workflow.inputs = vec![crate::workflow::WorkflowInput {
            name: "topic".into(),
            default: Some("News".into()),
            ..Default::default()
        }];
        db.upsert_workflow(&workflow).expect("workflow");
        let schedule = skip_schedule("s1", Utc::now());
        db.upsert_schedule(&schedule).expect("save");
        let inputs = schedule_inputs(&db, &schedule, false).expect("schedule");
        validate_dispatch_inputs(&db, &workflow, &inputs).expect("current");
        workflow.inputs.clear();
        assert!(validate_dispatch_inputs(&db, &workflow, &inputs).is_err());
        workflow.inputs.push(crate::workflow::WorkflowInput {
            name: "new".into(),
            required: true,
            ..Default::default()
        });
        assert!(validate_dispatch_inputs(&db, &workflow, &inputs)
            .expect_err("newly required")
            .contains("new"));
        workflow.inputs[0].kind = Some("file".into());
        let dir = tempfile::tempdir().expect("temp directory");
        workflow.inputs[0].default =
            Some(dir.path().join("missing").to_string_lossy().into_owned());
        db.upsert_workflow(&workflow).expect("update");
        assert!(save_schedule(&db, &schedule, Utc::now())
            .expect_err("missing file")
            .contains("not there"));
    }

    #[tokio::test]
    async fn due_schedule_fires_once_and_advances() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&linear_workflow("wf-1")).expect("wf");
        let now = Utc::now();
        db.upsert_schedule(&Schedule {
            approved_risks: Vec::new(),
            id: "s1".into(),
            name: "S".into(),
            workflow_id: "wf-1".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::RunOnce,
            last_run_at: None,
            next_run_at: Some(now - chrono::Duration::seconds(10)),
            last_status: None,
            deferred_slot: None,
        })
        .expect("sched");
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        let notes = scheduler.tick_once(&starter, now).await;
        assert!(notes.iter().any(|n| n.contains("started")), "{notes:?}");
        // Second tick: no duplicate (slot advanced past now).
        let notes = scheduler.tick_once(&starter, now).await;
        assert!(!notes.iter().any(|n| n.contains("started")), "{notes:?}");
        let sched = db.get_schedule("s1").expect("get").expect("exists");
        assert!(sched.next_run_at.map(|n| n > now).unwrap_or(false));
    }

    #[test]
    fn a_switch_does_not_overwrite_a_schedule_changed_or_deleted_after_the_last_read() {
        let db = SqliteDb::open_in_memory().unwrap();
        let now = Utc::now();
        let old = skip_schedule("today", now);
        let mut newer = old.clone();
        newer.name = "Edited".into();
        db.upsert_schedule(&newer).unwrap();
        let mut paused = old.clone();
        paused.enabled = false;
        let pause = || save_schedule_if_unchanged(&db, &paused, now, Some(&old));
        assert!(pause().is_err());
        assert_eq!(db.get_schedule("today").unwrap().as_ref(), Some(&newer));
        db.delete_schedule("today").unwrap();
        assert!(pause().is_err());
        assert!(db.get_schedule("today").unwrap().is_none());
        let mut checked = old.clone();
        checked.last_run_at = Some(now);
        checked.last_status = Some("finished".into());
        db.upsert_schedule(&checked).unwrap();
        let saved = pause().unwrap();
        assert!(!saved.enabled);
        assert_eq!(saved.last_run_at, Some(now));
        assert_eq!(saved.last_status, checked.last_status);
    }

    fn skip_schedule(id: &str, next_run_at: DateTime<Utc>) -> Schedule {
        Schedule {
            approved_risks: Vec::new(),
            id: id.into(),
            name: "Review PRs".into(),
            workflow_id: "wf-1".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: Some(next_run_at),
            last_status: None,
            deferred_slot: None,
        }
    }

    #[tokio::test]
    async fn a_legacy_invalid_time_is_paused_and_explained_once() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let now = Utc::now();
        let mut old = skip_schedule("legacy", now);
        db.upsert_schedule(&old).unwrap();
        let valid = old.clone();
        old.kind = crate::schedule::ScheduleKind::Cron {
            expr: "0 8 * * 1,".into(),
        };
        assert!(db.record_schedule_check(&valid, &old).unwrap());
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        for _ in 0..2 {
            scheduler.tick_once(&starter, now).await;
        }
        let saved = db.get_schedule("legacy").unwrap().unwrap();
        assert!(!saved.enabled && saved.next_run_at.is_none());
        assert!(saved
            .last_status
            .as_deref()
            .unwrap()
            .contains("Check the time"));
        assert_eq!(db.list_notifications(10, false).unwrap().len(), 1);
        assert!(db.record_schedule_check(&saved, &old).unwrap());
        let mut paused = old.clone();
        paused.enabled = false;
        assert!(
            !save_schedule_if_unchanged(&db, &paused, now, Some(&old))
                .unwrap()
                .enabled
        );
        assert!(save_schedule(&db, &old, now).is_err());
    }

    #[tokio::test]
    async fn slot_due_since_the_previous_check_fires_however_late() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&linear_workflow("wf-1")).expect("wf");
        let now = Utc::now();
        db.upsert_schedule(&skip_schedule("s1", now - chrono::Duration::minutes(23)))
            .expect("sched");
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        // The previous check was an hour ago and the app stayed awake.
        let window = crate::schedule::check_window(
            Some(now - chrono::Duration::hours(1)),
            std::time::Duration::from_secs(3600),
            now,
        );
        let notes = scheduler.tick(&starter, now, window).await;
        assert!(notes.iter().any(|n| n.contains("started")), "{notes:?}");
        let sched = db.get_schedule("s1").expect("get").expect("exists");
        assert_eq!(sched.last_run_at, Some(now));
    }

    #[tokio::test]
    async fn slot_missed_while_closed_is_skipped_visibly() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&linear_workflow("wf-1")).expect("wf");
        let now = Utc::now();
        db.upsert_schedule(&skip_schedule("s1", now - chrono::Duration::minutes(23)))
            .expect("sched");
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        // First check after launch: the default grace applies.
        let notes = scheduler.tick_once(&starter, now).await;
        assert!(!notes.iter().any(|n| n.contains("started")), "{notes:?}");
        let sched = db.get_schedule("s1").expect("get").expect("exists");
        assert_eq!(sched.last_run_at, None);
        assert!(sched
            .last_status
            .as_deref()
            .is_some_and(|status| status.starts_with("skipped:")));
        assert!(sched.next_run_at.is_some_and(|next| next > now));
    }

    #[test]
    fn next_wait_lands_on_the_earliest_slot() {
        let now = Utc::now();
        let soon = skip_schedule("soon", now + chrono::Duration::milliseconds(12_300));
        let later = skip_schedule("later", now + chrono::Duration::minutes(40));
        let mut paused = skip_schedule("paused", now + chrono::Duration::seconds(2));
        paused.enabled = false;
        assert_eq!(
            next_wait_for(&[later.clone(), soon, paused], &[], now),
            std::time::Duration::from_secs(13)
        );
        // Nothing sooner than a minute: re-check within a minute anyway.
        assert_eq!(
            next_wait_for(&[later], &[], now),
            std::time::Duration::from_secs(MAX_CHECK_WAIT_SECS)
        );
        assert_eq!(
            next_wait_for(&[], &[], now),
            std::time::Duration::from_secs(MAX_CHECK_WAIT_SECS)
        );
        // Due but deferred (run limit): no busy loop.
        let deferred = skip_schedule("deferred", now - chrono::Duration::seconds(5));
        assert_eq!(
            next_wait_for(&[deferred], &[], now),
            std::time::Duration::from_secs(DUE_RECHECK_SECS)
        );
    }

    #[test]
    fn next_wait_counts_watcher_polls() {
        let now = Utc::now();
        let watcher = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            approved_risks: Vec::new(),
            id: "w".into(),
            name: "W".into(),
            workflow_id: "wf-1".into(),
            inputs: Default::default(),
            kind: WatcherKind::ReviewRequested,
            repo_dir: "/tmp/repo".into(),
            pr_number: None,
            branch: None,
            label: None,
            pattern: None,
            enabled: true,
            check_interval_secs: 300,
            last_head_sha: None,
            last_checked_at: Some(now - chrono::Duration::seconds(290)),
            last_result: None,
        };
        assert_eq!(
            next_wait_for(&[], std::slice::from_ref(&watcher), now),
            std::time::Duration::from_secs(10)
        );
        let fresh = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            last_checked_at: None,
            ..watcher
        };
        assert_eq!(
            next_wait_for(&[], &[fresh], now),
            std::time::Duration::from_secs(DUE_RECHECK_SECS)
        );
    }

    #[tokio::test]
    async fn untrusted_write_schedule_blocked_with_message() {
        use crate::workflow::NodeKind as NK;
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let mut wf = linear_workflow("wf-risky");
        wf.nodes.push(Node {
            id: "cmd".into(),
            kind: NK::Command,
            position: Position::default(),
            config: NodeConfig {
                executable: Some("echo".into()),
                ..NodeConfig::default()
            },
            label: None,
        });
        db.upsert_workflow(&wf).expect("wf");
        let now = Utc::now();
        db.upsert_schedule(&Schedule {
            approved_risks: Vec::new(),
            id: "s2".into(),
            name: "Risky".into(),
            workflow_id: "wf-risky".into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 3600 },
            timezone: "utc".into(),
            enabled: true,
            trusted: false,
            missed_policy: MissedPolicy::RunOnce,
            last_run_at: None,
            next_run_at: Some(now - chrono::Duration::seconds(10)),
            last_status: None,
            deferred_slot: None,
        })
        .expect("sched");
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        scheduler.tick_once(&starter, now).await;
        let sched = db.get_schedule("s2").expect("get").expect("exists");
        assert!(
            sched
                .last_status
                .as_deref()
                .unwrap_or("")
                .contains("blocked"),
            "{:?}",
            sched.last_status
        );
        // A blocked notice landed in the Center.
        assert!(!db.list_notifications(10, false).expect("notes").is_empty());
    }

    #[cfg(any(unix, windows))]
    #[tokio::test]
    #[allow(clippy::await_holding_lock)] // existing process-global gh fixture lock
    async fn feedback_retries_unhandled_comments_after_start_failure() {
        use crate::process::test_support::PermissionsExt;
        use crate::schedule::{Watcher, WatcherKind};
        use std::sync::atomic::{AtomicBool, Ordering};

        struct RetryStarter {
            fail: AtomicBool,
            started: Mutex<Vec<HashMap<String, String>>>,
        }
        impl RunStarter for RetryStarter {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                if self.fail.load(Ordering::SeqCst) {
                    return Err("Required workflow input is missing.".into());
                }
                self.started.lock().expect("started").push(inputs.clone());
                Ok("run-feedback-retry".into())
            }
        }

        let _bin_guard = crate::github::gh_bin_test_lock();
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("gh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
if [ "$1" = "auth" ]; then
  echo 'Logged in to github.com account alice (keyring)'
elif [ "$1" = "api" ]; then
  case "$*" in *"reviews(first"*) exit 0 ;; esac
  echo '{"who":"carol","body":"old feedback","at":"2026-03-04T08:00:00Z"}'
  echo '{"who":"bob","body":"please fix","at":"2026-03-04T09:30:00Z"}'
else
  echo '{"number":7,"headRefOid":"stable"}'
fi
"#,
        )
        .expect("fixture");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .expect("executable");
        std::env::set_var("ORCHEVIA_GH_BIN", &script);
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("now");
        db.upsert_watcher(&Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            approved_risks: Vec::new(),
            id: "feedback-retry".into(),
            name: "Feedback retry".into(),
            workflow_id: "wf".into(),
            inputs: Default::default(),
            kind: WatcherKind::Feedback,
            repo_dir: dir.path().to_string_lossy().into_owned(),
            pr_number: Some(7),
            branch: None,
            label: None,
            pattern: None,
            enabled: true,
            check_interval_secs: 300,
            last_head_sha: Some("stable".into()),
            last_checked_at: Some(now - chrono::Duration::hours(1)),
            last_result: Some("quiet".into()),
        })
        .expect("watcher");
        db.upsert_workflow(&linear_workflow("wf"))
            .expect("workflow");
        db.set_setting("watcher.feedback-retry.shas", r#"{"7":"stable"}"#)
            .expect("known sha");
        let concrete = Arc::new(RetryStarter {
            fail: AtomicBool::new(true),
            started: Mutex::new(Vec::new()),
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        let first = scheduler.tick_once(&starter, now).await;
        concrete.fail.store(false, Ordering::SeqCst);
        let retry = scheduler
            .tick_once(&starter, now + chrono::Duration::minutes(5))
            .await;
        let quiet = scheduler
            .tick_once(&starter, now + chrono::Duration::minutes(10))
            .await;
        // The app ended after a run began, before it noted what it was about.
        let watcher = db.list_watchers().expect("watchers").remove(0);
        let key = |name| watcher_setting_key(&watcher, name);
        let handled = db.get_setting(&key("handled")).expect("read").expect("one");
        assert_eq!(db.get_setting(&key("seen")).expect("read"), None);
        let forget = |id: &str| {
            let comments: Vec<String> = serde_json::from_str(&handled).expect("list");
            let seen = serde_json::json!({"id": id, "shas": {"7": "stable"}, "comments": comments});
            db.set_setting(&key("seen"), &seen.to_string())
                .expect("note");
            db.set_setting(&key("handled"), "[]").expect("forgotten");
            let since = "2026-03-04T09:00:00+00:00";
            db.set_setting(&key("feedbackSince"), since).expect("since");
        };
        db.create_run("began", "wf", &HashMap::new()).expect("run");
        db.finish_run("began", crate::db::RunStatus::Succeeded)
            .expect("done");
        db.note_event("began", "event-1");
        forget("event-1");
        let began = scheduler
            .tick_once(&starter, now + chrono::Duration::minutes(15))
            .await;
        assert_eq!(concrete.started.lock().expect("started").len(), 1);
        assert_eq!(db.get_setting(&key("seen")).expect("read"), None);
        // The same, but it had not begun.
        forget("event-2");
        let not_begun = scheduler
            .tick_once(&starter, now + chrono::Duration::minutes(20))
            .await;
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert!(began.is_empty(), "{began:?}");
        assert!(
            not_begun.iter().any(|n| n.contains("triggered")),
            "{not_begun:?}"
        );
        assert!(first.iter().any(|note| note.contains("error")), "{first:?}");
        assert!(
            retry.iter().any(|note| note.contains("triggered")),
            "{retry:?}"
        );
        assert!(
            quiet.is_empty(),
            "handled feedback must stay quiet: {quiet:?}"
        );
        let started = concrete.started.lock().expect("started");
        assert_eq!(started.len(), 2);
        assert_eq!(
            started[0].get("feedbackCount").map(String::as_str),
            Some("1")
        );
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)] // test-only serialization lock; see engine test note
    async fn unauthenticated_watcher_backs_off_without_runs() {
        // Serialized with other ORCHEVIA_GH_BIN mutators (process-global key).
        let _bin_guard = crate::github::gh_bin_test_lock();
        use crate::schedule::{Watcher, WatcherKind};
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&linear_workflow("wf-w")).expect("wf");
        // Point ORCHEVIA_GH_BIN at a missing binary so auth fails fast.
        std::env::set_var("ORCHEVIA_GH_BIN", "orchevia-definitely-missing-gh-xyz");
        db.upsert_watcher(&Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            approved_risks: Vec::new(),
            id: "w1".into(),
            name: "W".into(),
            workflow_id: "wf-w".into(),
            inputs: Default::default(),
            kind: WatcherKind::ReviewRequested,
            repo_dir: "/tmp".into(),
            pr_number: None,
            branch: None,
            label: None,
            pattern: None,
            enabled: true,
            check_interval_secs: 300,
            last_head_sha: None,
            last_checked_at: None,
            last_result: None,
        })
        .expect("watcher");
        let scheduler = Scheduler::new(Arc::clone(&db));
        let starter: Arc<dyn RunStarter> = Arc::new(FakeStarter {
            started: Mutex::new(Vec::new()),
        });
        let now = Utc::now();
        let notes = scheduler.tick_once(&starter, now).await;
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert!(notes.iter().any(|n| n.contains("error")), "{notes:?}");
        let watcher = db.get_watcher("w1").expect("get").expect("exists");
        assert!(watcher.last_checked_at.is_some(), "next poll pushed out");
        // The failure is visible in the notification Center with details.
        let notes_db = db.list_notifications(10, false).expect("notes");
        assert!(
            notes_db.iter().any(|n| n.kind == "watcher-error"
                && n.title.contains("Automation failed")
                && n.body.contains('W')),
            "{notes_db:?}"
        );
    }
}

#[cfg(all(test, any(unix, windows)))]
mod reliability_tests {
    use super::*;
    use crate::process::test_support::PermissionsExt;
    use crate::workflow::{sample_workflow, GitHubOp};
    use std::sync::Mutex;

    struct Recorder {
        inputs: Mutex<Vec<HashMap<String, String>>>,
        fail_number: Option<String>,
    }
    impl RunStarter for Recorder {
        fn start_workflow_run(
            &self,
            _: &str,
            inputs: &HashMap<String, String>,
        ) -> Result<String, String> {
            if self
                .fail_number
                .as_ref()
                .is_some_and(|n| inputs.get("prNumber") == Some(n))
            {
                return Err("fixture start failed".into());
            }
            let mut rows = self.inputs.lock().expect("rows");
            rows.push(inputs.clone());
            Ok(format!("run-{}", rows.len()))
        }
    }
    fn setup(scoped: bool) -> (tempfile::TempDir, Arc<SqliteDb>, Watcher) {
        let dir = tempfile::tempdir().expect("dir");
        let script = dir.path().join("gh");
        std::fs::write(&script, r#"#!/bin/sh
if [ "$1" = "auth" ]; then
  echo 'Logged in to github.com account alice (keyring)'
elif [ "$1" = "pr" ] && [ "$2" = "list" ]; then
  case "$*" in
    *review-requested:@me*) echo '[{"number":1,"author":{"login":"bob"},"headRefOid":"a","reviewRequests":[{"login":"alice"}]},{"number":2,"author":{"login":"carol"},"headRefOid":"b","reviewRequests":[{"login":"alice"}]},{"number":3,"author":{"login":"dan"},"headRefOid":"c","reviewRequests":[{"login":"alice"}]}]' ;;
    *) echo '[{"number":9,"author":{"login":"bob"},"headRefOid":"unrelated","reviewRequests":[{"login":"someone-else"}]}]' ;;
  esac
else
  exit 1
fi
"#).expect("script");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        std::env::set_var("ORCHEVIA_GH_BIN", &script);
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let mut wf = sample_workflow();
        wf.id = "wf".into();
        if scoped {
            wf.nodes[1].kind = crate::workflow::NodeKind::GitHub;
            wf.nodes[1].config.github_op = Some(GitHubOp::PrDetails { number: 0 });
            wf.nodes[1].config.working_dir = Some(dir.path().to_string_lossy().into_owned());
        }
        db.upsert_workflow(&wf).expect("wf");
        let watcher = Watcher {
            address: None,
            words: None,
            mailbox: None,
            chat: None,
            after_workflow: None,
            start_with_newest: false,
            more: false,
            approved_risks: Vec::new(),
            id: "requested".into(),
            name: "Requested".into(),
            workflow_id: "wf".into(),
            inputs: Default::default(),
            kind: WatcherKind::ReviewRequested,
            repo_dir: dir.path().to_string_lossy().into_owned(),
            pr_number: None,
            branch: None,
            label: None,
            pattern: None,
            enabled: true,
            check_interval_secs: 300,
            last_head_sha: None,
            last_checked_at: None,
            last_result: None,
        };
        db.upsert_watcher(&watcher).expect("watcher");
        (dir, db, watcher)
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn disabling_a_watcher_during_dispatch_stops_the_remaining_batch() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, watcher) = setup(true);
        struct DisableStarter {
            db: Arc<SqliteDb>,
            watcher: Watcher,
            count: Mutex<usize>,
        }
        impl RunStarter for DisableStarter {
            fn start_workflow_run(
                &self,
                _: &str,
                _: &HashMap<String, String>,
            ) -> Result<String, String> {
                *self.count.lock().expect("count") += 1;
                let mut disabled = self.watcher.clone();
                disabled.enabled = false;
                self.db.upsert_watcher(&disabled).expect("disable");
                Ok("accepted-run".into())
            }
        }
        let concrete = Arc::new(DisableStarter {
            db: Arc::clone(&db),
            watcher,
            count: Mutex::new(0),
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        Scheduler::new(Arc::clone(&db))
            .tick_once(&starter, Utc::now())
            .await;
        assert_eq!(*concrete.count.lock().expect("count"), 1);
        assert!(
            !db.get_watcher("requested")
                .expect("get")
                .expect("watcher")
                .enabled
        );
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[tokio::test]
    async fn full_run_budget_defers_schedule_without_consuming_its_slot() {
        use crate::schedule::{MissedPolicy, Schedule, ScheduleKind};
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        for id in ["manual-one", "manual-two"] {
            db.create_run(id, &wf.id, &HashMap::new()).expect("run");
        }
        let now = Utc::now();
        db.upsert_schedule(&Schedule {
            approved_risks: Vec::new(),
            id: "capacity".into(),
            name: "Due".into(),
            workflow_id: wf.id,
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 900 },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::RunOnce,
            last_run_at: None,
            next_run_at: Some(now),
            last_status: None,
            deferred_slot: None,
        })
        .expect("schedule");
        let starter: Arc<dyn RunStarter> = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        Scheduler::new(Arc::clone(&db))
            .tick_once(&starter, now)
            .await;
        let saved = db.get_schedule("capacity").expect("get").expect("exists");
        assert_eq!(saved.next_run_at, Some(now));
        assert_eq!(
            saved.last_status.as_deref(),
            Some("deferred: run limit reached")
        );
    }

    #[tokio::test]
    async fn a_used_up_budget_holds_schedules_and_watchers_until_it_is_raised() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let mut workflow = sample_workflow();
        workflow.nodes[0].kind = crate::workflow::NodeKind::Agent;
        db.upsert_workflow(&workflow).unwrap();
        // A budget is for one month, and this looks a week ahead.
        let now = chrono::Datelike::with_day(&Utc::now(), 2).unwrap();
        db.create_run("spent", &workflow.id, &HashMap::new())
            .unwrap();
        db.finish_run("spent", crate::db::RunStatus::Succeeded)
            .unwrap();
        db.connection()
            .unwrap()
            .execute(
                "INSERT INTO node_results(run_id, node_id, status, structured_json, started_at)
                 VALUES('spent', 'a', 'succeeded', ?1, ?2)",
                [
                    r#"{"agentUsage":{"adapter":"claude","reported_cost_usd":10}}"#,
                    &now.to_rfc3339(),
                ],
            )
            .unwrap();
        db.set_setting(
            crate::budget::SETTING,
            r#"{"monthlyUsd":5,"holdAutomations":true}"#,
        )
        .unwrap();
        db.upsert_schedule(&due_schedule("hourly", &workflow.id, now))
            .unwrap();
        let mut once = due_schedule("once", &workflow.id, now);
        once.kind = ScheduleKind::OneTime { at: now };
        db.upsert_schedule(&once).unwrap();
        let folder = tempfile::tempdir().unwrap();
        let watcher: Watcher = serde_json::from_value(serde_json::json!({
            "id": "files", "name": "Files", "workflowId": workflow.id, "kind": "folderChanged",
            "repoDir": folder.path(), "enabled": true, "checkIntervalSecs": 300,
        }))
        .unwrap();
        db.upsert_watcher(&watcher).unwrap();
        let starter: Arc<dyn RunStarter> = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let scheduler = Scheduler::new(Arc::clone(&db));
        let notes = scheduler.tick_once(&starter, now).await;
        assert!(notes.is_empty(), "{notes:?}");
        let saved = |id: &str| db.get_schedule(id).unwrap().unwrap();
        let hourly = saved("hourly");
        assert!(hourly.next_run_at.unwrap() > now);
        assert_eq!(
            hourly.last_status.as_deref(),
            Some("blocked: the monthly AI budget is used up")
        );
        assert!(saved("once").last_status.unwrap().starts_with("deferred:"));
        let watched = db.get_watcher("files").unwrap().unwrap();
        assert!(watched.last_result.unwrap().starts_with("waiting:"));
        assert!(db.list_notifications(10, false).unwrap().is_empty());

        // A second look at a watcher, right before a start, sees it as well.
        assert!(!scheduler.watcher_current(&watcher).unwrap());

        // The single date still runs once the budget allows it, also when the
        // computer slept for a week in between.
        let later = now + chrono::Duration::days(7);
        let slept = CheckWindow {
            grace: chrono::Duration::minutes(15),
            continuous: false,
        };
        scheduler
            .tick_schedules(&starter, later, slept, &mut 1)
            .await;
        assert!(saved("once").enabled);
        db.set_setting(crate::budget::SETTING, "").unwrap();
        let notes = scheduler
            .tick_schedules(&starter, later, slept, &mut 1)
            .await;
        assert!(
            notes.iter().any(|note| note.contains("started")),
            "{notes:?}"
        );
        assert!(saved("once").last_status.unwrap().starts_with("started"));
    }

    fn due_schedule(id: &str, workflow_id: &str, slot: DateTime<Utc>) -> Schedule {
        Schedule {
            approved_risks: Vec::new(),
            id: id.into(),
            name: "Due".into(),
            workflow_id: workflow_id.into(),
            inputs: Default::default(),
            kind: ScheduleKind::Interval { every_secs: 900 },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::Skip,
            last_run_at: None,
            next_run_at: Some(slot),
            last_status: None,
            deferred_slot: None,
        }
    }

    use crate::schedule::{MissedPolicy, Schedule, ScheduleKind};

    /// A single date with this policy, tried at these minutes after it: whether
    /// it is still on after each check, and how often it tried.
    async fn tried_at(policy: MissedPolicy, first: bool, minutes: &[i64]) -> (Vec<bool>, usize) {
        struct Refuses(std::sync::atomic::AtomicUsize);
        impl RunStarter for Refuses {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                _inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Err("The folder of the workflow is gone.".into())
            }
        }
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&Workflow::new("wf", "Workflow"))
            .expect("workflow");
        let at: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
        let mut once = due_schedule("once", "wf", at);
        once.kind = ScheduleKind::OneTime { at };
        once.missed_policy = policy;
        db.upsert_schedule(&once).expect("schedule");
        let refuses = Arc::new(Refuses(Default::default()));
        let starter: Arc<dyn RunStarter> = refuses.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        let mut on = Vec::new();
        for (index, minute) in minutes.iter().enumerate() {
            let window = CheckWindow {
                grace: crate::schedule::default_missed_grace(),
                continuous: !(first && index == 0),
            };
            let now = at + chrono::Duration::minutes(*minute);
            scheduler.tick(&starter, now, window).await;
            let now = db.get_schedule("once").expect("read").expect("one");
            assert_eq!(
                now.last_status.as_deref(),
                Some("failed to start: The folder of the workflow is gone.")
            );
            on.push(now.enabled);
        }
        assert_eq!(db.list_notifications(10, false).expect("notes").len(), 1);
        (on, refuses.0.load(std::sync::atomic::Ordering::SeqCst))
    }

    #[tokio::test]
    async fn a_single_date_that_cannot_start_does_not_try_for_ever() {
        for policy in [MissedPolicy::RunOnce, MissedPolicy::Skip] {
            let (on, tried) = tried_at(policy, false, &[0, 1, 14, 15, 16, 900]).await;
            assert_eq!(on, [true, true, true, false, false, false], "{policy:?}");
            assert_eq!(tried, 4, "{policy:?}");
        }
        // Noticed days later, at a start of Orchevia: it has the same time.
        let late = [4000, 4001, 4014, 4015, 4016];
        let (on, tried) = tried_at(MissedPolicy::RunOnce, true, &late).await;
        assert_eq!(on, [true, true, true, false, false]);
        assert_eq!(tried, 4);
    }

    #[tokio::test]
    async fn a_single_date_that_failed_does_not_start_hours_later() {
        struct Starter(std::sync::atomic::AtomicBool);
        impl RunStarter for Starter {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                _inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                match self.0.load(std::sync::atomic::Ordering::SeqCst) {
                    true => Ok("run".into()),
                    false => Err("The folder of the workflow is gone.".into()),
                }
            }
        }
        let at: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
        let minutes = chrono::Duration::minutes;
        // The checks that failed, whether the last one was held back instead,
        // and whether it starts at a check hours later, when all is well.
        for (failed, held, starts) in [
            (vec![0, 14], false, false),
            (vec![0], false, false),
            // It passed while the computer slept, so it starts once now.
            (vec![], false, true),
            // It waited for another run, and did not fail.
            (vec![0], true, true),
        ] {
            let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
            db.upsert_workflow(&Workflow::new("wf", "Workflow"))
                .expect("workflow");
            let mut once = due_schedule("once", "wf", at);
            once.kind = ScheduleKind::OneTime { at };
            once.missed_policy = MissedPolicy::RunOnce;
            db.upsert_schedule(&once).expect("schedule");
            let works = Arc::new(Starter(false.into()));
            let starter: Arc<dyn RunStarter> = works.clone();
            let scheduler = Scheduler::new(Arc::clone(&db));
            for minute in &failed {
                scheduler.tick_once(&starter, at + minutes(*minute)).await;
            }
            let saved = || db.get_schedule("once").expect("read").expect("one");
            if held {
                let window = CheckWindow {
                    grace: minutes(5),
                    continuous: true,
                };
                scheduler
                    .tick_schedules(&starter, at + minutes(5), window, &mut 0)
                    .await;
                assert!(saved().deferred_slot.is_some());
            }
            // Orchevia was closed, or the computer slept.
            works.0.store(true, std::sync::atomic::Ordering::SeqCst);
            let slept = CheckWindow {
                grace: minutes(5),
                continuous: false,
            };
            let later = at + minutes(300);
            Scheduler::new(Arc::clone(&db))
                .tick(&starter, later, slept)
                .await;
            let after = saved();
            assert_eq!(after.last_run_at.is_some(), starts, "{failed:?}");
            assert_eq!(after.enabled, starts, "{failed:?}");
            if !starts {
                // The card says why, and turning it on again starts it.
                assert_eq!(
                    after.last_status.as_deref(),
                    Some("failed to start: The folder of the workflow is gone.")
                );
                let mut on = after;
                on.enabled = true;
                save_schedule(&db, &on, later).expect("on again");
                scheduler.tick_once(&starter, later).await;
                assert!(saved().last_run_at.is_some());
            }
            assert_eq!(db.get_setting(&trying_key("once")).expect("read"), None);
        }
    }

    #[tokio::test]
    async fn schedules_and_watchers_go_on_after_the_clock_is_set_back() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("time");
        let ahead = now + chrono::Duration::days(300);
        db.upsert_schedule(&due_schedule("ahead", "wf", ahead))
            .expect("schedule");
        let starter: Arc<dyn RunStarter> = noting(&db, "nothing");
        let window =
            crate::schedule::check_window(Some(ahead), std::time::Duration::from_secs(60), now);
        let scheduler = Scheduler::new(Arc::clone(&db));
        scheduler.tick(&starter, now, window).await;
        let planned = db.get_schedule("ahead").expect("read").expect("one");
        assert_eq!(
            planned.next_run_at,
            Some(now + chrono::Duration::minutes(15))
        );
        let watcher: Watcher = serde_json::from_value(serde_json::json!({
            "id": "w", "name": "W", "workflowId": "wf", "kind": "prUpdated",
            "repoDir": "/repo", "prNumber": 7, "enabled": true,
            "checkIntervalSecs": 900, "lastCheckedAt": ahead
        }))
        .expect("watcher");
        assert!(watcher.poll_due(now));
        assert_eq!(
            next_wait_for(&[], &[watcher], now).as_secs(),
            DUE_RECHECK_SECS
        );
    }

    #[tokio::test]
    async fn a_slot_waits_while_its_workspace_folder_is_busy() {
        struct Busy;
        impl RunStarter for Busy {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                _inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                Err(format!(
                    "'Due' {}. Let it finish.",
                    crate::engine::WORKSPACE_BUSY
                ))
            }
        }
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        let slot = Utc::now();
        db.upsert_schedule(&due_schedule("busy", &wf.id, slot))
            .expect("schedule");
        let refused: Arc<dyn RunStarter> = Arc::new(Busy);
        Scheduler::new(Arc::clone(&db))
            .tick_once(&refused, slot)
            .await;
        let saved = db.get_schedule("busy").expect("get").expect("exists");
        // The slot is kept for the next check, not spent as a failure.
        assert_eq!(saved.deferred_slot, Some(slot));
        assert_eq!(
            saved.last_status.as_deref(),
            Some("deferred: a run is still open in its workspace folder")
        );
        assert!(db
            .list_notifications(10, false)
            .expect("notes")
            .iter()
            .all(|n| n.kind != "schedule-failed"));
    }

    #[tokio::test]
    async fn a_slot_refused_while_an_update_installs_runs_after_the_restart() {
        struct Updating;
        impl RunStarter for Updating {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                _inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                Err(crate::engine::UPDATE_INSTALLING.into())
            }
        }
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        let slot = Utc::now();
        db.upsert_schedule(&due_schedule("update", &wf.id, slot))
            .expect("schedule");
        let refused: Arc<dyn RunStarter> = Arc::new(Updating);
        Scheduler::new(Arc::clone(&db))
            .tick_once(&refused, slot)
            .await;
        let saved = db.get_schedule("update").expect("get").expect("exists");
        assert_eq!(saved.next_run_at, Some(slot));
        assert_eq!(saved.deferred_slot, Some(slot));
        assert_eq!(
            saved.last_status.as_deref(),
            Some("deferred: an update is installing")
        );
        assert!(db
            .list_notifications(10, false)
            .expect("notifications")
            .iter()
            .all(|n| n.kind != "schedule-failed"));
        // After the restart, the same slot starts.
        let recorder = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = recorder.clone();
        Scheduler::new(Arc::clone(&db))
            .tick_once(&starter, slot + chrono::Duration::seconds(40))
            .await;
        assert_eq!(recorder.inputs.lock().expect("inputs").len(), 1);
        assert!(db.list_notifications(10, false).unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_held_back_slot_runs_when_capacity_frees_however_late() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        for id in ["manual-one", "manual-two"] {
            db.create_run(id, &wf.id, &HashMap::new()).expect("run");
        }
        let slot = Utc::now();
        db.upsert_schedule(&due_schedule("held", &wf.id, slot))
            .expect("schedule");
        let recorder = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = recorder.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        // Ten minutes of 30-second checks while both run slots are taken:
        // far beyond the default grace, yet the slot is never "missed".
        for step in 0..=20 {
            let now = slot + chrono::Duration::seconds(30 * step);
            let window = crate::schedule::check_window(
                Some(now - chrono::Duration::seconds(30)),
                std::time::Duration::from_secs(30),
                now,
            );
            scheduler.tick(&starter, now, window).await;
        }
        let saved = db.get_schedule("held").expect("get").expect("exists");
        assert_eq!(saved.deferred_slot, Some(slot));
        assert_eq!(saved.next_run_at, Some(slot));
        assert!(recorder.inputs.lock().expect("rows").is_empty());
        for id in ["manual-one", "manual-two"] {
            db.finish_run(id, crate::db::RunStatus::Succeeded)
                .expect("finish");
        }
        let later = slot + chrono::Duration::minutes(11);
        scheduler.tick_once(&starter, later).await;
        assert_eq!(recorder.inputs.lock().expect("rows").len(), 1);
        let saved = db.get_schedule("held").expect("get").expect("exists");
        assert_eq!(saved.deferred_slot, None);
        assert!(saved.next_run_at.is_some_and(|next| next > later));
        assert_eq!(saved.last_run_at, Some(later));
    }

    #[tokio::test]
    async fn a_held_back_slot_follows_the_policy_after_quit_or_sleep() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        let slot = Utc::now() - chrono::Duration::days(3);
        let mut held = due_schedule("held", &wf.id, slot);
        held.deferred_slot = Some(slot);
        db.upsert_schedule(&held).expect("schedule");
        let recorder = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = recorder.clone();
        // First check after a relaunch (or after the computer slept).
        let now = Utc::now();
        let window = crate::schedule::check_window(None, std::time::Duration::ZERO, now);
        assert!(!window.continuous);
        Scheduler::new(Arc::clone(&db))
            .tick(&starter, now, window)
            .await;
        assert!(
            recorder.inputs.lock().expect("rows").is_empty(),
            "Skip skips it"
        );
        let saved = db.get_schedule("held").expect("get").expect("exists");
        assert_eq!(saved.deferred_slot, None);
        assert!(saved
            .last_status
            .as_deref()
            .is_some_and(|status| status.starts_with("skipped:")));
    }

    #[tokio::test]
    async fn a_blocked_schedule_notifies_once_and_moves_on() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let mut schedule = due_schedule("orphan", "deleted-workflow", Utc::now());
        schedule.missed_policy = MissedPolicy::RunOnce;
        let slot = schedule.next_run_at.expect("slot");
        db.upsert_schedule(&schedule).expect("schedule");
        let starter: Arc<dyn RunStarter> = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let scheduler = Scheduler::new(Arc::clone(&db));
        for minutes in [0, 1, 16, 31] {
            scheduler
                .tick_once(&starter, slot + chrono::Duration::minutes(minutes))
                .await;
        }
        let saved = db.get_schedule("orphan").expect("get").expect("exists");
        assert!(saved
            .last_status
            .as_deref()
            .is_some_and(|status| status.starts_with("blocked:")));
        assert!(saved.next_run_at.is_some_and(|next| next > slot));
        let blocked = db
            .list_notifications(50, false)
            .expect("notes")
            .into_iter()
            .filter(|n| n.kind == "schedule-blocked")
            .count();
        assert_eq!(blocked, 1);
    }

    #[tokio::test]
    async fn a_save_racing_a_started_run_keeps_the_run_recorded() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let slot = Utc::now();
        let before = due_schedule("raced", "wf", slot);
        // The user renamed the schedule after the tick read it.
        let mut renamed = before.clone();
        renamed.name = "Renamed".into();
        db.upsert_schedule(&renamed).expect("schedule");
        let mut after = before.clone();
        after.last_run_at = Some(slot);
        after.last_status = Some("started run-1".into());
        after.next_run_at = Some(slot + chrono::Duration::minutes(15));
        Scheduler::new(Arc::clone(&db)).record_schedule(&before, &after, true);
        let saved = db.get_schedule("raced").expect("get").expect("exists");
        assert_eq!(saved.name, "Renamed");
        assert_eq!(saved.last_run_at, Some(slot));
        assert_eq!(
            saved.next_run_at, after.next_run_at,
            "the slot is not run twice"
        );
    }

    #[test]
    fn saving_a_stale_copy_keeps_what_the_scheduler_recorded() {
        let db = SqliteDb::open_in_memory().expect("db");
        db.upsert_workflow(&Workflow::new("wf", "Workflow"))
            .expect("workflow");
        let slot = Utc::now();
        let form = due_schedule("edit", "wf", slot);
        db.upsert_schedule(&form).expect("schedule");
        // The scheduler ran the slot after the editor opened.
        let mut ran = form.clone();
        ran.last_run_at = Some(slot);
        ran.last_status = Some("started run-1".into());
        ran.next_run_at = Some(slot + chrono::Duration::minutes(15));
        assert!(db.record_schedule_check(&form, &ran).expect("record"));
        let mut renamed = form.clone();
        renamed.name = "Renamed".into();
        let saved = save_schedule(&db, &renamed, slot).expect("save");
        assert_eq!(saved.name, "Renamed");
        assert_eq!(
            saved.next_run_at, ran.next_run_at,
            "the used slot stays used"
        );
        assert_eq!(saved.last_run_at, Some(slot));
        assert_eq!(db.get_schedule("edit").expect("get"), Some(saved));
        let mut invalid = renamed.clone();
        invalid.kind = ScheduleKind::Interval { every_secs: 5 };
        assert_eq!(
            save_schedule(&db, &invalid, slot).err().as_deref(),
            Some("Invalid schedule: Interval must be 60 s – 30 days.")
        );
    }

    #[test]
    fn a_spent_one_time_schedule_cannot_be_turned_back_on() {
        let db = SqliteDb::open_in_memory().expect("db");
        db.upsert_workflow(&Workflow::new("wf", "Workflow"))
            .expect("workflow");
        let at = Utc::now() - chrono::Duration::hours(1);
        let mut once = due_schedule("once", "wf", at);
        once.kind = ScheduleKind::OneTime { at };
        once.enabled = false;
        once.last_run_at = Some(at);
        db.upsert_schedule(&once).expect("schedule");
        let mut resumed = once.clone();
        resumed.enabled = true;
        assert_eq!(
            save_schedule(&db, &resumed, Utc::now()).err().as_deref(),
            Some("This one-time schedule already ran. Pick a new time to run it again.")
        );
        // A new time arms it again.
        let later = Utc::now() + chrono::Duration::hours(1);
        resumed.kind = ScheduleKind::OneTime { at: later };
        let saved = save_schedule(&db, &resumed, Utc::now()).expect("rearmed");
        assert_eq!(saved.next_run_at, Some(later));
        // Never ran, time long gone, Skip policy.
        let mut stale = due_schedule("stale", "wf", at);
        stale.kind = ScheduleKind::OneTime { at };
        assert_eq!(
            save_schedule(&db, &stale, Utc::now()).err().as_deref(),
            Some("This one-time schedule's time has passed. Pick a new time.")
        );
        // Held back past its time while enabled: a rename still saves, and
        // the held-back run is kept.
        let mut held = stale.clone();
        held.id = "held".into();
        held.deferred_slot = Some(at);
        db.upsert_schedule(&held).expect("held");
        let mut renamed = held.clone();
        renamed.name = "Renamed".into();
        let saved = save_schedule(&db, &renamed, Utc::now()).expect("rename");
        assert_eq!(saved.deferred_slot, Some(at));
    }

    #[tokio::test]
    async fn manual_runs_are_recorded_without_overwriting_the_row() {
        let db = SqliteDb::open_in_memory().expect("db");
        let slot = Utc::now();
        let mut stored = due_schedule("manual", "wf", slot);
        stored.deferred_slot = Some(slot);
        db.upsert_schedule(&stored).expect("schedule");
        let now = slot + chrono::Duration::seconds(5);
        record_manual_run(&db, "manual", "run-9", now).expect("record");
        let saved = db.get_schedule("manual").expect("get").expect("exists");
        assert_eq!(saved.last_status.as_deref(), Some("manually started run-9"));
        // The manual run serves the held-back slot: no automatic repeat.
        assert_eq!(saved.deferred_slot, None);
        assert!(saved.next_run_at.is_some_and(|next| next > now));
        assert!(record_manual_run(&db, "missing", "run-1", now).is_ok());
    }

    #[tokio::test]
    async fn deleting_a_schedule_during_start_does_not_resurrect_it() {
        use crate::schedule::{MissedPolicy, Schedule, ScheduleKind};
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        db.upsert_workflow(&sample_workflow()).expect("workflow");
        let now = Utc::now();
        db.upsert_schedule(&Schedule {
            approved_risks: Vec::new(),
            id: "delete-me".into(),
            name: "Once".into(),
            workflow_id: sample_workflow().id,
            inputs: Default::default(),
            kind: ScheduleKind::OneTime { at: now },
            timezone: "utc".into(),
            enabled: true,
            trusted: true,
            missed_policy: MissedPolicy::RunOnce,
            last_run_at: None,
            next_run_at: Some(now),
            last_status: None,
            deferred_slot: None,
        })
        .expect("schedule");
        struct DeleteStarter(Arc<SqliteDb>);
        impl RunStarter for DeleteStarter {
            fn start_workflow_run(
                &self,
                _: &str,
                _: &HashMap<String, String>,
            ) -> Result<String, String> {
                self.0.delete_schedule("delete-me").expect("delete");
                Ok("accepted-run".into())
            }
        }
        let starter: Arc<dyn RunStarter> = Arc::new(DeleteStarter(Arc::clone(&db)));
        Scheduler::new(Arc::clone(&db))
            .tick_once(&starter, now)
            .await;
        assert!(db.get_schedule("delete-me").expect("get").is_none());
    }

    #[test]
    fn a_second_choice_works_in_the_watched_folder_too() {
        let _guard = crate::github::gh_bin_test_lock();
        let (dir, db, watcher) = setup(false);
        std::env::remove_var("ORCHEVIA_GH_BIN");
        let other = tempfile::tempdir().expect("other");
        let (here, there) = (dir.path().to_str(), other.path().to_str());
        let save = |id: &str, mode: &str, folder: Option<&str>, second: Option<&str>| {
            let profile = serde_json::json!({
                "id": id, "name": id, "adapter": "claude",
                "workingDirMode": mode, "workingDir": folder, "secondChoice": second,
            });
            db.upsert_agent_profile(&serde_json::from_value(profile).expect("profile"))
                .expect("saved");
        };
        let mut wf = db.get_workflow("wf").expect("get").expect("wf").definition;
        // Other steps have a folder of their own, which is not asked here.
        wf.nodes.truncate(2);
        wf.nodes[1].kind = crate::workflow::NodeKind::Agent;
        wf.nodes[1].config.agent_profile_id = Some("first".into());
        let mut check = |step: Option<&str>, workflow: Option<&str>| {
            wf.nodes[1].config.working_dir = step.map(str::to_string);
            wf.defaults = Some(crate::workflow::WorkflowDefaults {
                repo_dir: workflow.map(str::to_string),
                ..Default::default()
            });
            validate_watcher_definition(&db, &wf, &watcher).is_ok()
        };
        save("second", "profile", there, None);
        save("first", "node", None, None);
        assert!(check(here, None));
        save("first", "node", None, Some("second"));
        assert!(!check(here, None));
        save("second", "profile", here, None);
        assert!(check(here, None));
        // The first one stays in its own folder, the second one takes that of
        // the step, or that of the workflow when the step has none.
        save("second", "node", None, None);
        save("first", "profile", here, Some("second"));
        assert!(check(here, None));
        assert!(!check(there, None));
        assert!(!check(None, there));
        // The first one works in the folder of the workflow as well.
        save("first", "node", None, None);
        assert!(!check(None, there));
        assert!(check(None, here));
        assert!(check(here, there));
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_workflow_pointing_to_another_repository_is_not_dispatched() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, watcher) = setup(true);
        let other = tempfile::tempdir().expect("other repo");
        let mut wf = db.get_workflow("wf").expect("get").expect("wf").definition;
        wf.nodes[1].config.working_dir = Some(other.path().to_string_lossy().into_owned());
        db.upsert_workflow(&wf).expect("update");
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let notes = Scheduler::new(Arc::clone(&db))
            .tick_once(&starter, Utc::now())
            .await;
        assert!(concrete.inputs.lock().expect("inputs").is_empty());
        assert!(
            notes
                .iter()
                .any(|note| note.contains("works in another folder")),
            "{notes:?}"
        );
        assert!(Scheduler::new(db)
            .known_shas(&watcher)
            .expect("known")
            .is_empty());
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn manual_runs_started_during_github_poll_reduce_the_dispatch_budget() {
        let _guard = crate::github::gh_bin_test_lock();
        let (dir, db, mut watcher) = setup(false);
        watcher.kind = WatcherKind::PrUpdated;
        watcher.pr_number = Some(7);
        db.upsert_watcher(&watcher).expect("watcher");
        let script = dir.path().join("gh");
        let marker = dir.path().join("started");
        std::fs::write(
            &script,
            r#"#!/bin/sh
if [ "$1" = "auth" ]; then echo 'Logged in to github.com account alice (keyring)'
else
  touch "$(dirname "$0")/started"; sleep 0.3
  echo '{"number":7,"headRefOid":"a"}'
fi
"#,
        )
        .expect("script");
        let mut manual_wf = sample_workflow();
        manual_wf.id = "manual-workflow".into();
        db.upsert_workflow(&manual_wf).expect("workflow");
        let manual_db = Arc::clone(&db);
        let insert = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while !marker.exists() && std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            assert!(marker.exists());
            for id in ["manual-one", "manual-two"] {
                manual_db
                    .create_run(id, "manual-workflow", &HashMap::new())
                    .expect("run");
            }
        });
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        Scheduler::new(db).tick_once(&starter, Utc::now()).await;
        insert.join().expect("manual runs");
        assert!(concrete.inputs.lock().expect("inputs").is_empty());
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn pr_scoped_watchers_recheck_saved_scope_after_slow_github_reads() {
        let _guard = crate::github::gh_bin_test_lock();
        for kind in [WatcherKind::PrUpdated, WatcherKind::Feedback] {
            let (dir, db, mut watcher) = setup(false);
            watcher.kind = kind;
            watcher.pr_number = Some(7);
            db.upsert_watcher(&watcher).expect("watcher");
            let script = dir.path().join("gh");
            let marker = dir.path().join("started");
            std::fs::write(
                &script,
                r#"#!/bin/sh
if [ "$1" = "auth" ]; then
  echo 'Logged in to github.com account alice (keyring)'
elif [ "$1" = "api" ]; then
  echo '{"who":"bob","body":"please fix","at":"2026-03-04T09:30:00Z"}'
else
  touch "$(dirname "$0")/started"
  sleep 0.3
  echo '{"number":7,"headRefOid":"a"}'
fi
"#,
            )
            .expect("script");
            let editing_db = Arc::clone(&db);
            let mut changed = watcher;
            if kind == WatcherKind::PrUpdated {
                changed.enabled = false;
            } else {
                changed.repo_dir = "/different-repository".into();
            }
            let edit = std::thread::spawn(move || {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while !marker.exists() && std::time::Instant::now() < deadline {
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                assert!(
                    marker.exists(),
                    "GitHub query must start before editing scope"
                );
                editing_db.upsert_watcher(&changed).expect("edit");
            });
            let concrete = Arc::new(Recorder {
                inputs: Mutex::new(vec![]),
                fail_number: None,
            });
            let starter: Arc<dyn RunStarter> = concrete.clone();
            Scheduler::new(db).tick_once(&starter, Utc::now()).await;
            edit.join().expect("edit finished");
            assert!(
                concrete.inputs.lock().expect("inputs").is_empty(),
                "{kind:?} must honor changes made during the GitHub read"
            );
        }
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[test]
    fn literal_condition_right_operand_does_not_consume_a_pr() {
        use crate::workflow::{
            ConditionClause, ConditionConfig, ConditionLogic, ConditionOp, NodeKind,
        };
        let mut wf = sample_workflow();
        wf.nodes[1].kind = NodeKind::Condition;
        wf.nodes[1].config.args.clear();
        wf.nodes[1].config.condition = Some(ConditionConfig {
            logic: ConditionLogic::And,
            clauses: vec![ConditionClause {
                left: "workflow.name".into(),
                op: ConditionOp::Equals,
                right: "input.prNumber".into(),
                variable: false,
            }],
        });
        assert!(!workflow_consumes_pr_number(&wf));
        wf.nodes[1]
            .config
            .condition
            .as_mut()
            .expect("condition")
            .clauses[0]
            .right = "{{input.prNumber}}".into();
        assert!(
            !workflow_consumes_pr_number(&wf),
            "right operands remain literal even with template syntax"
        );
        let condition = wf.nodes[1].config.condition.as_mut().expect("condition");
        condition.clauses[0].variable = true;
        assert!(workflow_consumes_pr_number(&wf));
    }

    #[test]
    fn pr_consumption_includes_mcp_templates_but_excludes_escaped_literals() {
        let mut wf = sample_workflow();
        wf.nodes[1].config.args = vec![r"\{{input.prNumber}}".into()];
        assert!(
            !workflow_consumes_pr_number(&wf),
            "escaped text is not a consumed PR input"
        );
        wf.nodes[1].config.args.clear();
        wf.nodes[1].kind = crate::workflow::NodeKind::Mcp;
        wf.nodes[1].config.mcp_args =
            Some(HashMap::from([("pr".into(), "{{input.prNumber}}".into())]));
        assert!(workflow_consumes_pr_number(&wf));
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_watcher_waits_when_a_start_is_only_held_up() {
        struct Refusing(&'static str);
        impl RunStarter for Refusing {
            fn start_workflow_run(
                &self,
                _workflow_id: &str,
                _inputs: &HashMap<String, String>,
            ) -> Result<String, String> {
                Err(self.0.into())
            }
        }
        for (refusal, status) in [
            (
                crate::engine::STARTS_BUSY,
                "waiting: another run is starting",
            ),
            (
                crate::engine::UPDATE_INSTALLING,
                "waiting: an update is installing",
            ),
        ] {
            let _guard = crate::github::gh_bin_test_lock();
            let (_dir, db, watcher) = setup(true);
            let starter: Arc<dyn RunStarter> = Arc::new(Refusing(refusal));
            let scheduler = Scheduler::new(Arc::clone(&db));
            scheduler.tick_once(&starter, Utc::now()).await;
            std::env::remove_var("ORCHEVIA_GH_BIN");
            drop(_guard);
            let saved = db.get_watcher(&watcher.id).expect("get").expect("exists");
            assert_eq!(saved.last_result.as_deref(), Some(status));
            // Still due, so it looks again soon, and nobody is alarmed.
            assert_eq!(saved.last_checked_at, watcher.last_checked_at);
            assert_eq!(
                scheduler.next_wait(Utc::now()),
                std::time::Duration::from_secs(DUE_RECHECK_SECS)
            );
            assert!(db
                .list_notifications(10, false)
                .expect("notes")
                .iter()
                .all(|n| n.kind != "watcher-error"));
        }
    }

    #[test]
    fn local_schedules_follow_the_computer_to_another_zone() {
        let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
        let wf = sample_workflow();
        db.upsert_workflow(&wf).expect("wf");
        let now = Utc::now();
        // Planned in the zone before, so not on the minute of the schedule.
        let old = now + chrono::Duration::minutes(3);
        let kind = ScheduleKind::Daily {
            hour: 9,
            minute: 30,
        };
        let save = |id: &str, kind: &ScheduleKind, zone: &str| {
            let mut schedule = due_schedule(id, &wf.id, old);
            schedule.kind = kind.clone();
            schedule.timezone = zone.into();
            db.upsert_schedule(&schedule).expect("schedule");
        };
        save("fixed", &kind, "Europe/Brussels");
        let every = ScheduleKind::Interval { every_secs: 86_400 };
        let slot = |id: &str| db.get_schedule(id).expect("get").expect("row").next_run_at;
        let scheduler = Scheduler::new(Arc::clone(&db));

        // An older version may have planned these before the computer moved, so
        // the first check looks at them too.
        for zone in ["Europe/Brussels", "America/New_York"] {
            save("local", &kind, "local");
            save("every", &every, "local");
            scheduler.follow_zone(zone, now);
            let planned = |kind| crate::schedule::next_run(kind, "local", now);
            assert_eq!(slot("local"), planned(&kind), "{zone}");
            assert_eq!(slot("every"), planned(&every), "{zone}");
            assert_eq!(slot("fixed"), Some(old));
        }
        // In the same zone nothing is planned again.
        save("local", &kind, "local");
        scheduler.follow_zone("America/New_York", now);
        assert_eq!(slot("local"), Some(old));
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn automation_inputs_keep_watcher_values_under_trigger_fields() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, watcher) = setup(true);
        let mut wf = db
            .get_workflow("wf")
            .expect("get")
            .expect("workflow")
            .definition;
        wf.inputs = serde_json::from_value(serde_json::json!([
            {"name":"prNumber", "required":true},
            {"name":"prHeadSha", "required":true},
            {"name":"repoDir", "required":true},
            {"name":"topic", "required":true}
        ]))
        .expect("inputs");
        db.upsert_workflow(&wf).expect("workflow");
        let missing = validate_watcher_workflow(&db, &watcher);
        let mut raw = serde_json::to_value(&watcher).expect("encode");
        raw["inputs"] = serde_json::json!({"prNumber":"bad","repoDir":"bad","topic":"Review","prHeadSha":"bad","watcherKind":"bad","removed":"bad"});
        let watcher: Watcher = serde_json::from_value(raw).expect("watcher");
        db.upsert_watcher(&watcher).expect("save");
        let valid = validate_watcher_workflow(&db, &watcher);
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        Scheduler::new(db).tick_once(&starter, Utc::now()).await;
        std::env::remove_var("ORCHEVIA_GH_BIN");
        drop(_guard);
        assert!(missing
            .expect_err("missing required input")
            .contains("topic"));
        valid.expect("PR fields come from trigger");
        let rows = concrete.inputs.lock().expect("rows");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["prNumber"], "1");
        assert_eq!(rows[0]["prHeadSha"], "a");
        assert_eq!(rows[0]["repoDir"], watcher.repo_dir);
        assert_eq!(rows[0]["watcherKind"], "ReviewRequested");
        assert_eq!(rows[0]["topic"], "Review");
        assert!(!rows[0].contains_key("removed"));
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn requested_reviews_are_scoped_bounded_and_initially_eligible() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, _) = setup(true);
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(db);
        let now = Utc::now();
        scheduler.tick_once(&starter, now).await;
        let first = concrete.inputs.lock().expect("rows").clone();
        assert_eq!(first.len(), 2, "two-run budget applies to watcher dispatch");
        assert_eq!(first[0].get("prNumber").map(String::as_str), Some("1"));
        assert_eq!(
            first[0].get("automationId").map(String::as_str),
            Some("requested")
        );
        scheduler
            .tick_once(&starter, now + chrono::Duration::minutes(5))
            .await;
        let rows = concrete.inputs.lock().expect("rows");
        assert_eq!(
            rows.len(),
            3,
            "deferred PR remains eligible; handled SHAs do not refire"
        );
        assert_eq!(rows[2].get("prNumber").map(String::as_str), Some("3"));
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn repository_scanner_dispatches_once_for_the_batch() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, _) = setup(false);
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: None,
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(db);
        scheduler.tick_once(&starter, Utc::now()).await;
        let rows = concrete.inputs.lock().expect("rows");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get("prNumbers").map(String::as_str), Some("1,2,3"));
        assert!(!rows[0].contains_key("prNumber"));
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn partial_dispatch_failure_retains_successful_revision() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, watcher) = setup(true);
        let concrete = Arc::new(Recorder {
            inputs: Mutex::new(vec![]),
            fail_number: Some("2".into()),
        });
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(db);
        scheduler.tick_once(&starter, Utc::now()).await;
        assert_eq!(
            scheduler
                .known_shas(&watcher)
                .expect("known")
                .get(&1)
                .map(String::as_str),
            Some("a")
        );
        assert!(!scheduler
            .known_shas(&watcher)
            .expect("known")
            .contains_key(&2));
        std::env::remove_var("ORCHEVIA_GH_BIN");
    }

    /// Notes the event of each run that it starts, and then the disk is full.
    struct Noting {
        db: Arc<SqliteDb>,
        started: Mutex<Vec<String>>,
        refuses: &'static str,
    }

    impl RunStarter for Noting {
        fn start_workflow_run(
            &self,
            _: &str,
            _: &HashMap<String, String>,
        ) -> Result<String, String> {
            Err("Only for an event.".into())
        }

        fn start_event_run(
            &self,
            workflow: &str,
            inputs: &HashMap<String, String>,
            event: &StartEvent,
        ) -> Result<String, String> {
            let event = event.id.as_str();
            self.db.create_run(event, workflow, inputs).expect("run");
            self.db.note_event(event, event);
            self.db
                .finish_run(event, crate::db::RunStatus::Succeeded)
                .expect("done");
            self.db.refuse_settings(self.refuses);
            self.started.lock().expect("runs").push(event.into());
            Ok(event.into())
        }
    }

    fn noting(db: &Arc<SqliteDb>, refuses: &'static str) -> Arc<Noting> {
        Arc::new(Noting {
            db: Arc::clone(db),
            started: Mutex::default(),
            refuses,
        })
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_revision_that_was_recovered_does_not_start_again() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, mut watcher) = setup(true);
        // The app ended before the watcher's own row knew the newest one.
        watcher.pr_number = Some(1);
        watcher.last_head_sha = Some("older".into());
        db.upsert_watcher(&watcher).expect("watcher");
        let key = watcher_setting_key(&watcher, "shas");
        db.set_setting(&key, r#"{"1":"a"}"#).expect("known");
        let concrete = noting(&db, "nothing");
        let starter: Arc<dyn RunStarter> = concrete.clone();
        Scheduler::new(db).tick_once(&starter, Utc::now()).await;
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert!(concrete.started.lock().expect("runs").is_empty());
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_run_that_could_not_be_noted_does_not_start_again() {
        let _guard = crate::github::gh_bin_test_lock();
        let (_dir, db, mut watcher) = setup(true);
        watcher.pr_number = Some(1);
        db.upsert_watcher(&watcher).expect("watcher");
        let concrete = noting(&db, "handled");
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        let now = Utc::now();
        let minutes = chrono::Duration::minutes;
        let first = scheduler.tick_once(&starter, now).await;
        let full = scheduler.tick_once(&starter, now + minutes(5)).await;
        // Nothing is noted by half.
        let known = scheduler.known_shas(&watcher).expect("known");
        db.refuse_settings("nothing");
        let later = scheduler.tick_once(&starter, now + minutes(10)).await;
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert!(first[0].contains("could not note it"), "{first:?}");
        assert!(known.is_empty(), "{known:?}");
        assert!(full.is_empty() && later.is_empty(), "{full:?} {later:?}");
        assert_eq!(concrete.started.lock().expect("runs").len(), 1);
        let known = scheduler.known_shas(&watcher).expect("known");
        assert_eq!(known.get(&1).map(String::as_str), Some("a"));
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn feedback_of_the_second_of_the_last_check_is_not_lost() {
        let _guard = crate::github::gh_bin_test_lock();
        let now: DateTime<Utc> = "2026-03-04T10:00:00.300Z".parse().expect("now");
        let (dir, db) = watched_pull_request(now);
        let gh = |comments: &str| gh_says(&dir, "stable", "", comments);
        let said = |id: &str, body: &str| said(id, "bob", "2026-03-04T10:00:00Z", body);
        let concrete = noting(&db, "nothing");
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        let mut counts = Vec::new();
        for (minutes, comments) in [
            (0, String::new()),
            // Written in the same second, after the check had looked.
            (5, said("IC_1", "Please fix")),
            (10, said("IC_1", "Please fix this, too")),
            (
                15,
                format!("{}{}", said("IC_1", "Please"), said("IC_2", "Second")),
            ),
        ] {
            gh(&comments);
            let at = now + chrono::Duration::minutes(minutes);
            scheduler.tick_once(&starter, at).await;
            counts.push(concrete.started.lock().expect("runs").len());
        }
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert_eq!(counts, [0, 1, 1, 1]);
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn a_lot_of_feedback_starts_one_run_only() {
        let _guard = crate::github::gh_bin_test_lock();
        let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("now");
        let (dir, db) = watched_pull_request(now);
        let many = |from: usize, to: usize, time: &str| -> String {
            (from..to)
                .map(|n| said(&format!("IC_{n}"), "bob", time, "Please fix"))
                .collect()
        };
        // The clock of GitHub is a little ahead.
        let first = many(0, 700, "2026-03-04T10:00:30Z");
        let second = first.clone() + &many(700, 701, "2026-03-04T10:04:00Z");
        let third = second.clone() + &many(701, 702, "2026-03-04T10:30:00Z");
        let watcher = db.list_watchers().expect("watchers").remove(0);
        let concrete = noting(&db, "nothing");
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        let mut counts = Vec::new();
        for (minutes, comments) in [
            (0, &first),
            (5, &second),
            (10, &second),
            (15, &second),
            (35, &third),
            (40, &third),
        ] {
            gh_says(&dir, "stable", "", comments);
            let at = now + chrono::Duration::minutes(minutes);
            scheduler.tick_once(&starter, at).await;
            counts.push(concrete.started.lock().expect("runs").len());
        }
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert_eq!(counts, [1, 2, 2, 2, 3, 3]);
        // What cannot show up again is forgotten one day.
        let handled = scheduler.handled_comments(&watcher).expect("handled");
        assert_eq!(handled.len(), MAX_HANDLED + 1);
        assert_eq!(handled.last().map(String::as_str), Some("IC_701"));
    }

    /// A watcher for the feedback of pull request 7. It looked an hour ago.
    fn watched_pull_request(now: DateTime<Utc>) -> (tempfile::TempDir, Arc<SqliteDb>) {
        let (dir, db, mut watcher) = setup(true);
        watcher.kind = crate::schedule::WatcherKind::Feedback;
        watcher.pr_number = Some(7);
        watcher.last_head_sha = Some("stable".into());
        watcher.last_checked_at = Some(now - chrono::Duration::hours(1));
        watcher.last_result = Some("quiet".into());
        db.upsert_watcher(&watcher).expect("watcher");
        db.set_setting(&watcher_setting_key(&watcher, "shas"), r#"{"7":"stable"}"#)
            .expect("known");
        (dir, db)
    }

    /// A `gh` for one pull request, with the lines of its reviews and of the
    /// comments below it.
    fn gh_says(dir: &tempfile::TempDir, commit: &str, reviews: &str, below: &str) {
        let text = format!(
            r#"#!/bin/sh
if [ "$1" = "auth" ]; then
  echo 'Logged in to github.com account alice (keyring)'
elif [ "$1" = "api" ]; then
  case "$*" in *"reviews(first"*) printf '%s' '{reviews}' ;; *) printf '%s' '{below}' ;; esac
else
  echo '{{"number":7,"headRefOid":"{commit}"}}'
fi
"#
        );
        std::fs::write(dir.path().join("gh"), text).expect("script");
    }

    fn said(id: &str, who: &str, at: &str, body: &str) -> String {
        format!(
            r#"{{"id":"{id}","who":"{who}","at":"{at}","file":"a.ts","line":3,"body":"{body}"}}"#
        ) + "\n"
    }

    #[tokio::test]
    #[allow(clippy::await_holding_lock)]
    async fn only_new_feedback_of_others_starts_a_run() {
        let _guard = crate::github::gh_bin_test_lock();
        let now: DateTime<Utc> = "2026-03-04T10:00:00Z".parse().expect("now");
        let (dir, db) = watched_pull_request(now);
        let concrete = noting(&db, "nothing");
        let starter: Arc<dyn RunStarter> = concrete.clone();
        let scheduler = Scheduler::new(Arc::clone(&db));
        // Before 1.3.1 comments on lines were not seen, so nothing is noted
        // about these.
        let old = said("PRRC_1", "bob", "2026-03-04T08:00:00Z", "Rename this")
            + &said("PRRC_2", "carol", "2026-03-03T08:00:00Z", "Why?");
        let mine = said("PRRC_3", "alice", "2026-03-04T10:01:00Z", "I will")
            + &said(
                "PRRC_4",
                "helper",
                "2026-03-04T10:01:00Z",
                "Found one … posted by Orchevia",
            );
        let new = said("PRRC_5", "bob", "2026-03-04T10:12:00Z", "Can be empty");
        let mut counts = Vec::new();
        for (minutes, commit, reviews) in [
            (0, "stable", old.clone()),
            (5, "stable", format!("{old}{mine}")),
            // Somebody pushed, and nobody said anything.
            (10, "newer", format!("{old}{mine}")),
            (15, "newer", format!("{old}{mine}{new}")),
            (20, "newest", format!("{old}{mine}{new}")),
        ] {
            gh_says(&dir, commit, &reviews, "");
            let at = now + chrono::Duration::minutes(minutes);
            scheduler.tick_once(&starter, at).await;
            counts.push(concrete.started.lock().expect("runs").len());
        }
        std::env::remove_var("ORCHEVIA_GH_BIN");
        assert_eq!(counts, [0, 0, 0, 1, 1]);
    }
}
