//! A message starts a workflow: one check of a watcher that waits for messages.
//! The messages are in the database already (`collect.rs`), so nothing is asked
//! of a service here but the files that came with them.

use super::collect::SETTLE;
use super::services;
use super::{act, ChatFile, State, Waiting, MOST_AN_HOUR, OLD_AFTER};
use crate::schedule::{ChatFrom, ChatRule, Watcher, WatcherKind};
use crate::scheduler::{RunStarter, Scheduler};
use crate::watch::{fits_outside, mentions, outside_text};
use crate::watch_poll::{quiet, summary, Outcome};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Somebody who does not stop writing gets an answer after this time.
const LONGEST_SETTLE: i64 = 45;
/// The clocks of two computers are never quite the same.
const CLOCKS: i64 = 60;

/// From when on a watcher takes messages: what came before is not for it.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Since {
    since: DateTime<Utc>,
}

impl ChatRule {
    /// Whether the messages of a conversation are for this watcher. `known`: its
    /// workflow was the last one that worked there.
    fn takes(&self, words: Option<&str>, waiting: &Waiting, known: bool) -> bool {
        let named = waiting.messages.iter().any(|one| one.mentioned);
        let place = match &self.channel {
            Some(channel) if waiting.channel != *channel => return false,
            Some(_) => self.from == ChatFrom::All || named || known,
            None => match self.from {
                ChatFrom::Direct => waiting.direct,
                ChatFrom::Mentions => waiting.direct || named || known,
                ChatFrom::All => true,
            },
        };
        let text = || waiting.messages.iter().map(|one| one.text.as_str());
        place && (known || text().any(|text| mentions(text, words)))
    }

    /// The more a watcher asks for, the earlier it gets the message.
    fn weight(&self, words: Option<&str>) -> u8 {
        u8::from(self.channel.is_some()) * 2 + u8::from(words.is_some())
    }
}

impl Scheduler {
    /// Something waits for a watcher of this kind, so it looks at once.
    pub(crate) fn messages_wait(&self, watcher: &Watcher) -> bool {
        let Some(chat) = watcher.chat.as_ref().filter(|_| watcher.enabled) else {
            return false;
        };
        (self.db.messages_wait(&chat.app, &chat.account)).unwrap_or(false)
    }

    /// From when on this watcher counts. The first check after it was turned on
    /// says so.
    fn messages_since(
        &self,
        watcher: &Watcher,
        now: DateTime<Utc>,
    ) -> Result<DateTime<Utc>, String> {
        if watcher.last_checked_at.is_some() {
            // The clock of this computer was ahead when it was noted.
            let kept = self.watch_state(watcher)?;
            if let Some(Since { since }) = kept.filter(|one: &Since| one.since <= now) {
                return Ok(since);
            }
        }
        self.save_watch_state(watcher, &Since { since: now })?;
        Ok(now)
    }

    pub(crate) async fn poll_messages(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let rule = (watcher.chat.as_ref()).ok_or("Choose where the messages come from.")?;
        let failed = |error: crate::db::DbError| error.to_string();
        let since = self.messages_since(watcher, now)?;
        self.recover_messages(rule)?;

        let others = self.rivals(rule)?;
        let active = self.db.list_active_runs().map_err(failed)?;
        let (mut runs, mut waits, mut old) = (Vec::new(), 0, 0);
        let mut problem = None;
        for mut waiting in self
            .db
            .waiting_chats(&rule.app, &rule.account)
            .map_err(failed)?
        {
            let known = self.db.chat_watcher(&waiting.chat).map_err(failed)?;
            let first = others.iter().find(|(other, rule)| {
                rule.takes(other.words.as_deref(), &waiting, known == other.id)
            });
            match first {
                // Nobody waits for this. It stays in the conversation.
                None => {
                    self.take(&waiting, "none")?;
                    continue;
                }
                Some((other, _)) if other.id != watcher.id => continue,
                Some(_) => {}
            }
            // What came while nobody waited for it is not news now.
            let (before, news): (Vec<_>, Vec<_>) = std::mem::take(&mut waiting.messages)
                .into_iter()
                .partition(|one| one.at + Duration::seconds(CLOCKS) < since);
            waiting.messages = before;
            self.take(&waiting, "before")?;
            waiting.messages = news;
            let (Some(one), Some(last)) = (waiting.messages.first(), waiting.messages.last())
            else {
                continue;
            };
            let busy = (active.iter()).any(|run| run.inputs.get("chatId") == Some(&waiting.chat));
            if busy {
                waits += 1;
                continue;
            }
            // What is this old may be over, also when something new came after it.
            if now - one.at > Duration::hours(OLD_AFTER) {
                self.take(&waiting, "old")?;
                act::leave_to_person(&self.db, &waiting.chat, act::TOO_OLD)?;
                old += 1;
                continue;
            }
            // A time to come is from a clock that was ahead.
            let since = |at: DateTime<Utc>, wait: Duration| now - at >= wait || at > now;
            let settled = since(last.kept_at, settle())
                || since(one.kept_at, Duration::seconds(LONGEST_SETTLE));
            if !settled || *budget == 0 {
                waits += 1;
                continue;
            }
            let who = act::named(&waiting.name, service_name(rule));
            if !fits_outside(&said(&waiting)) {
                // The end can change what the beginning asks for.
                act::hand_over(&self.db, &waiting.chat, &who, act::TOO_LONG, "")?;
                self.take(&waiting, "person")?;
                continue;
            }
            let answers = self
                .db
                .answers_since(&waiting.chat, now - Duration::hours(1));
            if answers.map_err(failed)? >= MOST_AN_HOUR {
                let reason = format!("{MOST_AN_HOUR} automatic answers within an hour. Two programs may be writing to each other.");
                act::hand_over(&self.db, &waiting.chat, &who, &reason, "")?;
                self.take(&waiting, "person")?;
                continue;
            }
            // What goes wrong with one customer does not hold up the others.
            match self
                .start_for_chat(starter, watcher, rule, &waiting, budget)
                .await
            {
                Ok(run) => runs.extend(run),
                Err(why) => problem = problem.or(Some(why)),
            }
        }
        if old > 0 {
            let title = if old == 1 {
                "A message waits for you".to_string()
            } else {
                format!("{old} conversations wait for you")
            };
            super::tell(&self.db, &title, act::TOO_OLD, None);
        }
        if let Some(problem) = problem.filter(|_| runs.is_empty()) {
            return Err(problem);
        }
        // What is there is done. Only now say that nothing new can come.
        let lines = self.db.chat_lines().map_err(failed)?;
        let own = lines
            .into_iter()
            .find(|one| one.app == rule.app && one.account == rule.account);
        if let Some(line) = own.filter(|line| !line.problem.is_empty() && runs.is_empty()) {
            return Err(line.problem);
        }
        if runs.is_empty() && waits == 0 {
            return quiet("no new messages");
        }
        summary(watcher, &runs, waits, "new message")
    }

    fn take(&self, waiting: &Waiting, what: &str) -> Result<bool, String> {
        let ids: Vec<i64> = waiting.messages.iter().map(|one| one.id).collect();
        if ids.is_empty() {
            return Ok(false);
        }
        let taken = self
            .db
            .take_messages(&ids, "", what)
            .map_err(|error| error.to_string())?;
        Ok(taken > 0)
    }

    /// The active watchers of this connection. The first one that takes a
    /// conversation gets it, so that nobody is answered twice.
    fn rivals(&self, rule: &ChatRule) -> Result<Vec<(Watcher, ChatRule)>, String> {
        let all = self.db.list_watchers().map_err(|error| error.to_string())?;
        let mut all: Vec<(Watcher, ChatRule)> = (all.into_iter())
            .filter(|one| one.enabled && one.kind == WatcherKind::NewMessage)
            .filter_map(|one| {
                let own = one.chat.clone()?;
                (own.app == rule.app && own.account == rule.account).then_some((one, own))
            })
            .collect();
        all.sort_by(|(one, a), (other, b)| {
            let heavy = b
                .weight(other.words.as_deref())
                .cmp(&a.weight(one.words.as_deref()));
            heavy.then_with(|| one.id.cmp(&other.id))
        });
        Ok(all)
    }

    /// The app ended while it started a run: find out whether the run began.
    fn recover_messages(&self, rule: &ChatRule) -> Result<(), String> {
        let failed = |error: crate::db::DbError| error.to_string();
        for (id, taken) in self
            .db
            .begun_messages(&rule.app, &rule.account)
            .map_err(failed)?
        {
            let event = taken.trim_start_matches("start:");
            match self.db.event_run(event).map_err(failed)? {
                Some(run) => self.db.message_run(&[id], &run).map_err(failed)?,
                None => {
                    self.db.take_messages(&[id], &taken, "").map_err(failed)?;
                }
            }
        }
        Ok(())
    }

    async fn start_for_chat(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        rule: &ChatRule,
        waiting: &Waiting,
        budget: &mut usize,
    ) -> Result<Option<String>, String> {
        let failed = |error: crate::db::DbError| error.to_string();
        let files = self.save_chat_files(watcher, rule, waiting).await?;
        // Bringing a large file takes a while.
        let place = self.db.chat_place(&waiting.chat).map_err(failed)?;
        if !self.watcher_current(watcher)?
            || !self.refresh_budget(budget)?
            || place.is_none_or(|place| place.state == State::Person)
            || !self.still_waits(rule, waiting)?
        {
            return Ok(None);
        }
        let first = waiting.messages.first().map(|one| one.id);
        let history = self.db.chat_history(&waiting.chat, first).map_err(failed)?;
        let last = self.db.last_answer(&waiting.chat).map_err(failed)?;
        // Nobody answered yet: that is longer ago than any time.
        let hours = last.map_or(NEVER, |at| (Utc::now() - at).num_hours().clamp(0, NEVER));
        let mut event = event(rule, waiting, &history, &files)?;
        event.insert("chatLastAnswer".into(), hours.to_string());
        let ids: Vec<i64> = waiting.messages.iter().map(|one| one.id).collect();
        let number = uuid::Uuid::new_v4().to_string();
        let mark = format!("start:{number}");
        // Someone may have answered by hand in this moment.
        if self.db.take_messages(&ids, "", &mark).map_err(failed)? == 0 {
            return Ok(None);
        }
        let _ = self.db.note_watcher(&waiting.chat, &watcher.id);
        match self.start_watcher(starter, watcher, event, &number) {
            Ok(run) => {
                let _ = self.db.message_run(&ids, &run);
                *budget = budget.saturating_sub(1);
                Ok(Some(run))
            }
            Err(error) => {
                self.db.take_messages(&ids, &mark, "").map_err(failed)?;
                Err(error)
            }
        }
    }

    /// Whether the messages are still the ones that were looked at: the customer
    /// can change one or take it back, while its files are fetched.
    fn still_waits(&self, rule: &ChatRule, waiting: &Waiting) -> Result<bool, String> {
        let now =
            (self.db.waiting_chats(&rule.app, &rule.account)).map_err(|error| error.to_string())?;
        let now = now.into_iter().find(|one| one.chat == waiting.chat);
        let now = now.map(|one| one.messages).unwrap_or_default();
        Ok((waiting.messages.iter()).all(|one| {
            now.iter()
                .any(|other| (other.id, other.kept_at) == (one.id, one.kept_at))
        }))
    }

    /// Bring the files of the messages into the folder of the conversation,
    /// where the steps of the workflow work too. What cannot be brought is named
    /// in the text that the workflow gets.
    async fn save_chat_files(
        &self,
        watcher: &Watcher,
        rule: &ChatRule,
        waiting: &Waiting,
    ) -> Result<Files, String> {
        let mut found = Files::default();
        if waiting.messages.iter().all(|one| one.files.is_empty()) {
            return Ok(found);
        }
        let workflow = (self.db.get_workflow(&watcher.workflow_id))
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("Unknown workflow '{}'.", watcher.workflow_id))?;
        let folder = crate::workspace::root(&self.db)
            .map(|root| crate::workspace::workflow_folder(&root, &workflow.definition.name, &workflow.definition.id))
            .map(|folder| chat_folder(&folder, &waiting.chat))
            .ok_or("There is no folder for the files of messages. Choose a workspace folder in Settings.")?;
        let app = crate::business::app(&rule.app).ok_or("Orchevia does not know this app.")?;
        let line = crate::business::line(&self.db, app, &rule.account)?;
        for message in &waiting.messages {
            let mut files = message.files.clone();
            for file in &mut files {
                if file.path.is_empty() || !Path::new(&file.path).is_file() {
                    bring(&line, file, &folder).await;
                }
                if file.path.is_empty() {
                    found.missing.push(file.name.clone());
                } else {
                    found.paths.push(file.path.clone());
                }
            }
            if files != message.files {
                let _ = self.db.file_is_here(message.id, &files);
            }
        }
        Ok(found)
    }
}

/// How long to wait for another message of the same person.
fn settle() -> Duration {
    Duration::from_std(SETTLE).unwrap_or_else(|_| Duration::seconds(8))
}

fn service_name(rule: &ChatRule) -> &str {
    crate::business::app(&rule.app).map_or(rule.app.as_str(), |app| app.name.as_str())
}

/// The hours since the last answer when there is none.
const NEVER: i64 = 9999;
const FOLDER: &str = "Conversations";

/// Where the runs for one conversation work, so that two customers never get
/// into each other's files.
pub(crate) fn chat_folder(workflow: &Path, chat: &str) -> PathBuf {
    workflow.join(FOLDER).join(chat)
}

/// The folder of the workflow above the one of a conversation.
pub(crate) fn folder_of_all(folder: &str) -> Option<PathBuf> {
    let folder = Path::new(folder);
    let id = folder.file_name()?.to_str()?;
    let above = folder.parent()?;
    let fits = super::is_chat_id(id) && above.file_name()? == FOLDER;
    above.parent().filter(|_| fits).map(Path::to_path_buf)
}

pub(crate) fn is_chat_folder(folder: &str) -> bool {
    folder_of_all(folder).is_some()
}

/// Fetch one file and save it. It stays without a path when that fails. Its
/// name is from somebody else, so it is made safe like the one of a mail.
pub(super) async fn bring(line: &super::line::Line, file: &mut ChatFile, folder: &Path) {
    let name = match crate::mailbox::takes(&file.name, 0) {
        Ok(name) => name,
        Err(why) => {
            eprintln!("[messages] not saved: {why}");
            return;
        }
    };
    let bytes = match services::fetch(line, file).await {
        Ok(bytes) => bytes,
        Err(trouble) => {
            eprintln!(
                "[messages] a file could not be fetched: {}",
                trouble.message
            );
            return;
        }
    };
    if let Err(problem) = crate::workspace::prepare(folder) {
        eprintln!("[messages] {problem}");
        return;
    }
    let named = vec![(name, bytes)];
    if let Ok(saved) = crate::mailbox::save_all(folder, named).await {
        if let Some(path) = saved.paths.first() {
            file.path = crate::paths::with_slashes(path);
        }
    }
}

#[derive(Debug, Default)]
struct Files {
    paths: Vec<String>,
    /// Names of files that could not be brought.
    missing: Vec<String>,
}

/// What the messages say together.
fn said(waiting: &Waiting) -> String {
    let texts = waiting.messages.iter().map(|one| one.text.trim());
    let texts: Vec<&str> = texts.filter(|text| !text.is_empty()).collect();
    texts.join("\n")
}

/// What a run gets from a conversation. Nothing is empty, so that a workflow
/// that asks for it can begin.
fn event(
    rule: &ChatRule,
    waiting: &Waiting,
    history: &str,
    files: &Files,
) -> Result<HashMap<String, String>, String> {
    let mut text = said(waiting);
    if !files.missing.is_empty() {
        let names = files.missing.join(", ");
        text.push_str(&format!("\n(Files that could not be fetched: {names})"));
    }
    let or = |text: String, other: &str| {
        if text.is_empty() {
            other.to_string()
        } else {
            text
        }
    };
    let name = if waiting.name.is_empty() {
        &waiting.title
    } else {
        &waiting.name
    };
    Ok(HashMap::from([
        ("chatId".to_string(), waiting.chat.clone()),
        ("chatApp".to_string(), service_name(rule).to_string()),
        (
            "chatFrom".to_string(),
            or(outside_text(name), "(unknown sender)"),
        ),
        (
            "chatText".to_string(),
            or(outside_text(&text), "(only files)"),
        ),
        (
            "chatHistory".to_string(),
            or(outside_text(history), "(this is the first message)"),
        ),
        (
            "chatFiles".to_string(),
            serde_json::to_string(&files.paths).map_err(|e| e.to_string())?,
        ),
    ]))
}
