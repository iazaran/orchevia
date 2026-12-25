//! A person shows an export: what they do in the website window and in the
//! dialog of Orchevia comes together here, one after the other.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use orchevia_core::web_export::{
    after_step, settle, Act, Event, Pace, Showing, Site, Stage, Stop, Target, Thing, NO_FILES,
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
    Allow,
    Refuse,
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
    /// Signed in again: there is nothing left to do.
    done: bool,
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
            done: false,
        }
    }

    /// Until the person signed in again (`Ok`) or the window is gone.
    pub(super) async fn run(&mut self, address: &str) -> Outcome {
        self.page.mode = Mode::Browse;
        self.page.bar = self.line();
        self.page.open(address).await?;
        while !self.done {
            match tokio::time::timeout(EVERY, self.orders.recv()).await {
                Ok(Some((action, answer))) => {
                    let result = self.order(action).await?;
                    let _ = answer.send(result);
                }
                Ok(None) => return Ok(()),
                Err(_) => {}
            }
            self.look().await?;
        }
        Ok(())
    }

    fn line(&self) -> (String, Option<&'static str>) {
        locked(&self.showing).bar()
    }

    /// The website is on its way. What is pressed now would get lost.
    fn hold(&mut self) {
        self.page.mode = Mode::Still;
        self.page.bar = ("One moment…".into(), None);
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
        self.page.bar = self.line();
        let look = self.page.look().await?;
        let asked = {
            let mut showing = locked(&self.showing);
            if !look.address.is_empty() {
                showing.looked(&look.address, look.sign_in);
                showing.went_on(&look);
            }
            let before = showing.view().asks;
            for address in self.page.turned_away() {
                showing.turned_away(&address, &self.page.parts);
            }
            before.is_none() && showing.view().asks.is_some()
        };
        if asked {
            self.back();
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
            ShowingAction::Allow | ShowingAction::Refuse => {
                let go = locked(&self.showing).answer(action == ShowingAction::Allow);
                if let Some(address) = go {
                    self.page.open(&address).await?;
                }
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
