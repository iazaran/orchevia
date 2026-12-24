//! **Prepare a reply draft** (v1.2.0): the second way of a **Send a message**
//! step. It puts a text into the thread of a mail as a draft that the person
//! reads and sends. See `outlook/drafts.rs`.

use super::steps::Live;
use super::*;
use crate::outlook::{self, Draft, Found, Problem, ReplyDraft};

/// The pauses between two looks for a draft after a lost answer.
const LOOKS: &[Duration] = if cfg!(test) {
    &[Duration::from_millis(20), Duration::from_millis(50)]
} else {
    &[
        Duration::from_secs(3),
        Duration::from_secs(10),
        Duration::from_secs(20),
        Duration::from_secs(30),
    ]
};

/// What this computer lacks for the draft, before a run starts.
pub(super) fn missing(db: &SqliteDb, draft: &ReplyDraft) -> Option<(&'static str, String)> {
    let accounts = outlook::list(db).unwrap_or_default();
    let id = draft.account.trim();
    // A value of the run says which one.
    if id.contains("{{") {
        return accounts.is_empty().then(|| {
            (
                "reply-mailbox-missing",
                "No Outlook mailbox is connected on this computer. Connect one in Settings under Keys.".into(),
            )
        });
    }
    match accounts.iter().find(|account| account.id == id) {
        None => Some((
            "reply-mailbox-missing",
            "The mailbox for the draft is not connected on this computer. Connect it in Settings under Keys, or choose another one in the step.".into(),
        )),
        Some(account) if !account.problem.is_empty() => Some((
            "reply-mailbox-missing",
            format!("{}: {}", account.address, account.problem),
        )),
        Some(_) => None,
    }
}

/// The text of the draft with the values of the run.
pub(super) fn text_of(
    config: &crate::workflow::NodeConfig,
    vars: &HashMap<String, String>,
) -> Result<String, String> {
    let text = config.message.as_deref().unwrap_or("");
    let text = crate::prompt::render_prompt_strict(text, vars)?;
    let text = text.trim();
    let count = text.chars().count();
    if count == 0 {
        Err("The reply is empty, so there is nothing to write.".into())
    } else if count > outlook::MAX_TEXT {
        Err(format!(
            "The reply is longer than {} characters. Make it shorter.",
            outlook::MAX_TEXT
        ))
    } else {
        Ok(text.to_string())
    }
}

/// Which mailbox and which mail, with the values of the run.
pub(super) fn place_of(
    draft: &ReplyDraft,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let render = |text: &str| crate::prompt::render_prompt_strict(text, vars);
    Ok((
        render(&draft.account)?.trim().to_string(),
        render(&draft.reply_to)?.trim().to_string(),
    ))
}

/// What a rehearsal shows. It reads nothing and writes nothing.
pub(super) fn would(
    db: &SqliteDb,
    config: &crate::workflow::NodeConfig,
    draft: &ReplyDraft,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let text = text_of(config, vars)?;
    let (account, _) = place_of(draft, vars)?;
    let place = outlook::account_name(db, &account)
        .unwrap_or_else(|| "a mailbox that is not connected".into());
    let who = if draft.all { " to everyone" } else { "" };
    Ok((
        format!("Write a draft of the reply{who} into {place}. Nothing is sent"),
        text,
    ))
}

pub(super) async fn write(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    draft: &ReplyDraft,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    if flag.load(Ordering::SeqCst) {
        return TaskOutcome::Cancelled;
    }
    let live = Live::start(db, task);
    let ready = live.vars().and_then(|vars| {
        let text = text_of(&task.node.config, &vars)?;
        let (account, mail) = place_of(draft, &vars)?;
        if mail.is_empty() {
            return Err("There is no mail to answer. Start this workflow with an automation that waits for new mails in Outlook.".into());
        }
        Ok((text, account, mail))
    });
    let (text, account, mail) = match ready {
        Ok(ready) => ready,
        Err(problem) => return live.fail(&problem),
    };
    // Without it, nobody could look for a draft after a lost answer.
    let thread =
        crate::web_request::unless_cancelled(flag, outlook::thread_of(db, &account, &mail));
    let thread = match thread.await {
        None => return live.cancel(),
        Some(Ok(thread)) => thread,
        Some(Err(problem)) => return live.fail(problem.text()),
    };
    let began = chrono::Utc::now();
    // Not ended halfway: it would be unknown whether the draft is there.
    let written = outlook::create_reply_draft(db, &account, &mail, &text, draft.all, flag).await;
    let (done, note) = match written {
        Ok(done) => (done, ""),
        Err(Problem::Unknown(why)) => {
            match look_for(db, &account, &thread, &text, began, flag).await {
                Some(done) => (
                    done,
                    "The connection broke off, so Orchevia looked: the draft is there, once.",
                ),
                None => {
                    let about = serde_json::json!({ "message": { "draftUnknown": {
                        "account": account,
                        "thread": thread,
                        "notBefore": began,
                    }}});
                    let problem = format!("{why} It is not known whether the draft was written. Look for it in Outlook before you run this step again, or there can be two.");
                    live.finish(NewNodeResult {
                        stdout: &text,
                        structured_json: &about.to_string(),
                        ..NewNodeResult::simple("", "", "failed", None, Some(&problem))
                    });
                    return TaskOutcome::Failed;
                }
            }
        }
        Err(_) if flag.load(Ordering::SeqCst) => return live.cancel(),
        Err(problem) => return live.fail(problem.text()),
    };
    let about = serde_json::json!({ "message": { "draft": done } });
    live.finish(NewNodeResult {
        stdout: &text,
        stderr: note,
        structured_json: &about.to_string(),
        ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
    });
    TaskOutcome::Succeeded
}

/// Look for the draft a few times. It never writes one.
async fn look_for(
    db: &SqliteDb,
    account: &str,
    thread: &str,
    text: &str,
    began: chrono::DateTime<chrono::Utc>,
    flag: &Arc<AtomicBool>,
) -> Option<Draft> {
    for pause in LOOKS {
        if !sleep_interruptible(*pause, flag).await {
            return None;
        }
        if let Ok(Found::Here(draft)) =
            outlook::find_reply_draft(db, account, thread, text, began).await
        {
            return Some(draft);
        }
    }
    None
}
