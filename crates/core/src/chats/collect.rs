//! Brings the messages: one task for each connection that a watcher needs. It
//! keeps them in the database and rings a bell, and the scheduler starts the
//! workflows (`watch.rs`). It knows no window, so it works the same wherever
//! Orchevia runs.

use super::act;
use super::line::Line;
use super::services::{self, Collected, Later, Looking, Service};
use super::Letter;
use crate::business::{App, Trouble};
use crate::db::SqliteDb;
use crate::schedule::WatcherKind;
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Wakes the scheduler.
pub type Bell = Arc<dyn Fn() + Send + Sync>;

/// How often to look which connections are needed.
const ROUND: Duration = Duration::from_secs(3);
/// A conversation is taken up when nothing new came for this long, so that
/// three short messages get one answer.
pub(super) const SETTLE: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 8_000 });
/// A short break of the internet is no news.
const QUIET_FAILURES: u32 = 3;

struct Worker {
    stop: Arc<AtomicBool>,
    /// The connection as it was when this one began.
    saved_at: Option<DateTime<Utc>>,
    task: tokio::task::JoinHandle<()>,
}

/// Collect the messages of all connections that a watcher waits for. Ends when
/// its task is dropped.
pub async fn keep_collecting(db: Arc<SqliteDb>, bell: Bell) {
    let mut workers: HashMap<(String, String), Worker> = HashMap::new();
    let mut tidied: Option<Instant> = None;
    act::after_a_stop(&db);
    loop {
        if tidied.is_none_or(|at| at.elapsed() > Duration::from_secs(24 * 3_600)) {
            tidied = Some(Instant::now());
            let _ = db.delete_old_chats(Utc::now());
        }
        // Without an answer of the database everything goes on as it is.
        if let Some(needed) = needed(&db) {
            workers.retain(|key, worker| {
                let stays = needed.get(key) == Some(&worker.saved_at) && !worker.task.is_finished();
                if !stays {
                    worker.stop.store(true, Ordering::SeqCst);
                }
                stays
            });
            for ((app, account), saved_at) in needed {
                let key = (app.clone(), account.clone());
                let Some(known) = crate::business::app(&app) else {
                    continue;
                };
                workers.entry(key).or_insert_with(|| {
                    let stop = Arc::new(AtomicBool::new(false));
                    let (db, bell, own) = (Arc::clone(&db), Arc::clone(&bell), Arc::clone(&stop));
                    Worker {
                        stop,
                        saved_at,
                        task: tokio::spawn(follow(db, known, account, bell, own)),
                    }
                });
            }
        }
        tokio::time::sleep(ROUND).await;
    }
}

type Needed = HashMap<(String, String), Option<DateTime<Utc>>>;

/// The connections that an active watcher waits for, each with the moment when
/// it was saved.
fn needed(db: &SqliteDb) -> Option<Needed> {
    let watchers = db.list_watchers().ok()?;
    let wanted = watchers
        .iter()
        .filter(|one| one.enabled && one.kind == WatcherKind::NewMessage);
    let wanted: Vec<_> = wanted.filter_map(|one| one.chat.as_ref()).collect();
    if wanted.is_empty() {
        return Some(Needed::new());
    }
    let connections = crate::business::list(db).ok()?.into_iter();
    Some(
        connections
            .filter(|one| {
                wanted
                    .iter()
                    .any(|chat| chat.app == one.app && chat.account == one.name)
            })
            .map(|one| ((one.app, one.name), one.checked_at))
            .collect(),
    )
}

/// How long to wait after this many failures in a row.
fn pause_after(failures: u32, trouble: &Trouble) -> Duration {
    let refused = matches!(trouble.status, 401 | 403);
    let doubled = 5u64.saturating_mul(1 << failures.clamp(1, 7).saturating_sub(1));
    Duration::from_secs(if refused { 600 } else { doubled.min(300) })
}

async fn follow(
    db: Arc<SqliteDb>,
    app: &'static App,
    account: String,
    bell: Bell,
    stop: Arc<AtomicBool>,
) {
    let mut failures = 0;
    while !stop.load(Ordering::SeqCst) {
        let pause = match look(&db, app, &account, &bell, &stop).await {
            Ok(pause) => {
                failures = 0;
                pause
            }
            Err(trouble) if trouble.cancelled => return,
            Err(trouble) => {
                failures += 1;
                if !trouble.again || failures >= QUIET_FAILURES {
                    let _ = db.note_line(&app.id, &account, Err(&trouble.message));
                }
                pause_after(failures, &trouble)
            }
        };
        tokio::select! {
            () = tokio::time::sleep(pause) => {}
            () = super::line::told_to_stop(&stop) => return,
        }
    }
}

/// Look once, and say how long to wait until the next look. At Discord this
/// stays for as long as the connection does.
pub(super) async fn look(
    db: &SqliteDb,
    app: &'static App,
    account: &str,
    bell: &Bell,
    stop: &Arc<AtomicBool>,
) -> Result<Duration, Trouble> {
    let mut line = crate::business::line(db, app, account)?;
    line.cancel = Arc::clone(stop);
    let broken = |error: crate::db::DbError| Trouble::here(error.to_string());
    let mut state = db.line_state(&app.id, account).map_err(broken)?;
    let first = state.as_object().is_none_or(serde_json::Map::is_empty);
    let looking = Looking {
        db,
        state: &mut state,
        first,
    };
    let found = services::collect(&line, looking).await?;
    take_in(db, &line, &found, bell)?;
    db.note_line(&app.id, account, Ok(&state)).map_err(broken)?;
    if found.more {
        return Ok(Duration::ZERO);
    }
    if line.service != Service::Discord {
        let sharing = needed(db).map_or(1, |all| {
            let services = all.keys().filter_map(|(app, _)| Service::of(app));
            services.filter(|one| one.needs_receiver()).count()
        });
        return Ok(services::gap(line.service, sharing));
    }
    let mut on = |state: &mut Value, came: Collected| {
        take_in(db, &line, &came, bell)?;
        db.note_line(&app.id, account, Ok(state)).map_err(broken)?;
        Ok(())
    };
    services::live(&line, &mut state, &mut on).await?;
    db.note_line(&app.id, account, Ok(&state)).map_err(broken)?;
    Ok(Duration::from_secs(1))
}

/// Keep everything that a look or an event brought.
fn take_in(db: &SqliteDb, line: &Line, found: &Collected, bell: &Bell) -> Result<(), Trouble> {
    for letter in &found.letters {
        keep(db, line, letter, bell)?;
    }
    let broken = |error: crate::db::DbError| Trouble::here(error.to_string());
    for later in &found.later {
        let (app, account) = (&line.app.id, &line.account);
        match later {
            Later::Changed(letter) => {
                if db.change_letter(app, account, letter).map_err(broken)? {
                    ring_soon(bell);
                }
            }
            Later::Deleted { channel, id } => {
                db.drop_letter(app, account, channel, id).map_err(broken)?;
            }
        }
    }
    for (id, why) in &found.failed {
        did_not_arrive(db, line, id, why)?;
    }
    Ok(())
}

/// Keep one message, and tell whoever has to know.
fn keep(db: &SqliteDb, line: &Line, letter: &Letter, bell: &Bell) -> Result<(), Trouble> {
    let kept = db
        .keep_letter(&line.app.id, &line.account, letter)
        .map_err(|error| Trouble::here(error.to_string()))?;
    if kept.tell {
        let who = act::arrived(&letter.name, &line.app.name);
        super::tell(db, &who, &act::first_words(&letter.text), None);
    }
    if kept.waits {
        ring_soon(bell);
    }
    Ok(())
}

/// Wake the scheduler when the person has stopped writing for a moment.
fn ring_soon(bell: &Bell) {
    let bell = Arc::clone(bell);
    tokio::spawn(async move {
        tokio::time::sleep(SETTLE + Duration::from_millis(300)).await;
        bell();
    });
}

/// A service took an answer and could not bring it to the customer.
fn did_not_arrive(db: &SqliteDb, line: &Line, id: &str, why: &str) -> Result<(), Trouble> {
    let broken = |error: crate::db::DbError| Trouble::here(error.to_string());
    let Some((chat, answer)) = db
        .chat_of_answer(&line.app.id, &line.account, id)
        .map_err(broken)?
    else {
        return Ok(());
    };
    let note = format!("An answer did not arrive: {why}");
    if db
        .note_once(&chat, &format!("failed-{answer}"), &note)
        .map_err(broken)?
    {
        // No workflow would look at it again, so a person has to.
        db.set_chat_state(&chat, super::State::Person, &note)
            .map_err(broken)?;
        let place = db.chat_place(&chat).map_err(broken)?;
        let name = place.map_or_else(String::new, |place| place.name);
        let who = act::named(&name, &line.app.name);
        super::tell(db, &format!("{who} did not get the answer"), &note, None);
    }
    Ok(())
}
