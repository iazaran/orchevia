//! **Ready actions for business apps** (v1.2.0): a web step that works with an
//! app by name, such as "Create a draft invoice in Odoo". See `business.rs`.
//!
//! What changes something is written down first. When its answer gets lost, the
//! step looks in the app before anything is done again, or it stops and says
//! where to look.

use super::sending::Sending;
use super::steps::Live;
use super::*;
use crate::actions::{
    digest_bytes, Action, Doing, End, Intent, Kind, Look, Mark, Proof, Start, State,
};
use crate::business::{self, Again, App, AppAction, Deed, Done, Door, Given, Seen, Trouble};
use crate::chats::act::{self, Goes};
use crate::exact::{Approved, Field, Planned};
use crate::file_step::{FileAction, FileWork};
use crate::web_request::Arrived;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// The pauses before each look for something whose answer got lost.
const LOOKS: &[Duration] = if cfg!(test) {
    &[Duration::ZERO, Duration::from_millis(20)]
} else {
    &[
        Duration::from_secs(2),
        Duration::from_secs(8),
        Duration::from_secs(20),
    ]
};

/// What a step keeps about its result beside the text.
pub(super) const ABOUT: &str = "app";
/// Before the name of the connection, in what a step would do.
pub(crate) const WITH_CONNECTION: &str = ", with the connection “";

/// What this computer lacks for the action, before a run starts.
pub(super) fn missing(db: &SqliteDb, action: &AppAction) -> Option<(&'static str, String)> {
    // An unknown action is a problem of the workflow, and its check says so.
    let (app, _) = action.known()?;
    let name = action.account.trim();
    let problem = if name.is_empty() && !app.is_own() {
        Some(format!(
            "Choose the connection to {} in the step.",
            app.name
        ))
    } else {
        business::missing(db, app, name, true)
    };
    problem.map(|problem| ("app-connection-missing", problem))
}

/// What an action does outside Orchevia. `None`: it only reads.
pub(super) fn kind_of(action: &AppAction) -> Option<Kind> {
    if action.changes() {
        Some(Kind::Web)
    } else {
        action.saves().then_some(Kind::File)
    }
}

// -- What a step is about to do -------------------------------------------------------

/// A file of this computer that goes to an app.
struct Upload {
    name: String,
    bytes: Vec<u8>,
    version: String,
}

/// An action with everything filled in and found.
struct Ready<'a> {
    app: &'static App,
    deed: &'static Deed,
    door: Door<'a>,
    given: Given,
    /// Names of the person with their numbers in the app.
    ids: Vec<(String, String)>,
    upload: Option<Upload>,
}

fn known(action: &AppAction) -> Result<(&'static App, &'static Deed), String> {
    action.known().ok_or_else(|| {
        "This version of Orchevia does not know this action. Update Orchevia, or choose the action again.".into()
    })
}

/// The values of the step, or those that the person approved.
fn values(
    task: &TaskInput,
    deed: &Deed,
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<Given, String> {
    let mut given = business::read(deed, action, vars)?;
    let hidden = act::hide(action, &mut given);
    if let Some(approved) = &task.approved {
        let fields = &approved.action.fields;
        if fields.len() != given.shown.len() {
            return Err("This step was changed after your yes. Run it again to look at it.".into());
        }
        for (shown, field) in given.shown.iter_mut().zip(fields) {
            shown.text.clone_from(&field.value);
        }
        let today = given.scope.get("today").clone();
        given.shown.extend(hidden);
        let texts = business::fields::back(&given.shown, given.most);
        given = business::fields::read(deed, &texts)?;
        given.scope.set("today", today);
        act::hide(action, &mut given);
        // The approved text has it already, or the person took it out.
        let notice = given.scope.get("notice").clone();
        given.scope.set(act::SEEN_NOTICE, notice);
        given.scope.set("notice", Value::Null);
    }
    Ok(given)
}

/// The step as a File step, for the rules about places on this computer.
fn as_file(task: &TaskInput, action: FileAction, path: String) -> TaskInput {
    let mut node = task.node.clone();
    node.kind = NodeKind::File;
    node.config.file = Some(FileWork {
        action,
        path,
        ..FileWork::default()
    });
    task.for_node(&node)
}

/// The file on this computer that a field names.
fn upload(
    db: &SqliteDb,
    task: &TaskInput,
    deed: &Deed,
    (action, given): (&AppAction, &Given),
    vars: &HashMap<String, String>,
) -> Result<Option<Upload>, String> {
    let field = (deed.fields.iter()).find(|field| field.kind == business::Kind::File);
    let Some(field) = field else {
        return Ok(None);
    };
    let shown = given.shown.iter().find(|one| one.field == field.name);
    let typed = action.fields.get(&field.name).cloned().unwrap_or_default();
    let changed = task.approved.as_ref().is_some_and(|one| one.action.edited);
    let path = match shown {
        // Those are the words of the person, without values to fill in.
        Some(shown) if changed => shown.text.clone(),
        _ => typed,
    };
    // A file that came or did not come with a message, for example.
    let empty = shown.is_none_or(|shown| matches!(shown.text.trim(), "" | "[]"));
    if empty && !field.required {
        return Ok(None);
    }
    let as_file = as_file(task, FileAction::Read, path);
    let (place, _) = steps::file_place(db, &as_file, vars)?;
    let name = place.path.file_name().map(|name| name.to_string_lossy());
    let name = name.map(|name| name.into_owned()).unwrap_or_default();
    let cannot = |why: String| format!("{}: “{name}” cannot be read: {why}", field.label);
    let size = std::fs::metadata(&place.path).map_err(|error| cannot(error.to_string()))?;
    if !size.is_file() {
        return Err(cannot("it is no file.".into()));
    }
    if size.len() > business::MAX_FILE as u64 {
        return Err(cannot("it is larger than 50 MB.".into()));
    }
    let bytes = std::fs::read(&place.path).map_err(|error| cannot(error.to_string()))?;
    if bytes.is_empty() {
        return Err(cannot("it is empty.".into()));
    }
    Ok(Some(Upload {
        version: digest_bytes(&bytes),
        name,
        bytes,
    }))
}

/// Fill everything in and look up what the person named. It changes nothing.
async fn get_ready<'a>(
    db: &'a SqliteDb,
    task: &TaskInput,
    action: &AppAction,
    vars: &HashMap<String, String>,
    flag: &Arc<AtomicBool>,
) -> Result<Ready<'a>, Trouble> {
    let (app, deed) = known(action)?;
    let mut given = values(task, deed, action, vars)?;
    let upload = upload(db, task, deed, (action, &given), vars)?;
    if let Some(upload) = &upload {
        given.scope.set("file.size", upload.bytes.len().into());
        let hash = business::quick_xor_hash(&upload.bytes);
        given.scope.set("file.hash", hash.into());
        given.scope.set("file.name", upload.name.clone().into());
        if deed.field("name").is_some() && given.scope.get("name").is_null() {
            given.scope.set("name", upload.name.clone().into());
        }
    }
    let mut door = Door::open(db, app, action.account.trim())?;
    door.cancel = Arc::clone(flag);
    door.timeout = integration_timeout(task);
    door.run.clone_from(&task.run_id);
    if !deed.reads {
        door.same_company().await?;
    }
    let ids = door.resolve(deed, &mut given).await?;
    Ok(Ready {
        app,
        deed,
        door,
        given,
        ids,
        upload,
    })
}

/// "Pennylane, Boulangerie SARL"
fn target(app: &App, door: &Door<'_>) -> String {
    match &door.company {
        Some(company) if !company.name.is_empty() => format!("{}, {}", app.name, company.name),
        _ => app.name.clone(),
    }
}

fn fields(given: &Given) -> Vec<Field> {
    let one = |shown: &business::fields::Shown| Field {
        name: shown.label.clone(),
        value: shown.text.clone(),
    };
    given.shown.iter().map(one).collect()
}

/// The words of an action for its line in the record. Another version of a
/// file is another thing.
fn content(planned: &Planned) -> String {
    let words = planned.words();
    match planned.revision.get(..12) {
        Some(version) if planned.kind == Kind::Web => format!("{words}\nVersion: {version}"),
        _ => words,
    }
}

pub(super) fn intent(planned: &Planned) -> Intent {
    Intent {
        target: planned.target.clone(),
        place: planned.place.clone(),
        account: planned.account.clone(),
        content: content(planned),
        fields: exact::parts(&planned.fields),
        ..Intent::default()
    }
}

impl Ready<'_> {
    /// Where a message of this step goes.
    fn goes(&self) -> Option<Goes> {
        Goes::in_scope(&self.given)
    }

    /// The app as a person knows it. An answer goes to the service of the
    /// customer.
    fn name(&self) -> String {
        self.goes()
            .map_or_else(|| self.app.name.clone(), |goes| goes.service)
    }

    fn plan(&self) -> Planned {
        let planned = self.plan_in_app();
        let Some(goes) = self.goes() else {
            return planned;
        };
        Planned {
            does: act::does(self.deed, &goes),
            target: goes.words(),
            account: if goes.account.is_empty() {
                "an example, so nothing is sent".into()
            } else {
                format!("the connection “{}”", goes.account)
            },
            limits: [&self.deed.careful, &self.deed.note]
                .into_iter()
                .filter(|text| !text.is_empty())
                .cloned()
                .collect(),
            ..planned
        }
    }

    fn plan_in_app(&self) -> Planned {
        let (app, deed, door) = (self.app, self.deed, &self.door);
        let company = door.company.as_ref();
        let named = |label: &String| {
            let shown = self.given.shown.iter().find(|one| one.label == *label);
            shown.map_or("", |one| one.text.as_str())
        };
        let mut limits: Vec<String> = (self.ids.iter())
            .filter(|(label, id)| named(label) != id)
            .map(|(label, id)| {
                format!(
                    "{label}: “{}” is number {id} in {}.",
                    named(label),
                    app.name
                )
            })
            .collect();
        for text in [&deed.careful, &deed.note] {
            if !text.is_empty() {
                limits.push(text.clone());
            }
        }
        let ids: Vec<&str> = self.ids.iter().map(|(_, id)| id.as_str()).collect();
        let ids = ids.join(",");
        let company = company.map_or("", |one| one.id.as_str());
        let goes_to = [door.name.as_str(), company, &ids];
        Planned {
            does: format!("{} in {}", deed.name, app.name),
            target: target(app, door),
            place: business::place_of(app, deed, &goes_to),
            account: format!("the connection “{}”", door.name),
            fields: fields(&self.given),
            editable: !self.given.shown.is_empty(),
            revision: (self.upload.as_ref())
                .map_or_else(String::new, |upload| upload.version.clone()),
            limits,
            ..Planned::new(if deed.saves() { Kind::File } else { Kind::Web })
        }
    }
}

/// What an exact approval shows. It reads in the app what the names mean.
pub(super) fn plan(
    db: &SqliteDb,
    task: &TaskInput,
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<Planned, String> {
    let flag = Arc::new(AtomicBool::new(false));
    let task = TaskInput {
        approved: None,
        ..task.clone()
    };
    let ready = async { Ok(get_ready(db, &task, action, vars, &flag).await?.plan()) };
    let broken = || Trouble::here("The app could not be asked. Try it again.");
    reply_draft::wait_for(ready, broken).map_err(|trouble| trouble.message)
}

/// Whether an action asks its app what a name means, before it does anything.
/// Values that no run could use are a problem here too.
pub(super) fn asks_first(
    task: &TaskInput,
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<bool, String> {
    let (_, deed) = known(action)?;
    let given = values(task, deed, action, vars)?;
    let open = |field: &business::catalog::Field, value: &Value| {
        let text = business::text_of(value);
        let finds = field.finds.as_ref();
        !text.trim().is_empty() && finds.is_some_and(|finds| !finds.ids.is(&text))
    };
    Ok(deed.fields.iter().any(|field| {
        let value = given.scope.get(&field.name);
        let rows = value.as_array().into_iter().flatten();
        let mut cells = rows.flat_map(|row| {
            let columns = field.columns.iter();
            columns.map(move |column| (column, &row[&column.name]))
        });
        open(field, value) || cells.any(|(column, value)| open(column, value))
    }))
}

/// What a rehearsal shows, without asking the app.
pub(super) fn would(
    action: &AppAction,
    vars: &HashMap<String, String>,
) -> Result<(String, String), String> {
    let (_, deed) = known(action)?;
    let lines: Vec<String> = match business::read(deed, action, vars) {
        Ok(given) => (fields(&given).iter())
            .map(|field| format!("{}: {}", field.name, field.value))
            .collect(),
        // A value that only a real run knows cannot be read yet.
        Err(_) => business::fields::render(deed, &action.fields, vars)?
            .into_iter()
            .filter(|(_, text)| !text.trim().is_empty())
            .map(|(name, text)| {
                let label = deed.field(&name).map(|field| field.label.clone());
                format!("{}: {text}", label.unwrap_or(name))
            })
            .collect(),
    };
    let title = action.title();
    let what = match action.account.trim() {
        "" => title,
        // `WITH_CONNECTION` finds the name in it again.
        name => format!("{title}, with the connection “{name}”"),
    };
    Ok((what, lines.join("\n")))
}

// -- What a step keeps ----------------------------------------------------------------

fn about(action: &AppAction, door: Option<&Door<'_>>, values: Map<String, Value>) -> Value {
    let company = door.and_then(|door| door.company.as_ref());
    json!({ ABOUT: {
        "app": action.app,
        "action": action.action,
        "account": action.account.trim(),
        "company": company.map(|one| one.name.as_str()),
        "values": values,
    }})
}

/// Every value of a step that was only shown.
pub(super) fn note_unknown(node: &Node, answer: &str, metadata: &mut Value) {
    if let (NodeKind::Http, Some(action)) = (node.kind, &node.config.app_action) {
        let values = action.gives().into_iter();
        let values = values.map(|name| (name, answer.into())).collect();
        metadata[ABOUT] = about(action, None, values)[ABOUT].take();
    }
}

/// Without whose account it was, and of which company.
pub(super) fn forget_whose(metadata: &mut serde_json::Map<String, Value>) {
    if let Some(app) = metadata.get_mut(ABOUT).and_then(Value::as_object_mut) {
        app.remove("account");
        app.remove("company");
    }
}

/// The named values of the answer of then, for the steps after it.
pub(super) fn note_then(then: &Value, metadata: &mut Value) {
    if let Some(app) = then.get(ABOUT).filter(|app| app.is_object()) {
        metadata[ABOUT] = app.clone();
    }
}

/// The same for a sample result in a dry run.
pub(super) fn note_sample(node: &Node, stdout: &str, metadata: &mut Value) {
    if let (NodeKind::Http, Some(action)) = (node.kind, &node.config.app_action) {
        let values = business::values_of_sample(action, stdout);
        metadata[ABOUT] = about(action, None, values)[ABOUT].take();
    }
}

/// `node.X.customer`, `node.X.count` and the others of a result.
pub(super) fn insert_vars(
    vars: &mut HashMap<String, String>,
    node_id: &str,
    structured_json: &str,
) {
    // What an earlier round found is no result of this one.
    if vars.contains_key(&format!("node.{node_id}.{}", business::TEXT)) {
        for name in business::value_names() {
            vars.remove(&format!("node.{node_id}.{name}"));
        }
    }
    if !structured_json.contains("\"action\"") {
        return;
    }
    let mut about: Value = serde_json::from_str(structured_json).unwrap_or_default();
    if let Value::Object(values) = about[ABOUT]["values"].take() {
        for (name, value) in values {
            vars.insert(format!("node.{node_id}.{name}"), business::text_of(&value));
        }
    }
}

// -- Doing it -------------------------------------------------------------------------

pub(super) async fn run(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    action: &AppAction,
    flag: &Arc<AtomicBool>,
) -> TaskOutcome {
    if flag.load(Ordering::SeqCst) {
        return TaskOutcome::Cancelled;
    }
    let live = Live::start(db, task);
    let vars = match live.vars() {
        Ok(vars) => vars,
        Err(problem) => return live.fail(&problem),
    };
    let tries = task.node.config.retry.as_ref();
    let most = tries.map_or(1, |retry| retry.max_attempts.clamp(1, 10));
    let mut attempt = 1;
    let trouble = loop {
        let done = one_try(db, task, action, &vars, flag).await;
        let trouble = match done {
            Ok(Finished { text, note, about }) => {
                live.finish(NewNodeResult {
                    stdout: &text,
                    stderr: &note,
                    structured_json: &about.to_string(),
                    ..NewNodeResult::simple("", "", "succeeded", Some(0), None)
                });
                return TaskOutcome::Succeeded;
            }
            Err(trouble) => trouble,
        };
        // Only what surely did not happen is tried again from here.
        let again = trouble.again && trouble.arrived == Arrived::No && attempt < most;
        if !again || trouble.cancelled || flag.load(Ordering::SeqCst) {
            break trouble;
        }
        if let Some(retry) = tries {
            let delay = retry_delay(retry.delay_ms.min(60_000), retry.backoff, attempt);
            if !sleep_interruptible(delay, flag).await {
                break trouble;
            }
        }
        attempt += 1;
    };
    if trouble.cancelled || flag.load(Ordering::SeqCst) {
        return live.cancel();
    }
    live.fail(&trouble.message)
}

/// What a step says when it worked.
struct Finished {
    text: String,
    note: String,
    about: Value,
}

impl Finished {
    fn of(action: &AppAction, ready: &Ready<'_>, done: &Done) -> Result<Self, Trouble> {
        let text = business::output(done);
        let length = text.chars().count();
        if length > MAX_STREAM_CHARS {
            return Err(Trouble::here(format!(
                "The list is too long for one step: {length} characters, and a step holds {MAX_STREAM_CHARS}. Write a smaller number under “At most”."
            )));
        }
        let values = business::named_values(ready.app, ready.deed, done);
        Ok(Self {
            text,
            note: business::note_of(ready.app, done),
            about: about(action, Some(&ready.door), values),
        })
    }
}

async fn one_try(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    action: &AppAction,
    vars: &HashMap<String, String>,
    flag: &Arc<AtomicBool>,
) -> Result<Finished, Trouble> {
    let ready = get_ready(db, task, action, vars, flag).await?;
    if !ready.deed.reads {
        return change(db, task, action, ready).await;
    }
    let mut done = ready.door.run(ready.deed, &ready.given, None).await?;
    let mut wrote = None;
    if let Some(got) = done.file.take() {
        let path = save(db, task, &ready, got, vars)?;
        let shown = crate::paths::with_slashes(&path);
        for record in &mut done.records {
            record.push(("file".into(), shown.clone().into()));
        }
        wrote = Some(path);
    }
    let mut finished = Finished::of(action, &ready, &done)?;
    if let Some(language) = task.language_of_results(db).filter(|_| done.list) {
        // Later steps put it into a text for people.
        let note = crate::answer_language::lines_in(&finished.note, language);
        finished.about[ABOUT]["values"][business::NOTE] = json!(note);
    }
    if let Some(path) = wrote {
        finished.about["file"] = json!({ "wrote": crate::paths::with_slashes(&path) });
        let folder = path.parent().and_then(|one| crate::paths::real(one).ok());
        if let Some(folder) = folder {
            finished.about["outputFolder"] = json!(folder);
        }
    }
    Ok(finished)
}

/// Put a file of an app into the folder of the person.
fn save(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    ready: &Ready<'_>,
    got: business::Got,
    vars: &HashMap<String, String>,
) -> Result<PathBuf, Trouble> {
    let folder = ready.given.shown.iter().find(|one| one.field == "folder");
    let typed = action_text(task, "folder");
    let changed = task.approved.as_ref().is_some_and(|one| one.action.edited);
    let folder = match folder {
        Some(shown) if changed => shown.text.clone(),
        _ => typed,
    };
    let folder = folder.trim().trim_end_matches(['/', '\\']);
    // The rules are about the folder. The name comes from the app, and it is
    // only a name (`file_name` in `calls.rs`).
    let as_file = as_file(task, FileAction::Save, format!("{folder}/file"));
    let (place, _) = steps::file_place(db, &as_file, vars)?;
    let path = place.path.with_file_name(&got.name);
    if crate::paths::names_a_device(&path) {
        let name = &got.name;
        return Err(format!("'{name}' is not a name that a file can have.").into());
    }
    let digest = digest_bytes(&got.bytes);
    let sending = Sending::of(db, task);
    let intent = Intent {
        target: crate::paths::with_slashes(&path),
        content: ready.plan().words(),
        revision: digest.clone(),
        ..Intent::default()
    };
    let look = |one: &Action| look_for_bytes(one, &digest);
    let line = match sending.begin(Kind::File, intent, look)? {
        Start::Go(line) => line,
        Start::Done(action) => {
            let there = if action.url.is_empty() {
                action.target
            } else {
                action.url
            };
            return Ok(PathBuf::from(there));
        }
        Start::Ask(problem) => return Err(problem.into()),
    };
    // The person can put it back later (`undo.rs`).
    let follow = |file: &Path| crate::undo::begin_file(db, &task.run_id, &task.node.id, file);
    match crate::file_step::save_bytes(&path, &got.bytes, follow) {
        Ok(saved) => {
            sending.end(line, &End::answered("", crate::paths::with_slashes(&saved)));
            Ok(saved)
        }
        Err(problem) => {
            sending.end(line, &End::refused(&problem));
            Err(problem.into())
        }
    }
}

fn action_text(task: &TaskInput, name: &str) -> String {
    let action = task.node.config.app_action.as_ref();
    let text = action.and_then(|action| action.fields.get(name));
    text.cloned().unwrap_or_default()
}

/// What a look in the app says about a line of the record.
fn seen(seen: Result<Seen, Trouble>) -> Look {
    match seen {
        Ok(Seen::There { id, link }) => Look::There { id, url: link },
        Ok(Seen::NotThere) => Look::NotThere,
        Ok(Seen::Unsure(why)) if why.is_empty() => Look::Unknown,
        Ok(Seen::Unsure(why)) => Look::unsure(why),
        Err(trouble) => Look::unsure(trouble.message),
    }
}

/// What a later look for a change needs to know: with other values it would
/// look for another thing, and with another connection in another place.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Kept {
    app: String,
    action: String,
    connection: String,
    company: String,
    values: Map<String, Value>,
}

impl Kept {
    fn of(ready: &Ready<'_>) -> Result<Self, String> {
        let company = ready.door.company.as_ref();
        Ok(Self {
            app: ready.app.id.clone(),
            action: ready.deed.id.clone(),
            connection: ready.door.name.clone(),
            company: company.map_or_else(String::new, |one| one.id.clone()),
            values: business::values_to_keep(ready.deed, &ready.given.scope)?,
        })
    }

    /// The values of that try, or why nobody can look for it from here.
    fn values_of(line: &Action, now: &Self) -> Result<business::Scope, String> {
        let Ok(then) = serde_json::from_str::<Self>(&line.kept) else {
            return Err("Nobody knows any more what exactly that try was about.".into());
        };
        if (&then.app, &then.action) != (&now.app, &now.action) {
            return Err("The step did something else then.".into());
        }
        if then.connection != now.connection {
            return Err(format!(
                "That was done with the connection “{}”, and this step now uses “{}”.",
                then.connection, now.connection
            ));
        }
        if then.company != now.company {
            return Err(format!(
                "That was done for {}, and the connection “{}” now opens another company.",
                line.target, now.connection
            ));
        }
        let mut values = business::Scope::default();
        for (name, value) in then.values {
            values.set(name, value);
        }
        Ok(values)
    }
}

/// Whether the app still knows a key that was first used then.
fn is_known(first: chrono::DateTime<chrono::Utc>, hours: i64) -> bool {
    chrono::Utc::now() - first < chrono::Duration::hours(hours)
}

/// What earlier tries of this step left open, as the app has it now.
async fn looked_up(
    db: &SqliteDb,
    task: &TaskInput,
    ready: &Ready<'_>,
    intent: &Intent,
    (mark, now): (&Mark, &Kept),
) -> Result<HashMap<i64, Look>, String> {
    let lines = db
        .sent_before(&task.run_id, &task.node.id)
        .map_err(|error| error.to_string())?;
    let mut found = HashMap::new();
    for line in lines {
        if line.kind != Kind::Web || !matches!(line.state, State::Pending | State::Uncertain) {
            continue;
        }
        let same = line.says(Kind::Web, intent);
        let look = match &ready.deed.again {
            // The time of a key begins when it is first used, in any run.
            Some(Again::Key { hours, .. })
                if same && line.revision == mark.text && !line.may_be_older() =>
            {
                let first = mark
                    .first
                    .map_or(line.created_at, |at| at.min(line.created_at));
                if is_known(first, *hours) {
                    Look::Harmless
                } else {
                    Look::unsure(format!(
                        "{} only knows for a day that a request is the same one, and that day is over.",
                        ready.app.name
                    ))
                }
            }
            Some(Again::Same {}) if same => Look::Harmless,
            Some(Again::Find { .. }) => match Kept::values_of(&line, now) {
                Ok(mut values) => {
                    values.set("mark", line.revision.clone().into());
                    let look = ready.door.find_again(ready.deed, &values, line.created_at);
                    seen(look.await)
                }
                Err(why) => Look::unsure(why),
            },
            _ => Look::Unknown,
        };
        found.insert(line.id, look);
    }
    Ok(found)
}

/// What an earlier try gave, or what is known of it.
fn as_then(db: &SqliteDb, task: &TaskInput, action: &AppAction, line: &Action) -> (String, Value) {
    let rows = db.list_node_results(&line.run_id).unwrap_or_default();
    let then = rows.into_iter().rev().find_map(|row| {
        let about: Value = serde_json::from_str(&row.structured_json).ok()?;
        let id = business::text_of(&about[ABOUT]["values"]["id"]);
        let its = row.node_id == task.node.id && row.status == "succeeded";
        (its && !line.external_id.is_empty() && id == line.external_id)
            .then_some((row.stdout, about))
    });
    then.unwrap_or_else(|| {
        let (text, values) = found(action, &line.external_id, &line.url);
        (text, about(action, None, values))
    })
}

/// A thing of which only its number is known.
fn found(action: &AppAction, id: &str, url: &str) -> (String, Map<String, Value>) {
    let mut record = Vec::new();
    for (name, text) in [("id", id), ("link", url)] {
        if !text.is_empty() {
            let number = text.parse::<i64>().map(Value::from);
            record.push((name.to_string(), number.unwrap_or_else(|_| text.into())));
        }
    }
    let done = Done {
        records: vec![record],
        ..Done::default()
    };
    let known = action.known();
    let values = known.map(|(app, deed)| business::named_values(app, deed, &done));
    (business::output(&done), values.unwrap_or_default())
}

/// The line that a change gets in the record, with its name for the app and
/// with what a later look for it needs.
fn as_line(
    db: &SqliteDb,
    task: &TaskInput,
    ready: &mut Ready<'_>,
) -> Result<(Intent, Mark, Kept), String> {
    let planned = ready.plan();
    let mut intent = intent(&planned);
    // The same for every try of this step, so that the app or a look in it
    // knows it again. A clear no begins a new one.
    let mut parts = vec![ready.app.id.as_str(), ready.deed.id.as_str()];
    if matches!(ready.deed.again, Some(Again::Key { .. })) {
        parts.extend([planned.place.as_str(), intent.content.as_str()]);
    }
    let doing = Doing {
        run_id: &task.run_id,
        node_id: &task.node.id,
        step: &sending::step_name(&task.node),
        kind: Kind::Web,
    };
    let mark = db.mark_for(doing, &parts);
    let mark = mark.map_err(|error| error.to_string())?;
    let kept = Kept::of(ready)?;
    ready.given.scope.set("mark", mark.text.clone().into());
    intent.revision.clone_from(&mark.text);
    intent.kept = json!(kept).to_string();
    Ok((intent, mark, kept))
}

/// What the app says about earlier tries, for the approval in front of the
/// step. `planned` has the words that would be sent.
pub(super) fn look(
    db: &SqliteDb,
    task: &TaskInput,
    action: &AppAction,
    planned: &Planned,
) -> Result<HashMap<i64, Look>, String> {
    let flag = Arc::new(AtomicBool::new(false));
    let task = TaskInput {
        approved: Some(Box::new(Approved {
            approval: String::new(),
            row: 0,
            at: chrono::Utc::now(),
            action: planned.clone(),
            sources: Vec::new(),
        })),
        ..task.clone()
    };
    let (id, name) = (&task.workflow_id, &task.workflow_name);
    let vars = build_vars(db, id, name, &task.run_id, &task.inputs);
    let vars = vars.map_err(|error| error.to_string())?;
    let looks = async {
        let mut ready = get_ready(db, &task, action, &vars, &flag).await?;
        let (intent, mark, kept) = as_line(db, &task, &mut ready)?;
        Ok(looked_up(db, &task, &ready, &intent, (&mark, &kept)).await?)
    };
    let broken = || Trouble::here("The app could not be asked. Try it again.");
    reply_draft::wait_for(looks, broken).map_err(|trouble| trouble.message)
}

/// Whether a file that an app gave was saved.
pub(super) fn look_for_file(line: &Action) -> Look {
    look_for_bytes(line, &line.revision)
}

fn look_for_bytes(line: &Action, digest: &str) -> Look {
    let kept = earlier::saved_as(line);
    match crate::file_step::has_bytes(Path::new(&line.target), kept, digest) {
        Some(Some(there)) => Look::There {
            id: String::new(),
            url: crate::paths::with_slashes(&there),
        },
        Some(None) => Look::NotThere,
        None => Look::Unknown,
    }
}

async fn change(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    action: &AppAction,
    mut ready: Ready<'_>,
) -> Result<Finished, Trouble> {
    let sending = Sending::of(db, task);
    let (intent, mark, kept) = as_line(db, task, &mut ready)?;
    let looked = looked_up(db, task, &ready, &intent, (&mark, &kept)).await?;
    let look = |line: &Action| looked.get(&line.id).cloned().unwrap_or(Look::Unknown);
    let line = match sending.begin(Kind::Web, intent, look)? {
        Start::Go(line) => line,
        Start::Ask(problem) => return Err(problem.into()),
        Start::Done(done) => {
            let (text, mut about) = as_then(db, task, action, &done);
            about["doneBefore"] = done.id.into();
            return Ok(Finished {
                text,
                note: sending::already(&done),
                about,
            });
        }
    };
    let began = chrono::Utc::now();
    let bytes = ready.upload.as_ref().map(|upload| upload.bytes.as_slice());
    let mut looks = LOOKS.iter();
    let mut unsure = false;
    let trouble = loop {
        let mut trouble = match ready.door.run(ready.deed, &ready.given, bytes).await {
            Ok(done) => {
                let text = |name: &str| {
                    let record = done.records.first().into_iter().flatten();
                    let mut values = record.filter(|(one, _)| one == name);
                    values
                        .next()
                        .map_or(String::new(), |(_, value)| business::text_of(value))
                };
                sending.end(line, &End::answered(text("id"), text("link")));
                return Finished::of(action, &ready, &done);
            }
            Err(trouble) => trouble,
        };
        // A clear no to this request says nothing about the one before it.
        unsure |= trouble.arrived == Arrived::Maybe;
        if unsure && trouble.arrived == Arrived::No {
            trouble.arrived = Arrived::Maybe;
        }
        // Once more with the same key, or the same change once more.
        let harmless = match &ready.deed.again {
            Some(Again::Key { hours, .. }) => is_known(mark.first.unwrap_or(began), *hours),
            Some(Again::Same {}) => true,
            _ => false,
        };
        if trouble.arrived != Arrived::Maybe || trouble.cancelled || !harmless {
            break trouble;
        }
        let Some(pause) = looks.next() else {
            break trouble;
        };
        if !sleep_interruptible(*pause, &ready.door.cancel).await {
            break trouble;
        }
    };
    match trouble.arrived {
        Arrived::No => {
            sending.end(line, &End::refused(&trouble.message));
            Err(trouble)
        }
        Arrived::Yes => {
            sending.end(line, &End::answered("", ""));
            let message = format!(
                "{} {} has the change, so it is not done again.",
                trouble.message,
                ready.name()
            );
            Err(Trouble { message, ..trouble })
        }
        Arrived::Maybe => {
            after_a_lost_answer(&sending, action, &ready, (line, began), trouble).await
        }
    }
}

/// Nobody knows whether it happened. Look for it, and never do it again from
/// here unless it surely is not there.
async fn after_a_lost_answer(
    sending: &Sending,
    action: &AppAction,
    ready: &Ready<'_>,
    (line, began): (i64, chrono::DateTime<chrono::Utc>),
    trouble: Trouble,
) -> Result<Finished, Trouble> {
    let mut last = Look::Unknown;
    if matches!(ready.deed.again, Some(Again::Find { .. })) && !trouble.cancelled {
        for pause in LOOKS {
            if !sleep_interruptible(*pause, &ready.door.cancel).await {
                break;
            }
            let look = (ready.door).find_again(ready.deed, &ready.given.scope, began);
            last = seen(look.await);
            if matches!(last, Look::There { .. }) {
                break;
            }
        }
    }
    let name = ready.name();
    match last {
        Look::There { id, url } => {
            let (text, values) = found(action, &id, &url);
            sending.end(
                line,
                &End::Confirmed {
                    proof: Proof::Found,
                    id,
                    url,
                },
            );
            Ok(Finished {
                text,
                note: format!(
                    "The connection broke off, so Orchevia looked in {name}: it is there, once."
                ),
                about: about(action, Some(&ready.door), values),
            })
        }
        Look::NotThere => {
            sending.end(line, &End::not_there());
            Err(Trouble {
                message: format!(
                    "{} Orchevia looked in {name}, and it is not there.",
                    trouble.message
                ),
                arrived: Arrived::No,
                again: true,
                ..trouble
            })
        }
        _ => {
            sending.end(line, &End::after(&trouble.message, last));
            let then = match &ready.deed.again {
                Some(Again::Ask { place }) => format!(
                    "Look at {place} first. Then say under Sent and changed whether it is there, and go on with the run."
                ),
                Some(Again::Key { .. }) => format!(
                    "When this run goes on within a day, Orchevia sends the same request with the same key, so {name} does it only once. After that it asks you first."
                ),
                _ => format!("When this run goes on, Orchevia looks in {name} before it does it again."),
            };
            Err(Trouble {
                message: format!(
                    "{} It is not known whether it was done. {then}",
                    trouble.message
                ),
                ..trouble
            })
        }
    }
}
