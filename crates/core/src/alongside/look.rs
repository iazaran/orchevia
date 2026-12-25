//! Looking: what is new in the place that the person chose, and what they did
//! in the places that they named. It uses the same code as the watchers, with
//! a memory of its own, so it takes nothing away from an automation.
//!
//! It only reads. A mail stays unread, and nothing is moved or written.

use super::*;
use crate::mailbox::{Mail, Mailbox};
use crate::record_table::Table;
use crate::watch::{full_path, mentions, scan_folder, shown_name, FolderState, FoundFile, Gets};
use crate::watch_web::{
    in_time, mail_event, read_new_heads, save_files, EntryState, MailState, Site,
};
use crate::workflow::Workflow;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// New things that one look takes. The others wait for the next one.
const AT_ONCE: usize = 20;
/// Things that may wait in a folder for the next look.
const WAITING: usize = 200;
/// The largest file whose text is compared.
const MAX_FILE: u64 = 200_000;
/// The largest file that is known again by its content.
const MAX_KNOWN_FILE: u64 = 50_000_000;
/// Seconds between two looks at what the person did.
const COMPARE_FILES: i64 = 60;
const COMPARE_MAILS: i64 = 300;
/// Two clocks are never quite the same.
const SLACK: i64 = 10;
/// Without a look for so long, the computer slept or Orchevia was closed.
const GAP_MINUTES: i64 = 20;
const TOO_LATE: &str = "What was still waiting there when the time was over";
/// Letters that a name or a cell needs to say which item it is about.
const TELLING: usize = 4;

/// What the looks remember. Nobody sees it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Memory {
    /// A `FolderState`, an `EntryState` or the state of a mailbox.
    pub source: Option<Value>,
    /// The same as it was at the start, for the automation that comes of it.
    pub began: Option<Value>,
    sent: Option<Value>,
    files: Option<FolderState>,
    rows: Option<Rows>,
    looked: Option<DateTime<Utc>>,
    compared: Option<DateTime<Utc>>,
    /// The last sign of life, to notice a pause.
    alive: Option<DateTime<Utc>>,
    /// What went wrong at the last look for new things, and at the last one for
    /// what the person did. The two do not look at the same time.
    no_news: Option<String>,
    no_deeds: Option<String>,
}

/// The rows of the table that are known, as hashes, with how often each is
/// there.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Rows {
    head: String,
    known: BTreeMap<String, u32>,
}

/// A mail with what says where it belongs.
pub(crate) struct NewMail {
    pub mail: Mail,
    pub at: DateTime<Utc>,
    pub id: String,
    pub thread: String,
}

/// A mail that the person sent.
pub(crate) struct SentMail {
    /// The mails that it answers, the nearest first.
    pub answers: Vec<String>,
    pub thread: String,
    pub at: DateTime<Utc>,
    pub to: Vec<String>,
    pub subject: String,
    pub text: String,
}

/// What one look at the source found.
#[derive(Default)]
struct News {
    items: Vec<Item>,
    left_out: Vec<String>,
    /// More waits there.
    more: bool,
}

/// What one look at the other places found.
#[derive(Default)]
struct Deeds {
    mails: Vec<SentMail>,
    files: Vec<Made>,
    rows: Vec<Row>,
    left_out: Vec<String>,
}

/// A file in the folder with the person's results.
struct Made {
    path: String,
    at: DateTime<Utc>,
    content: String,
    text: Result<String, String>,
}

struct Row {
    head: String,
    line: String,
    table: String,
}

fn hash(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Private files of the items, such as those of a mail. They go with them.
pub(crate) fn folder_of(db: &SqliteDb, id: &str) -> Option<PathBuf> {
    let conn = db.connection().ok()?;
    let path = conn.path().filter(|path| !path.is_empty())?;
    Some(Path::new(path).parent()?.join("alongside").join(id))
}

pub(crate) fn delete_files(db: &SqliteDb, id: &str) {
    if let Some(folder) = folder_of(db, id) {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// Folders of comparisons that are gone, such as those of a deleted workflow.
pub(crate) fn tidy(db: &SqliteDb) {
    let Some(all) = folder_of(db, "").filter(|folder| folder.is_dir()) else {
        return;
    };
    let Ok(known) = db.observations() else { return };
    for entry in std::fs::read_dir(all).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !known.iter().any(|seen| seen.id == name) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

// -- New things ------------------------------------------------------------------------

impl News {
    /// An item with the inputs that an automation would give its run. It names
    /// no automation, because there is none.
    fn add(
        &mut self,
        workflow: &Workflow,
        watcher: &Watcher,
        event: &HashMap<String, String>,
        item: Item,
    ) {
        let odd = event.iter().any(|(name, value)| {
            crate::outside::is_outside_input(name) && !crate::watch::safe_event_value(name, value)
        });
        let inputs = match odd {
            true => Err("It has characters that no workflow takes.".to_string()),
            false => crate::scheduler::watcher_inputs(workflow, watcher, Some(event)),
        };
        match inputs {
            Ok(mut inputs) => {
                inputs.remove("automationKind");
                inputs.remove("automationId");
                self.items.push(Item {
                    inputs: inputs.into_iter().collect(),
                    ..item
                });
            }
            Err(problem) => self
                .left_out
                .push(format!("{}: {problem}", shown_name(&item.name))),
        }
    }
}

/// When the workflow itself was working in earnest: what changed then in the
/// folder is its own work.
fn spans(db: &SqliteDb, workflow_id: &str) -> Result<Vec<crate::watch::WorkSpan>, String> {
    let runs = db
        .list_workflow_runs(workflow_id, 50)
        .map_err(|e| e.to_string())?;
    let real = runs.iter().filter(|run| !run.execution.options.practice());
    Ok(real.map(|run| (run.started_at, run.finished_at)).collect())
}

fn stored_state<T: serde::de::DeserializeOwned>(state: Option<&Value>) -> Option<T> {
    T::deserialize(state?).ok()
}

fn to_state<T: Serialize>(state: &T) -> Result<Option<Value>, String> {
    serde_json::to_value(state)
        .map(Some)
        .map_err(|e| e.to_string())
}

/// Look at the source. Without a state this only learns what is there.
async fn news(
    db: &SqliteDb,
    seen: &Observation,
    workflow: &Workflow,
    state: &mut Option<Value>,
) -> Result<News, String> {
    let Some(watcher) = &seen.plan.watcher else {
        return Ok(News::default());
    };
    match watcher.kind {
        WatcherKind::FolderChanged => new_files(db, seen, watcher, workflow, state),
        WatcherKind::NewEntry => new_entries(seen, watcher, workflow, state).await,
        WatcherKind::NewMail => new_mails(db, seen, watcher, workflow, state).await,
        _ => Err("Orchevia cannot work alongside this kind of automation.".into()),
    }
}

fn new_files(
    db: &SqliteDb,
    seen: &Observation,
    watcher: &Watcher,
    workflow: &Workflow,
    state: &mut Option<Value>,
) -> Result<News, String> {
    let folder = watcher.repo_dir.as_str();
    let files = scan_folder(folder, watcher.pattern.as_deref())?;
    let Some(mut now) = stored_state::<FolderState>(state.as_ref()) else {
        *state = to_state(&FolderState::first(&files))?;
        return Ok(News::default());
    };
    let opens = seen.plan.takes(workflow).contents;
    let gets = if opens { Gets::Path } else { Gets::Name };
    let spans = spans(db, &seen.workflow_id)?;
    let notes = now.review(folder, &files, &spans, WAITING, gets);
    let mut news = News::default();
    for name in &notes.refused {
        news.left_out.push(format!(
            "{name}: its name has characters that are not safe in a workflow, such as quotes or $."
        ));
    }
    if notes.overflow > 0 {
        news.left_out
            .push(format!("{} files that arrived at once", notes.overflow));
    }
    let mut ready = now.settled();
    news.more = ready.len() > AT_ONCE;
    ready.truncate(AT_ONCE);
    for path in &ready {
        let whole = full_path(folder, path);
        let known = now.seen.contains_key(path);
        let list = serde_json::to_string(&[&whole]).map_err(|e| e.to_string())?;
        let event = HashMap::from([
            ("filePath".to_string(), whole.clone()),
            ("filePaths".to_string(), list),
            (
                "fileNames".to_string(),
                crate::lookout::names_text(&[(path.as_str(), known)]),
            ),
        ]);
        let at = files.iter().find(|file| file.path == *path).map(changed_at);
        let mut item = Item::new(path.clone(), at.unwrap_or_else(Utc::now), seen.version);
        item.link.path.clone_from(path);
        // A workflow that gets only names is no reason to open a file.
        if opens {
            item.link.content = content_of(Path::new(&whole));
        }
        news.add(workflow, watcher, &event, item);
    }
    now.claim(&ready);
    *state = to_state(&now)?;
    Ok(news)
}

/// When the file came or changed. A copy keeps the time of its original.
fn changed_at(file: &FoundFile) -> DateTime<Utc> {
    let last = file.changed.iter().flatten().max();
    last.map_or_else(Utc::now, |at| DateTime::<Utc>::from(*at).min(Utc::now()))
}

/// What is in the file, as a hash. Empty when it is too large to look at.
fn content_of(path: &Path) -> String {
    let small = std::fs::metadata(path)
        .is_ok_and(|meta| meta.is_file() && meta.len() > 0 && meta.len() <= MAX_KNOWN_FILE);
    let bytes = small.then(|| std::fs::read(path).ok()).flatten();
    bytes.map_or_else(String::new, |bytes| hash(&bytes))
}

async fn new_entries(
    seen: &Observation,
    watcher: &Watcher,
    workflow: &Workflow,
    state: &mut Option<Value>,
) -> Result<News, String> {
    let site = Site::read(watcher.address.as_deref().unwrap_or_default()).await?;
    let known = stored_state::<EntryState>(state.as_ref());
    let first = known.is_none();
    let mut now = known.unwrap_or_default();
    let mut news = News::default();
    let mut fresh = match first {
        true => Vec::new(),
        false => now.news(&site, watcher.words.as_deref()),
    };
    if fresh.len() > AT_ONCE {
        let more = fresh.len() - AT_ONCE;
        news.left_out
            .push(format!("{more} entries that came at once"));
        fresh.truncate(AT_ONCE);
    }
    now.remember(&site, Utc::now());
    // The oldest is first.
    for entry in fresh.into_iter().rev() {
        let one = std::slice::from_ref(&entry);
        let event = HashMap::from([
            ("entryList".to_string(), crate::lookout::headlines_text(one)),
            ("entries".to_string(), crate::watch_web::listed(one)?.0),
            ("entryTitle".to_string(), entry.title.clone()),
            ("entryUrl".to_string(), entry.url.clone()),
            (
                "entryText".to_string(),
                crate::watch_web::or(&entry.text, "(no text)").to_string(),
            ),
        ]);
        let mut item = Item::new(entry.title.clone(), Utc::now(), seen.version);
        item.from.clone_from(&entry.url);
        news.add(workflow, watcher, &event, item);
    }
    *state = to_state(&now)?;
    Ok(news)
}

async fn new_mails(
    db: &SqliteDb,
    seen: &Observation,
    watcher: &Watcher,
    workflow: &Workflow,
    state: &mut Option<Value>,
) -> Result<News, String> {
    let mailbox = watcher.mailbox.clone().unwrap_or_default();
    let words = watcher.words.as_deref();
    // Files are read only for a workflow that uses them.
    let files = seen.plan.takes(workflow).attached;
    let mails = if mailbox.is_outlook() {
        if let Some(left) = crate::outlook::busy(&mailbox.account) {
            return Err(format!(
                "Microsoft asks for a pause. It looks again in {left}."
            ));
        }
        crate::outlook::new_mails(db, &mailbox, words, files, AT_ONCE, state).await?
    } else {
        imap_mails(&mailbox, words, files, state).await?
    };
    let mut news = News {
        more: waits(state.as_ref()),
        ..News::default()
    };
    for new in mails {
        let NewMail {
            mut mail,
            at,
            id,
            thread,
        } = new;
        let subject = crate::watch_web::or(&mail.subject, "(no subject)").to_string();
        let mut item = Item::new(crate::watch::plain_line(&subject, 120), at, seen.version);
        item.from = crate::watch::plain_line(&mail.from, 120);
        let folder = files.then(|| folder_of(db, &seen.id)).flatten();
        let folder = folder.map(|folder| folder.join(&item.id));
        if let Some(folder) = &folder {
            std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        }
        let place = folder.map_or_else(String::new, |folder| crate::paths::with_slashes(&folder));
        let saved = save_files(&place, &mut mail).await?;
        let mut event = mail_event(&mail, &saved)?;
        // A mail server gives a run no ids either.
        if mailbox.is_outlook() {
            event.insert("mailId".into(), id.clone());
            event.insert("mailThread".into(), thread.clone());
        }
        item.link.mail = id;
        item.link.thread = thread;
        news.add(workflow, watcher, &event, item);
    }
    Ok(news)
}

/// Whether mails are known that no look took yet, in the state of a mailbox of
/// either kind.
fn waits(state: Option<&Value>) -> bool {
    state.is_some_and(|state| {
        let list = state["waiting"].as_array();
        state["behind"] == true || list.is_some_and(|list| !list.is_empty())
    })
}

async fn imap_mails(
    mailbox: &Mailbox,
    words: Option<&str>,
    files: bool,
    state: &mut Option<Value>,
) -> Result<Vec<NewMail>, String> {
    let known = stored_state::<MailState>(state.as_ref());
    let first = known.is_none();
    let mut now = known.unwrap_or_default();
    let wanted =
        |head: &crate::mailbox::Head| mentions(&format!("{}\n{}", head.from, head.subject), words);
    let mut session = read_new_heads(mailbox, &mut now, first, false, wanted).await?;
    now.read_at = Some(Utc::now());
    let mut found = Vec::new();
    while found.len() < AT_ONCE && !now.waiting.is_empty() {
        let head = now.waiting.remove(0);
        let host = &mailbox.host;
        let thread = in_time(host, session.threads(&[head.uid])).await?.pop();
        let mail = in_time(host, session.mail(head.uid, files)).await?;
        // Somebody moved or deleted it since.
        let (Some(mail), Some(thread)) = (mail, thread) else {
            continue;
        };
        found.push(NewMail {
            mail,
            at: head.at.parse().unwrap_or_else(|_| Utc::now()),
            id: thread.id,
            thread: String::new(),
        });
    }
    session.end().await;
    *state = to_state(&now)?;
    Ok(found)
}

// -- What the person did ---------------------------------------------------------------

async fn deeds(db: &SqliteDb, whole: &Whole, memory: &mut Memory) -> Result<Deeds, String> {
    let plan = &whole.seen.plan;
    let mut found = Deeds::default();
    if let Some(sent) = &plan.compare.sent {
        let mailbox = plan.watcher.as_ref().and_then(|one| one.mailbox.clone());
        let mailbox = mailbox.unwrap_or_default();
        let links = |of: fn(&Link) -> &String| -> HashSet<String> {
            let all = whole.items.iter().map(|item| of(&item.link).clone());
            all.filter(|id| !id.is_empty()).collect()
        };
        found.mails = if mailbox.is_outlook() {
            let threads = links(|link| &link.thread);
            let folder = crate::watch_web::or(&sent.folder, crate::outlook::SENT);
            crate::outlook::sent_mails(db, &mailbox.account, folder, &threads, &mut memory.sent)
                .await?
        } else {
            let mailbox = Mailbox {
                folder: sent.folder.clone(),
                ..mailbox
            };
            imap_sent(&mailbox, &links(|link| &link.mail), &mut memory.sent).await?
        };
    }
    if let Some(folder) = &plan.compare.folder {
        let known = whole.items.iter().any(|one| !one.link.content.is_empty());
        found.files = results(
            folder,
            &spans(db, &whole.seen.workflow_id)?,
            known || whole.seen.takes.is_some_and(|takes| takes.contents),
            &mut memory.files,
        )?;
    }
    if let Some(table) = &plan.compare.table {
        new_rows(table, &mut memory.rows, &mut found)?;
        // A real run of the workflow may have added them.
        let since = whole.seen.compared_at;
        let own = |span: &crate::watch::WorkSpan| {
            span.1
                .is_none_or(|end| since.is_none_or(|since| end >= since))
        };
        if spans(db, &whole.seen.workflow_id)?.iter().any(own) {
            found.rows.clear();
        }
    }
    Ok(found)
}

/// The answers to mails that are items. The others are not opened, and nothing
/// of them is kept.
async fn imap_sent(
    mailbox: &Mailbox,
    items: &HashSet<String>,
    state: &mut Option<Value>,
) -> Result<Vec<SentMail>, String> {
    let known = stored_state::<MailState>(state.as_ref());
    let first = known.is_none();
    let mut now = known.unwrap_or_default();
    let host = &mailbox.host;
    let mut found = Vec::new();
    loop {
        let mut session = read_new_heads(mailbox, &mut now, first, false, |_| true).await?;
        let numbers: Vec<u32> = std::mem::take(&mut now.waiting)
            .iter()
            .map(|head| head.uid)
            .collect();
        for page in numbers.chunks(50) {
            for thread in in_time(host, session.threads(page)).await? {
                if !thread.answers.iter().any(|id| items.contains(id)) {
                    continue;
                }
                let Some(mail) = in_time(host, session.mail(thread.uid, false)).await? else {
                    continue;
                };
                found.push(SentMail {
                    answers: thread.answers,
                    thread: String::new(),
                    at: thread.at.parse().unwrap_or_else(|_| Utc::now()),
                    to: thread.to,
                    subject: thread.subject,
                    text: mail.text,
                });
            }
        }
        session.end().await;
        if first || !now.behind {
            break;
        }
    }
    now.read_at = Some(Utc::now());
    *state = to_state(&now)?;
    Ok(found)
}

/// New and changed files in the folder with the results, once nothing writes
/// them any more. `known`: new things may be known again by their content.
fn results(
    folder: &str,
    spans: &[crate::watch::WorkSpan],
    known: bool,
    state: &mut Option<FolderState>,
) -> Result<Vec<Made>, String> {
    let files = scan_folder(folder, None)?;
    let Some(now) = state else {
        *state = Some(FolderState::first(&files));
        return Ok(Vec::new());
    };
    now.review(folder, &files, spans, WAITING, Gets::Name);
    let ready = now.settled();
    now.claim(&ready);
    let one = |path: &String| {
        let whole = Path::new(folder).join(path);
        let file = files.iter().find(|file| file.path == *path);
        Made {
            path: path.clone(),
            at: file.map_or_else(Utc::now, changed_at),
            content: if known {
                content_of(&whole)
            } else {
                String::new()
            },
            text: text_of(&whole),
        }
    };
    Ok(ready.iter().map(one).collect())
}

/// The text of a file, or why there is none to compare.
fn text_of(path: &Path) -> Result<String, String> {
    let name = crate::record_table::name_of(path);
    let cannot =
        || format!("The content of “{name}” cannot be compared, because it is not a plain text.");
    let meta = std::fs::metadata(path).map_err(|_| format!("“{name}” cannot be opened."))?;
    if meta.len() > MAX_FILE {
        return Err(format!("“{name}” is too large to compare its content."));
    }
    let bytes = std::fs::read(path).map_err(|_| format!("“{name}” cannot be opened."))?;
    if bytes.contains(&0) || bytes.starts_with(b"%PDF") {
        return Err(cannot());
    }
    String::from_utf8(bytes).map_err(|_| cannot())
}

fn new_rows(path: &str, state: &mut Option<Rows>, found: &mut Deeds) -> Result<(), String> {
    let path = Path::new(path);
    let table = Table::read(path, &[])?;
    let head = table.head();
    let mut now = Rows {
        head: head.clone(),
        known: BTreeMap::new(),
    };
    let mut before = state.take();
    let others = before
        .as_ref()
        .is_some_and(|before| before.head != head && !before.known.is_empty());
    if others {
        // Every row looks new then, and none of them is.
        found.left_out.push(format!(
            "The columns of “{}” changed. Rows that were added at the same time are not compared.",
            crate::record_table::name_of(path)
        ));
        before = None;
    }
    for row in 0..table.len() {
        let line = table.row_text(row);
        let mark = hash(line.trim_end().as_bytes())[..16].to_string();
        let number = now.known.entry(mark.clone()).or_default();
        *number += 1;
        let known = before
            .as_ref()
            .map(|before| before.known.get(&mark).copied().unwrap_or(0));
        if known.is_some_and(|known| *number > known) {
            found.rows.push(Row {
                head: head.clone(),
                line: line.trim_end().to_string(),
                table: crate::record_table::name_of(path),
            });
        }
    }
    *state = Some(now);
    Ok(())
}

// -- Which item it belongs to ------------------------------------------------------------

fn stem(path: &str) -> String {
    let name = compare::name_in(path);
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    stem.to_lowercase()
}

impl Whole {
    /// Items to which something that was done at this time can belong.
    fn before(&self, at: DateTime<Utc>) -> impl Iterator<Item = (usize, &Item)> {
        let slack = Duration::minutes(SLACK);
        (self.items.iter().enumerate()).filter(move |(_, item)| item.at <= at + slack)
    }

    /// Give it to the only item that it can belong to. With several, the
    /// person says which one it is.
    fn give(&mut self, to: &[usize], deed: Deed) {
        match to {
            [] => self.seen.add_loose(deed),
            [one] => self.items[*one].found(deed),
            several => {
                for at in several {
                    let item = &mut self.items[*at];
                    if item.is_free() {
                        item.may.push(deed.clone());
                    }
                }
            }
        }
    }

    fn add_mail(&mut self, mail: SentMail) {
        let SentMail {
            answers,
            thread,
            at,
            to,
            subject,
            text,
        } = mail;
        let subject = crate::watch::plain_line(&subject, 120);
        let (text, unread) = match text.len() <= MAX_TEXT {
            true => (text, String::new()),
            // The beginning is only shown. Alone it says nothing about the rest.
            false => (
                text.chars().take(MAX_TEXT / 4).collect(),
                format!("“{subject}” is too long to compare its content."),
            ),
        };
        let deed = Deed {
            id: super::new_id("deed"),
            kind: DeedKind::Mail,
            what: format!("You sent “{subject}”"),
            text,
            unread,
            place: to.join(", "),
            at,
            ..Deed::default()
        };
        if !thread.is_empty() {
            // Outlook names the thread and not the mail that is answered.
            let all: Vec<usize> = (self.before(at))
                .filter(|(_, item)| item.link.thread == thread)
                .map(|(at, _)| at)
                .collect();
            return self.give(&all, deed);
        }
        let of = |id: &String| {
            (self.items.iter()).position(|item| item.link.mail == *id && !id.is_empty())
        };
        let mut all: Vec<usize> = answers.iter().filter_map(of).collect();
        let nearest = answers.first().and_then(of);
        match nearest {
            // It answers this one. It can be an answer to the earlier ones of
            // the same thread too, and only the person knows that.
            Some(one) => {
                all.retain(|at| *at != one);
                for at in all {
                    let item = &mut self.items[at];
                    if item.is_free() {
                        item.may.push(deed.clone());
                    }
                }
                self.items[one].found(deed);
            }
            None => self.give(&all, deed),
        }
    }

    fn add_file(&mut self, file: Made) {
        let name = compare::name_in(&file.path).to_string();
        let (text, unread) = match file.text {
            Ok(text) => (text, String::new()),
            Err(why) => (String::new(), why),
        };
        // Saved once more: it is still the same work.
        let mut again = false;
        let known = (self.items.iter_mut())
            .flat_map(|item| {
                let done = item.did.iter_mut().flat_map(|did| did.deeds.iter_mut());
                done.chain(item.may.iter_mut())
            })
            .chain(self.seen.loose.iter_mut())
            .filter(|deed| deed.kind == DeedKind::File && deed.place == file.path);
        for deed in known {
            deed.text.clone_from(&text);
            deed.unread.clone_from(&unread);
            again = true;
        }
        if again {
            return;
        }
        self.settle_deed(Deed {
            id: super::new_id("deed"),
            kind: DeedKind::File,
            what: format!("You saved {name}"),
            text,
            place: file.path,
            at: file.at,
            unread,
            content: file.content,
        });
    }

    fn add_row(&mut self, row: Row) {
        self.settle_deed(Deed {
            id: super::new_id("deed"),
            kind: DeedKind::Row,
            what: format!("You added a row to {}", row.table),
            text: format!("{}\n{}", row.head, row.line),
            at: Utc::now(),
            ..Deed::default()
        });
    }

    fn settle_deed(&mut self, deed: Deed) {
        let to = self.homes(&deed);
        self.give(&to, deed);
    }

    /// The items that were there before it, without those that the person said
    /// it is not for.
    fn that_fit(&self, deed: &Deed, fits: impl Fn(&Item) -> bool) -> Vec<usize> {
        let all = self.before(deed.at);
        all.filter(|(_, item)| !item.not.contains(&deed.id) && fits(item))
            .map(|(at, _)| at)
            .collect()
    }

    /// The items that a file or a row can belong to.
    fn homes(&self, deed: &Deed) -> Vec<usize> {
        let of = |fits: &dyn Fn(&Item) -> bool| self.that_fit(deed, fits);
        if deed.kind == DeedKind::Row {
            return self.homes_of_row(deed);
        }
        if deed.kind != DeedKind::File {
            return Vec::new();
        }
        let name = compare::name_in(&deed.place);
        // The very same file, under any name.
        let same = of(&|item| !deed.content.is_empty() && item.link.content == deed.content);
        if !same.is_empty() {
            return same;
        }
        let suggested = of(&|item| {
            let mut acts = item.suggestion.iter().flat_map(|one| &one.acts);
            acts.any(|act| {
                act.kind == ActKind::File && !act.adds && compare::name_in(&act.place) == name
            })
        });
        if !suggested.is_empty() {
            return suggested;
        }
        let theirs = stem(name);
        of(&|item| {
            let own = stem(&item.link.path);
            own.chars().count() >= TELLING && theirs.contains(&own)
        })
    }

    /// A cell says which item it is when only one item has it.
    fn homes_of_row(&self, deed: &Deed) -> Vec<usize> {
        let (_, rows) = compare::table_of(&deed.text);
        let (mut sure, mut maybe) = (Vec::new(), Vec::new());
        for cell in rows.iter().flatten() {
            let cell = crate::values::alike(cell);
            if cell.chars().count() < TELLING {
                continue;
            }
            let all = self.that_fit(deed, |item| item.names(&cell));
            let into = if all.len() == 1 {
                &mut sure
            } else {
                &mut maybe
            };
            into.extend(all);
        }
        for all in [&mut sure, &mut maybe] {
            all.sort_unstable();
            all.dedup();
        }
        if sure.is_empty() {
            maybe
        } else {
            sure
        }
    }

    /// Something that belonged to nothing can belong to an item that came
    /// since, or to one whose suggestion is there now.
    pub(crate) fn sort_loose(&mut self) {
        for deed in std::mem::take(&mut self.seen.loose) {
            self.settle_deed(deed);
        }
    }
}

impl Item {
    /// Whether this value stands in what came or in what was suggested.
    fn names(&self, value: &str) -> bool {
        let own = self
            .inputs
            .iter()
            .filter(|(name, _)| crate::outside::is_outside_input(name));
        let own = own.map(|(_, text)| text.as_str());
        let acts = self.suggestion.iter().flat_map(|one| &one.acts);
        let acts = acts.map(|act| act.text.as_str());
        std::iter::once(self.name.as_str())
            .chain(own)
            .chain(acts)
            .any(|text| crate::values::alike(text).contains(value))
    }

    /// Something that the person did for this item was found.
    fn found(&mut self, deed: Deed) {
        match &mut self.did {
            None if self.may.is_empty() => {
                let at = deed.at;
                self.did = Some(Did {
                    how: How::Found,
                    same: false,
                    deeds: vec![deed],
                    at,
                });
            }
            None => self.may.push(deed),
            Some(did) if did.how == How::Found && !did.same => did.deeds.push(deed),
            // The person said it already.
            Some(_) => {}
        }
        self.settle();
    }

    /// More things of one kind than were suggested: only the person can say
    /// which one is meant.
    pub(crate) fn settle(&mut self) {
        let Some(suggestion) = &mut self.suggestion else {
            return;
        };
        let Some(did) = self.did.as_ref().filter(|did| did.how == How::Found) else {
            return;
        };
        for deed in did.deeds.iter().filter(|deed| deed.kind == DeedKind::Row) {
            compare::was_quicker(suggestion, deed);
        }
        let too_many = [DeedKind::Mail, DeedKind::File, DeedKind::Row]
            .iter()
            .any(|kind| {
                let done = did.deeds.iter().filter(|deed| deed.kind == *kind).count();
                let wanted = suggestion.acts.iter().map(|act| match (act.kind, kind) {
                    (ActKind::Row, DeedKind::Row) => compare::table_of(&act.text).1.len(),
                    (ActKind::File, DeedKind::File) | (ActKind::Mail, DeedKind::Mail) => 1,
                    _ => 0,
                });
                done > wanted.sum::<usize>().max(1)
            });
        if too_many {
            let did = self.did.take();
            self.may.extend(did.into_iter().flat_map(|did| did.deeds));
        }
    }
}

// -- One look ------------------------------------------------------------------------------

/// The first look, right after the yes: it only learns what is there, so that
/// what comes later is new. A place that cannot be read stops the start.
pub(crate) async fn begin(
    db: &SqliteDb,
    whole: &mut Whole,
    workflow: &Workflow,
) -> Result<(), String> {
    let mut source = None;
    news(db, &whole.seen, workflow, &mut source).await?;
    let mut memory = Memory {
        began: source.clone(),
        source,
        ..Memory::default()
    };
    deeds(db, whole, &mut memory).await?;
    let now = Utc::now();
    memory.looked = Some(now);
    memory.compared = Some(now);
    memory.alive = Some(now);
    whole.memory = memory;
    whole.seen.looked_at = Some(now);
    Ok(())
}

fn is_due(last: Option<DateTime<Utc>>, secs: i64, now: DateTime<Utc>) -> bool {
    last.is_none_or(|last| now < last || (now - last).num_seconds() >= secs)
}

/// Look at the places of one observation that are due. `true`: there is
/// something new to work on.
pub(crate) async fn look(db: &SqliteDb, id: &str, now: DateTime<Utc>) -> Result<bool, String> {
    let plainly = |e: DbError| e.to_string();
    let _turn = crate::lookout::hold(db, &format!("alongside {id}")).await;
    let Some(seen) = db.observation(id).map_err(plainly)? else {
        return Ok(false);
    };
    if !seen.stage.is_open() {
        return Ok(false);
    }
    let Some(workflow) = db.get_workflow(&seen.workflow_id).map_err(plainly)? else {
        return Ok(false);
    };
    let workflow = workflow.definition;
    let before = db.alongside_memory(id).map_err(plainly)?;
    let mut memory = before.clone();
    // A computer that slept for a while missed nothing: what came is still
    // there. But the person should know when nobody looked.
    let gap = memory
        .alive
        .filter(|at| now - *at > Duration::minutes(GAP_MINUTES));
    if memory
        .alive
        .is_none_or(|at| (now - at).num_minutes().abs() >= 5)
    {
        memory.alive = Some(now);
    }
    let every =
        |watcher: &Watcher| i64::try_from(watcher.source_interval_secs()).unwrap_or(i64::MAX);
    let mut news_now = None;
    let source = seen.plan.watcher.as_ref();
    let collects = seen.stage.collects() || seen.stage == Stage::Limit;
    // A changed workflow can get more than the person said yes to. What comes
    // meanwhile stays where it is until they say yes again.
    let may = collects && seen.allows(&workflow);
    if !may {
        memory.no_news = None;
    }
    if source.is_some_and(|watcher| may && is_due(memory.looked, every(watcher), now)) {
        memory.looked = Some(now);
        match news(db, &seen, &workflow, &mut memory.source).await {
            Ok(found) => {
                if found.more {
                    memory.looked = None;
                }
                news_now = Some(found);
                memory.no_news = None;
            }
            Err(problem) => memory.no_news = Some(problem),
        }
    }
    let pause = match seen.plan.compare.sent {
        Some(_) => COMPARE_MAILS,
        None => COMPARE_FILES,
    };
    // An answer to a mail that is no item yet would be passed over. So the
    // answers are looked at only after all the mails that came before them.
    let known = match (&seen.plan.compare.sent, collects) {
        (Some(_), true) => news_now.as_ref().is_some_and(|found| !found.more),
        _ => true,
    };
    let mut whole = Whole {
        items: db.alongside_items(id).map_err(plainly)?,
        seen,
        memory: Memory::default(),
        fresh: Vec::new(),
    };
    if let Some(found) = &news_now {
        whole.items.extend(found.items.iter().cloned());
    }
    let mut deeds_now = None;
    let compares = !whole.seen.plan.compare.is_empty();
    let tried = is_due(memory.compared, pause, now) && compares && known;
    if tried {
        memory.compared = Some(now);
        let mut after = memory.clone();
        match deeds(db, &whole, &mut after).await {
            Ok(found) => {
                memory = after;
                memory.no_deeds = None;
                deeds_now = Some(found);
            }
            Err(problem) => memory.no_deeds = Some(problem),
        }
    }
    let trouble = memory.no_news.clone().or_else(|| memory.no_deeds.clone());
    if memory == before && gap.is_none() {
        return Ok(false);
    }
    let found = db.change_observation(id, |whole| {
        // The words of this look are the last ones, whoever else changed the
        // items meanwhile.
        whole.memory = memory;
        if let Some(from) = gap {
            whole.seen.add_gap(from, now);
        }
        let since = whole.seen.trouble.as_ref().map_or(now, |old| old.since);
        let open = whole.seen.stage.is_open();
        whole.seen.trouble = trouble.filter(|_| open).map(|what| Trouble { since, what });
        let mut new = 0;
        if let Some(news) = news_now {
            whole.seen.looked_at = Some(now);
            for what in news.left_out {
                whole.seen.leave_out(what);
            }
            if news.more && now >= whole.seen.until {
                whole.seen.leave_out(TOO_LATE.into());
            }
            let collects = whole.seen.stage.collects() || whole.seen.stage == Stage::Limit;
            for item in news.items.into_iter().filter(|_| collects) {
                // It came after the time was over.
                if item.at > whole.seen.until {
                    continue;
                }
                if whole.items.len() >= MAX_ITEMS {
                    whole.seen.leave_out(shown_name(&item.name));
                    continue;
                }
                new += 1;
                whole.items.push(item);
            }
        }
        if let Some(deeds) = deeds_now {
            whole.seen.compared_at = Some(now);
            for what in deeds.left_out {
                whole.seen.leave_out(what);
            }
            deeds
                .mails
                .into_iter()
                .for_each(|mail| whole.add_mail(mail));
            deeds
                .files
                .into_iter()
                .for_each(|file| whole.add_file(file));
            deeds.rows.into_iter().for_each(|row| whole.add_row(row));
        }
        if new > 0 {
            whole.sort_loose();
        }
        // They are stored as new ones.
        let old = whole.items.len() - new;
        whole.fresh = whole.items.split_off(old);
        whole.tick(now);
        Ok(new > 0)
    });
    Ok(found.map_err(plainly)?.unwrap_or(false))
}
