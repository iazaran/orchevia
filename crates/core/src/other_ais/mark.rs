//! Which run a program works for.
//!
//! An AI step can start an AI that has Orchevia as an app, and that one could
//! start the same workflow again, and so on. So every program that a run starts
//! gets the id of the run in its environment, and `orchevia mcp` looks for it
//! there before it starts anything.

use crate::db::SqliteDb;
use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::sync::{Mutex, PoisonError};

/// The runs that a program works for, with commas between them.
pub const VARIABLE: &str = "ORCHEVIA_RUN";
/// A longer list was not made by Orchevia.
const MOST: usize = 50;

tokio::task_local! {
    static RUN: String;
}

/// The runs that this process executes now, and how often each is entered.
static AT_WORK: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());

struct Entered(String);

impl Entered {
    fn new(run_id: &str) -> Self {
        let mut runs = AT_WORK.lock().unwrap_or_else(PoisonError::into_inner);
        *runs.entry(run_id.to_string()).or_default() += 1;
        Self(run_id.to_string())
    }
}

impl Drop for Entered {
    fn drop(&mut self) {
        let mut runs = AT_WORK.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(times) = runs.get_mut(&self.0) {
            *times -= 1;
            if *times == 0 {
                runs.remove(&self.0);
            }
        }
    }
}

/// Do the work of this run. A task that it starts needs its own.
pub(crate) async fn works<F: Future>(run_id: String, work: F) -> F::Output {
    let _entered = Entered::new(&run_id);
    RUN.scope(run_id, work).await
}

/// The same work on another thread still knows its run.
pub(crate) fn carry<R>(work: impl FnOnce() -> R) -> impl FnOnce() -> R {
    let run = RUN.try_with(Clone::clone).ok();
    move || match run {
        Some(run) => RUN.sync_scope(run, work),
        None => work(),
    }
}

/// What a program that starts now gets. When it is not known which run starts
/// it, it can be any that works here. A run of `orchevia run` inside a step
/// belongs to the run of that step too.
pub(crate) fn value() -> Option<String> {
    let mut runs = match RUN.try_with(Clone::clone) {
        Ok(run) => vec![run],
        Err(_) => {
            let runs = AT_WORK.lock().unwrap_or_else(PoisonError::into_inner);
            runs.keys().cloned().collect()
        }
    };
    runs.extend(read(&std::env::var(VARIABLE).unwrap_or_default()));
    let mut seen = BTreeSet::new();
    runs.retain(|run| seen.insert(run.clone()));
    runs.truncate(MOST);
    (!runs.is_empty()).then(|| runs.join(","))
}

fn read(value: &str) -> Vec<String> {
    let ids = value.split(',').map(str::trim).filter(|id| !id.is_empty());
    ids.take(MOST).map(str::to_string).collect()
}

/// The runs that this process works for. Some programs give their apps only a
/// part of their environment, so those that started this one are asked too.
pub(crate) fn of_this_process() -> Vec<String> {
    let own = read(&std::env::var(VARIABLE).unwrap_or_default());
    if !own.is_empty() {
        return own;
    }
    above(std::process::id()).unwrap_or_default()
}

/// How many programs above this one are asked.
const PROGRAMS: usize = 40;

#[cfg(target_os = "linux")]
fn above(mut process: u32) -> Option<Vec<String>> {
    for _ in 0..PROGRAMS {
        let stat = std::fs::read_to_string(format!("/proc/{process}/stat")).ok()?;
        // The name can hold anything, also brackets and spaces.
        let (_, behind) = stat.rsplit_once(')')?;
        process = behind.split_whitespace().nth(1)?.parse().ok()?;
        if process <= 1 {
            return None;
        }
        let Ok(all) = std::fs::read(format!("/proc/{process}/environ")) else {
            continue;
        };
        let all = String::from_utf8_lossy(&all);
        let found = all.split('\0').find_map(value_in);
        if found.is_some() {
            return found;
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn above(mut process: u32) -> Option<Vec<String>> {
    let ask = |process: u32, args: &[&str]| {
        let mut command = std::process::Command::new("/bin/ps");
        command.args(args).arg("-p").arg(process.to_string());
        let output = command.output().ok()?;
        Some(String::from_utf8_lossy(&output.stdout).into_owned())
    };
    for _ in 0..PROGRAMS {
        process = ask(process, &["-o", "ppid="])?.trim().parse().ok()?;
        if process <= 1 {
            return None;
        }
        // With `e` the environment comes after the arguments.
        let all = ask(process, &["eww", "-o", "command="])?;
        let found = all.split_whitespace().find_map(value_in);
        if found.is_some() {
            return found;
        }
    }
    None
}

/// Windows tells the environment of another program to nobody.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn above(_process: u32) -> Option<Vec<String>> {
    let _ = PROGRAMS;
    None
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn value_in(entry: &str) -> Option<Vec<String>> {
    let value = entry.strip_prefix(VARIABLE)?.strip_prefix('=')?;
    Some(read(value)).filter(|runs| !runs.is_empty())
}

/// What is at work above a start.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Above {
    /// The workflows of all runs above, by id.
    pub workflows: BTreeSet<String>,
    /// How many runs are inside each other.
    pub levels: usize,
}

/// Follow the runs up, to those that a person or an automation started. An
/// error when one of them is not known: then nobody can tell what is above it.
pub(crate) fn look_up(db: &SqliteDb, runs: &[String]) -> Result<Above, String> {
    let mut found = Above::default();
    for run in runs {
        let levels = levels(db, run, &mut found.workflows, 0)?;
        found.levels = found.levels.max(levels);
    }
    Ok(found)
}

fn levels(
    db: &SqliteDb,
    run_id: &str,
    workflows: &mut BTreeSet<String>,
    below: usize,
) -> Result<usize, String> {
    let run = db.get_run(run_id).map_err(|e| e.to_string())?;
    let run = run.filter(|_| below < MOST).ok_or(
        "You work inside a run that this Orchevia does not know, so it cannot tell whether this would go round in circles. Nothing was started.",
    )?;
    workflows.insert(run.workflow_id);
    let nested = run.execution.nested.map(|origin| origin.parent_run_id);
    let started_by = run.execution.started_by.map(|by| by.inside);
    let mut most = 0;
    for next in nested.into_iter().chain(started_by.into_iter().flatten()) {
        most = most.max(levels(db, &next, workflows, below + 1)?);
    }
    Ok(most + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_program_gets_the_run_that_starts_it() {
        let own = || read(&value().unwrap_or_default());
        works("run-a".into(), async {
            assert_eq!(own()[0], "run-a");
            // The run that a step starts comes before the one of the step.
            works("run-b".into(), async { assert_eq!(own()[0], "run-b") }).await;
            let kept = tokio::task::spawn_blocking(carry(own)).await.unwrap();
            assert_eq!(kept[0], "run-a");
            // Without the note it can be any run at work here.
            let any = tokio::task::spawn_blocking(own).await.unwrap();
            assert!(any.contains(&"run-a".to_string()), "{any:?}");
            let cmd = crate::process::command("orchevia-test", &[]);
            let given = cmd.get_envs().find(|(name, _)| *name == VARIABLE);
            let given = given.and_then(|(_, value)| value).unwrap();
            assert!(given.to_string_lossy().starts_with("run-a"));
        })
        .await;
        assert!(!own().contains(&"run-a".to_string()));
    }

    #[test]
    fn the_environment_of_another_program_is_read_as_it_is() {
        assert_eq!(value_in("ORCHEVIA_RUN=run-1,run-2").unwrap().len(), 2);
        assert_eq!(value_in("ORCHEVIA_RUN="), None);
        assert_eq!(value_in("ORCHEVIA_RUNS=run-1"), None);
        assert_eq!(value_in("NOT_ORCHEVIA_RUN=run-1"), None);
    }

    /// A program that passes only a part of its environment on.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_program_above_is_asked_when_the_note_is_lost() {
        let mut shell = std::process::Command::new("/bin/sh")
            .args(["-c", "env -u ORCHEVIA_RUN sleep 30 & echo $!; wait"])
            .env(VARIABLE, "run-above")
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        let out = shell.stdout.take().unwrap();
        std::io::BufRead::read_line(&mut std::io::BufReader::new(out), &mut line).unwrap();
        let inner: u32 = line.trim().parse().unwrap();
        let found = above(inner);
        // SAFETY: it takes two integers, and the process was started above.
        unsafe { libc::kill(inner as i32, libc::SIGKILL) };
        let _ = shell.wait();
        assert_eq!(found, Some(vec!["run-above".to_string()]));
    }
}
