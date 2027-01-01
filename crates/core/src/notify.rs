//! Local notifications (Milestone 5).
//!
//! Two layers: a persisted in-app Notification Center (always available) and
//! best-effort OS desktop dispatch (`notify-send` on Linux, `osascript` on
//! macOS, silent no-op when absent). Users configure *which* events notify;
//! routine successes never spam.

use crate::language::say;
use serde::{Deserialize, Serialize};
use std::sync::PoisonError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: i64,
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub created_at: chrono::DateTime<chrono::Utc>,
    #[serde(default)]
    pub read: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPrefs {
    #[serde(default = "yes")]
    pub on_approval: bool,
    #[serde(default = "yes")]
    pub on_failure: bool,
    #[serde(default = "yes")]
    pub on_actionable_findings: bool,
    #[serde(default)]
    pub on_scheduled_success: bool,
    #[serde(default = "yes")]
    pub on_feedback_needs_action: bool,
}

fn yes() -> bool {
    true
}

impl Default for NotificationPrefs {
    fn default() -> Self {
        Self {
            on_approval: true,
            on_failure: true,
            on_actionable_findings: true,
            on_scheduled_success: false,
            on_feedback_needs_action: true,
        }
    }
}

/// Why a paused run waits for the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PauseReason {
    Approval,
    SpendLimit,
    AttemptLimit,
    Feedback,
    /// An AI step asked questions (v0.5.3).
    Questions,
}

/// Events the engine/scheduler can raise.
#[derive(Debug, Clone, PartialEq)]
pub enum NotifyEvent {
    ApprovalNeeded {
        run_id: String,
        workflow: String,
        /// Why the run waits; each reads differently in the Inbox.
        reason: PauseReason,
    },
    WorkflowFailed {
        run_id: String,
        workflow: String,
        scheduled: bool,
    },
    WorkflowSucceeded {
        run_id: String,
        workflow: String,
        scheduled: bool,
    },
    ActionableFindings {
        run_id: String,
        count: usize,
        rounds: Option<String>,
    },
    FeedbackNeedsAction {
        watcher: String,
        detail: String,
    },
    /// Orchevia ended, or was ended, while the run was working.
    CutShort {
        run_id: String,
        workflow: String,
        /// What started it, such as the subject of a mail.
        about: Option<String>,
    },
    /// The monthly budget for AI steps is nearly or fully used.
    Budget {
        reached: bool,
        spent_usd: f64,
        monthly_usd: f64,
        /// Schedules and watchers wait now.
        holds: bool,
    },
}

/// Decide whether an event notifies under the user's prefs. Pure and tested.
pub fn should_notify(prefs: &NotificationPrefs, event: &NotifyEvent) -> bool {
    match event {
        NotifyEvent::ApprovalNeeded { .. } => prefs.on_approval,
        NotifyEvent::WorkflowFailed { .. } | NotifyEvent::CutShort { .. } => prefs.on_failure,
        // Keep accepting the legacy preference without reviving success alerts.
        NotifyEvent::WorkflowSucceeded { .. } => false,
        NotifyEvent::ActionableFindings { .. } => prefs.on_actionable_findings,
        NotifyEvent::FeedbackNeedsAction { .. } => prefs.on_feedback_needs_action,
        // Setting a budget asks for it.
        NotifyEvent::Budget { .. } => true,
    }
}

pub fn render_event(event: &NotifyEvent) -> (String, String, Option<String>) {
    match event {
        NotifyEvent::ApprovalNeeded {
            run_id,
            workflow,
            reason,
        } => {
            let (title, body) = match reason {
                PauseReason::Approval => (
                    "Your answer is needed",
                    format!("'{workflow}' waits for your yes or no."),
                ),
                PauseReason::SpendLimit => (
                    "Cost limit reached",
                    format!("'{workflow}' waits, because its AI steps reached the cost limit. Raise the limit or cancel the run."),
                ),
                PauseReason::AttemptLimit => (
                    "Limit of AI attempts reached",
                    format!("'{workflow}' waits, because an AI started as often as the limit allows. Allow more or cancel the run."),
                ),
                PauseReason::Feedback => (
                    "Your feedback needs you",
                    format!("'{workflow}' waits. Look at your feedback in Runs to go on."),
                ),
                PauseReason::Questions => (
                    "Questions for you",
                    format!("'{workflow}' has questions for you. Answer them in Runs."),
                ),
            };
            (title.to_string(), body, Some(run_id.clone()))
        }
        NotifyEvent::WorkflowFailed {
            run_id, workflow, ..
        } => (
            "A workflow failed".to_string(),
            format!("'{workflow}' failed."),
            Some(run_id.clone()),
        ),
        NotifyEvent::CutShort {
            run_id,
            workflow,
            about,
        } => (
            "A workflow was interrupted".to_string(),
            match about {
                Some(about) => format!("'{workflow}' stopped in the middle, because Orchevia closed. It was working on '{about}'. Open it to go on."),
                None => format!("'{workflow}' stopped in the middle, because Orchevia closed. Open it to go on."),
            },
            Some(run_id.clone()),
        ),
        NotifyEvent::WorkflowSucceeded {
            run_id, workflow, ..
        } => (
            "A workflow is done".to_string(),
            format!("'{workflow}' is done."),
            Some(run_id.clone()),
        ),
        NotifyEvent::ActionableFindings {
            run_id,
            count,
            rounds,
        } => (
            "Serious problems found".to_string(),
            {
                let found = match count {
                    1 => "A check found a serious problem.".to_string(),
                    count => format!("A check found {count} serious problems."),
                };
                match rounds {
                    Some(rounds) => format!("{found} All problems by round: {rounds}."),
                    None => found,
                }
            },
            Some(run_id.clone()),
        ),
        NotifyEvent::FeedbackNeedsAction { watcher, detail } => (
            "News on GitHub".to_string(),
            format!("Automation '{watcher}': {detail}"),
            None,
        ),
        NotifyEvent::Budget {
            reached,
            spent_usd,
            monthly_usd,
            holds,
        } => (
            if *reached {
                "Monthly AI budget used up"
            } else {
                "Monthly AI budget almost used up"
            }
            .to_string(),
            format!(
                "AI steps cost USD {spent_usd:.2} of your USD {monthly_usd:.2} budget this month.{}",
                match (reached, holds) {
                    (true, true) => " Automations with AI steps wait until next month or a higher budget. You can still start workflows yourself.",
                    (true, false) => " Workflows keep running.",
                    _ => "",
                }
            ),
            None,
        ),
    }
}

/// What `notify-send` gets. Without `--`, a text such as `- Noor: 10:00` would be
/// read as an option and nothing would be shown.
#[cfg(target_os = "linux")]
fn notify_send<'a>(title: &'a str, body: &'a str) -> [&'a str; 4] {
    ["--app-name=Orchevia", "--", title, body]
}

/// Best-effort OS dispatch. Never fails the caller: returns false when no
/// supported notifier exists. No new dependencies: `notify-send` (Linux) or
/// `osascript` (macOS) with argv, short timeout. Windows shows notifications
/// only for apps in the Start menu, where the installer puts Orchevia.
pub fn dispatch_os(title: &str, body: &str) -> bool {
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("notify-send")
            .args(notify_send(title, body))
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "display notification {} with title {}",
            applescript_string(body),
            applescript_string(title)
        );
        std::process::Command::new("osascript")
            .arg("-e")
            .arg(script)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        toast(title, body).unwrap_or(false)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        let _ = (title, body);
        false
    }
}

/// Show a Windows notification. `false` when they are off for Orchevia.
#[cfg(windows)]
fn toast(title: &str, body: &str) -> windows::core::Result<bool> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{
        NotificationSetting, ToastNotification, ToastNotificationManager,
    };
    /// The name of the app in the Start menu: the identifier in
    /// `tauri.conf.json`.
    const APP: &str = "dev.orchevia.app";
    let content = XmlDocument::new()?;
    content.LoadXml(&HSTRING::from(toast_content(title, body)))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP))?;
    if notifier.Setting()? != NotificationSetting::Enabled {
        return Ok(false);
    }
    notifier.Show(&ToastNotification::CreateToastNotification(&content)?)?;
    Ok(true)
}

/// Title and text as Windows reads them, from any text of a run.
#[cfg(any(windows, test))]
fn toast_content(title: &str, body: &str) -> String {
    let plain = |text: &str| -> String {
        text.chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .filter(|c| !matches!(c, '\u{fffe}' | '\u{ffff}'))
            .collect::<String>()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
        plain(title),
        plain(body)
    )
}

#[cfg(target_os = "macos")]
fn applescript_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// An event on its way out of this computer, to services the person added.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outgoing {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub run_id: Option<String>,
}

/// What a Send a message step sends (v1.2.0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Message {
    /// The id of one service; absent for every service that is on.
    pub to: Option<String>,
    /// Nobody but these gets it: the id of a service and the name of its
    /// address. They were looked at just before, and the list can change since.
    pub only: Option<Vec<(String, String)>>,
    pub title: String,
    pub body: String,
    pub run_id: String,
}

/// Where a message for every service arrived, and where not, with the reason.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Delivered {
    pub to: Vec<String>,
    pub missed: Vec<String>,
    /// What became of it at each service that it was sent to.
    pub receipts: Vec<Receipt>,
}

/// The answer of one service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Receipt {
    /// The id of the service.
    pub to: String,
    pub result: Received,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Received {
    Yes,
    /// It did not get it, with the reason.
    No(String),
    /// No answer came, so it may have it.
    Maybe(String),
}

/// An error says that nobody was asked to take the message.
pub type Delivery =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<Delivered, String>> + Send>>;
type Messenger = Box<dyn Fn(Message) -> Delivery + Send + Sync>;
static MESSENGER: std::sync::RwLock<Option<Messenger>> = std::sync::RwLock::new(None);

/// The app delivers messages, as it does alerts. Only the first call counts.
pub fn set_messenger(send: impl Fn(Message) -> Delivery + Send + Sync + 'static) {
    let mut messenger = MESSENGER.write().unwrap_or_else(PoisonError::into_inner);
    messenger.get_or_insert_with(|| Box::new(send));
}

/// Let go of all that delivers messages, with the database that it reads.
pub(crate) fn forget_messenger() {
    let mut messenger = MESSENGER.write().unwrap_or_else(PoisonError::into_inner);
    *messenger = None;
}

#[cfg(test)]
type Pretend = Box<dyn Fn(&Message) -> Delivered + Send + Sync>;
/// What tests play for one receiver, by its id.
#[cfg(test)]
pub(crate) static PRETEND: std::sync::Mutex<Vec<(String, Pretend)>> =
    std::sync::Mutex::new(Vec::new());

pub(crate) fn deliver(message: Message) -> Delivery {
    #[cfg(test)]
    if let Ok(all) = PRETEND.lock() {
        let to = message.only.iter().flatten().map(|(id, _)| id);
        let found = to.into_iter().find_map(|id| {
            let mut all = all.iter();
            all.find(|(known, _)| known == id)
        });
        if let Some((_, answer)) = found {
            let done = answer(&message);
            return Box::pin(async { Ok(done) });
        }
    }
    let messenger = MESSENGER.read().unwrap_or_else(PoisonError::into_inner);
    match messenger.as_ref() {
        Some(send) => send(message),
        // A command in a terminal without the app's services.
        None if message.to.is_none() => Box::pin(async { Ok(Delivered::default()) }),
        None => Box::pin(async { Err("Messages can only be sent by the Orchevia app.".into()) }),
    }
}

/// Where the app keeps the lists of services and of browsers that get alerts
/// (`src-tauri/src/alerts.rs`).
pub const SERVICES_SETTING: &str = "alerts.channels";
pub const BROWSERS_SETTING: &str = "alerts.browsers";

/// Whether a service with this id is set up. The list never holds an address.
pub fn has_service(db: &crate::db::SqliteDb, id: &str) -> bool {
    service(db, id).is_some()
}

/// What the lists say about a service, such as whether it is on.
pub(crate) fn service(db: &crate::db::SqliteDb, id: &str) -> Option<serde_json::Value> {
    [SERVICES_SETTING, BROWSERS_SETTING]
        .iter()
        .find_map(|setting| {
            let list = db.get_setting(setting).ok().flatten()?;
            let all: Vec<serde_json::Value> = serde_json::from_str(&list).ok()?;
            all.into_iter().find(|service| service["id"] == id)
        })
}

/// The name of a service that is set up, as the person knows it.
pub(crate) fn service_name(db: &crate::db::SqliteDb, id: &str) -> Option<String> {
    Some(service(db, id)?["name"].as_str()?.to_string())
}

/// Put a message in the Inbox, and on the screen when system notifications
/// are on.
pub(crate) fn show(
    db: &crate::db::SqliteDb,
    kind: &str,
    title: &str,
    body: &str,
    run_id: Option<&str>,
) -> Result<(), String> {
    db.push_notification(kind, title, body, run_id)
        .map_err(|error| error.to_string())?;
    // The words of a message step are the person's own.
    if kind == "message" {
        show_on_screen(db, title, body);
    } else {
        show_on_screen(db, &say(title), &say(body));
    }
    Ok(())
}

pub(crate) fn show_on_screen(db: &crate::db::SqliteDb, title: &str, body: &str) {
    let on = db.get_setting("notifications.os").ok().flatten();
    if on.is_some_and(|v| v == "1") {
        dispatch_os(title, body);
    }
}

type Forwarder = Box<dyn Fn(Outgoing) -> bool + Send + Sync>;
static FORWARDER: std::sync::OnceLock<Forwarder> = std::sync::OnceLock::new();
/// The app sends events on, because only it has a network client and the
/// credential store. It must return at once, and says whether it took the
/// event. Only the first call counts.
pub fn set_forwarder(forward: impl Fn(Outgoing) -> bool + Send + Sync + 'static) {
    let _ = FORWARDER.set(Box::new(forward));
}

/// Runs that were cut short and that nobody outside the app was told about.
const LATER: &str = "notify.later.";
/// More at once become one message.
const EACH: usize = 3;

pub(crate) fn later_key(run_id: &str) -> String {
    format!("{LATER}{run_id}")
}

/// Tell the services of the person about runs that were cut short. Whoever
/// closed them, a command in a terminal or the app as it started, may not have
/// been able to: this does it as soon as somebody can.
pub fn send_waiting(db: &crate::db::SqliteDb) {
    if let Some(forward) = FORWARDER.get() {
        hand_over(db, forward);
    }
}

/// Give `forward` what waits, and forget what it took: the rest waits for the
/// next time.
pub(crate) fn hand_over(db: &crate::db::SqliteDb, forward: impl Fn(Outgoing) -> bool) {
    // Two at once would tell everything twice.
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let forget = |run_id: &str| db.replace_settings(&[], Some(&later_key(run_id)));
    let waiting = db.settings_below(LATER).unwrap_or_default();
    let prefs = db.get_notification_prefs().unwrap_or_default();
    if !prefs.on_failure {
        for (run_id, _) in &waiting {
            let _ = forget(run_id);
        }
        return;
    }
    // Not even how many there are of those that must stay on this computer.
    let (outside, here): (Vec<_>, Vec<_>) =
        (waiting.into_iter()).partition(|(run_id, _)| may_leave(db, Some(run_id)));
    for (runs, goes) in [(here, false), (outside, true)] {
        for Interrupted { runs, words } in cut_short_words(runs) {
            let (title, body, run_id) = words;
            let (title, body) = (say(&title), say(&body));
            let outgoing = Outgoing {
                kind: "failure".into(),
                title: title.clone(),
                body: body.clone(),
                run_id,
            };
            if goes && !forward(outgoing) {
                continue;
            }
            for run_id in &runs {
                let _ = forget(run_id);
            }
            show_on_screen(db, &title, &body);
        }
    }
}

/// A message about runs that were cut short: its title, its text and the run
/// that it opens.
struct Interrupted {
    runs: Vec<String>,
    words: (String, String, Option<String>),
}

/// The messages about these runs. The words leave out what a run worked on:
/// that can be the subject of a mail or the name of a file, and the Inbox has
/// it.
fn cut_short_words(runs: Vec<(String, String)>) -> Vec<Interrupted> {
    if runs.len() > EACH {
        let body = format!(
            "{} workflows stopped in the middle, because Orchevia closed. Open Orchevia to go on.",
            runs.len()
        );
        return vec![Interrupted {
            runs: runs.into_iter().map(|(run_id, _)| run_id).collect(),
            words: ("Workflows were interrupted".into(), body, None),
        }];
    }
    let told = runs.into_iter().map(|(run_id, workflow)| {
        let words = render_event(&NotifyEvent::CutShort {
            run_id: run_id.clone(),
            workflow,
            about: None,
        });
        Interrupted {
            runs: vec![run_id],
            words,
        }
    });
    told.collect()
}

/// Whether an alert may go to the services of the person. Its words can come
/// from a run whose texts may not leave this computer.
pub(crate) fn may_leave(db: &crate::db::SqliteDb, run_id: Option<&str>) -> bool {
    !run_id.is_some_and(|run| crate::private_mode::of_run(db, run).is_local())
}

/// Tell the person outside the app: as a system notification when they turned
/// those on, and through the services they added. Blocks for a moment.
pub fn announce(
    db: &crate::db::SqliteDb,
    kind: &str,
    title: &str,
    body: &str,
    run_id: Option<&str>,
) {
    // The Inbox keeps English and shows it in the language of its reader.
    let words = |line: &str| {
        if kind == "chat" && !crate::chats::act::is_ours(line) {
            line.to_string()
        } else {
            say(line)
        }
    };
    let (title, body) = (words(title), words(body));
    if let Some(forward) = FORWARDER.get().filter(|_| may_leave(db, run_id)) {
        let (title, body) = leaving(kind, &title, &body);
        forward(Outgoing {
            kind: kind.to_string(),
            title,
            body,
            run_id: run_id.map(str::to_string),
        });
    }
    show_on_screen(db, &title, &body);
}

/// What of a notice goes to the services of the person. Others can read there,
/// so what a customer wrote and who it was stay on this computer.
pub(crate) fn leaving(kind: &str, title: &str, body: &str) -> (String, String) {
    if kind == "chat" {
        let (title, body) = crate::chats::act::OUTSIDE;
        return (say(title), say(body));
    }
    (title.to_string(), body.to_string())
}

/// Check prefs, persist to the Notification Center and announce the event.
/// Never fails the caller; never used in unit tests with OS dispatch on.
pub fn emit_event(db: &crate::db::SqliteDb, event: &NotifyEvent) {
    let prefs = db.get_notification_prefs().unwrap_or_default();
    if !should_notify(&prefs, event) {
        return;
    }
    let (title, body, run_id) = render_event(event);
    let kind = kind_label(event);
    let _ = db.push_notification(&kind, &title, &body, run_id.as_deref());
    announce(db, &kind, &title, &body, run_id.as_deref());
}

fn kind_label(event: &NotifyEvent) -> String {
    match event {
        NotifyEvent::ApprovalNeeded { .. } => "approval".to_string(),
        NotifyEvent::WorkflowFailed { .. } | NotifyEvent::CutShort { .. } => "failure".to_string(),
        NotifyEvent::WorkflowSucceeded { .. } => "success".to_string(),
        NotifyEvent::ActionableFindings { .. } => "findings".to_string(),
        NotifyEvent::FeedbackNeedsAction { .. } => "feedback".to_string(),
        NotifyEvent::Budget { .. } => "budget".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn a_text_that_starts_with_a_dash_is_no_option() {
        let given = notify_send("Arrivals", "- Noor: 10:00");
        let end = given.iter().position(|one| *one == "--");
        assert_eq!(end, Some(1));
        assert_eq!(given[2..], ["Arrivals", "- Noor: 10:00"]);
    }

    #[test]
    fn any_text_fits_in_a_windows_notification() {
        assert_eq!(
            toast_content("A & B", "1 < 2\u{1b}[0m\n> \"x\""),
            "<toast><visual><binding template=\"ToastGeneric\"><text>A &amp; B</text>\
             <text>1 &lt; 2[0m\n&gt; \"x\"</text></binding></visual></toast>"
        );
    }

    /// Without an entry in the Start menu, Windows shows nothing.
    #[cfg(windows)]
    #[test]
    fn a_copy_that_is_not_installed_shows_no_notification() {
        assert!(!toast("Title", "Text").unwrap_or(false));
    }

    #[test]
    fn a_message_can_go_to_a_service_or_to_a_browser() {
        let db = crate::db::SqliteDb::open_in_memory().unwrap();
        for (setting, id) in [(SERVICES_SETTING, "team"), (BROWSERS_SETTING, "phone")] {
            db.set_setting(setting, &format!(r#"[{{"id":"{id}"}}]"#))
                .unwrap();
        }
        assert!(has_service(&db, "team") && has_service(&db, "phone"));
        assert!(!has_service(&db, "gone"));
    }

    #[test]
    fn routine_success_does_not_notify_by_default() {
        let prefs = NotificationPrefs::default();
        assert!(!should_notify(
            &prefs,
            &NotifyEvent::WorkflowSucceeded {
                run_id: "r".into(),
                workflow: "w".into(),
                scheduled: false,
            }
        ));
    }

    #[test]
    fn scheduled_success_stays_quiet_with_legacy_opt_in() {
        let mut prefs = NotificationPrefs::default();
        assert!(!should_notify(
            &prefs,
            &NotifyEvent::WorkflowSucceeded {
                run_id: "r".into(),
                workflow: "w".into(),
                scheduled: true,
            }
        ));
        prefs.on_scheduled_success = true;
        assert!(!should_notify(
            &prefs,
            &NotifyEvent::WorkflowSucceeded {
                run_id: "r".into(),
                workflow: "w".into(),
                scheduled: true,
            }
        ));
    }

    #[test]
    fn a_pause_says_why_it_waits() {
        let body = |reason| {
            render_event(&NotifyEvent::ApprovalNeeded {
                run_id: "r".into(),
                workflow: "Ship".into(),
                reason,
            })
        };
        assert_eq!(body(PauseReason::Approval).0, "Your answer is needed");
        let (title, text, _) = body(PauseReason::SpendLimit);
        assert_eq!(title, "Cost limit reached");
        assert!(!text.contains("approval"));
        assert_eq!(
            body(PauseReason::AttemptLimit).0,
            "Limit of AI attempts reached"
        );
        assert_eq!(body(PauseReason::Feedback).0, "Your feedback needs you");
        assert_eq!(body(PauseReason::Questions).0, "Questions for you");
    }

    #[test]
    fn approval_failure_findings_notify() {
        let prefs = NotificationPrefs::default();
        assert!(should_notify(
            &prefs,
            &NotifyEvent::ApprovalNeeded {
                run_id: "r".into(),
                workflow: "w".into(),
                reason: PauseReason::Approval,
            }
        ));
        assert!(should_notify(
            &prefs,
            &NotifyEvent::WorkflowFailed {
                run_id: "r".into(),
                workflow: "w".into(),
                scheduled: false
            }
        ));
        assert!(should_notify(
            &prefs,
            &NotifyEvent::ActionableFindings {
                run_id: "r".into(),
                count: 2,
                rounds: None,
            }
        ));
    }

    #[test]
    fn prefs_can_silence_everything() {
        let prefs = NotificationPrefs {
            on_approval: false,
            on_failure: false,
            on_actionable_findings: false,
            on_scheduled_success: false,
            on_feedback_needs_action: false,
        };
        assert!(!should_notify(
            &prefs,
            &NotifyEvent::FeedbackNeedsAction {
                watcher: "w".into(),
                detail: "d".into()
            }
        ));
    }
}
