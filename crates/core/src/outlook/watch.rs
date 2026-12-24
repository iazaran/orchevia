//! **New mail** for a connected Outlook mailbox: the same rules as for a mail
//! server (`watch_web.rs`), with another way to know what is new.
//!
//! Outlook has no numbers that only grow. So this keeps the marks of the mails
//! that it knows, and asks for everything that arrived since `floor`, a day
//! before the newest one. A mail that shows up a little late is found, and
//! none is told twice. All times are Microsoft's, never the ones of this
//! computer.

use super::mails::{newest, read, since, Head};
use super::*;
use crate::schedule::Watcher;
use crate::scheduler::{RunStarter, Scheduler};
use crate::watch::{mentions, opened_during, shown_name};
use crate::watch_poll::{quiet, summary, Outcome, CHANGED};
use crate::watch_web::{
    goes_around, in_time, mail_event, mark, or, save_files, MAIL_PATIENCE, MAX_IN_A_ROW, MAX_QUEUE,
};
use std::collections::HashSet;

/// Who does not answer, for the text about it.
pub(crate) const HOST: &str = "Microsoft";
/// Marks that are kept. With more mails in a day the floor moves up earlier.
const MAX_KNOWN: usize = 500;
/// Pages with something new that one check reads. The others come next time.
const PAGES: usize = 5;
/// Before the first mail of an empty folder.
const BEGINNING: &str = "1970-01-01T00:00:00Z";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct State {
    /// Everything that arrived before this was looked at.
    floor: String,
    /// The mails since then that were looked at, each with its arrival.
    known: Vec<(String, String)>,
    pub(super) waiting: Vec<Head>,
    pub(super) read_at: Option<DateTime<Utc>>,
    /// More mails came than one check reads.
    pub(super) behind: bool,
    /// As in `watch_web::MailState`.
    sender: String,
    in_a_row: usize,
    started_at: Option<DateTime<Utc>>,
    held: bool,
}

fn time(at: &str) -> DateTime<Utc> {
    at.parse().unwrap_or(DateTime::UNIX_EPOCH)
}

fn text(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

impl State {
    fn know(&mut self, head: &Head) {
        self.known.push((mark(&head.id), head.at.clone()));
    }

    /// Move the floor up and forget what lies below it. Whatever lies above
    /// stays known, so the next look tells none of it again.
    fn settle(&mut self) {
        self.known.sort_by_key(|(_, at)| time(at));
        let Some((_, newest)) = self.known.last() else {
            return;
        };
        let mut floor = time(&self.floor).max(time(newest) - chrono::Duration::days(1));
        if let Some((_, oldest)) = self
            .known
            .len()
            .checked_sub(MAX_KNOWN)
            .and_then(|at| self.known.get(at))
        {
            floor = floor.max(time(oldest));
        }
        self.known.retain(|(_, at)| time(at) >= floor);
        self.floor = text(floor);
    }
}

/// Sender and subject of the newest mails, for **Try it**. Newest first.
pub(crate) async fn look(
    db: &SqliteDb,
    place: &crate::mailbox::Mailbox,
) -> Result<Vec<(String, String)>, String> {
    let mailbox = Mailbox::open(db, &place.account)?;
    let page = newest(&mailbox, &place.folder, 25).await?;
    Ok(page
        .heads
        .into_iter()
        .map(|head| (head.from, head.subject))
        .collect())
}

/// Add the new mails to the ones that wait, oldest first. The first look only
/// learns what is there, and takes the newest one `with_newest`.
pub(super) async fn read_new(
    mailbox: &Mailbox<'_>,
    folder: &str,
    state: &mut State,
    first: bool,
    with_newest: bool,
    wanted: impl Fn(&Head) -> bool,
) -> Result<(), String> {
    if first {
        // Everything that is there now is known.
        let page = in_time(HOST, async { Ok(newest(mailbox, folder, 100).await?) }).await?;
        for head in &page.heads {
            state.know(head);
        }
        // Behind the last one of a full page there can be more of the same
        // second.
        state.floor = match (&page.last, page.next) {
            (Some(last), Some(_)) => text(time(last) + chrono::Duration::seconds(1)),
            _ => BEGINNING.into(),
        };
        state.settle();
        if with_newest {
            state.waiting.extend(page.heads.into_iter().find(&wanted));
        }
        return Ok(());
    }
    let mut known: HashSet<String> = state.known.iter().map(|(mark, _)| mark.clone()).collect();
    let mut from = state.floor.clone();
    let mut next: Option<String> = None;
    let mut pages = 0;
    state.behind = false;
    loop {
        if pages == PAGES || state.waiting.len() >= MAX_QUEUE {
            state.behind = true;
            break;
        }
        let page = in_time(HOST, async {
            Ok(since(mailbox, folder, &from, next.as_deref()).await?)
        });
        let page = page.await?;
        let fresh: Vec<Head> = page
            .heads
            .into_iter()
            .filter(|head| known.insert(mark(&head.id)))
            .collect();
        pages += usize::from(!fresh.is_empty());
        for head in &fresh {
            state.know(head);
        }
        state.waiting.extend(fresh.into_iter().filter(&wanted));
        match (page.next, page.last) {
            (None, _) => break,
            // From the last mail on, and not by the page number: when
            // somebody deletes a mail meanwhile, the numbers move and one
            // would be skipped.
            (_, Some(last)) if time(&last) > time(&from) => {
                from = text(time(&last));
                next = None;
            }
            (link, _) => next = link,
        }
    }
    state.settle();
    Ok(())
}

impl Scheduler {
    pub(crate) async fn poll_outlook(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let place = watcher.mailbox.clone().unwrap_or_default();
        // A pause that Microsoft asked for is no trouble: nothing is lost.
        let pause = || {
            busy(&place.account).map(|left| {
                quiet(format!(
                    "Microsoft asks for a pause. It looks again in {left}"
                ))
            })
        };
        if let Some(pause) = pause() {
            return pause;
        }
        let looked = self.look_at_outlook(starter, watcher, &place, now, budget);
        match looked.await {
            Err(problem) => pause().unwrap_or(Err(problem)),
            done => done,
        }
    }

    async fn look_at_outlook(
        &self,
        starter: &Arc<dyn RunStarter>,
        watcher: &Watcher,
        place: &crate::mailbox::Mailbox,
        now: DateTime<Utc>,
        budget: &mut usize,
    ) -> Outcome {
        let mailbox = Mailbox::open(&self.db, &place.account)?;
        let began = Instant::now();
        let stored = self.watch_state::<State>(watcher)?;
        let first = stored.is_none();
        let mut state = stored.unwrap_or_default();
        let room = state.waiting.len() < MAX_QUEUE;
        if first || (room && (state.behind || Self::look_now(watcher, state.read_at, now))) {
            self.read_outlook(watcher, &mailbox, &place.folder, &mut state, first)
                .await?;
            state.read_at = Some(now);
            self.save_watch_state(watcher, &state)?;
            if first && state.waiting.is_empty() {
                return quiet("first check done. The next new mail starts a run");
            }
        }
        let mut done = Vec::new();
        while !state.waiting.is_empty() {
            // The other automations wait too.
            if began.elapsed() > MAIL_PATIENCE || !self.may_start(watcher, None, budget)? {
                break;
            }
            let next = state
                .waiting
                .first()
                .map(|head| (&*head.address, &*head.at));
            let in_a_row = self.led_to(watcher, &state.sender, state.in_a_row, next)?;
            if goes_around(in_a_row, state.started_at, now) {
                if !state.held {
                    state.held = true;
                    self.save_watch_state(watcher, &state)?;
                    self.tell_circle(watcher, in_a_row, &state.sender);
                }
                break;
            }
            let folder = watcher.repo_dir.trim();
            let mut claimed = state.clone();
            let head = claimed.waiting.remove(0);
            let mail = in_time(HOST, async {
                Ok(read(&mailbox, &head.id, !folder.is_empty()).await?)
            });
            let Some(mut mail) = mail.await? else {
                // Somebody deleted it since.
                state = claimed;
                self.save_watch_state(watcher, &state)?;
                continue;
            };
            // A large mail takes a while. Its files belong into the folder
            // that the person wants now.
            if !self.watcher_current(watcher)? {
                return Err(CHANGED.into());
            }
            let saved = save_files(folder, &mut mail).await?;
            let mut event = mail_event(&mail, &saved)?;
            event.insert("mailId".into(), head.id);
            event.insert("mailThread".into(), head.thread);
            claimed.held &= in_a_row >= MAX_IN_A_ROW;
            claimed.in_a_row = in_a_row;
            claimed.sender = head.address;
            claimed.started_at = Some(now);
            let started = self.start_claimed(starter, watcher, &state, &claimed, event, budget);
            let run = started.inspect_err(|_| saved.remove())?;
            state = claimed;
            done.push(format!(
                "{} → {run}",
                shown_name(or(&mail.subject, "a mail"))
            ));
            if !folder.is_empty() {
                self.tell_left_out(watcher, &mut mail);
            }
        }
        if done.is_empty() && state.waiting.is_empty() {
            return quiet("no new mails");
        }
        if state.held && done.is_empty() {
            return quiet(format!(
                "each run was followed by the next mail, so it starts one run an hour ({} waiting)",
                state.waiting.len()
            ));
        }
        summary(watcher, &done, state.waiting.len(), "new mail")
    }

    /// [`read_new`], without the mails that the workflow itself sent.
    async fn read_outlook(
        &self,
        watcher: &Watcher,
        mailbox: &Mailbox<'_>,
        folder: &str,
        state: &mut State,
        first: bool,
    ) -> Result<(), String> {
        let before = state.read_at.map(|at| at - chrono::Duration::minutes(1));
        // A mail that the workflow itself sent must not start the next run.
        let spans = self.work_spans(watcher, before, None)?;
        let wanted = |head: &Head| {
            let own = head.address.eq_ignore_ascii_case(&mailbox.account.address)
                && opened_during(&head.at, &spans);
            !own && mentions(
                &format!("{}\n{}", head.from, head.subject),
                watcher.words.as_deref(),
            )
        };
        let with_newest = watcher.start_with_newest;
        read_new(mailbox, folder, state, first, with_newest, wanted).await
    }
}

#[cfg(test)]
#[test]
fn a_floor_never_passes_a_mail_that_it_does_not_know() {
    let mut state = State::default();
    let start = time("2026-12-24T10:00:00Z");
    for number in 0..700 {
        state.known.push((
            format!("m{number}"),
            text(start + chrono::Duration::seconds(number / 2)),
        ));
    }
    state.settle();
    assert_eq!(state.known.len(), MAX_KNOWN);
    // Both mails of that second are still known.
    assert_eq!(state.floor, "2026-12-24T10:01:40Z");
    assert_eq!(state.known[0].0, "m200");
    state
        .known
        .push(("next".into(), "2026-12-27T00:00:00.5Z".into()));
    state.settle();
    assert_eq!(
        (state.floor.as_str(), state.known.len()),
        ("2026-12-26T00:00:00Z", 1)
    );
}
