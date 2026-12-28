//! The window with a website. It has a folder of its own for the sign-in, no
//! access to anything of Orchevia, and opens only what the gate lets through.
//! `website.js` looks and presses in it, and only when it is asked here.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use orchevia_core::language::say;
use orchevia_core::web_export::{
    may_open, site_name, site_of, who_asked, Act, Around, Asker, Away, Bar, Event, Look, RawList,
    Showing, Site, Stop, Target, Thing, WebsiteList, Why,
};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::webview::{DownloadEvent, NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(super) const LABEL: &str = "website";
const SCRIPT: &str = include_str!("website.js");
/// The same for showing and for repeating: many websites leave columns out in
/// a smaller window.
const SIZE: (f64, f64) = (1080.0, 700.0);
/// Longer than a page needs to answer, unless it is on its way to another one.
const ANSWER: Duration = Duration::from_secs(3);
const LONG_ANSWER: Duration = Duration::from_secs(25);
/// A window that closes keeps its name for a moment, longer on a busy computer.
const CLOSES: Duration = Duration::from_secs(5);

pub(super) fn locked<T>(value: &Mutex<T>) -> MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Where the sign-ins are. Not on macOS, which keeps them in a store of its own.
pub(super) fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    let own = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(own.join("websites"))
}

/// Which addresses the window opens.
#[derive(Clone)]
pub(super) enum Gate {
    Showing(Arc<Mutex<Showing>>),
    /// Only the pages that were shown, and more pages of the list.
    Repeat {
        pages: Vec<String>,
        list: String,
    },
    Nothing,
}

impl Gate {
    fn lets(&self, address: &str) -> bool {
        match self {
            Self::Showing(showing) => locked(showing).may_open(address),
            Self::Repeat { pages, list } => may_open(pages, Some(list), address),
            Self::Nothing => address == "about:blank",
        }
    }
}

#[derive(Default)]
struct Seen {
    /// Addresses that were not opened.
    turned_away: Mutex<Vec<Away>>,
    refused_download: AtomicBool,
    refused_file: AtomicBool,
    closed: AtomicBool,
}

impl Seen {
    fn turn_away(&self, address: &str, whole: bool) {
        let mut all = locked(&self.turned_away);
        if all.len() < 50 {
            all.push(Away {
                address: address.to_string(),
                whole,
            });
        }
    }
}

/// What the person can do in the window. The names are those of `website.js`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mode {
    Browse,
    Show,
    List,
    Next,
    Still,
}

impl Mode {
    fn name(self) -> &'static str {
        match self {
            Self::Browse => "browse",
            Self::Show => "show",
            Self::List => "list",
            Self::Next => "next",
            Self::Still => "still",
        }
    }
}

pub(super) struct Page {
    app: AppHandle,
    id: String,
    title: String,
    secret: String,
    gate: Gate,
    seen: Arc<Seen>,
    window: Option<WebviewWindow>,
    hidden: bool,
    pub(super) mode: Mode,
    /// The line at the bottom of the window, with its buttons.
    pub(super) bar: Bar,
    /// What the person did since the last time somebody asked.
    pub(super) events: Vec<Event>,
    /// What the page said about its frames and where it wants to go.
    pub(super) around: Around,
    /// Its title and headings.
    pub(super) says: String,
    /// Which lists to look for. `None`: all.
    pub(super) wanted: Option<WebsiteList>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Looked {
    visit: String,
    address: String,
    ready: bool,
    quiet: u64,
    changes: u64,
    views: u64,
    sign_in: bool,
    frames: Vec<String>,
    framed: bool,
    goes: Vec<String>,
    leaving: bool,
    says: String,
    events: Vec<Value>,
}

const CLOSED: &str = "The window with the website was closed.";

/// `None` when nothing came, or something that nobody can read. Both say
/// nothing about the page, and must never look like an empty one.
fn read<T: DeserializeOwned>(answer: Option<Value>) -> Option<T> {
    serde_json::from_value(answer?).ok()
}

/// What the script gave back: a text in JSON, which is JSON itself.
fn answer_in(text: &str) -> Result<Option<Value>, Stop> {
    let inner: Option<Value> = serde_json::from_str::<String>(text)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
    let Some(mut inner) = inner else {
        return Ok(None);
    };
    if inner["tooLong"] == true {
        return Err(Stop::new(
            Why::Failed,
            "This page is too long to read. A filter on the website can make the list shorter.",
        ));
    }
    if let Some(problem) = inner["problem"].as_str() {
        eprintln!("[orchevia] website window: {problem}");
        return Ok(None);
    }
    Ok(Some(inner["answer"].take()))
}

/// Wait while the last window is `there`, but not longer than `most`.
async fn until_gone(there: impl Fn() -> bool, most: Duration) {
    let since = Instant::now();
    while there() && since.elapsed() < most {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

impl Page {
    /// `_clean`: nobody opens a website without having asked for old sign-ins.
    pub(super) fn new(
        app: &AppHandle,
        id: &str,
        title: &str,
        gate: Gate,
        hidden: bool,
        _clean: super::Clean,
    ) -> Self {
        Self {
            app: app.clone(),
            id: id.to_string(),
            title: title.to_string(),
            secret: uuid::Uuid::new_v4().to_string(),
            gate,
            seen: Arc::default(),
            window: None,
            hidden,
            mode: Mode::Still,
            bar: Bar::default(),
            events: Vec::new(),
            around: Around::default(),
            says: String::new(),
            wanted: None,
        }
    }

    fn build(&self, address: Url) -> Result<WebviewWindow, String> {
        let gate = self.gate.clone();
        let seen = Arc::clone(&self.seen);
        let next = (self.gate.clone(), Arc::clone(&self.seen), self.app.clone());
        let loads = Arc::clone(&self.seen);
        let mut builder =
            WebviewWindowBuilder::new(&self.app, LABEL, WebviewUrl::External(address))
                .title(&self.title)
                .inner_size(SIZE.0, SIZE.1)
                .resizable(false)
                .maximizable(false)
                .center()
                .visible(!self.hidden)
                .focused(!self.hidden)
                .skip_taskbar(self.hidden)
                .initialization_script(SCRIPT.replace("__SECRET__", &self.secret))
                .on_navigation(move |url| {
                    let fine = gate.lets(url.as_str());
                    if !fine {
                        // Windows asks only about whole pages.
                        seen.turn_away(url.as_str(), cfg!(windows));
                    }
                    fine
                })
                // Another window would be out of reach, so the page opens here.
                .on_new_window(move |url, _| {
                    let (gate, seen, app) = &next;
                    if !gate.lets(url.as_str()) {
                        seen.turn_away(url.as_str(), true);
                    } else if url.as_str() != "about:blank" {
                        if let Some(window) = app.get_webview_window(LABEL) {
                            tauri::async_runtime::spawn(async move {
                                let _ = window.navigate(url);
                            });
                        }
                    }
                    NewWindowResponse::Deny
                })
                .on_download(move |_, event| {
                    if matches!(event, DownloadEvent::Requested { .. }) {
                        loads.refused_download.store(true, Ordering::SeqCst);
                    }
                    false
                })
                // No camera, microphone, place or notifications.
                .on_permission_request(|_, _| PermissionResponse::Deny)
                .data_directory(folder(&self.app)?.join(&self.id));
        builder = builder
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        #[cfg(target_os = "macos")]
        {
            builder = match (super::own_store(), uuid::Uuid::parse_str(&self.id)) {
                (true, Ok(id)) => builder.data_store_identifier(*id.as_bytes()),
                // An older macOS has one store for the whole app. Then nothing
                // of the website is kept.
                _ => builder.incognito(true),
            };
        }
        let window = builder.build().map_err(|e| e.to_string())?;
        let seen = Arc::clone(&self.seen);
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                seen.closed.store(true, Ordering::SeqCst);
            }
        });
        refuse_files(&window, &self.seen);
        if self.hidden {
            give_size(&window);
        }
        Ok(window)
    }

    fn window(&self) -> Result<&WebviewWindow, Stop> {
        if self.seen.closed.load(Ordering::SeqCst) {
            return Err(Stop::new(Why::Failed, CLOSED));
        }
        self.window
            .as_ref()
            .ok_or_else(|| Stop::new(Why::Failed, CLOSED))
    }

    /// Ask the script in the page. `None`: there is no page that can answer.
    async fn ask(&self, name: &str, value: &Value, wait: Duration) -> Result<Option<Value>, Stop> {
        let window = self.window()?;
        let (send, answer) = tokio::sync::oneshot::channel();
        let send = Mutex::new(Some(send));
        let call = format!(
            "window.__website?.({}, {}, {value})",
            json!(self.secret),
            json!(name)
        );
        let asked = window.eval_with_callback(call, move |text| {
            if let Some(send) = locked(&send).take() {
                let _ = send.send(text);
            }
        });
        if asked.is_err() {
            return Ok(None);
        }
        let Ok(Ok(text)) = tokio::time::timeout(wait, answer).await else {
            return Ok(None);
        };
        answer_in(&text)
    }

    /// Whether the website wanted to give a file since the last time.
    pub(super) fn refused_download(&self) -> bool {
        self.seen.refused_download.swap(false, Ordering::SeqCst)
    }

    /// Whether the website asked for a file since the last time.
    pub(super) fn refused_file(&self) -> bool {
        self.seen.refused_file.swap(false, Ordering::SeqCst)
    }

    /// The addresses that were not opened since the last time.
    pub(super) fn turned_away(&self) -> Vec<Away> {
        std::mem::take(&mut locked(&self.seen.turned_away))
    }

    pub(super) fn reload(&self) -> Result<(), Stop> {
        let _ = self.window()?.reload();
        Ok(())
    }

    pub(super) fn front(&self) {
        if let Some(window) = &self.window {
            let _ = window.unminimize();
            let _ = window.set_focus();
            #[cfg(target_os = "linux")]
            if wayland() && !window.is_focused().unwrap_or(true) {
                // Wayland raises no window for a program. It only says that the
                // window is ready. One that opens comes to the front.
                let _ = window.hide();
                let _ = window.show();
            }
        }
    }

    /// Forget everything that the website stored in this window.
    pub(super) fn forget(&self) {
        if let Some(window) = &self.window {
            let _ = window.clear_all_browsing_data();
        }
    }
}

impl Drop for Page {
    fn drop(&mut self) {
        if let Some(window) = &self.window {
            let _ = window.destroy();
        }
    }
}

#[cfg(target_os = "linux")]
fn wayland() -> bool {
    let set = |name: &str| std::env::var(name).unwrap_or_default();
    on_wayland(&set("GDK_BACKEND"), &set("WAYLAND_DISPLAY"))
}

/// `backend`: what the person or the package chose for GTK, the first one that
/// works.
#[cfg(target_os = "linux")]
fn on_wayland(backend: &str, display: &str) -> bool {
    let first = backend.split(',').next().unwrap_or("");
    !display.is_empty() && matches!(first, "" | "*" | "wayland")
}

/// The website never gets to choose a file. `website.js` sees to it on every
/// system. Linux can refuse it for the frames of a page too, where no script runs.
fn refuse_files(window: &WebviewWindow, seen: &Arc<Seen>) {
    #[cfg(target_os = "linux")]
    {
        use gtk::glib::prelude::{ObjectExt, ToValue};
        let seen = Arc::clone(seen);
        let _ = window.with_webview(move |view| {
            view.inner()
                .connect_local("run-file-chooser", false, move |_| {
                    seen.refused_file.store(true, Ordering::SeqCst);
                    // It was dealt with, so no window opens.
                    Some(true.to_value())
                });
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, seen);
}

/// On Linux a window that nobody has seen is 0 by 0 for its page.
fn give_size(window: &WebviewWindow) {
    #[cfg(target_os = "linux")]
    let _ = window.with_webview(|view| {
        use gtk::prelude::WidgetExt;
        let size = gtk::Allocation::new(0, 0, SIZE.0 as i32, SIZE.1 as i32);
        view.inner().size_allocate(&size);
    });
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

impl Site for Page {
    async fn open(&mut self, address: &str) -> Result<(), Stop> {
        let failed = |problem: String| Stop::new(Why::Failed, problem);
        let url = Url::parse(address).map_err(|e| failed(e.to_string()))?;
        locked(&self.seen.turned_away).clear();
        if self.window.is_some() {
            return self
                .window()?
                .navigate(url)
                .map_err(|e| failed(e.to_string()));
        }
        // The one before has given its turn back, but it is closed by the main
        // thread. Two windows with one name are refused.
        let app = &self.app;
        until_gone(|| app.get_webview_window(LABEL).is_some(), CLOSES).await;
        let window = self.build(url).map_err(|problem| {
            failed(format!(
                "The window for the website did not open: {problem}"
            ))
        })?;
        self.window = Some(window);
        Ok(())
    }

    async fn look(&mut self) -> Result<Look, Stop> {
        let ask = json!({
            "mode": self.mode.name(),
            "bar": {
                "text": say(&self.bar.text),
                "label": self.bar.button.map(say),
                "asks": self.bar.question.as_ref().map(|question| json!({
                    "site": question.site,
                    "yes": say(question.yes),
                    "no": say(question.no),
                })),
            },
        });
        let answer = self.ask("look", &ask, ANSWER).await?;
        // Without an answer the page is not ready, and the next look asks again.
        let looked: Looked = read(answer).unwrap_or_default();
        let events = looked.events.into_iter();
        self.events
            .extend(events.filter_map(|event| serde_json::from_value(event).ok()));
        let sites = |pages: &[String]| pages.iter().filter_map(|page| site_of(page)).collect();
        self.around = Around {
            frames: sites(&looked.frames),
            framed: looked.framed,
            goes: sites(&looked.goes),
            leaving: looked.leaving,
        };
        self.says = looked.says;
        // An advert in the page is not where the website went.
        let away = locked(&self.seen.turned_away);
        let turned_away = away
            .iter()
            .find(|away| who_asked(away, &self.around) != Asker::Part);
        Ok(Look {
            visit: looked.visit,
            address: looked.address,
            ready: looked.ready,
            quiet: Duration::from_millis(looked.quiet),
            changes: looked.changes,
            views: looked.views,
            sign_in: looked.sign_in,
            turned_away: turned_away.map(|away| away.address.clone()),
        })
    }

    async fn things(&mut self, like: &Target) -> Result<Option<Vec<Thing>>, Stop> {
        let answer = self
            .ask(
                "things",
                &json!({ "tag": like.tag, "name": like.name }),
                LONG_ANSWER,
            )
            .await?;
        Ok(read(answer))
    }

    async fn press(&mut self, at: usize, act: &Act) -> Result<bool, Stop> {
        locked(&self.seen.turned_away).clear();
        let answer = self
            .ask("act", &json!({ "at": at, "act": act }), LONG_ANSWER)
            .await?;
        match answer.as_ref().and_then(Value::as_str) {
            Some("gone") => Ok(false),
            Some("choice") => {
                let text = match act {
                    Act::Choose { text } => text.as_str(),
                    _ => "",
                };
                Err(Stop::new(
                    Why::Changed,
                    format!("The choice “{text}” is not on the page any more."),
                ))
            }
            // Without an answer the website is already on its way.
            _ => Ok(true),
        }
    }

    async fn lists(&mut self, rows: usize) -> Result<Option<Vec<RawList>>, Stop> {
        let wanted = self.wanted.as_ref();
        let ask = json!({
            "kind": wanted.map(|list| list.kind),
            "shape": wanted.map_or("", |list| list.shape.as_str()),
            "most": rows,
        });
        Ok(read(self.ask("lists", &ask, LONG_ANSWER).await?))
    }

    async fn show(&mut self) -> Result<bool, Stop> {
        if !self.hidden {
            return Ok(false);
        }
        self.hidden = false;
        let window = self.window()?;
        let _ = window.set_skip_taskbar(false);
        window
            .show()
            .map_err(|e| Stop::new(Why::Failed, e.to_string()))?;
        Ok(true)
    }
}

/// The name of the window: whose website it is, never a title from the page.
pub(super) fn title(address: &str) -> String {
    format!("{} – Orchevia", site_name(address))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn only_on_wayland_the_window_opens_again_to_come_to_the_front() {
        assert!(on_wayland("", "wayland-0"));
        assert!(on_wayland("wayland,x11", "wayland-0"));
        assert!(!on_wayland("x11", "wayland-0"));
        assert!(!on_wayland("x11,wayland", "wayland-0"));
        assert!(!on_wayland("", ""));
    }

    #[test]
    fn the_next_window_waits_until_the_last_one_is_gone() {
        let looks = std::cell::Cell::new(0);
        let wait = |gone_after: u32, most: u64| {
            looks.set(0);
            let there = || {
                looks.set(looks.get() + 1);
                looks.get() <= gone_after
            };
            tauri::async_runtime::block_on(until_gone(there, Duration::from_millis(most)));
            looks.get()
        };
        assert_eq!(wait(0, 5000), 1);
        assert_eq!(wait(3, 5000), 4);
        // One that never closes says so itself, when the next one opens.
        assert!(wait(u32::MAX, 50) < 10);
    }

    #[test]
    fn only_a_page_that_answered_can_be_empty() {
        let given = |text: &str| answer_in(&json!(text).to_string());
        let things = |text: &str| given(text).map(read::<Vec<Thing>>);
        assert_eq!(things(r#"{"answer":[]}"#), Ok(Some(Vec::new())));
        let one = things(r#"{"answer":[{"tag":"a","name":"Next"}]}"#);
        assert_eq!(one.unwrap().unwrap()[0].target.name, "Next");
        for nothing in [
            "",
            "{",
            r#"{"problem":"TypeError"}"#,
            r#"{"answer":null}"#,
            r#"{"answer":[{"tag":7}]}"#,
        ] {
            assert_eq!(things(nothing), Ok(None), "{nothing}");
        }
        // The window gives this when there is no script in the page yet.
        assert_eq!(answer_in("null"), Ok(None));
        assert!(given(r#"{"tooLong":true}"#).is_err());
    }
}
