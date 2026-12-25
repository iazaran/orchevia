//! The mails of a connected mailbox for a comparison (`alongside.rs`). It only
//! reads, as everything in `mails.rs`.

use super::mails::{one, read, words, Head};
use super::watch::{read_new, State, HOST};
use super::*;
use crate::alongside::look::{NewMail, SentMail};
use crate::watch::mentions;
use crate::watch_web::in_time;
use std::collections::HashSet;

/// Outlook knows the folder of the sent mails by this name in every language.
pub(crate) const SENT: &str = "sentitems";

/// The new mails of a folder, the oldest first and at most `most` of them. The
/// others wait in the state. `None` in the state: this look only learns what
/// is there.
pub(crate) async fn new_mails(
    db: &SqliteDb,
    place: &crate::mailbox::Mailbox,
    words: Option<&str>,
    files: bool,
    most: usize,
    state: &mut Option<Value>,
) -> Result<Vec<NewMail>, String> {
    let mailbox = Mailbox::open(db, &place.account)?;
    let known: Option<State> = state.as_ref().and_then(|one| State::deserialize(one).ok());
    let first = known.is_none();
    let mut now = known.unwrap_or_default();
    let wanted = |head: &Head| mentions(&format!("{}\n{}", head.from, head.subject), words);
    read_new(&mailbox, &place.folder, &mut now, first, false, wanted).await?;
    now.read_at = Some(Utc::now());
    let mut found = Vec::new();
    while found.len() < most && !now.waiting.is_empty() {
        let head = now.waiting.remove(0);
        let mail = in_time(HOST, async { Ok(read(&mailbox, &head.id, files).await?) });
        // Somebody deleted it since.
        let Some(mail) = mail.await? else { continue };
        found.push(NewMail {
            mail,
            at: head.at.parse().unwrap_or_else(|_| Utc::now()),
            id: head.id,
            thread: head.thread,
        });
    }
    *state = Some(serde_json::to_value(&now).map_err(|e| e.to_string())?);
    Ok(found)
}

/// The mails that the person sent in one of these threads since the last look.
/// Of all others neither a word nor a subject is kept.
pub(crate) async fn sent_mails(
    db: &SqliteDb,
    account: &str,
    folder: &str,
    threads: &HashSet<String>,
    state: &mut Option<Value>,
) -> Result<Vec<SentMail>, String> {
    let mailbox = Mailbox::open(db, account)?;
    let known: Option<State> = state.as_ref().and_then(|one| State::deserialize(one).ok());
    let first = known.is_none();
    let mut now = known.unwrap_or_default();
    let mut found = Vec::new();
    loop {
        read_new(&mailbox, folder, &mut now, first, false, |_| true).await?;
        for head in std::mem::take(&mut now.waiting) {
            if !threads.contains(&head.thread) {
                continue;
            }
            let mail = in_time(HOST, async {
                Ok(one(&mailbox, &head.id, "id,subject,body,toRecipients").await?)
            });
            let Some(mail) = mail.await? else { continue };
            let to = mail["toRecipients"].as_array().into_iter().flatten();
            found.push(SentMail {
                answers: Vec::new(),
                thread: head.thread,
                at: head.at.parse().unwrap_or_else(|_| Utc::now()),
                to: to
                    .filter_map(|one| one["emailAddress"]["address"].as_str())
                    .take(20)
                    .map(str::to_string)
                    .collect(),
                subject: head.subject,
                text: words(&mail),
            });
        }
        if first || !now.behind {
            break;
        }
    }
    now.read_at = Some(Utc::now());
    *state = Some(serde_json::to_value(&now).map_err(|e| e.to_string())?);
    Ok(found)
}
