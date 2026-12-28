//! Website exports in the app: the window in which a person shows a list once,
//! and which opens it again later (`orchevia_core::web_export`). One website
//! at a time. The website reaches nothing of Orchevia: its window has no
//! capability, and [`only_for_the_app`] refuses a call from it once more.

mod session;
mod window;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use orchevia_core::db::SqliteDb;
use orchevia_core::web_export::{
    self, id_ok, repeat, Answer, Bar, Draft, ExportInfo, LastRead, Pace, Reader, Reading, Showing,
    ShowingView, Stop, WebsiteExport, Why, USUAL_TIME,
};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tokio::sync::{mpsc, oneshot};

use crate::commands::AppState;
use session::{Order, Session, ShowingAction};
use window::{folder, locked, title, Gate, Page, LABEL};

type Result<T> = std::result::Result<T, String>;

/// How long a workflow waits while another website is open.
const TURN: Duration = Duration::from_secs(120);

/// Commands are for the window of Orchevia only. Tauri refuses a call of a
/// website already. This holds too when somebody adds a capability by mistake,
/// and for a website on this computer while the app is developed.
pub fn only_for_the_app<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        if may_call(invoke.message.webview_ref().label()) {
            return handler(invoke);
        }
        invoke.resolver.reject("Not allowed from this window.");
        true
    }
}

fn may_call(window: &str) -> bool {
    window == "main"
}

// -- What is open now ------------------------------------------------------------

/// A person shows an export or signs in again.
struct Live {
    id: String,
    showing: Arc<Mutex<Showing>>,
    orders: mpsc::UnboundedSender<Order>,
    task: tauri::async_runtime::JoinHandle<()>,
    /// `signedIn`, `closed` or what went wrong.
    ended: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
pub struct Websites {
    /// One website at a time.
    turn: Arc<tokio::sync::Mutex<()>>,
    live: Mutex<Option<Live>>,
    stop: tokio::sync::Notify,
}

/// What the dialog asks for again and again while a person shows an export.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowingNow {
    showing: ShowingView,
    /// The window is gone: `signedIn`, `closed` or what went wrong.
    ended: Option<String>,
}

// -- Reading for a workflow ------------------------------------------------------

struct Windows(AppHandle);

impl Reader for Windows {
    fn read(&self, export: WebsiteExport) -> Answer<'_> {
        Box::pin(read(&self.0, export))
    }
}

/// The window closes when this is dropped.
async fn read(app: &AppHandle, export: WebsiteExport) -> std::result::Result<Reading, Stop> {
    let websites = app.state::<Websites>();
    let _turn = tokio::time::timeout(TURN, websites.turn.lock())
        .await
        .map_err(|_| {
            Stop::new(
                Why::Failed,
                "Another website is open in Orchevia. Close its window and try again.",
            )
        })?;
    let clean = Clean::now(&app.state::<AppState>().db)
        .map_err(|problem| Stop::new(Why::Failed, problem))?;
    let steps = export.steps.last();
    let gate = Gate::Repeat {
        pages: export.pages.clone(),
        list: steps.map_or_else(|| export.lands.clone(), |step| step.to.clone()),
    };
    let mut page = Page::new(app, &export.id, &title(&export.start), gate, true, clean);
    page.wanted = Some(export.list.clone());
    page.bar = Bar {
        text: "Orchevia reads this list now. The window closes by itself.".into(),
        ..Bar::default()
    };
    repeat(&mut page, &export, Pace::default()).await
}

const OLD_SIGN_INS: &str = "You restored a backup, and the sign-ins from before could not be removed yet. Close Orchevia, open it again and sign in to the website once more.";

/// No website finds a sign-in from before a backup that came back: it can be of
/// another account. A window with a website opens only with this.
#[derive(Debug)]
pub(super) struct Clean(());

impl Clean {
    /// For an export that was saved: its folder can hold an old sign-in.
    fn now(db: &SqliteDb) -> Result<Self> {
        match db.old_website_sign_ins() {
            Ok(false) => Ok(Self(())),
            _ => Err(OLD_SIGN_INS.into()),
        }
    }

    /// For an export that never was: its folder is made now.
    fn new_folder() -> Self {
        Self(())
    }

    /// For the window that opens no website and only empties the folder.
    fn to_forget() -> Self {
        Self(())
    }

    fn for_showing(db: &SqliteDb, saved: bool) -> Result<Self> {
        if saved {
            Self::now(db)
        } else {
            Ok(Self::new_folder())
        }
    }
}

/// Workflows read websites from now on. Also removes sign-ins whose export is
/// gone, and all of them after a backup came back: an export in it can have
/// been signed in to another account.
pub fn start(app: &AppHandle) {
    let websites = Websites::default();
    // Nothing is read before the old sign-ins are gone.
    let turn = Arc::clone(&websites.turn).try_lock_owned();
    app.manage(websites);
    web_export::set_reader(Arc::new(Windows(app.clone())));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _turn = turn;
        let db = Arc::clone(&app.state::<AppState>().db);
        let old = db.old_website_sign_ins().unwrap_or(true);
        let kept: Vec<String> = match db.website_exports() {
            _ if old => Vec::new(),
            Ok(saved) => saved.into_iter().map(|saved| saved.export.id).collect(),
            Err(_) => return,
        };
        if remove_others(&app, &kept).await && old {
            let _ = db.forgot_old_website_sign_ins();
        }
    });
}

/// The app closes its window, so the website must not keep it running.
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.destroy();
    }
}

// -- Sign-ins --------------------------------------------------------------------

/// Only macOS 14 and newer have a store for each website.
#[cfg(target_os = "macos")]
fn own_store() -> bool {
    static NEW: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *NEW.get_or_init(|| {
        let version = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output();
        version.is_ok_and(|out| {
            let text = String::from_utf8_lossy(&out.stdout).into_owned();
            let major = text.split('.').next().unwrap_or("").trim();
            major.parse::<u32>().is_ok_and(|major| major >= 14)
        })
    })
}

/// Which folders of sign-ins belong to no saved export.
fn unused(names: impl Iterator<Item = String>, kept: &[String]) -> Vec<String> {
    names
        .filter(|name| id_ok(name) && !kept.contains(name))
        .collect()
}

/// Whether all of them are gone.
async fn remove_others(app: &AppHandle, kept: &[String]) -> bool {
    #[allow(unused_mut)]
    let mut gone = true;
    #[cfg(target_os = "macos")]
    if own_store() {
        match app.fetch_data_store_identifiers().await {
            Ok(stores) => {
                for store in stores {
                    let id = uuid::Uuid::from_bytes(store).hyphenated().to_string();
                    if !kept.contains(&id) {
                        gone &= app.remove_data_store(store).await.is_ok();
                    }
                }
            }
            Err(_) => gone = false,
        }
    }
    let Ok(folder) = folder(app) else {
        return false;
    };
    remove_folders(&folder, kept).await && gone
}

async fn remove_folders(folder: &Path, kept: &[String]) -> bool {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(problem) => return problem.kind() == std::io::ErrorKind::NotFound,
    };
    let names = entries.map(|entry| entry.map(|entry| entry.file_name()));
    let (names, mut gone) = names_of(names);
    for id in unused(names.into_iter(), kept) {
        gone &= remove_folder(folder, &id).await;
    }
    gone
}

/// The names that can belong to an export, and whether these are all of them.
fn names_of(
    entries: impl Iterator<Item = std::io::Result<std::ffi::OsString>>,
) -> (Vec<String>, bool) {
    let mut all = true;
    let mut names = Vec::new();
    for entry in entries {
        match entry {
            Ok(name) => names.extend(name.into_string().ok()),
            Err(_) => all = false,
        }
    }
    (names, all)
}

/// A closed window can hold its files for a moment, above all on Windows. What
/// stays is removed at the next start.
async fn remove_folder(folder: &Path, id: &str) -> bool {
    if !id_ok(id) {
        return false;
    }
    let own = folder.join(id);
    for _ in 0..10 {
        // A folder that cannot be looked at is not gone.
        match std::fs::remove_dir_all(&own) {
            Ok(()) => return true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && is_gone(&own) => return true,
            Err(_) => {}
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    false
}

fn is_gone(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
}

/// Remove everything that a website stored for this export.
async fn forget(app: &AppHandle, id: &str) {
    if !id_ok(id) {
        return;
    }
    #[cfg(target_os = "macos")]
    if let Ok(store) = uuid::Uuid::parse_str(id) {
        if own_store() {
            let _ = app.remove_data_store(*store.as_bytes()).await;
        }
    }
    let Some(folder) = folder(app).ok().filter(|f| f.join(id).exists()) else {
        return;
    };
    // The files alone are not enough: what the website stored stays in the
    // memory of the app until it quits.
    let clean = Clean::to_forget();
    let mut page = Page::new(app, id, "Orchevia", Gate::Nothing, true, clean);
    if web_export::Site::open(&mut page, "about:blank")
        .await
        .is_ok()
    {
        page.forget();
        tokio::time::sleep(Duration::from_millis(700)).await;
    }
    drop(page);
    tokio::time::sleep(Duration::from_millis(300)).await;
    remove_folder(&folder, id).await;
}

// -- Commands: the list ----------------------------------------------------------

#[tauri::command]
pub fn list_website_exports(state: State<'_, AppState>) -> Result<Vec<ExportInfo>> {
    let saved = state.db.website_exports()?;
    Ok(saved.iter().map(|saved| saved.info()).collect())
}

#[tauri::command]
pub fn rename_website_export(state: State<'_, AppState>, id: String, name: String) -> Result<()> {
    state.db.rename_website_export(&id, &name)
}

/// Delete an export and its sign-in.
#[tauri::command]
pub async fn delete_website_export(
    app: AppHandle,
    state: State<'_, AppState>,
    websites: State<'_, Websites>,
    id: String,
) -> Result<()> {
    let _turn = websites.turn.try_lock().map_err(|_| BUSY.to_string())?;
    state.db.delete_website_export(&id)?;
    forget(&app, &id).await;
    Ok(())
}

const BUSY: &str = "A website is open in Orchevia now. Close it first.";

fn saved(state: &AppState, id: &str) -> Result<WebsiteExport> {
    let found = state.db.website_export(id)?;
    found
        .map(|saved| saved.export)
        .ok_or_else(|| "This website export is not saved any more.".into())
}

// -- Commands: reading now -------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadOutcome {
    Reading(Reading),
    Stopped(Stop),
}

/// Read an export now, for the person to look at.
#[tauri::command]
pub async fn run_website_export(
    app: AppHandle,
    state: State<'_, AppState>,
    websites: State<'_, Websites>,
    id: String,
) -> Result<ReadOutcome> {
    if websites.turn.try_lock().is_err() {
        return Err(BUSY.into());
    }
    let export = saved(&state, &id)?;
    let result = tokio::select! {
        result = tokio::time::timeout(USUAL_TIME, read(&app, export)) => result.unwrap_or_else(|_| {
            Err(Stop::new(Why::Failed, "The website was not read within 5 minutes."))
        }),
        () = websites.stop.notified() => {
            return Ok(ReadOutcome::Stopped(Stop::new(Why::Failed, "You stopped it.")));
        }
    };
    state
        .db
        .remember_website_read(&id, &LastRead::of(&result))?;
    Ok(match result {
        Ok(reading) => ReadOutcome::Reading(reading),
        Err(stop) => ReadOutcome::Stopped(stop),
    })
}

#[tauri::command]
pub fn cancel_website_export(websites: State<'_, Websites>) {
    websites.stop.notify_waiters();
}

/// Save what was read as a table for a spreadsheet, where the person says.
/// `None` when the dialog was cancelled.
#[tauri::command]
pub async fn save_website_table(
    app: AppHandle,
    name: String,
    columns: Vec<String>,
    rows: Vec<Vec<String>>,
) -> Result<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let table = Reading {
        columns,
        rows,
        ..Reading::default()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = app
            .dialog()
            .file()
            .set_file_name(file_name(&name))
            .add_filter("CSV", &["csv"])
            .blocking_save_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|e| format!("Cannot save there: {e}"))?;
        // An earlier table stays whole when this one cannot be written.
        orchevia_core::paths::replace(&path, |file| {
            std::io::Write::write_all(file, table.file().as_bytes())
        })
        .map_err(|e| format!("Cannot save there: {e}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn file_name(name: &str) -> String {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || "-_ ".contains(c) {
                c
            } else {
                '-'
            }
        })
        .take(80)
        .collect();
    let safe = safe.trim();
    format!("{}.csv", if safe.is_empty() { "table" } else { safe })
}

// -- Commands: showing -----------------------------------------------------------

/// Open a website to show an export: a new one by its address, or a saved one
/// again. `sign_in`: only to sign in to a saved one.
#[tauri::command]
pub async fn start_website_showing(
    app: AppHandle,
    state: State<'_, AppState>,
    address: Option<String>,
    id: Option<String>,
    sign_in: bool,
) -> Result<ShowingView> {
    let export = id.map(|id| saved(&state, &id)).transpose()?;
    let address = match (&export, address) {
        (_, Some(address)) => address,
        (Some(export), None) => export.start.clone(),
        (None, None) => return Err("Enter the address of the website.".into()),
    };
    let new = uuid::Uuid::new_v4().hyphenated().to_string();
    let id = export.as_ref().map_or(new, |export| export.id.clone());
    let only_sign_in = sign_in && export.is_some();
    let showing = Showing::new(&id, &address, export.as_ref(), only_sign_in)?;
    let address = web_export::typed_address(&address)?;
    let view = showing.view();
    let showing = Arc::new(Mutex::new(showing));
    let (orders, received) = mpsc::unbounded_channel();
    let ended = Arc::new(Mutex::new(None));

    let websites = app.state::<Websites>();
    end_live(&app, &websites).await;
    if websites.turn.try_lock().is_err() {
        return Err(BUSY.into());
    }
    // Also to sign in again: the page would open with the old account.
    let clean = Clean::for_showing(&state.db, export.is_some())?;
    let gate = Gate::Showing(Arc::clone(&showing));
    let page = Page::new(&app, &id, &title(&address), gate, false, clean);
    let mut session = Session::new(&app, page, Arc::clone(&showing), received, only_sign_in);
    let task = tauri::async_runtime::spawn({
        let (app, id, ended) = (app.clone(), id.clone(), Arc::clone(&ended));
        async move {
            let websites = app.state::<Websites>();
            let _turn = websites.turn.lock().await;
            let result = session.run(&address).await;
            drop(session);
            let end = match result {
                Ok(()) => "signedIn".to_string(),
                Err(stop) => stop.message,
            };
            *locked(&ended) = Some(end);
            // A new one that was never saved leaves nothing behind.
            if matches!(app.state::<AppState>().db.website_export(&id), Ok(None)) {
                forget(&app, &id).await;
            }
        }
    });
    *locked(&websites.live) = Some(Live {
        id,
        showing,
        orders,
        task,
        ended,
    });
    Ok(view)
}

/// How the showing is now. `None`: there is none.
#[tauri::command]
pub fn website_showing(websites: State<'_, Websites>) -> Option<ShowingNow> {
    locked(&websites.live).as_ref().map(|live| ShowingNow {
        showing: locked(&live.showing).view(),
        ended: locked(&live.ended).clone(),
    })
}

/// Something that the person chose in the dialog.
#[tauri::command]
pub async fn website_showing_action(
    websites: State<'_, Websites>,
    action: ShowingAction,
) -> Result<()> {
    let (send, answer) = oneshot::channel();
    let sent = locked(&websites.live)
        .as_ref()
        .is_some_and(|live| live.orders.send((action, send)).is_ok());
    if !sent {
        return Err(GONE.into());
    }
    answer.await.map_err(|_| GONE.to_string())?
}

const GONE: &str = "The window with the website is closed.";

/// Save what was shown and close the window.
#[tauri::command]
pub async fn save_website_export(
    app: AppHandle,
    state: State<'_, AppState>,
    websites: State<'_, Websites>,
    draft: Draft,
) -> Result<ExportInfo> {
    let export = {
        let live = locked(&websites.live);
        let live = live.as_ref().ok_or(GONE)?;
        let shown = locked(&live.showing).finish(&draft);
        shown?
    };
    let saved = state.db.save_website_export(&export)?;
    end_live(&app, &websites).await;
    Ok(saved.info())
}

/// Close the window without saving.
#[tauri::command]
pub async fn stop_website_showing(app: AppHandle, websites: State<'_, Websites>) -> Result<()> {
    end_live(&app, &websites).await;
    Ok(())
}

/// Close the showing that is open, and forget the sign-in when nothing was
/// saved.
async fn end_live(app: &AppHandle, websites: &Websites) {
    let live = locked(&websites.live).take();
    let Some(live) = live else { return };
    let over = locked(&live.ended).is_some();
    if over {
        // It is only removing its files.
        let _ = live.task.await;
        return;
    }
    // Dropping the session closes the window and gives the turn back.
    live.task.abort();
    let _ = live.task.await;
    if matches!(
        app.state::<AppState>().db.website_export(&live.id),
        Ok(None)
    ) {
        let _turn = websites.turn.lock().await;
        forget(app, &live.id).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_window_with_a_website_reaches_the_app() {
        assert!(may_call("main"));
        assert!(!may_call(LABEL));
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities");
        for file in std::fs::read_dir(folder).unwrap().flatten() {
            let text = std::fs::read_to_string(file.path()).unwrap();
            let capability: serde_json::Value = serde_json::from_str(&text).unwrap();
            // A list of names without patterns, and nothing for other addresses.
            assert_eq!(capability["windows"], serde_json::json!(["main"]));
            assert!(capability.get("remote").is_none(), "{:?}", file.path());
            assert!(capability.get("webviews").is_none(), "{:?}", file.path());
        }
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_ne!(config["app"]["withGlobalTauri"], true);
        assert!(config["app"]["security"]["capabilities"].is_null());
    }

    #[test]
    fn only_folders_of_exports_that_are_gone_are_removed() {
        let id = |end: u32| format!("3f2504e0-4f89-11d3-9a0c-0305e82c33{end:02}");
        let names = [id(1), id(2), "..".into(), "notes".into()];
        assert_eq!(unused(names.into_iter(), &[id(1)]), [id(2)]);
    }

    #[test]
    fn no_sign_in_stays_after_a_backup_came_back() {
        let id = |end: u32| format!("3f2504e0-4f89-11d3-9a0c-0305e82c33{end:02}");
        let folder = std::env::temp_dir().join(format!("orchevia-{}", uuid::Uuid::new_v4()));
        let remove = |kept: &[String]| {
            let gone = tauri::async_runtime::block_on(remove_folders(&folder, kept));
            (
                gone,
                folder.join(id(1)).exists(),
                folder.join(id(2)).exists(),
            )
        };
        // Nobody ever signed in.
        assert_eq!(remove(&[]), (true, false, false));
        for end in [1, 2] {
            std::fs::create_dir_all(folder.join(id(end)).join("cookies")).unwrap();
        }
        assert_eq!(remove(&[id(1)]), (true, true, false));
        assert_eq!(remove(&[]), (true, false, false));
        // What cannot be removed or read is not gone.
        std::fs::write(folder.join(id(1)), "no folder").unwrap();
        assert_eq!(remove(&[]), (false, true, false));
        std::fs::remove_dir_all(&folder).unwrap();
        std::fs::write(&folder, "no folder").unwrap();
        assert!(!remove(&[]).0);
        std::fs::remove_file(&folder).unwrap();
        let broken = || Err(std::io::Error::other("the disk does not answer"));
        let one = || Ok(std::ffi::OsString::from(id(1)));
        assert_eq!(names_of([one()].into_iter()), (vec![id(1)], true));
        let some = [one(), broken()].into_iter();
        assert_eq!(names_of(some), (vec![id(1)], false));
    }

    #[test]
    fn no_saved_website_opens_while_old_sign_ins_are_there() {
        let folder = std::env::temp_dir().join(format!("orchevia-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let db = SqliteDb::open(&folder.join("orchevia.db")).unwrap();
        for saved in [true, false] {
            assert!(Clean::for_showing(&db, saved).is_ok());
        }
        assert!(Clean::now(&db).is_ok());
        // As a restored backup sets it.
        db.set_setting("websites.oldSignIns", "1").unwrap();
        // Reading, showing again and signing in again.
        for refused in [Clean::now(&db), Clean::for_showing(&db, true)] {
            assert_eq!(refused.unwrap_err(), OLD_SIGN_INS);
        }
        // The folder of a new one never held anything.
        assert!(Clean::for_showing(&db, false).is_ok());
        db.forgot_old_website_sign_ins().unwrap();
        assert!(Clean::now(&db).is_ok());
        drop(db);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_file_name_has_no_folder() {
        assert_eq!(file_name("Orders / 2026: ü"), "Orders - 2026- ü.csv");
        assert_eq!(file_name("../../x"), "------x.csv");
        assert_eq!(file_name(" "), "table.csv");
    }

    #[test]
    fn what_the_dialog_sends_is_understood() {
        let read = |text: &str| serde_json::from_str::<ShowingAction>(text).ok();
        assert_eq!(read("\"onePage\""), Some(ShowingAction::OnePage));
        assert_eq!(
            read("{\"allowPart\":\"https://a.example\"}"),
            Some(ShowingAction::AllowPart("https://a.example".into()))
        );
        assert_eq!(
            read("{\"allow\":\"https://a.example\"}"),
            Some(ShowingAction::Allow("https://a.example".into()))
        );
        // A yes without the website it is about.
        assert_eq!(read("\"allow\""), None);
        // And what the script in the window tells.
        let told = |text: &str| serde_json::from_str::<web_export::Event>(text).ok();
        assert_eq!(told("{\"type\":\"file\"}"), Some(web_export::Event::File));
        assert_eq!(told("{\"type\":\"bar\"}"), Some(web_export::Event::Bar));
        assert_eq!(
            told("{\"type\":\"answer\",\"site\":\"https://a.example\",\"yes\":true}"),
            Some(web_export::Event::Answer {
                site: "https://a.example".into(),
                yes: true
            })
        );
        let none = told("{\"type\":\"noList\"}");
        assert_eq!(none, Some(web_export::Event::NoList));
        assert_eq!(told("{\"type\":\"other\"}"), None);
        let stopped = ReadOutcome::Stopped(Stop::new(Why::SignIn, "x"));
        assert_eq!(
            serde_json::to_value(&stopped).unwrap(),
            serde_json::json!({ "stopped": { "why": "signIn", "message": "x" } })
        );
    }
}
