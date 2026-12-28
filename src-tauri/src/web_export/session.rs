//! A person shows an export: what they do in the website window and in the
//! dialog of Orchevia comes together here, one after the other.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use orchevia_core::web_export::{
    after_step, settle, site_name, who_asked, Act, Away, Bar, Event, GoOn, Pace, Place, Showing,
    Site, Stage, Stop, Target, Thing, Why, NO_FILES,
};
use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tokio::sync::{mpsc, oneshot};

use super::window::{locked, Mode, Page};

/// Between two looks at the window.
const EVERY: Duration = Duration::from_millis(250);
/// Enough rows to see what a column holds.
const ROWS: usize = 200;
const ONCE_MORE: &str = "The website did not answer at that moment. Try it once more.";

/// What a person can do in the dialog.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShowingAction {
    /// Start showing, or done with signing in.
    Begin,
    /// From the first page once more.
    Again,
    List,
    Next,
    KeepNext,
    OnePage,
    /// The answer about this website, the one that the person read.
    Allow(String),
    Refuse(String),
    AllowPart(String),
    Front,
}

pub(super) type Order = (ShowingAction, oneshot::Sender<Result<(), String>>);

pub(super) struct Session {
    pub(super) app: AppHandle,
    pub(super) page: Page,
    pub(super) showing: Arc<Mutex<Showing>>,
    pub(super) orders: mpsc::UnboundedReceiver<Order>,
    pub(super) only_sign_in: bool,
    /// The address that the person typed.
    first: String,
    /// Signed in again: there is nothing left to do.
    done: bool,
    /// Not opened, and nobody could say yet who wanted it.
    away: Vec<Away>,
    /// Since when the page does not answer.
    silent: Option<Instant>,
    /// An empty page is open to show the question.
    emptied: bool,
    /// Orchevia came to the front for the question.
    called: bool,
}

type Outcome = Result<(), Stop>;

impl Session {
    pub(super) fn new(
        app: &AppHandle,
        page: Page,
        showing: Arc<Mutex<Showing>>,
        orders: mpsc::UnboundedReceiver<Order>,
        only_sign_in: bool,
    ) -> Self {
        Self {
            app: app.clone(),
            page,
            showing,
            orders,
            only_sign_in,
            first: String::new(),
            done: false,
            away: Vec::new(),
            silent: None,
            emptied: false,
            called: false,
        }
    }

    /// Until the person signed in again (`Ok`) or the window is gone.
    pub(super) async fn run(&mut self, address: &str) -> Outcome {
        self.page.mode = Mode::Browse;
        self.page.bar = locked(&self.showing).bar();
        self.first = address.to_string();
        self.page.open(address).await?;
        while !self.done {
            match tokio::time::timeout(EVERY, self.orders.recv()).await {
                Ok(Some((action, answer))) => {
                    let result = self.order(action).await;
                    // What ends the showing is told once, as its end.
                    let _ = answer.send(result.as_ref().map_or(Ok(()), Clone::clone));
                    result?.ok();
                }
                Ok(None) => return Ok(()),
                Err(_) => {}
            }
            self.look().await?;
        }
        Ok(())
    }

    /// The website is on its way. What is pressed now would get lost.
    fn hold(&mut self) {
        self.page.mode = Mode::Still;
        self.page.bar = Bar {
            text: "One moment…".into(),
            ..Bar::default()
        };
    }

    fn say(&self, note: impl Into<String>) {
        locked(&self.showing).say(Some(note.into()));
    }

    /// Bring the window of Orchevia to the front: it goes on there.
    fn back(&self) {
        if let Some(window) = self.app.get_webview_window("main") {
            let _ = window.set_focus();
        }
    }

    async fn look(&mut self) -> Outcome {
        self.page.mode = match locked(&self.showing).stage() {
            Stage::Browse => Mode::Browse,
            Stage::Showing => Mode::Show,
            Stage::Choosing => Mode::List,
            Stage::Next => Mode::Next,
            Stage::Chosen => Mode::Still,
        };
        self.page.bar = locked(&self.showing).bar();
        // First, so that the page knows about each of them when it is asked.
        self.away.extend(self.page.turned_away());
        let look = self.page.look().await?;
        let answered = !look.visit.is_empty();
        self.silent = match self.silent {
            _ if answered => None,
            since => since.or_else(|| Some(Instant::now())),
        };
        let place = {
            let mut showing = locked(&self.showing);
            if !look.address.is_empty() {
                showing.looked(&look.address, look.sign_in);
                showing.heard(&look.address, &self.page.says);
                showing.went_on(&look);
            }
            // A page that is only busy says later who it was.
            if answered || showing.nothing_open() {
                for away in std::mem::take(&mut self.away) {
                    showing.turned_away(&away.address, who_asked(&away, &self.page.around));
                }
            }
            let silent = self.silent.map_or(Duration::ZERO, |since| since.elapsed());
            showing.place_to_ask(silent, self.emptied)
        };
        match place {
            Some(Place::EmptyPage) => {
                self.emptied = true;
                self.page.open("about:blank").await?;
            }
            Some(Place::Orchevia) if !self.called => {
                self.called = true;
                self.back();
            }
            _ => {}
        }
        if self.page.refused_file() {
            self.say(NO_FILES);
        }
        if self.page.refused_download() {
            self.say("The website wanted to give you a file. Orchevia reads the list on the page instead.");
        }
        for event in std::mem::take(&mut self.page.events) {
            self.event(event).await?;
        }
        Ok(())
    }

    async fn event(&mut self, event: Event) -> Outcome {
        let stage = locked(&self.showing).stage();
        match (event, stage) {
            (Event::File, _) => self.say(NO_FILES),
            (Event::Answer { site, yes }, Stage::Browse) => self.answer(&site, yes).await?,
            (Event::Bar, Stage::Browse) => {
                if let Err(problem) = self.begin().await? {
                    self.say(problem);
                }
            }
            (Event::Bar, Stage::Showing) => locked(&self.showing).point_at_list(),
            (Event::Typed, Stage::Showing) => locked(&self.showing).typed(),
            (Event::Press { thing, act }, Stage::Showing) => self.press(&thing, act).await?,
            (Event::Press { thing, .. }, Stage::Next) => self.next(&thing).await?,
            (Event::List, Stage::Choosing) => self.choose().await?,
            (Event::NoList, Stage::Choosing) => {
                self.say("This page has no table or list that Orchevia can read.");
            }
            // Something of a moment ago that does not matter any more.
            _ => {}
        }
        Ok(())
    }

    async fn order(&mut self, action: ShowingAction) -> Result<Result<(), String>, Stop> {
        match action {
            ShowingAction::Begin => return self.begin().await,
            ShowingAction::Again => {
                let first = locked(&self.showing).again();
                if let Some(first) = first {
                    self.start(&first).await?;
                }
            }
            ShowingAction::List => {
                locked(&self.showing).point_at_list();
                self.page.front();
            }
            ShowingAction::Next => {
                locked(&self.showing).point_at_next();
                self.page.front();
            }
            ShowingAction::KeepNext => locked(&self.showing).leave_next(false),
            ShowingAction::OnePage => locked(&self.showing).leave_next(true),
            ShowingAction::Allow(site) => {
                self.answer(&site, true).await?;
                self.page.front();
            }
            ShowingAction::Refuse(site) => {
                self.answer(&site, false).await?;
                self.page.front();
            }
            ShowingAction::AllowPart(site) => {
                if locked(&self.showing).allow_part(&site) {
                    self.page.reload()?;
                }
                self.page.front();
            }
            ShowingAction::Front => self.page.front(),
        }
        Ok(Ok(()))
    }

    /// The person answered whether another website may open.
    async fn answer(&mut self, site: &str, yes: bool) -> Outcome {
        let (go_on, nothing_open, own) = {
            let mut showing = locked(&self.showing);
            let open = showing.nothing_open();
            let asked = showing.view().asks.as_deref() == Some(site);
            if !asked {
                return Ok(());
            }
            let go_on = showing.answer(site, yes, &self.page.around.frames);
            (go_on, open, showing.view().site)
        };
        self.emptied = false;
        self.called = false;
        match go_on {
            Some(GoOn::Open(address)) => self.page.open(&address).await?,
            Some(GoOn::Reload) if nothing_open => self.page.open(&self.first).await?,
            Some(GoOn::Reload) => self.page.reload()?,
            None if nothing_open => {
                return Err(Stop::new(
                    Why::Refused,
                    format!(
                        "{} leads to {} at once, and you did not want to open that. So there is nothing to show.",
                        site_name(&own),
                        site_name(site)
                    ),
                ));
            }
            None => {}
        }
        Ok(())
    }

    async fn begin(&mut self) -> Result<Result<(), String>, Stop> {
        let look = self.page.look().await?;
        if self.only_sign_in {
            if look.sign_in {
                return Ok(Err("The page still asks you to sign in.".into()));
            }
            self.done = true;
            return Ok(Ok(()));
        }
        let first = {
            let mut showing = locked(&self.showing);
            showing.looked(&look.address, look.sign_in);
            showing.begin(&look.address)
        };
        match first {
            Ok(first) => self.start(&first).await.map(Ok),
            Err(problem) => Ok(Err(problem)),
        }
    }

    /// Open the first page by its address alone, as when it is repeated.
    async fn start(&mut self, first: &str) -> Outcome {
        self.hold();
        let before = self.page.look().await?;
        self.page.open(first).await?;
        let mut after = settle(&mut self.page, Pace::default(), &before).await?;
        if !after.new_page {
            // Only the part behind the # was different.
            self.page.reload()?;
            after = settle(&mut self.page, Pace::default(), &before).await?;
        }
        self.page.events.clear();
        locked(&self.showing).began(&after);
        Ok(())
    }

    async fn press(&mut self, thing: &Thing, act: Act) -> Outcome {
        let Some(things) = self.page.things(&thing.target).await? else {
            self.say(ONCE_MORE);
            return Ok(());
        };
        let checked = locked(&self.showing).check(thing, &act, &things);
        let (at, target) = match checked {
            Ok(found) => found,
            Err(problem) => {
                self.say(problem);
                return Ok(());
            }
        };
        let before = self.page.look().await?;
        match self.page.press(at, &act).await {
            Ok(true) => {}
            Ok(false) => {
                self.say("The page changed at that moment. Press it once more.");
                return Ok(());
            }
            Err(stop) => {
                self.say(stop.message);
                return Ok(());
            }
        }
        self.hold();
        let after = after_step(&mut self.page, Pace::default(), &before, &target, &act).await?;
        // A double click is one click.
        self.page.events.clear();
        locked(&self.showing).done(target, act, &after);
        Ok(())
    }

    async fn next(&mut self, thing: &Thing) -> Outcome {
        let Some(things) = self.page.things(&thing.target).await? else {
            self.say(ONCE_MORE);
            return Ok(());
        };
        let set = locked(&self.showing).set_next(thing, &things);
        match set {
            Ok(()) => self.back(),
            Err(problem) => self.say(problem),
        }
        Ok(())
    }

    async fn choose(&mut self) -> Outcome {
        let lists = self.page.lists(ROWS).await?;
        let things = self.page.things(&Target::default()).await?;
        // Without the things, it would look as if there were no next page.
        let (Some(lists), Some(things)) = (lists, things) else {
            self.say(ONCE_MORE);
            return Ok(());
        };
        let chosen = locked(&self.showing).choose(&lists, &things);
        match chosen {
            Ok(()) => self.back(),
            Err(problem) => self.say(problem),
        }
        Ok(())
    }
}
