//! One check of the newer watcher kinds: failed checks, new issues, folder
//! changes (v1.1.0). Reads GitHub or the disk, compares with the state in
//! SQLite (`watch.rs`) and starts runs.

use crate::github::GhRunner;
use crate::schedule::{Watcher, WatcherKind};
use crate::scheduler::{
    watcher_setting_key, workflow_consumes_input, RunStarter, Scheduler, WatcherAction,
};
use crate::watch::{
    branch_problem, full_path, opened_during, safe_value, scan_folder, shown_name, CheckState,
    FolderNotes, FolderState, FoundFile, Gets, IssueState, StartedRun, WorkSpan, MAX_CHECK_RUNS,
    MAX_WAITING, MAX_WATCHED,
};
use crate::watch_web::EntryState;
use crate::workflow::Workflow;
use chrono::{DateTime, Utc};
use serde::{de::DeserializeOwned, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

pub(crate) type Outcome = Result<(WatcherAction, String), String>;

pub(crate) fn quiet(detail: impl Into<String>) -> Outcome {
    Ok((WatcherAction::Quiet, format!("quiet: {}", detail.into())))
}

pub(crate) fn count(number: usize, one: &str, many: &str) -> String {
    format!("{number} {}", if number == 1 { one } else { many })
}

/// What a check did, in the words of the watcher card.
pub(crate) fn summary(watcher: &Watcher, runs: &[String], waiting: usize, reason: &str) -> Outcome {
    let later = if waiting == 0 {
        String::new()
    } else {
        format!(" ({waiting} more waiting)")
    };
    if runs.is_empty() {
        return Ok((
            WatcherAction::Quiet,
            format!("deferred: {waiting} waiting for a free place or for the open run to finish"),
        ));
    }
    Ok((
        WatcherAction::Trigger {
            pr_numbers: Vec::new(),
            head_shas: HashMap::new(),
            reason: reason.into(),
        },
        format!(
            "automation '{}' triggered {}{later}",
            watcher.name,
            runs.join(", ")
        ),
    ))
}

/// The watcher is another one since it began to look.
pub(crate) const CHANGED: &str =
    "This automation was changed while it looked. It looks again at the next check.";

/// The note with what waited before a pause.
const KEPT: &str = "kept";

/// An event on its way into a run.
#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Dispatch {
    /// The run of this event carries it (`RunExecution::event`).
    id: String,
    /// The state in which the event still waits.
    before: serde_json::Value,
}

/// What was found while the watcher looked for something else, or worked for
/// another workflow, is not news when it looks for this again.
pub(crate) fn forget_other_scopes(
    db: &crate::db::SqliteDb,
    watcher: &Watcher,
) -> crate::db::DbResult<()> {
    let all = format!("watcher.{}.scope.", watcher.id);
    let own = watcher_setting_key(watcher, "");
    for (rest, _) in db.settings_below(&all)? {
        let key = format!("{all}{rest}");
        let names = [".state", ".dispatch", ".kept", ".lookedAt"];
        if !key.starts_with(&own) && names.iter().any(|name| key.ends_with(name)) {
            db.replace_settings(&[], Some(&key))?;
        }
    }
    Ok(())
}

impl Scheduler {
    // -- State --------------------------------------------------------------

    /// `None` before the first check, and when the state cannot be read: the
    /// next check then records what is there instead of guessing.
    pub(crate) fn watch_state<T: DeserializeOwned>(
        &self,
        watcher: &Watcher,
    ) -> Result<Option<T>, String> {
        Ok(self
            .db
            .get_setting(&watcher_setting_key(watcher, "state"))
            .map_err(|e| e.to_string())?
            .and_then(|raw| serde_json::from_str(&raw).ok()))
    }

    pub(crate) fn save_watch_state<T: Serialize>(
        &self,
        watcher: &Watcher,
        state: &T,
    ) -> Result<(), String> {
        let raw = serde_json::to_string(state).map_err(|e| e.to_string())?;
        self.db
            .set_setting(&watcher_setting_key(watcher, "state"), &raw)
            .map_err(|e| e.to_string())
    }

    /// Forget everything: the next check only records what is there.
    pub(crate) fn forget_watch_state(&self, watcher: &Watcher) -> Result<(), String> {
        for name in ["state", "dispatch", KEPT] {
            self.db
                .delete_settings(&watcher_setting_key(watcher, name))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Begin anew after a pause: the next check records what is there. What
    /// was found before the pause and still waited for its run is put aside.
    /// `true` when there is something like that.
    pub(crate) fn start_over(&self, watcher: &Watcher) -> Result<bool, String> {
        forget_other_scopes(&self.db, watcher).map_err(|e| e.to_string())?;
        self.recover_dispatch(watcher)?;
        self.put_back(watcher)?;
        let Some(mut state) = self.watch_state::<serde_json::Value>(watcher)? else {
            let kept = self.db.get_setting(&watcher_setting_key(watcher, KEPT));
            return Ok(kept.map_err(|e| e.to_string())?.is_some());
        };
        let waiting = state["waiting"].take();
        let is_empty = |list: &serde_json::Value| {
            (list.as_array().map(Vec::is_empty))
                .or(list.as_object().map(serde_json::Map::is_empty))
                .unwrap_or(true)
        };
        // A check can have failed while others of the same commit still ran.
        let none = is_empty(&waiting) && is_empty(&state["early"]);
        // A site can take an entry away and bring it back after the pause.
        let has_known = watcher.kind == WatcherKind::NewEntry && !is_empty(&state["known"]);
        if none && !has_known {
            return self.forget_watch_state(watcher).map(|()| false);
        }
        // A folder also says which of the files it knew in an older version.
        if let (Some(seen), Some(files)) = (state["seen"].as_object_mut(), waiting.as_object()) {
            seen.retain(|path, _| files.contains_key(path));
        }
        let kept = serde_json::json!({
            "waiting": waiting,
            "early": state["early"],
            "known": state["known"],
            "seen": state["seen"],
            "arrivals": state["arrivals"],
            "validity": state["validity"],
        });
        let note = (watcher_setting_key(watcher, KEPT), kept.to_string());
        let state = watcher_setting_key(watcher, "state");
        (self.db.replace_settings(&[note], Some(&state))).map_err(|e| e.to_string())?;
        Ok(!none)
    }

    /// From now on only this counts, whatever waited before.
    pub(crate) fn start_from<T: Serialize>(
        &self,
        watcher: &Watcher,
        state: &T,
    ) -> Result<(), String> {
        let raw = serde_json::to_string(state).map_err(|e| e.to_string())?;
        let note = (watcher_setting_key(watcher, "state"), raw);
        let kept = watcher_setting_key(watcher, KEPT);
        (self.db.replace_settings(&[note], Some(&kept))).map_err(|e| e.to_string())
    }

    /// The check after a pause knows what is there: what waited before the
    /// pause waits again.
    pub(crate) fn put_back(&self, watcher: &Watcher) -> Result<(), String> {
        let key = watcher_setting_key(watcher, KEPT);
        let Some(raw) = self.db.get_setting(&key).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let kept: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
        let state = match watcher.kind {
            WatcherKind::FolderChanged => self.with_kept(watcher, &kept, FolderState::put_back),
            WatcherKind::ChecksFailed => self.with_kept(watcher, &kept, CheckState::put_back),
            WatcherKind::NewIssue => self.with_kept(watcher, &kept, IssueState::put_back),
            WatcherKind::NewEntry => self.with_kept(watcher, &kept, EntryState::put_back),
            // Each of the others has a list, the oldest first.
            _ => self.with_kept(
                watcher,
                &kept,
                |state: &mut serde_json::Value, kept: serde_json::Value| {
                    // Otherwise the numbers of the mails mean something else now.
                    if state["validity"] == kept["validity"] {
                        let mut all = kept["waiting"].as_array().cloned().unwrap_or_default();
                        for one in state["waiting"].as_array().into_iter().flatten() {
                            if !all.contains(one) {
                                all.push(one.clone());
                            }
                        }
                        state["waiting"] = all.into();
                    }
                },
            ),
        }?;
        let Some(state) = state else {
            return Ok(());
        };
        let note = (watcher_setting_key(watcher, "state"), state);
        (self.db.replace_settings(&[note], Some(&key))).map_err(|e| e.to_string())
    }

    /// The state as it is with what was put aside, or `None` before the check.
    fn with_kept<S: Serialize + DeserializeOwned, K: DeserializeOwned + Default>(
        &self,
        watcher: &Watcher,
        kept: &serde_json::Value,
        add: impl FnOnce(&mut S, K),
    ) -> Result<Option<String>, String> {
        let Some(mut state) = self.watch_state::<S>(watcher)? else {
            return Ok(None);
        };
        add(
            &mut state,
            serde_json::from_value(kept.clone()).unwrap_or_default(),
        );
        let raw = serde_json::to_string(&state).map_err(|e| e.to_string())?;
        Ok(Some(raw))
    }

    /// When a check last looked at everything. `last_checked_at` also moves
    /// when a check fails, so it cannot say which runs were accounted for.
    pub(crate) fn looked_at(&self, watcher: &Watcher) -> Result<Option<DateTime<Utc>>, String> {
        Ok(self
            .db
            .get_setting(&watcher_setting_key(watcher, "lookedAt"))
            .map_err(|e| e.to_string())?
            .and_then(|raw| raw.parse().ok()))
    }

    pub(crate) fn save_looked_at(
        &self,
        watcher: &Watcher,
        now: DateTime<Utc>,
    ) -> Result<(), String> {
        self.db
            .set_setting(&watcher_setting_key(watcher, "lookedAt"), &now.to_rfc3339())
            .map_err(|e| e.to_string())
    }

    /// When runs of the watcher's workflow were working, whoever started them.
    /// What changed then may be their own work.
    pub(crate) fn work_spans(
        &self,
        watcher: &Watcher,
        since: Option<DateTime<Utc>>,
        started: Option<&StartedRun>,
    ) -> Result<Vec<WorkSpan>, String> {
        use crate::db::RunStatus;
        let runs = self
            .db
            .list_workflow_runs(&watcher.workflow_id, 200)
            .map_err(|e| e.to_string())?;
        let mut spans: Vec<WorkSpan> = runs
            .iter()
            .map(|run| {
                // A paused run changes nothing until somebody answers, and
                // its end time says when it paused. Files that arrive in that
                // time wait for their own run.
                let working = matches!(run.status, RunStatus::Pending | RunStatus::Running);
                (run.started_at, run.finished_at.filter(|_| !working))
            })
            .filter(|(_, end)| match (end, since) {
                (Some(end), Some(since)) => *end >= since,
                _ => true,
            })
            .collect();
        // Its record was deleted before this check: only its start is known.
        if let Some(started) = started {
            if !runs.iter().any(|run| run.id == started.id) {
                spans.push((started.at, None));
            }
        }
        Ok(spans)
    }

    // -- Starting -----------------------------------------------------------

    pub(crate) fn may_start(
        &self,
        watcher: &Watcher,
        pr_number: Option<u64>,
        budget: &mut usize,
    ) -> Result<bool, String> {
        Ok(*budget > 0
            && self.watcher_current(watcher)?
            && !self.overlaps(&watcher.workflow_id, pr_number)?
            && self.refresh_budget(budget)?)
    }

    /// Start one run for an event. `claimed` (the state in which the event is
    /// handled) is saved first, with a note of what is on its way. A refused
    /// start puts `before` back, so the event is tried again at the next
    /// check. After a crash in between, [`Self::recover_dispatch`] looks
    /// whether the run began: the event is neither lost nor started twice.
    pub(crate) fn start_claimed<T: Serialize>(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        before: &T,
        claimed: &T,
        event: HashMap<String, String>,
        budget: &mut usize,
    ) -> Result<String, String> {
        // Reading a large mail takes a while.
        if !self.watcher_current(watcher)? {
            return Err(CHANGED.into());
        }
        let odd = event.iter().any(|(name, value)| {
            crate::outside::is_outside_input(name) && !crate::watch::safe_event_value(name, value)
        });
        if odd {
            // It never could start, and would hold up all that come after it.
            self.save_watch_state(watcher, claimed)?;
            return Err(
                "One of the things it found has characters that no workflow takes. It was skipped."
                    .into(),
            );
        }
        let key = watcher_setting_key(watcher, "dispatch");
        let dispatch = Dispatch {
            id: uuid::Uuid::new_v4().to_string(),
            before: serde_json::to_value(before).map_err(|e| e.to_string())?,
        };
        let raw = serde_json::to_string(&dispatch).map_err(|e| e.to_string())?;
        self.db.set_setting(&key, &raw).map_err(|e| e.to_string())?;
        self.save_watch_state(watcher, claimed)?;
        let started = self.start_watcher(starter, watcher, event, &dispatch.id);
        if started.is_err() {
            self.save_watch_state(watcher, before)?;
        }
        // Left behind, the note does no harm: the next check looks whether the
        // run began. An error here would say that it did not.
        let _ = self.db.delete_settings(&key);
        *budget = budget.saturating_sub(usize::from(started.is_ok()));
        started
    }

    /// The app ended while it started a run: find out whether the run began.
    pub(crate) fn recover_dispatch(&self, watcher: &Watcher) -> Result<(), String> {
        let key = watcher_setting_key(watcher, "dispatch");
        let Some(raw) = self.db.get_setting(&key).map_err(|e| e.to_string())? else {
            return Ok(());
        };
        if let Ok(dispatch) = serde_json::from_str::<Dispatch>(&raw) {
            let began = self.db.has_event_run(&dispatch.id);
            if !began.map_err(|e| e.to_string())? {
                self.save_watch_state(watcher, &dispatch.before)?;
            }
        }
        self.db.delete_settings(&key).map_err(|e| e.to_string())
    }

    // -- Failed checks ------------------------------------------------------

    pub(crate) fn poll_checks(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        runner: &GhRunner,
        budget: &mut usize,
    ) -> Outcome {
        struct Target {
            key: String,
            branch: String,
            sha: String,
            pr: Option<u64>,
        }
        let targets = match &watcher.branch {
            Some(branch) => vec![Target {
                key: branch.clone(),
                branch: branch.clone(),
                sha: crate::github::branch_head(runner, &watcher.repo_dir, branch)?,
                pr: None,
            }],
            None => crate::github::list_own_prs(runner, &watcher.repo_dir)?
                .into_iter()
                .map(|pr| Target {
                    key: format!("#{}", pr.number),
                    branch: pr.head_branch,
                    sha: pr.head_sha,
                    pr: Some(pr.number),
                })
                .collect(),
        };
        let stored = self.watch_state::<CheckState>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        // A PR that was closed or merged leaves nothing to wait for.
        state
            .early
            .retain(|key, _| targets.iter().any(|target| &target.key == key));
        let mut failing = Vec::new();
        for target in targets {
            // By commit, so a push during this check is never mixed up.
            let checks = crate::github::commit_ci_checks(runner, &watcher.repo_dir, &target.sha)?;
            let failed = checks.iter().filter(|c| c.bucket == "fail").count();
            let pending = checks.iter().any(|c| c.bucket == "pending");
            if failed == 0 {
                if !pending && !checks.is_empty() {
                    state.passed(&target.key);
                }
            } else if first {
                state.handle(&target.key, &target.sha);
            } else if !state.is_handled(&target.key, &target.sha)
                && state.settled(&target.key, &target.sha, pending)
            {
                failing.push((target, failed));
            }
        }
        state.trim();
        if first {
            self.save_watch_state(watcher, &state)?;
            return quiet(format!(
                "first check done, {}. The next failure starts a run",
                count(
                    state.handled.len(),
                    "failure already known",
                    "failures already known"
                )
            ));
        }
        // Some events are recorded without a run, each with an Inbox entry.
        let mut ready = Vec::new();
        for (target, failed) in failing {
            let runs = state.runs.get(&target.key).copied().unwrap_or(0);
            if runs >= MAX_CHECK_RUNS {
                state.handle(&target.key, &target.sha);
                if runs == MAX_CHECK_RUNS {
                    state.runs.insert(target.key.clone(), runs + 1);
                    self.notify(
                        "watcher-error",
                        "Automation paused for one branch",
                        &format!(
                            "Automation '{}': the checks of {} still fail after {MAX_CHECK_RUNS} runs. It starts no more runs there until the checks pass once.",
                            watcher.name,
                            shown_name(&target.key)
                        ),
                        None,
                    );
                }
            } else if branch_problem(&target.branch).is_some() {
                state.handle(&target.key, &target.sha);
                self.notify(
                    "watcher-error",
                    "Automation skipped a PR",
                    &format!(
                        "Automation '{}': the branch name of PR {} has characters that are not safe in a workflow ({}).",
                        watcher.name,
                        target.key,
                        shown_name(&target.branch)
                    ),
                    None,
                );
            } else {
                ready.push((target, failed));
            }
        }
        // A pause must not lose the ones that find no free place now.
        state.waiting = (ready.iter())
            .map(|(target, _)| (target.key.clone(), target.sha.clone()))
            .collect();
        self.save_watch_state(watcher, &state)?;
        if ready.is_empty() {
            return quiet(if state.early.is_empty() {
                "no new failed checks"
            } else {
                "a check failed, waiting for the other checks to finish"
            });
        }
        let mut started = Vec::new();
        let mut waiting = 0;
        for (target, failed) in ready {
            if !self.may_start(watcher, target.pr, budget)? {
                waiting += 1;
                continue;
            }
            let mut event = HashMap::from([
                ("branch".to_string(), target.branch),
                ("headSha".to_string(), target.sha.clone()),
                ("failedCount".to_string(), failed.to_string()),
            ]);
            if let Some(number) = target.pr {
                event.insert("prNumber".into(), number.to_string());
                event.insert("prHeadSha".into(), target.sha.clone());
            }
            let before = state.clone();
            state.handle(&target.key, &target.sha);
            *state.runs.entry(target.key.clone()).or_default() += 1;
            let run = self.start_claimed(starter, watcher, &before, &state, event, budget)?;
            started.push(format!("{} → {run}", target.key));
        }
        summary(watcher, &started, waiting, "checks failed")
    }

    // -- New issues ---------------------------------------------------------

    pub(crate) fn poll_issues(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        runner: &GhRunner,
        own_login: Option<&str>,
        budget: &mut usize,
    ) -> Outcome {
        let Some(mut state) = self.watch_state::<IssueState>(watcher)? else {
            let state = IssueState {
                after: crate::github::newest_issue(runner, &watcher.repo_dir)?,
                ..IssueState::default()
            };
            self.save_watch_state(watcher, &state)?;
            return quiet("first check done. The next new issue starts a run");
        };
        // Issues first, then the runs that may have opened them.
        let issues =
            crate::github::open_issues(runner, &watcher.repo_dir, watcher.label.as_deref())?;
        // All of them: a label can make an old issue new.
        let spans = self.work_spans(watcher, None, None)?;
        let mut own = Vec::new();
        let mut ready = Vec::new();
        for issue in issues {
            if !state.is_new(issue.number) {
                continue;
            }
            // An issue the run itself opened must not start the next run.
            if own_login.is_none_or(|login| issue.author.eq_ignore_ascii_case(login))
                && opened_during(&issue.created_at, &spans)
            {
                state.handled.insert(issue.number);
                own.push(format!("#{}", issue.number));
                continue;
            }
            if !issue.url.starts_with("https://")
                || !issue.url.ends_with(&format!("/{}", issue.number))
                || !safe_value(&issue.url)
            {
                return Err(format!(
                    "GitHub gave no usable address for issue #{}.",
                    issue.number
                ));
            }
            ready.push(issue);
        }
        state.trim();
        // A pause must not lose the ones that find no free place now.
        state.waiting = ready.iter().map(|issue| issue.number).collect();
        self.save_watch_state(watcher, &state)?;
        if ready.is_empty() {
            return quiet(if own.is_empty() {
                "no new issues".to_string()
            } else {
                format!(
                    "{} opened from your account while the workflow was working, so no run started",
                    own.join(", ")
                )
            });
        }
        let mut started = Vec::new();
        let mut waiting = 0;
        for issue in ready {
            if !self.may_start(watcher, None, budget)? {
                waiting += 1;
                continue;
            }
            let event = HashMap::from([
                ("issueNumber".to_string(), issue.number.to_string()),
                ("issueUrl".to_string(), issue.url),
            ]);
            let before = state.clone();
            state.handled.insert(issue.number);
            state.waiting.remove(&issue.number);
            let run = self.start_claimed(starter, watcher, &before, &state, event, budget)?;
            started.push(format!("issue #{} → {run}", issue.number));
        }
        summary(watcher, &started, waiting, "new issue")
    }

    // -- Folder changes -----------------------------------------------------

    /// Compare what is in the folder with what is known, by the rules of what
    /// the workflow does with it.
    pub(crate) fn review_folder(
        &self,
        watcher: &Watcher,
        workflow: &Workflow,
        state: &mut FolderState,
        files: &[FoundFile],
    ) -> Result<FolderNotes, String> {
        let (limit, gets) = if crate::lookout::names_only(workflow) {
            (MAX_WATCHED, Gets::Name)
        } else if workflow_consumes_input(workflow, "filePath") {
            (MAX_WAITING, Gets::Path)
        } else {
            (MAX_WATCHED, Gets::Path)
        };
        // A workflow that only tells changes no file: what arrives while it
        // works is news like any other.
        let spans = if crate::lookout::changes_no_file(workflow) {
            Vec::new()
        } else {
            let since = self
                .looked_at(watcher)?
                .map(|at| at - chrono::Duration::minutes(1));
            self.work_spans(watcher, since, state.run.as_ref())?
        };
        Ok(state.review(&watcher.repo_dir, files, &spans, limit, gets))
    }

    /// Say once which files were left out, and why the first one was.
    fn tell_unusable(&self, watcher: &Watcher, files: &[(String, String)], why: &str) {
        let shown: Vec<String> = (files.iter().take(3))
            .map(|(name, _)| format!("“{}”", shown_name(name)))
            .collect();
        let text = if files.len() == 1 {
            format!("Automation '{}': {why}", watcher.name)
        } else {
            format!(
                "Automation '{}': {} files were left out, because their names cannot be used: {}{}. Rename them to use them.",
                watcher.name,
                files.len(),
                shown.join(", "),
                if files.len() > shown.len() { ", …" } else { "" }
            )
        };
        self.notify("watcher-error", "Automation skipped files", &text, None);
    }

    pub(crate) fn poll_folder(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let folder = watcher.repo_dir.as_str();
        let pattern = watcher.pattern.as_deref();
        let Some(stored) = self.watch_state::<FolderState>(watcher)? else {
            let files = scan_folder(folder, pattern)?;
            self.save_looked_at(watcher, now)?;
            self.save_watch_state(watcher, &FolderState::first(&files))?;
            return quiet(format!(
                "first check done, {}. New or changed files start a run",
                count(files.len(), "file already known", "files already known")
            ));
        };
        let workflow = self
            .db
            .get_workflow(&watcher.workflow_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?
            .definition;
        let one_by_one = workflow_consumes_input(&workflow, "filePath");
        // Look at the files first: a run that wrote one of them has started by
        // then, so it is among the runs.
        let files = scan_folder(folder, pattern)?;
        let mut state = stored.clone();
        let notes = self.review_folder(watcher, &workflow, &mut state, &files)?;
        // The run is over (or gone) and its files are recorded now.
        let active = |status| {
            use crate::db::RunStatus::{Paused, Pending, Running};
            matches!(status, Pending | Running | Paused)
        };
        let over = |run: &StartedRun| {
            self.db
                .get_run(&run.id)
                .is_ok_and(|found| found.is_none_or(|run| !active(run.status)))
        };
        if state.run.as_ref().is_some_and(over) {
            state.run = None;
        }
        // The state can be large and most checks find nothing.
        if state != stored {
            self.save_watch_state(watcher, &state)?;
        }
        self.save_looked_at(watcher, now)?;
        // A new file, and once more when it is written to its end.
        let news = |state: &FolderState| (state.waiting.len(), state.settled().len());
        let ((new, whole), (known, before)) = (news(&state), news(&stored));
        if new > known || whole > before {
            starter.look_at_waiting(&watcher.workflow_id);
        }
        if !notes.refused.is_empty() {
            let shown: Vec<&str> = notes.refused.iter().take(3).map(String::as_str).collect();
            self.notify(
                "watcher-error",
                "Automation skipped files",
                &format!(
                    "Automation '{}': {} characters that are not safe in a workflow, such as quotes or $. Rename to use: {}{}",
                    watcher.name,
                    count(notes.refused.len(), "file name has", "file names have"),
                    shown.join(", "),
                    if notes.refused.len() > shown.len() { ", …" } else { "" }
                ),
                None,
            );
        }
        if notes.overflow > 0 {
            self.notify(
                "watcher-error",
                "Automation skipped files",
                &format!(
                    "Automation '{}': too many files arrived at once. {MAX_WAITING} wait for a run and {} left out. Save a file again to use it.",
                    watcher.name,
                    count(notes.overflow, "was", "were")
                ),
                None,
            );
        }
        let settled = state.settled();
        if settled.is_empty() {
            return quiet(if !state.waiting.is_empty() {
                format!(
                    "{} to stay the same for one check",
                    count(state.waiting.len(), "file has", "files have")
                )
            } else if state.left_out_count > 0 {
                format!(
                    "{} while the workflow was working, so no run started: {}{}",
                    count(state.left_out_count, "file changed", "files changed"),
                    state.left_out.join(", "),
                    if state.left_out_count > state.left_out.len() {
                        ", …"
                    } else {
                        ""
                    }
                )
            } else {
                "no new files".to_string()
            });
        }
        if !self.may_start(watcher, None, budget)? {
            return summary(watcher, &[], settled.len(), "");
        }
        let brought = crate::scheduler::brought_by_event(&workflow, watcher);
        let input = if one_by_one { "filePath" } else { "filePaths" };
        let value_of = |paths: &[String]| {
            if one_by_one {
                return Ok(paths.concat());
            }
            serde_json::to_string(paths).map_err(|e| e.to_string())
        };
        let why_never = |paths: &[String]| -> Result<Option<String>, String> {
            if !brought.contains(&input) {
                return Ok(None);
            }
            let paths: Vec<String> = paths.iter().map(|path| full_path(folder, path)).collect();
            let value = value_of(&paths)?;
            Ok(crate::chosen_files::never_starts(
                &self.db, &workflow, input, &value,
            ))
        };
        // A name that the run would refuse must not hold up the files behind it.
        let (mut ready, mut unusable) = (Vec::new(), Vec::new());
        for path in settled {
            if ready.len() == if one_by_one { 1 } else { MAX_WAITING } {
                break;
            }
            match why_never(std::slice::from_ref(&path))? {
                Some(why) => {
                    state.leave_out(&path);
                    unusable.push((path, why));
                }
                None => ready.push(path),
            }
        }
        if let Some((_, why)) = unusable.first() {
            self.save_watch_state(watcher, &state)?;
            self.tell_unusable(watcher, &unusable, why);
            if ready.is_empty() {
                return quiet(why.clone());
            }
        }
        // Together their names can be too long for one run. The rest waits.
        while ready.len() > 1 && why_never(&ready)?.is_some() {
            ready.truncate(ready.len().div_ceil(2));
        }
        let total = state.settled().len();
        let paths: Vec<String> = ready.iter().map(|path| full_path(folder, path)).collect();
        let named: Vec<(&str, bool)> = (ready.iter())
            .map(|path| (path.as_str(), state.seen.contains_key(path)))
            .collect();
        let mut event =
            HashMap::from([("fileNames".to_string(), crate::lookout::names_text(&named))]);
        event.insert(input.into(), value_of(&paths)?);
        event.retain(|name, _| brought.contains(&name.as_str()));
        let before = state.clone();
        state.claim(&ready);
        let run = self.start_claimed(starter, watcher, &before, &state, event, budget)?;
        state.run = Some(StartedRun {
            id: run.clone(),
            at: now,
        });
        self.save_watch_state(watcher, &state)?;
        let what = match ready.as_slice() {
            [path] => shown_name(path),
            many => format!("{} files", many.len()),
        };
        summary(
            watcher,
            &[format!("{what} → {run}")],
            total - ready.len(),
            "folder changed",
        )
    }
}

#[cfg(test)]
#[path = "watch_tests.rs"]
pub(crate) mod tests;
