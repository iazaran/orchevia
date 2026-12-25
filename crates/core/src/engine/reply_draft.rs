//! **Prepare a reply draft** (v1.2.0): the second way of a **Send a message**
//! step. It puts a text into the thread of a mail as a draft that the person
//! reads and sends. See `outlook/drafts.rs`.

use super::sending::Sending;
use super::steps::Live;
use super::*;
use crate::actions::{Action, End, Intent, Kind, Look, Proof, Start, State};
use crate::exact::Planned;
use crate::outlook::{self, Answered, Draft, Found, Problem, ReplyDraft};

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
    // Only the mail that starts the run says which one.
    if id.contains("{{") {
        return None;
    }
    match accounts.iter().find(|account| account.id == id) {
        None => Some((
            "reply-mailbox-missing",
            "The mailbox for the draft is not connected on this computer. Connect it in Settings under Apps, or choose another one in the step.".into(),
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

/// The mailbox, the mail and its thread that a step writes into.
struct Goal {
    account: String,
    mail: String,
    answered: Answered,
}

async fn goal(db: &SqliteDb, account: String, mail: String) -> Result<Goal, Problem> {
    if mail.is_empty() {
        return Err(Problem::Refused("There is no mail to answer. Start this workflow with an automation that waits for new mails in Outlook.".into()));
    }
    let answered = outlook::mail_to_answer(db, &account, &mail).await?;
    Ok(Goal {
        account,
        mail,
        answered,
    })
}

/// What an exact approval shows. It reads the mail that is answered.
pub(super) fn plan(
    db: &SqliteDb,
    config: &crate::workflow::NodeConfig,
    draft: &ReplyDraft,
    vars: &HashMap<String, String>,
) -> Result<Planned, String> {
    let content = text_of(config, vars)?;
    let (account, mail) = place_of(draft, vars)?;
    let broken = || Problem::Refused("The mailbox could not be asked. Try it again.".into());
    let goal =
        wait_for(goal(db, account, mail), broken).map_err(|problem| problem.text().to_string())?;
    Ok(Planned {
        does: "Write a reply draft. Nothing is sent".into(),
        target: goal.answered.target(draft.all),
        place: format!("{}|{}|{}", goal.account, goal.mail, draft.all),
        account: goal.answered.address,
        content,
        most: Some(outlook::MAX_TEXT),
        ..Planned::new(Kind::Draft)
    })
}

/// The mail that a planned draft answers, for its line in the record.
pub(super) fn mail_in(place: &str) -> String {
    place.split('|').nth(1).unwrap_or("").to_string()
}

/// Wait for an answer of a mailbox or an app, from a thread that may wait.
pub(super) fn wait_for<T: Send, E: Send>(
    work: impl std::future::Future<Output = Result<T, E>> + Send,
    broken: impl Fn() -> E + Sync,
) -> Result<T, E> {
    let own = |work| {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build();
        runtime.map_err(|_| broken())?.block_on(work)
    };
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return own(work);
    };
    // One that has only this thread cannot do anything while it waits here.
    let alone = handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::CurrentThread;
    let wait = move || {
        if alone {
            own(work)
        } else {
            handle.block_on(work)
        }
    };
    std::thread::scope(|scope| scope.spawn(wait).join()).unwrap_or_else(|_| Err(broken()))
}

/// What earlier tries of this step left open, as the mailbox has it now.
async fn looked_up(
    db: &SqliteDb,
    task: &TaskInput,
    goal: &Goal,
    all_now: bool,
) -> Result<HashMap<i64, Look>, String> {
    let lines = db
        .sent_before(&task.run_id, &task.node.id)
        .map_err(|error| error.to_string())?;
    let known = db.known_ids(Kind::Draft).map_err(|e| e.to_string())?;
    let mut found = HashMap::new();
    for line in lines {
        let open = matches!(line.state, State::Pending | State::Uncertain);
        if !open || line.kind != Kind::Draft || line.part != goal.mail {
            continue;
        }
        let answered = &goal.answered;
        // That try can have been for more or fewer people.
        let all = if line.target == answered.target(!all_now) {
            !all_now
        } else {
            all_now
        };
        let look = if let Some(why) = sending::not_as_then(&line, &answered.address, "Outlook") {
            Look::unsure(why)
        } else if !line.whole() || line.target != answered.target(all) {
            Look::unsure("It is not known any more who should get that draft, or its whole text.")
        } else {
            let (account, words) = (&goal.account, &line.content);
            let since = line.created_at;
            let seen = outlook::find_reply_draft(db, account, answered, all, words, since, &known);
            match seen.await {
                Ok(Found::Here(draft)) => Look::There {
                    id: draft.id,
                    url: draft.link,
                },
                Ok(Found::Nowhere) => Look::NotThere,
                Ok(Found::CannotSay(why)) => Look::unsure(why),
                Err(problem) => Look::unsure(problem.text()),
            }
        };
        found.insert(line.id, look);
    }
    Ok(found)
}

/// The same for the approval in front of the step.
pub(super) fn look(
    db: &SqliteDb,
    task: &TaskInput,
    draft: &ReplyDraft,
) -> Result<HashMap<i64, Look>, String> {
    let (id, name) = (&task.workflow_id, &task.workflow_name);
    let vars = build_vars(db, id, name, &task.run_id, &task.inputs);
    let (account, mail) = place_of(draft, &vars.map_err(|error| error.to_string())?)?;
    let looks = async {
        let goal = goal(db, account, mail).await;
        let goal = goal.map_err(|problem| problem.text().to_string())?;
        looked_up(db, task, &goal, draft.all).await
    };
    wait_for(looks, || {
        "The mailbox could not be asked. Try it again.".into()
    })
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
        let text = match &task.approved {
            Some(approved) => approved.action.content.trim().to_string(),
            None => text_of(&task.node.config, &vars)?,
        };
        let (account, mail) = place_of(draft, &vars)?;
        Ok((text, account, mail))
    });
    let (text, account, mail) = match ready {
        Ok(ready) => ready,
        Err(problem) => return live.fail(&problem),
    };
    // Without its thread, nobody could look for a draft after a lost answer.
    let goal = match crate::web_request::unless_cancelled(flag, goal(db, account, mail)).await {
        None => return live.cancel(),
        Some(Ok(goal)) => goal,
        Some(Err(problem)) => return live.fail(problem.text()),
    };
    let looked = match looked_up(db, task, &goal, draft.all).await {
        Ok(looked) => looked,
        Err(problem) => return live.fail(&problem),
    };
    let sending = Sending::of(db, task);
    let intent = Intent {
        part: goal.mail.clone(),
        target: goal.answered.target(draft.all),
        account: goal.answered.address.clone(),
        content: text.clone(),
        ..Intent::default()
    };
    let look = |line: &Action| looked.get(&line.id).cloned().unwrap_or(Look::Unknown);
    let line = match sending.begin(Kind::Draft, intent, look) {
        Ok(Start::Go(line)) => line,
        Ok(Start::Ask(problem)) | Err(problem) => return live.fail(&problem),
        Ok(Start::Done(action)) => {
            let done = Draft {
                account: goal.account,
                id: action.external_id.clone(),
                thread: goal.answered.thread,
                link: action.url.clone(),
                subject: goal.answered.subject,
                to: vec![goal.answered.from],
            };
            return live.repeat(
                &action,
                Some(&text),
                serde_json::json!({ "message": { "draft": done } }),
            );
        }
    };
    let began = chrono::Utc::now();
    // Not ended halfway: it would be unknown whether the draft is there.
    let written =
        outlook::create_reply_draft(db, &goal.account, &goal.mail, &text, draft.all, flag).await;
    let (done, note) = match written {
        Ok(done) => {
            sending.end(line, &End::answered(&done.id, &done.link));
            (done, "")
        }
        Err(Problem::Unknown(why)) => {
            let thread = &goal.answered.thread;
            match look_for(db, &goal, draft.all, &text, began, flag).await {
                Some(done) => {
                    let found = End::Confirmed {
                        proof: Proof::Found,
                        id: done.id.clone(),
                        url: done.link.clone(),
                    };
                    sending.end(line, &found);
                    (
                        done,
                        "The connection broke off, so Orchevia looked: the draft is there, once.",
                    )
                }
                None => {
                    sending.end(line, &End::lost(&why));
                    let about = serde_json::json!({ "message": { "draftUnknown": {
                        "account": goal.account,
                        "thread": thread,
                        "notBefore": began,
                    }}});
                    let problem = format!("{why} It is not known whether the draft was written. When this run goes on, Orchevia looks for it before it writes one.");
                    live.finish(NewNodeResult {
                        stdout: &text,
                        structured_json: &about.to_string(),
                        ..NewNodeResult::simple("", "", "failed", None, Some(&problem))
                    });
                    return TaskOutcome::Failed;
                }
            }
        }
        Err(problem) => {
            sending.end(line, &End::refused(problem.text()));
            if flag.load(Ordering::SeqCst) {
                return live.cancel();
            }
            return live.fail(problem.text());
        }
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
    goal: &Goal,
    all: bool,
    text: &str,
    began: chrono::DateTime<chrono::Utc>,
    flag: &Arc<AtomicBool>,
) -> Option<Draft> {
    let known = db.known_ids(Kind::Draft).ok()?;
    for pause in LOOKS {
        if !sleep_interruptible(*pause, flag).await {
            return None;
        }
        let (account, answered) = (&goal.account, &goal.answered);
        let seen = outlook::find_reply_draft(db, account, answered, all, text, began, &known);
        if let Ok(Found::Here(draft)) = seen.await {
            return Some(draft);
        }
    }
    None
}
