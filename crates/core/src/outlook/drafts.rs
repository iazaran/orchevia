//! Reply drafts in the thread of a mail. A draft is written once: when no
//! answer comes back, nobody writes it again before [`find_reply_draft`] has
//! looked.

use super::mails::{one, words};
use super::*;

/// Longer ones are no mail that a person reads before they send it.
pub(crate) const MAX_TEXT: usize = 50_000;
const DRAFT: &str =
    "id,conversationId,isDraft,createdDateTime,from,subject,body,webLink,toRecipients,ccRecipients";
/// Mails of one thread that [`find_reply_draft`] goes through.
const PAGE: usize = 50;
const MAX_PAGES: usize = 10;
/// For this long after a try, a draft that is not there may still come.
const STILL_COMING: chrono::Duration = chrono::Duration::seconds(120);

/// What a **Send a message** step says when it writes a draft instead.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReplyDraft {
    /// The id of a connected mailbox, or `{{input.mailAccount}}`.
    pub account: String,
    /// The mail that it answers, such as `{{input.mailId}}`.
    pub reply_to: String,
    /// Also to everyone else who got the mail.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub all: bool,
}

impl ReplyDraft {
    /// What is wrong with it in a step with these settings. Mirrors
    /// `replyDraftProblems` in `src/lib/outlook.ts`.
    pub(crate) fn problems(&self, config: &crate::workflow::NodeConfig) -> Vec<String> {
        let mut problems = Vec::new();
        if self.account.trim().is_empty() {
            problems.push("Choose the mailbox for the draft.".to_string());
        }
        if self.reply_to.trim().is_empty() {
            problems.push("Choose the mail that the draft answers.".to_string());
        }
        if config.subject.is_some() || config.send_to.is_some() {
            problems.push(
                "A reply draft has the title and the people of the mail that it answers. Remove the title and the service.".to_string(),
            );
        }
        problems
    }
}

/// A draft as Microsoft has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    /// The id of the mailbox here.
    pub account: String,
    /// Stays the same when the draft is moved.
    pub id: String,
    pub thread: String,
    /// Opens it in Outlook on the web. Empty when Microsoft gave none.
    pub link: String,
    pub subject: String,
    /// Who gets it when the person sends it.
    pub to: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftState {
    /// It waits as it was written.
    Waiting,
    /// Somebody changed its words.
    Changed,
    Sent,
    /// It was deleted, or sent in a way that made it another mail.
    Gone,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftNow {
    pub state: DraftState,
    /// `None` when it is gone.
    pub draft: Option<Draft>,
}

/// What a search for a draft says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// It was written. It can be sent already.
    Here(Draft),
    /// It was not written, and it will not appear later. The mailbox has
    /// nothing newer of its own in this thread.
    Nowhere,
    /// Nobody can tell yet, for this reason.
    CannotSay(String),
}

/// The mail that a draft answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Answered {
    pub thread: String,
    pub subject: String,
    /// Who wrote it.
    pub from: String,
    /// The addresses that an answer goes to.
    pub back_to: Vec<String>,
    /// The mailbox that it is in.
    pub address: String,
}

impl Answered {
    /// Where the draft goes, for people.
    pub(crate) fn target(&self, all: bool) -> String {
        let subject = self.subject.trim();
        let about = if subject.is_empty() {
            "a mail without a title".to_string()
        } else {
            format!("“{subject}”")
        };
        let who = if all {
            format!("{} and everyone else in the mail", self.from)
        } else {
            self.from.clone()
        };
        format!(
            "Drafts of {}, as an answer to {who} on {about}",
            self.address
        )
    }
}

/// Look at the mail before a draft is written there.
pub(crate) async fn mail_to_answer(
    db: &SqliteDb,
    account: &str,
    mail: &str,
) -> Result<Answered, Problem> {
    let mailbox = Mailbox::open(db, account)?;
    one(&mailbox, mail, "id,conversationId,subject,from,replyTo")
        .await?
        .and_then(|mail| {
            let sender = &mail["from"]["emailAddress"];
            let text = |value: &Value| value.as_str().unwrap_or("").trim().to_string();
            let (name, address) = (text(&sender["name"]), text(&sender["address"]));
            let mut back_to = people(&mail, "replyTo");
            if back_to.is_empty() {
                back_to.push(address.clone());
            }
            Some(Answered {
                back_to,
                thread: id_in(&mail, "conversationId")?,
                subject: text(&mail["subject"]),
                from: if name.is_empty() || name == address {
                    address
                } else {
                    format!("{name} <{address}>")
                },
                address: mailbox.account.address.clone(),
            })
        })
        .ok_or_else(|| {
            here(format!(
                "The mail to answer is not in the mailbox {} any more.",
                mailbox.account.address
            ))
        })
}

/// Write a reply into the thread of a mail, as a draft. Nothing is sent.
///
/// It is one request that holds the text already, so a draft is there as a
/// whole or not at all. `stop` ends it only before that request goes out.
/// After [`Problem::Unknown`] the draft may exist: look with
/// [`find_reply_draft`], and never write it again without that.
pub(crate) async fn create_reply_draft(
    db: &SqliteDb,
    account: &str,
    mail: &str,
    text: &str,
    all: bool,
    stop: &AtomicBool,
) -> Result<Draft, Problem> {
    let text = text.trim();
    if text.is_empty() {
        return Err(here("The reply is empty, so there is nothing to write."));
    }
    if text.chars().count() > MAX_TEXT {
        return Err(here(format!(
            "The reply is longer than {MAX_TEXT} characters. Make it shorter."
        )));
    }
    if !is_id(mail) {
        return Err(here(NO_MAIL));
    }
    let mailbox = Mailbox::open(db, account)?;
    let path = format!(
        "/me/messages/{}/{}",
        crate::web_request::percent(mail),
        if all { "createReplyAll" } else { "createReply" }
    );
    // As text, letters such as `<b>` stay letters. A `comment` would be read
    // as HTML.
    let body = serde_json::json!({
        "message": { "body": { "contentType": "text", "content": text } }
    });
    let answer = mailbox
        .ask(Method::POST, &path, STEADY_IDS, Some(&body), MAX_JSON, stop)
        .await?
        .ok_or_else(|| {
            here(format!(
                "The mail to answer is not in the mailbox {} any more.",
                mailbox.account.address
            ))
        })?;
    let value: Value = serde_json::from_slice(&answer.bytes).unwrap_or_default();
    draft(account, &value)
        .filter(|_| value["isDraft"] != false)
        .ok_or_else(|| {
            Problem::Unknown("Microsoft's answer about the draft is not complete.".into())
        })
}

pub(crate) const NO_MAIL: &str = "This is not a mail of Outlook. Use the value “Mail in Outlook” of an automation that waits for new mails.";

const NOT_COMPLETE: &str =
    "Microsoft did not show this whole conversation. Open it in Outlook and look for the draft there.";

/// Whether a draft or mail goes to those that the answer is for.
fn is_for(written: &Draft, answered: &Answered, all: bool) -> bool {
    let has = |list: &[String], one: &String| list.iter().any(|it| it.eq_ignore_ascii_case(one));
    answered.back_to.iter().all(|one| has(&written.to, one))
        && (all || written.to.iter().all(|one| has(&answered.back_to, one)))
}

/// Look for a reply that may have been written: in the thread of this mail, by
/// this mailbox, for the same people, with exactly this text and not made
/// before `not_before`. This only reads.
pub(crate) async fn find_reply_draft(
    db: &SqliteDb,
    account: &str,
    answered: &Answered,
    all: bool,
    text: &str,
    not_before: DateTime<Utc>,
) -> Result<Found, Problem> {
    let thread = &answered.thread;
    if !is_id(thread) {
        return Err(here("This is not a thread of Outlook."));
    }
    let mailbox = Mailbox::open(db, account)?;
    // In all folders: the person can have moved or sent it already.
    let mut next = Some(format!(
        "/me/messages?$top={PAGE}&$filter=conversationId%20eq%20%27{}%27&$select={DRAFT}",
        crate::web_request::percent(thread)
    ));
    let mut pages = 0;
    // How far the clock of this computer is behind Microsoft's.
    let mut behind = chrono::Duration::zero();
    // Something newer that the person's mailbox wrote here, with other words.
    let mut similar = false;
    // The same words for other people, or from an address nobody knows here.
    let mut other = false;
    while let Some(path) = next.take() {
        pages += 1;
        if pages > MAX_PAGES {
            return Ok(Found::CannotSay(
                "This thread is too long to look through. Open it in Outlook and look for the draft there.".into(),
            ));
        }
        // What is on a page that is missing, nobody knows.
        let Some((page, date)) = mailbox.get_with_date(&path, AS_TEXT).await? else {
            return Ok(Found::CannotSay(NOT_COMPLETE.into()));
        };
        let Some(mails) = page["value"].as_array() else {
            return Ok(Found::CannotSay(NOT_COMPLETE.into()));
        };
        if let Some(date) = date {
            behind = date - Utc::now();
        }
        // Times of Microsoft have whole seconds.
        let since = not_before + behind - chrono::Duration::seconds(3);
        let newer = mails.iter().filter(|mail| {
            let made = mail["createdDateTime"].as_str();
            made.and_then(|at| at.parse::<DateTime<Utc>>().ok())
                .is_some_and(|at| at >= since)
        });
        for mail in newer {
            let own = mail["isDraft"] == true
                || mail["from"]["emailAddress"]["address"]
                    .as_str()
                    .is_some_and(|from| from.eq_ignore_ascii_case(&mailbox.account.address));
            let written = draft(account, mail).filter(|_| same_words(&words(mail), text));
            match written {
                Some(written) if is_for(&written, answered, all) => {
                    if own {
                        return Ok(Found::Here(written));
                    }
                    other = true;
                }
                Some(_) if own => other = true,
                _ => similar |= own,
            }
        }
        next = page["@odata.nextLink"].as_str().map(str::to_string);
    }
    if other {
        return Ok(Found::CannotSay(
            "This conversation has a newer draft or answer with the same words, but it is not certain that it is this one. Open it in Outlook and see who gets it.".into(),
        ));
    }
    // The person can have changed or sent it, or Outlook added something to it.
    if similar {
        return Ok(Found::CannotSay(
            "This conversation has a newer draft or answer of yours with other words. Open it in Outlook and see whether it is this one.".into(),
        ));
    }
    if Utc::now() - not_before < STILL_COMING {
        return Ok(Found::CannotSay(
            "The draft is not there yet. Microsoft may still be writing it. Look again in two minutes.".into(),
        ));
    }
    Ok(Found::Nowhere)
}

/// Look at a draft again: whether it still waits as it was written.
pub(crate) async fn open_draft(
    db: &SqliteDb,
    account: &str,
    id: &str,
    text: &str,
) -> Result<DraftNow, Problem> {
    if !is_id(id) {
        return Err(here("This is not a draft of Outlook."));
    }
    let mailbox = Mailbox::open(db, account)?;
    let value = one(&mailbox, id, DRAFT).await?;
    let Some((value, draft)) = value.and_then(|value| draft(account, &value).map(|d| (value, d)))
    else {
        return Ok(DraftNow {
            state: DraftState::Gone,
            draft: None,
        });
    };
    let state = if value["isDraft"] == false {
        DraftState::Sent
    } else if same_words(&words(&value), text) {
        DraftState::Waiting
    } else {
        DraftState::Changed
    };
    Ok(DraftNow {
        state,
        draft: Some(draft),
    })
}

/// The draft that a step of a run wrote, as it is now.
pub async fn draft_of_run(db: &SqliteDb, run_id: &str, result_id: i64) -> Result<DraftNow, String> {
    let rows = db.list_node_results(run_id).map_err(|e| e.to_string())?;
    let written = rows.into_iter().find(|row| row.id == result_id);
    let known = written.and_then(|row| {
        let about: Value = serde_json::from_str(&row.structured_json).ok()?;
        let draft: Draft = serde_json::from_value(about["message"]["draft"].clone()).ok()?;
        Some((draft, row.stdout))
    });
    let (draft, text) = known.ok_or("This step wrote no draft.")?;
    Ok(open_draft(db, &draft.account, &draft.id, &text).await?)
}

/// The addresses in one list of a mail.
fn people(mail: &Value, list: &str) -> Vec<String> {
    let list = mail[list].as_array().into_iter().flatten();
    list.filter_map(|one| one["emailAddress"]["address"].as_str())
        .map(|address| crate::watch::plain_line(address, 200))
        .filter(|address| !address.is_empty())
        .collect()
}

fn draft(account: &str, value: &Value) -> Option<Draft> {
    let mut to = people(value, "toRecipients");
    to.extend(people(value, "ccRecipients"));
    to.truncate(100);
    let link = value["webLink"].as_str().unwrap_or("");
    let link = if link.starts_with("https://") {
        link
    } else {
        ""
    };
    Some(Draft {
        account: account.trim().to_string(),
        id: id_in(value, "id")?,
        thread: id_in(value, "conversationId")?,
        link: link.to_string(),
        subject: value["subject"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(300)
            .collect(),
        to,
    })
}

/// Whether two texts have the same words. A mail server can write line ends
/// and spaces in another way, and nothing else.
fn same_words(one: &str, other: &str) -> bool {
    // `\u{feff}` and such are in no text that a person typed.
    let words = |text: &str| -> Vec<String> {
        text.split(|c: char| c.is_whitespace() || c == '\u{feff}')
            .filter(|word| !word.is_empty())
            .map(str::to_string)
            .collect()
    };
    words(one) == words(other)
}

#[cfg(test)]
#[test]
fn only_spaces_and_line_ends_may_differ() {
    assert!(same_words(
        "Hello  Ada,\r\n\r\nyes.\u{a0}\n",
        "Hello Ada,\n\nyes."
    ));
    assert!(!same_words("Hello Ada, yes", "Hello Ada, no"));
    assert!(!same_words("<b>Yes</b>", "Yes"));
    assert!(!same_words("Yes", "Yes. Best, Ada"));
}
