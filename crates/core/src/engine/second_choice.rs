//! An AI step goes on with another AI when the first one does not answer
//! (`no_answer.rs`). The first gets its usual tries. Then the second one gets
//! the same step once more, with tries of its own. Nobody comes after it.

use super::*;
use crate::no_answer::{self, Named, Second, StandsIn, Why, MARK, STANDS_IN, UNTOUCHED};
use serde_json::{json, Value};

/// Which AI does the step now.
pub(super) struct Turn<'a> {
    pub profile_id: &'a str,
    /// Set when it is not the AI that the step names.
    pub stands_in: Option<&'a StandsIn>,
    /// Another AI is ready, so nobody tries again what cannot work.
    pub second: bool,
}

pub(super) fn about(row: &StoredNodeResult) -> Value {
    serde_json::from_str(&row.structured_json).unwrap_or_default()
}

/// Whether the step went on with another AI after this row.
pub(super) fn handed_over(row: &StoredNodeResult) -> bool {
    row.status == "retrying" && about(row)[MARK]["next"].is_object()
}

/// The mark of an AI that did not answer.
pub(super) fn mark(why: Why) -> Value {
    json!({ "why": why })
}

pub(super) async fn execute(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    node_id: &str,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    // The run waited or was closed while the second one had the step.
    if let Some(mark) = open_turn(&visit(db, task)) {
        return stand_in(db, task, node_id, flag, &mark).await;
    }
    let own = task.node.config.agent_profile_id.as_deref();
    let first = own.and_then(|id| db.get_effective_agent_profile(id).ok().flatten());
    let turn = Turn {
        profile_id: own.unwrap_or_default(),
        stands_in: None,
        second: matches!(choice(db, task, first.as_ref()), Second::Ready(_)),
    };
    let outcome = execute_agent_turn(db, task, node_id, flag, &turn).await;
    if !matches!(outcome, TaskOutcome::Failed | TaskOutcome::Incomplete) {
        return outcome;
    }
    let Some(first) = first else {
        return outcome;
    };
    let rows = visit_with_end(db, task);
    let Some((why, last)) = no_answer_in(&rows) else {
        return outcome;
    };
    // Its settings can have changed while the first one tried.
    let second = choice(db, task, Some(&first));
    if second == Second::Nobody || flag.load(Ordering::SeqCst) {
        return outcome;
    }
    let mut about = about(last);
    let (second, because) = match second {
        Second::Ready(second) => (second, may_have_worked(&first, &rows)),
        Second::Refused(second, because) => (second, Some(because)),
        Second::Nobody => return outcome,
    };
    let name = json!(Named::of(&second));
    if let Some(because) = because {
        about[MARK]["notAsked"] = name;
        about[MARK]["because"] = json!(because);
        let error = format!(
            "{} {} was not asked instead. {because}",
            why.says(&first.name),
            second.name
        );
        let _ = db.rewrite_failed_result(last.id, "failed", &error, &about.to_string());
        return outcome;
    }
    about[MARK]["first"] = json!(Named::of(&first));
    about[MARK]["next"] = name;
    let error = why.goes_on(&first.name, &second.name);
    let saved = db.rewrite_failed_result(last.id, "retrying", &error, &about.to_string());
    // Without this note a later start would not know whose turn it is.
    if saved.is_err() {
        return outcome;
    }
    let mark = StandsIn {
        why,
        first: Named::of(&first),
        by: Named::of(&second),
    };
    stand_in(db, task, node_id, flag, &mark).await
}

/// The step, done by the second one.
async fn stand_in(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    node_id: &str,
    flag: &Arc<AtomicBool>,
    mark: &StandsIn,
) -> TaskOutcome {
    let second = db.get_effective_agent_profile(&mark.by.id).ok().flatten();
    // The run can have waited for days, and what may leave can be another now.
    let refused = second.and_then(|second| {
        let first = db
            .get_effective_agent_profile(&mark.first.id)
            .ok()
            .flatten();
        let acts = |one: &AgentProfile| {
            (one.connection.as_ref()).is_some_and(crate::direct::Connection::may_act)
        };
        let gone = || "It is not the second choice any more.".to_string();
        match first.filter(|first| no_answer::chosen(first) == Some(second.id.as_str())) {
            None => Some(gone()),
            Some(_) if acts(&second) => Some(gone()),
            Some(_) => refusal(db, task, &second),
        }
    });
    let outcome = match refused {
        Some(because) => {
            let problem = format!(
                "{} {} was not asked instead. {because}",
                mark.why.says(&mark.first.name),
                mark.by.name
            );
            agent_failure(db, task, node_id, &problem)
        }
        None => {
            let turn = Turn {
                profile_id: &mark.by.id,
                stands_in: Some(mark),
                second: false,
            };
            execute_agent_turn(db, task, node_id, flag, &turn).await
        }
    };
    // Some rows are written before anybody is asked.
    let rows = visit_with_end(db, task);
    if let Some(last) = rows.last().filter(|row| !handed_over(row)) {
        if about(last).get(STANDS_IN).is_none() {
            let _ = db.merge_result_metadata(last.id, STANDS_IN, &json!(mark));
        }
    }
    outcome
}

/// Who does this step when its AI does not answer.
fn choice(db: &SqliteDb, task: &TaskInput, first: Option<&AgentProfile>) -> Second {
    let Some(first) = first else {
        return Second::Nobody;
    };
    // A test is about the AI that it names, and a summary has rules of its own.
    if task.motif || task.execution.options.dry_run || task.execution.trial.is_some() {
        return Second::Nobody;
    }
    match no_answer::second(db, &task.node, first, &task.privacy(db)) {
        Second::Ready(second) => match folder_problem(task, &second) {
            Some(because) => Second::Refused(second, because),
            None => Second::Ready(second),
        },
        other => other,
    }
}

/// What speaks against the second one now, apart from what its own start says.
fn refusal(db: &SqliteDb, task: &TaskInput, second: &AgentProfile) -> Option<String> {
    let privacy = task.privacy(db);
    let conflict = crate::private_mode::strict::conflict(&privacy, &task.node, Some(second), None);
    (conflict.map(|conflict| conflict.problem)).or_else(|| folder_problem(task, second))
}

fn folder_problem(task: &TaskInput, second: &AgentProfile) -> Option<String> {
    let dir = command_working_dir(task);
    crate::worktree::check_ai(&task.execution, &task.node, dir, second).err()
}

/// What this step did since its last result.
fn visit(db: &SqliteDb, task: &TaskInput) -> Vec<StoredNodeResult> {
    let rows = db.list_node_results(&task.run_id).unwrap_or_default();
    opinion::visit_of(rows, &task.node.id)
}

/// The same with the result that ended it just now.
fn visit_with_end(db: &SqliteDb, task: &TaskInput) -> Vec<StoredNodeResult> {
    let rows = db.list_node_results(&task.run_id).unwrap_or_default();
    let mut own: Vec<_> = (rows.into_iter())
        .filter(|row| row.node_id == task.node.id)
        .collect();
    let end = own.pop();
    let mut visit = opinion::visit_of(own, &task.node.id);
    visit.extend(end);
    visit
}

/// Whose turn it is after the first one gave up.
fn open_turn(visit: &[StoredNodeResult]) -> Option<StandsIn> {
    let row = visit.iter().rev().find(|row| handed_over(row))?;
    let about = about(row);
    Some(StandsIn {
        why: serde_json::from_value(about[MARK]["why"].clone()).ok()?,
        first: serde_json::from_value(about[MARK]["first"].clone()).ok()?,
        by: serde_json::from_value(about[MARK]["next"].clone()).ok()?,
    })
}

/// Whether a try surely did nothing before it ended.
pub(super) fn did_nothing(row: &StoredNodeResult) -> bool {
    let about = about(row);
    about["notDispatched"] == true || about[UNTOUCHED] == true || about.get(MARK).is_some()
}

/// Why the AI did not answer at the end of this visit, and the row that says
/// so. `None` when it did anything before that.
fn no_answer_in(visit: &[StoredNodeResult]) -> Option<(Why, &StoredNodeResult)> {
    let (last, before) = visit.split_last()?;
    let mark = &about(last)[MARK];
    if last.status != "failed" || mark["why"].is_null() {
        return None;
    }
    let idle = |row: &StoredNodeResult| {
        row.status == crate::questions::ANSWERED
            || did_nothing(row)
            || about(row).get(Mark::FEEDBACK).is_some()
    };
    let why = serde_json::from_value(mark["why"].clone()).ok()?;
    before.iter().all(idle).then_some((why, last))
}

/// The note on a try of a program that does not say what it does: `same` when
/// it surely did nothing, `changed` when its folder was another one afterwards,
/// and `unknown`.
const FOLDER: &str = "folderAfter";

/// The folder before such a program starts.
pub(super) struct Before {
    folder: Option<crate::undo::Glance>,
    /// It could also work somewhere else, where nobody looks.
    anywhere: bool,
    /// The rows of the step until then.
    rows: HashSet<i64>,
}

impl Before {
    pub(super) async fn look(request: &RetryRequest<'_>) -> Option<Self> {
        let says_nothing = request.decode.is_none() && request.agent.is_none();
        let policy = request.policy.as_ref().filter(|_| says_nothing)?;
        // One of them names each tool in what it writes, which is read.
        let anywhere = match policy.profile.adapter {
            AdapterKind::OpenCode => false,
            AdapterKind::Custom => true,
            _ => policy.profile.has_full_access(),
        };
        // Without a second one, nobody needs to know it now. It can get one
        // while the run waits, so the note then says that nobody looked.
        let folder = request.working_dir.filter(|_| request.second);
        let folder = folder.map(str::to_string);
        let look = move || crate::undo::Glance::of(&folder?);
        let folder = tokio::task::spawn_blocking(look).await.ok().flatten();
        let rows = request.db.list_node_results(request.run_id).ok()?;
        Some(Self {
            folder,
            anywhere,
            rows: rows.into_iter().map(|row| row.id).collect(),
        })
    }

    /// Note how the folder is now on every try since then.
    pub(super) async fn note(self, db: &SqliteDb, run_id: &str, node_id: &str) {
        let look = move || self.folder.and_then(|folder| folder.changed());
        let how = match tokio::task::spawn_blocking(look).await {
            Ok(Some(true)) => "changed",
            Ok(Some(false)) if !self.anywhere => "same",
            _ => "unknown",
        };
        let rows = db.list_node_results(run_id).unwrap_or_default();
        for row in rows {
            let new = row.node_id == node_id && !self.rows.contains(&row.id);
            if new && row.status != "succeeded" {
                let _ = db.merge_result_metadata(row.id, FOLDER, &json!(how));
            }
        }
    }
}

/// Why the second one does not get the step although the first gave no answer.
/// A program that does not say what it does can have worked before it gave up.
/// The settings can be other ones since then, so each try has its own note.
fn may_have_worked(first: &AgentProfile, visit: &[StoredNodeResult]) -> Option<String> {
    let says_nothing = !matches!(structured_output(first), StructuredOutput::Supported);
    let mut unsure = false;
    for row in visit {
        let about = about(row);
        if row.status == crate::questions::ANSWERED
            || about["notDispatched"] == true
            || about.get(Mark::FEEDBACK).is_some()
        {
            continue;
        }
        match about[FOLDER].as_str() {
            Some("changed") => return Some(format!("{} had already changed files.", first.name)),
            Some("same") => {}
            Some(_) => unsure = true,
            // It said itself what it did, or nobody looked.
            None => unsure |= says_nothing,
        }
    }
    unsure.then(|| {
        format!(
            "Nobody can see whether {} had already done something.",
            first.name
        )
    })
}

/// Why this try has no answer, and whether it did nothing. Never for a try
/// that took too long: it can have been in the middle of its work.
pub(super) fn read_try(
    node: &Node,
    decoded: Option<&AgentOutput>,
    stdout: &str,
    stderr: &str,
) -> (Option<Why>, bool) {
    match decoded {
        Some(decoded) => (decoded.no_answer(stderr), decoded.untouched()),
        // It would send twice what nobody saw it send.
        None if sending::kind_of(node).is_some() => (None, false),
        None => {
            let why = no_answer::read_printed(stdout, stderr);
            (why, why.is_some())
        }
    }
}
