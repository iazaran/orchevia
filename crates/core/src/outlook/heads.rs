//! The heads of the mails since a day, for one look of the advisor
//! (`advisor.rs`). No text is read, and no watcher hears of it.

use super::mails::{newest, since, Head};
use super::*;
use crate::watch_web::in_time;

const PAGE: usize = 100;

/// A mail without its words.
pub(crate) struct SeenMail {
    pub thread: String,
    pub at: DateTime<Utc>,
    pub from: String,
    pub address: String,
    pub subject: String,
    pub attached: bool,
}

/// Newest first, back to `floor` and at most `most` of them. `true`: there
/// were more.
pub(crate) async fn heads_since(
    db: &SqliteDb,
    place: &crate::mailbox::Mailbox,
    folder: &str,
    floor: DateTime<Utc>,
    most: usize,
    cancel: &AtomicBool,
) -> Result<(Vec<SeenMail>, bool), String> {
    let mailbox = Mailbox::open(db, &place.account)?;
    let mut found: Vec<SeenMail> = Vec::new();
    let mut next: Option<String> = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok((found, true));
        }
        let page = in_time(HOST, async {
            Ok(match &next {
                None => newest(&mailbox, folder, PAGE).await?,
                Some(link) => since(&mailbox, folder, "", Some(link)).await?,
            })
        });
        let page = page.await?;
        for head in page.heads {
            let Ok(at) = head.at.parse::<DateTime<Utc>>() else {
                continue;
            };
            if at < floor {
                return Ok((found, false));
            }
            if found.len() == most {
                return Ok((found, true));
            }
            let Head {
                thread,
                from,
                address,
                subject,
                attached,
                ..
            } = head;
            found.push(SeenMail {
                thread,
                at,
                from,
                address,
                subject,
                attached,
            });
        }
        // A page of drafts alone has no head and goes on all the same.
        match page.next {
            Some(link) => next = Some(link),
            None => return Ok((found, false)),
        }
    }
}
