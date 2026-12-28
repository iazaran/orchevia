//! Showing an export once. The person opens the website, signs in there, goes
//! to the list and points at it. Only what is needed to do it again is kept:
//! what was pressed or chosen between **Start showing** and **This is the
//! list**. Each step is done by the same code that repeats it later, so what
//! works here works then.

use super::address::{looks_like_sign_in, without};
use super::asked::{is_robot_check, refuses_window, Asker};
use super::columns::{alike, heading, is_date, only_numbers_differ, tidy, which_list};
use super::follow::{says, Says};
use super::{
    check, clean_start, page_of, pick, refusal, same_site, shown, site_name, site_of, table_of,
    typed_address, Act, Effect, ListKind, Look, RawList, Settled, Start, Stop, Target, Thing, Way,
    WebsiteColumn, WebsiteExport, WebsiteList, WebsiteStep, MAX_COLUMNS, MAX_LABEL, MAX_STEPS,
    USUAL_PAGES, USUAL_ROWS,
};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

const MAX_OPENED: usize = 200;
const MAX_PARTS: usize = 20;
/// Rows of the list that the person sees before saving.
const SHOWN_ROWS: usize = 8;
/// What changes so soon after a step belongs to it, also on a slow website.
const LATE: Duration = Duration::from_secs(10);
/// A page that says nothing for so long cannot show a question.
const SILENT: Duration = Duration::from_secs(1);
const TOO_SILENT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    /// Looking around and signing in. Nothing is kept.
    #[default]
    Browse,
    /// What is pressed is kept.
    Showing,
    /// Pointing at the list.
    Choosing,
    /// The list is chosen. The person looks at its columns.
    Chosen,
    /// Pointing at what leads to the next page of the list.
    Next,
}

/// What a person did on the page. The window reports only what a hand did.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Event {
    /// Pressed a thing, or changed a field.
    Press { thing: Box<Thing>, act: Act },
    /// Typed into a field that is no date.
    Typed,
    /// Chose the marked list.
    List,
    /// Looked for a list with the keyboard, and the page has none.
    NoList,
    /// The button of the bar in the window.
    Bar,
    /// The answer to the question about this website, in the bar.
    Answer { site: String, yes: bool },
    /// Wanted to give the website a file. It was not possible.
    File,
}

/// The line at the bottom of the window with the website.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Bar {
    pub text: String,
    pub button: Option<&'static str>,
    /// It asks this, with two buttons of its own.
    pub question: Option<Question>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    /// The answer names it, so that a yes never counts for another website.
    pub site: String,
    pub yes: &'static str,
    pub no: &'static str,
}

/// How it goes on after a yes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GoOn {
    /// The page itself wanted to go there.
    Open(String),
    /// It is a part of the page, or could be one: load the page again.
    Reload,
}

/// Where a question can be asked when the page does not show it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    /// Nothing is open that could be lost: an empty page can show it.
    EmptyPage,
    /// Only the window of Orchevia is left.
    Orchevia,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub kind: ListKind,
    pub name: String,
    pub columns: Vec<WebsiteColumn>,
    pub rows: Vec<Vec<String>>,
    /// Rows on this page of the list.
    pub total: usize,
    /// What leads to the next page.
    pub next: Option<String>,
}

/// What the interface shows about a showing.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowingView {
    pub id: String,
    /// The saved export that is shown again or signed in to.
    pub name: Option<String>,
    /// Only signing in again: there is nothing to show.
    pub only_sign_in: bool,
    pub stage: Stage,
    pub site: String,
    /// The page that is open, without its query.
    pub page: String,
    pub start: Option<Start>,
    pub steps: Vec<String>,
    /// Another website that this one wants to open, usually to sign in.
    pub asks: Option<String>,
    /// `asks` is only a part of this page: the check that nobody is a robot.
    pub robot_check: bool,
    /// The website says that it does not work in this window.
    pub refused: bool,
    /// Websites that only want to show a part of this page, such as an advert.
    /// The person may allow it.
    pub parts: Vec<String>,
    /// The page asks for a password.
    pub sign_in: bool,
    pub note: Option<String>,
    pub preview: Option<Preview>,
    pub max_pages: u32,
    pub max_rows: u32,
}

/// What the person decided at the end.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub name: String,
    pub columns: Vec<WebsiteColumn>,
    pub max_pages: u32,
    pub max_rows: u32,
    /// Query values of the first address to leave out.
    #[serde(default)]
    pub dropped: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Showing {
    view: ShowingView,
    /// What to do when the person allows it. The address is never stored: it
    /// can hold a ticket.
    held: Option<Held>,
    sites: Vec<String>,
    pages: Vec<String>,
    lands: String,
    steps: Vec<WebsiteStep>,
    /// The last step, while the page did not change for it.
    pending: Option<Pending>,
    list: WebsiteList,
    next: Option<Target>,
}

#[derive(Debug, Clone)]
struct Held {
    go_on: GoOn,
    /// The page itself said that it wants to go there.
    sure: bool,
}

#[derive(Debug, Clone)]
struct Pending {
    step: WebsiteStep,
    /// It is the last one of the steps. Else nothing happened, and it was left out.
    kept: bool,
    visit: String,
    changes: u64,
    since: Instant,
}

const REFUSED: &str = "This website says that it does not work in this window. Some companies, such as Google, refuse to sign in inside another app. If there is another way to sign in, try that. Otherwise Orchevia cannot read this website.";
const CHECK_SHOWN: &str = "The page was loaded again with the check. If the check never ends, this website does not accept this window, and Orchevia cannot read it.";
const LOADED_AGAIN: &str =
    "The page was loaded again. If you pressed something to sign in, press it once more.";
const SIGN_IN_FIRST: &str = "This page asks you to sign in. Do that first, then press “Start showing” again. Nothing of it was kept.";

/// `Press “Orders”`
pub(super) fn told(step: &WebsiteStep) -> String {
    let name = shown(&step.target.name);
    match &step.act {
        Act::Press => format!("Press {name}"),
        Act::Choose { text } => format!("Choose {} in {name}", shown(text)),
        Act::Date { value } => format!("Enter {value} in {name}"),
        Act::Turn { on: true } => format!("Tick {name}"),
        Act::Turn { on: false } => format!("Untick {name}"),
    }
}

/// Names of what leads to the next page, in small letters.
const NEXT: &[&str] = &[
    "next",
    "next page",
    "older",
    "older posts",
    "weiter",
    "nächste",
    "nächste seite",
    "suivant",
    "suivante",
    "page suivante",
    "siguiente",
    "página siguiente",
    "próximo",
    "próxima",
    "volgende",
    "volgende pagina",
    "avanti",
    "successiva",
    "successivo",
    "następna",
    "dalej",
    "›",
    "»",
    "→",
    ">",
    "❯",
];

impl Showing {
    /// `saved`: an export that is shown again, or signed in to again.
    pub fn new(
        id: &str,
        address: &str,
        saved: Option<&WebsiteExport>,
        only_sign_in: bool,
    ) -> Result<Self, String> {
        let address = typed_address(address)?;
        let site = site_of(&address).ok_or("This page has no safe web address.")?;
        Ok(Self {
            view: ShowingView {
                id: id.to_string(),
                name: saved.map(|export| export.name.clone()),
                only_sign_in,
                site,
                max_pages: saved.map_or(USUAL_PAGES, |export| export.max_pages),
                max_rows: saved.map_or(USUAL_ROWS, |export| export.max_rows),
                ..ShowingView::default()
            },
            sites: saved.map_or_else(Vec::new, |export| export.sign_in_sites.clone()),
            ..Self::default()
        })
    }

    pub fn view(&self) -> ShowingView {
        ShowingView {
            steps: self.steps.iter().map(told).collect(),
            ..self.view.clone()
        }
    }

    pub fn stage(&self) -> Stage {
        self.view.stage
    }

    pub fn say(&mut self, note: Option<String>) {
        self.view.note = note;
    }

    /// The line at the bottom of the window.
    pub fn bar(&self) -> Bar {
        if let Some(site) = &self.view.asks {
            return self.question(site);
        }
        let (text, button) = match self.view.stage {
            Stage::Browse if self.view.only_sign_in => (
                "Sign in here. Orchevia keeps only that you are signed in, not what you type.",
                Some("I am signed in"),
            ),
            Stage::Browse => (
                "Sign in if you have to, and close other questions of the website. Nothing is kept yet.",
                Some("Start showing"),
            ),
            Stage::Showing => (
                "Now go to your list. Orchevia keeps what you press and choose.",
                Some("This is the list"),
            ),
            Stage::Choosing => ("Point at your list and press it.", None),
            Stage::Next => ("Press what leads to the next page of the list.", None),
            Stage::Chosen => ("Go on in the window of Orchevia.", None),
        };
        let text = match &self.view.note {
            Some(note) => note.as_str(),
            None if self.view.refused => REFUSED,
            None => text,
        };
        Bar {
            text: text.to_string(),
            button,
            question: None,
        }
    }

    fn question(&self, site: &str) -> Bar {
        let other = site_name(site);
        let (text, yes, no) = if self.view.robot_check {
            (
                format!("This page wants to check that you are not a robot. The check comes from {other}, another website."),
                "Show the check",
                "Leave it out",
            )
        } else {
            (
                format!(
                    "{} wants to open {other}. This is usually a page to sign in. Open it only if you know it.",
                    site_name(&self.view.site)
                ),
                "Open it",
                "Do not open it",
            )
        };
        Bar {
            text,
            button: None,
            question: Some(Question {
                site: site.to_string(),
                yes,
                no,
            }),
        }
    }

    /// Where else to ask when the page did not answer for this long. A website
    /// that led on at once has no page. `emptied`: an empty page is open for it.
    pub fn place_to_ask(&self, silent: Duration, emptied: bool) -> Option<Place> {
        self.view.asks.as_ref()?;
        if silent >= SILENT && self.nothing_open() && !emptied {
            return Some(Place::EmptyPage);
        }
        (silent >= TOO_SILENT).then_some(Place::Orchevia)
    }

    /// Whether it is time to say who wanted to go to another website. A page
    /// that is only busy says that itself in a moment. One that is gone does not.
    pub fn sorts_out(&self, answered: bool, silent: Duration) -> bool {
        answered || self.nothing_open() || silent >= TOO_SILENT
    }

    /// The website has shown no page yet.
    pub fn nothing_open(&self) -> bool {
        self.view.page.is_empty()
    }

    // -- Where the window may go -------------------------------------------------

    /// Whether the window may open this address.
    pub fn may_open(&mut self, address: &str) -> bool {
        if address == "about:blank" || address == "about:srcdoc" {
            return true;
        }
        let Some(site) = site_of(address) else {
            return false;
        };
        let own = same_site(&self.view.site, address);
        if self.view.stage == Stage::Browse {
            return own || self.sites.contains(&site);
        }
        if own {
            self.opened(address);
        }
        own
    }

    fn opened(&mut self, address: &str) {
        if let Some(page) = page_of(address) {
            if !self.pages.contains(&page) && self.pages.len() < MAX_OPENED {
                self.pages.push(page);
            }
        }
    }

    /// The window did not open this address, which `asker` wanted.
    pub fn turned_away(&mut self, address: &str, asker: Asker) {
        let Some(site) = site_of(address) else {
            return;
        };
        if self.view.stage != Stage::Browse || self.sites.contains(&site) {
            return;
        }
        let known = self.view.parts.contains(&site);
        let part = asker == Asker::Part;
        // Nobody can sign in without the check, so it is worth a question. Once.
        let check = part && is_robot_check(address);
        if part && (known || !check) {
            if !known && self.view.parts.len() < MAX_PARTS {
                self.view.parts.push(site);
            }
        } else if self.view.asks.is_none() {
            self.view.asks = Some(site);
            self.view.robot_check = check;
            self.held = Some(Held {
                go_on: match asker {
                    Asker::Page | Asker::SeemsPage => GoOn::Open(address.to_string()),
                    Asker::Part | Asker::Unclear => GoOn::Reload,
                },
                sure: asker == Asker::Page,
            });
        }
    }

    /// The person allows the other website, or not. `frames`: the websites of
    /// the frames that the page has now. What turns out to be one of them is not
    /// opened as a page. An answer about another website than the one that is
    /// asked about says nothing.
    pub fn answer(&mut self, site: &str, allowed: bool, frames: &[String]) -> Option<GoOn> {
        let site = self.view.asks.take_if(|asked| asked == site)?;
        let held = self.held.take()?;
        let check = std::mem::take(&mut self.view.robot_check);
        self.view.note = None;
        if !allowed {
            if check && self.view.parts.len() < MAX_PARTS {
                self.view.parts.push(site);
            }
            return None;
        }
        let reload = held.go_on == GoOn::Reload || (!held.sure && frames.contains(&site));
        self.sites.push(site);
        if !reload {
            return Some(held.go_on);
        }
        let note = if check { CHECK_SHOWN } else { LOADED_AGAIN };
        self.view.note = Some(note.into());
        Some(GoOn::Reload)
    }

    /// The person allows a part of the page. `true`: open the page again.
    pub fn allow_part(&mut self, site: &str) -> bool {
        let before = self.view.parts.len();
        self.view.parts.retain(|part| part != site);
        let known = self.view.parts.len() < before;
        if known {
            self.sites.push(site.to_string());
        }
        known
    }

    /// How the page is now.
    pub fn looked(&mut self, address: &str, sign_in: bool) {
        let page = page_of(address).unwrap_or_default();
        let again = |note: &String| note == CHECK_SHOWN || note == LOADED_AGAIN;
        if page != self.view.page && self.view.note.as_ref().is_some_and(again) {
            // It was about the page before.
            self.view.note = None;
        }
        self.view.page = page;
        self.view.sign_in = sign_in;
        self.view.refused = false;
        if sign_in && self.view.stage != Stage::Browse {
            self.sign_in_first();
        }
    }

    /// The title and the headings of this page, while the person looks around.
    pub fn heard(&mut self, address: &str, says: &str) {
        self.view.refused = self.view.stage == Stage::Browse && refuses_window(address, says);
    }

    /// The website wants to know who is there in the middle of the showing.
    /// The pages of a sign-in are never kept, so it starts again after it.
    fn sign_in_first(&mut self) {
        self.forget();
        self.view.stage = Stage::Browse;
        self.view.note = Some(SIGN_IN_FIRST.into());
    }

    fn forget(&mut self) {
        self.steps.clear();
        self.pending = None;
        self.pages.clear();
        self.lands.clear();
        self.next = None;
        self.view.start = None;
        self.view.preview = None;
        self.view.note = None;
    }

    // -- The steps ---------------------------------------------------------------

    /// **Start showing**: from the page that is open now. Gives its clean
    /// address, which the window opens again: it has to work by itself.
    pub fn begin(&mut self, address: &str) -> Result<String, String> {
        if !same_site(&self.view.site, address) {
            return Err(format!(
                "Go back to {} first. The showing starts there.",
                site_name(&self.view.site)
            ));
        }
        if self.view.sign_in {
            return Err("Sign in first. Then press “Start showing”.".into());
        }
        let start = clean_start(address)?;
        self.forget();
        let first = start.address.clone();
        self.view.start = Some(start);
        self.view.stage = Stage::Showing;
        self.view.asks = None;
        self.view.robot_check = false;
        Ok(first)
    }

    /// The same showing from its first page.
    pub fn again(&mut self) -> Option<String> {
        let start = self.view.start.clone()?;
        self.forget();
        let first = start.address.clone();
        self.view.start = Some(start);
        self.view.stage = Stage::Showing;
        Some(first)
    }

    /// The first page is there.
    pub fn began(&mut self, after: &Settled) {
        self.looked(&after.look.address, after.look.sign_in);
        if self.view.stage != Stage::Showing {
            return;
        }
        if after.look.turned_away.is_some() {
            self.sign_in_first();
            return;
        }
        self.opened(&after.look.address);
        self.lands = page_of(&after.look.address).unwrap_or_default();
    }

    /// Which of `things` to press for what the person pressed, and how to find
    /// it the next time. `Err`: it is not done, and why.
    pub fn check(
        &self,
        thing: &Thing,
        act: &Act,
        things: &[Thing],
    ) -> Result<(usize, Target), String> {
        if let Some(problem) = refusal(thing) {
            return Err(problem);
        }
        if self.steps.len() >= MAX_STEPS {
            return Err(format!(
                "These are more than {MAX_STEPS} steps. Open a page nearer to the list first, then press “Start showing” again."
            ));
        }
        if let Act::Date { value } = act {
            if !value.is_empty() && !is_date(value) {
                return Err(TYPED.into());
            }
        }
        if site_of(&thing.href).is_some() && !same_site(&self.view.site, &thing.href) {
            return Err(format!(
                "This leads to {}. An export stays on {}.",
                site_name(&thing.href),
                site_name(&self.view.site)
            ));
        }
        self.find_again(thing, things)
    }

    fn find_again(&self, thing: &Thing, things: &[Thing]) -> Result<(usize, Target), String> {
        let name = tidy(&thing.target.name);
        if name.is_empty() || name.chars().count() > MAX_LABEL {
            return Err("This has no short name, so Orchevia could not find it again. Try another way to your list.".into());
        }
        let mut target = Target {
            within: None,
            ..thing.target.clone()
        };
        let mut found = pick(&target, things);
        if matches!(found, Way::Many(_)) && thing.target.within.is_some() {
            target.within.clone_from(&thing.target.within);
            found = pick(&target, things);
        }
        match found {
            Way::One(at) => Ok((at, target)),
            Way::Missing => Err("The page changed at that moment. Press it once more.".into()),
            Way::Many(count) => Err(format!(
                "{} is on the page {count} times, so Orchevia could press the wrong one. Try another way to your list.",
                shown(&target.name)
            )),
        }
    }

    /// A step was done, and the page has settled.
    pub fn done(&mut self, target: Target, act: Act, after: &Settled) {
        self.looked(&after.look.address, after.look.sign_in);
        if self.view.stage != Stage::Showing {
            return;
        }
        if let Some(address) = &after.look.turned_away {
            let site = site_of(address);
            if looks_like_sign_in(address) || site.is_some_and(|site| self.sites.contains(&site)) {
                self.sign_in_first();
            } else {
                self.view.note = Some(format!(
                    "The website wanted to open {}. An export stays on {}.",
                    site_name(address),
                    site_name(&self.view.site)
                ));
            }
            return;
        }
        let step = WebsiteStep {
            act,
            target,
            to: page_of(&after.look.address).unwrap_or_default(),
            new_page: after.new_page,
            effect: after.effect.unwrap_or_default(),
            forgets: after.forgets,
            stays: false,
        };
        self.pending = (after.effect != Some(Effect::Page)).then(|| Pending {
            step: step.clone(),
            kept: after.effect.is_some(),
            visit: after.look.visit.clone(),
            changes: after.look.changes,
            since: Instant::now(),
        });
        if after.effect.is_none() {
            self.view.note = Some(format!(
                "Nothing happened after {}, so it was left out.",
                shown(&step.target.name)
            ));
            return;
        }
        self.opened(&after.look.address);
        self.view.note = None;
        self.steps.push(step);
    }

    /// The page between two steps. When a slow website changes only now, this
    /// belongs to the last step, and repeating it has to wait for it.
    pub fn went_on(&mut self, look: &Look) {
        let watching = matches!(self.view.stage, Stage::Showing | Stage::Choosing);
        let Some(pending) = self.pending.as_ref().filter(|_| watching && look.ready) else {
            return;
        };
        let new_page = look.visit != pending.visit;
        if pending.since.elapsed() > LATE {
            self.pending = None;
        } else if new_page || look.changes > pending.changes {
            let Some(mut pending) = self.pending.take() else {
                return;
            };
            if pending.kept {
                self.steps.pop();
            } else {
                self.view.note = None;
            }
            pending.step.effect = Effect::Page;
            pending.step.new_page = new_page;
            // Nobody looked at the field after that. The page of the list says it.
            pending.step.forgets = true;
            pending.step.to = page_of(&look.address).unwrap_or_default();
            self.opened(&look.address);
            self.steps.push(pending.step);
        }
    }

    pub fn typed(&mut self) {
        self.view.note = Some(TYPED.into());
    }

    // -- The list ----------------------------------------------------------------

    /// **This is the list**: from now on, nothing more is pressed.
    pub fn point_at_list(&mut self) {
        if self.view.start.is_some() {
            self.view.stage = Stage::Choosing;
            self.view.note = None;
            self.view.preview = None;
            self.next = None;
        }
    }

    /// The person chose the list with `this` among all lists of the page.
    /// `things`: what can be pressed, to find the next page.
    pub fn choose(&mut self, lists: &[RawList], things: &[Thing]) -> Result<(), String> {
        let raw = lists.iter().find(|list| list.this).ok_or(
            "There is no table or list here. Point at one, until a frame shows around it.",
        )?;
        let table = table_of(raw);
        if table.rows.is_empty() || table.sources.is_empty() {
            return Err("This list has no rows now, so Orchevia cannot see its columns. Show it when it has some.".into());
        }
        if table.sources.len() > MAX_COLUMNS {
            return Err(format!("This list has more than {MAX_COLUMNS} columns."));
        }
        let columns = table.columns();
        let mut list = WebsiteList {
            kind: raw.kind,
            name: heading(raw),
            shape: raw.shape.clone(),
            has_double: false,
            exact_name: false,
        };
        list.exact_name = only_numbers_differ(&list.name, lists);
        let as_shown = WebsiteExport {
            list: list.clone(),
            columns: columns.clone(),
            ..WebsiteExport::default()
        };
        let found = which_list(&as_shown, lists).map_err(|stop: Stop| stop.message)?;
        if !lists[found].this {
            return Err(
                "This page has another list like this one, and Orchevia cannot tell them apart."
                    .into(),
            );
        }
        list.has_double = alike(&as_shown, lists) > 1;
        for step in &mut self.steps {
            step.stays = says(&step.target, &step.act, things) == Says::It;
        }
        self.next = self.guess_next(things);
        self.list = list;
        self.view.preview = Some(Preview {
            kind: raw.kind,
            name: self.list.name.clone(),
            columns,
            rows: table.rows.iter().take(SHOWN_ROWS).cloned().collect(),
            total: raw.total.max(table.rows.len()),
            next: self.next.as_ref().map(|next| next.name.clone()),
        });
        self.view.stage = Stage::Chosen;
        self.view.note = None;
        Ok(())
    }

    fn guess_next(&self, things: &[Thing]) -> Option<Target> {
        let known = |thing: &&Thing| {
            thing.next || NEXT.contains(&tidy(&thing.target.name).to_lowercase().as_str())
        };
        let usable = things.iter().filter(|thing| !thing.disabled);
        let thing = usable.into_iter().find(known)?;
        self.next_of(thing, things).ok()
    }

    fn next_of(&self, thing: &Thing, things: &[Thing]) -> Result<Target, String> {
        if let Some(problem) = refusal(thing) {
            return Err(problem);
        }
        if site_of(&thing.href).is_some() && !same_site(&self.view.site, &thing.href) {
            return Err("This leads to another website.".into());
        }
        let name = tidy(&thing.target.name);
        if name.chars().all(|c| !c.is_alphabetic()) && name.contains(|c: char| c.is_ascii_digit()) {
            return Err("This leads to one page only. Press “Next” or an arrow instead.".into());
        }
        let (_, mut target) = self.find_again(thing, things)?;
        // It leads somewhere else on every page.
        target.page = None;
        // Another thing with this name must not become the next page.
        self.find_again(
            &Thing {
                target: Target {
                    within: thing.target.within.clone(),
                    ..target.clone()
                },
                ..thing.clone()
            },
            things,
        )
        .map(|(_, target)| target)
    }

    /// Point at what leads to the next page.
    pub fn point_at_next(&mut self) {
        if self.view.preview.is_some() {
            self.view.stage = Stage::Next;
            self.view.note = None;
        }
    }

    pub fn set_next(&mut self, thing: &Thing, things: &[Thing]) -> Result<(), String> {
        let next = self.next_of(thing, things)?;
        if let Some(preview) = &mut self.view.preview {
            preview.next = Some(next.name.clone());
        }
        self.next = Some(next);
        self.view.stage = Stage::Chosen;
        self.view.note = None;
        Ok(())
    }

    /// Only this page, or not pointing at anything after all.
    pub fn leave_next(&mut self, forget: bool) {
        if forget {
            self.next = None;
            if let Some(preview) = &mut self.view.preview {
                preview.next = None;
            }
        }
        if self.view.stage == Stage::Next {
            self.view.stage = Stage::Chosen;
        }
        self.view.note = None;
    }

    /// Everything that is kept, with what the person decided about it.
    pub fn finish(&self, draft: &Draft) -> Result<WebsiteExport, String> {
        let (Some(preview), Some(start)) = (&self.view.preview, &self.view.start) else {
            return Err("Choose the list first.".into());
        };
        // The names and the ticks are the person's. What a column is, is not.
        let columns = preview.columns.iter().map(|column| {
            let own = draft.columns.iter().find(|own| own.source == column.source);
            WebsiteColumn {
                name: own.map_or("", |own| own.name.trim()).to_string(),
                read: own.is_some_and(|own| own.read),
                ..column.clone()
            }
        });
        let columns: Vec<WebsiteColumn> = columns.collect();
        let problems = super::problems(&draft.name, &columns, draft.max_pages, draft.max_rows);
        if let Some(problem) = problems.into_iter().next() {
            return Err(problem);
        }
        let export = WebsiteExport {
            id: self.view.id.clone(),
            name: draft.name.trim().to_string(),
            start: without(start, &draft.dropped)?,
            lands: self.lands.clone(),
            sign_in_sites: self.sites.clone(),
            pages: self.pages.clone(),
            steps: self.steps.clone(),
            list: self.list.clone(),
            columns,
            next: self.next.clone(),
            max_pages: draft.max_pages,
            max_rows: draft.max_rows,
        };
        check(&export)?;
        Ok(export)
    }
}

const TYPED: &str = "Orchevia does not repeat typed text, only dates and choices from a list. Search first, and press “Start showing” when the result is open.";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web_export::Look;

    const SITE: &str = "https://shop.example.com";

    fn link(name: &str, page: &str) -> Thing {
        Thing {
            target: Target {
                tag: "a".into(),
                name: name.into(),
                page: Some(format!("{SITE}{page}")),
                ..Target::default()
            },
            href: format!("{SITE}{page}"),
            this: true,
            ..Thing::default()
        }
    }

    fn settled(address: &str) -> Settled {
        Settled {
            look: Look {
                visit: "2".into(),
                address: address.into(),
                ready: true,
                ..Look::default()
            },
            new_page: true,
            effect: Some(Effect::Page),
            forgets: false,
        }
    }

    fn table(this: bool) -> RawList {
        RawList {
            name: "Orders".into(),
            headers: vec!["Order".into(), "Amount".into(), String::new()],
            rows: vec![
                vec!["1".into(), "€ 3".into(), String::new()],
                vec!["2".into(), "€ 4".into(), String::new()],
            ],
            total: 2,
            this,
            ..RawList::default()
        }
    }

    fn started() -> Showing {
        let mut showing = Showing::new("x", "shop.example.com", None, false).unwrap();
        assert!(showing.may_open(&format!("{SITE}/home?visit=1")));
        let first = showing
            .begin(&format!("{SITE}/home?view=all&sid=77#top"))
            .unwrap();
        assert_eq!(first, format!("{SITE}/home?view=all"));
        assert!(showing.may_open(&first));
        showing.began(&settled(&first));
        showing
    }

    fn draft(showing: &Showing) -> Draft {
        Draft {
            name: "Orders".into(),
            columns: showing.view().preview.unwrap_or_default().columns,
            max_pages: 5,
            max_rows: 100,
            dropped: Vec::new(),
        }
    }

    #[test]
    fn a_showing_keeps_the_steps_the_pages_and_the_list() {
        let mut showing = started();
        showing.view.id = "3f2504e0-4f89-11d3-9a0c-0305e82c3301".into();
        let press = link("Orders", "/orders");
        let (at, target) = showing
            .check(
                &press,
                &Act::Press,
                &[link("Home", "/"), press.clone(), press.clone()],
            )
            .unwrap();
        assert_eq!(at, 1);
        assert!(showing.may_open(&format!("{SITE}/orders?ticket=9")));
        showing.done(
            target,
            Act::Press,
            &settled(&format!("{SITE}/orders?ticket=9")),
        );
        assert_eq!(showing.view().steps, ["Press “Orders”"]);

        showing.point_at_list();
        assert_eq!(showing.stage(), Stage::Choosing);
        let mut next = link("Next", "/orders");
        next.href.push_str("?page=2");
        assert!(showing.choose(&[table(false)], &[]).is_err());
        showing.choose(&[table(true)], &[next.clone()]).unwrap();
        let view = showing.view();
        let preview = view.preview.unwrap();
        assert_eq!(preview.next.as_deref(), Some("Next"));
        assert_eq!(preview.columns.len(), 3);
        // A column of buttons is not offered as a choice.
        assert!(preview.columns[1].read && !preview.columns[2].read);

        let export = showing.finish(&draft(&showing)).unwrap();
        assert_eq!(export.start, format!("{SITE}/home?view=all"));
        assert_eq!(
            export.pages,
            [format!("{SITE}/home"), format!("{SITE}/orders")]
        );
        assert_eq!(export.steps[0].to, format!("{SITE}/orders"));
        assert_eq!(export.next.as_ref().unwrap().page, None);
        // Nothing of the visit is stored.
        let stored = serde_json::to_string(&export).unwrap();
        for secret in ["ticket", "sid", "77", "€ 3"] {
            assert!(!stored.contains(secret), "{secret}");
        }

        let mut own = draft(&showing);
        own.dropped = vec!["view".into()];
        own.columns[1].name = "Price".into();
        own.columns[0].read = false;
        let export = showing.finish(&own).unwrap();
        assert_eq!(export.start, format!("{SITE}/home"));
        assert_eq!(export.columns[1].name, "Price");
        assert_eq!(export.columns[1].source, "Amount");
        assert!(!export.columns[0].read);
        own.columns[1].read = false;
        assert_eq!(
            showing.finish(&own).unwrap_err(),
            "Choose at least one column."
        );
    }

    #[test]
    fn nothing_is_pressed_that_changes_something_or_is_not_clear() {
        let showing = started();
        let refused = |thing: Thing, act: Act| {
            let things = [thing.clone()];
            showing.check(&thing, &act, &things).unwrap_err()
        };
        assert!(refused(link("Delete", "/x"), Act::Press).contains("only reads"));
        let mut form = link("Go", "/x");
        form.sends = "post".into();
        assert!(refused(form, Act::Press).contains("sends a form"));
        let mut other = link("Partner", "/x");
        other.href = "https://other.example/".into();
        assert_eq!(
            refused(other, Act::Press),
            "This leads to other.example. An export stays on shop.example.com."
        );
        assert!(refused(link(" ", "/x"), Act::Press).contains("no short name"));
        let typed = Act::Date {
            value: "lamps".into(),
        };
        assert!(refused(link("Search", ""), typed).contains("typed text"));

        // Two things with one name, unless their places tell them apart.
        let button = |within: &str| Thing {
            target: Target {
                tag: "button".into(),
                name: "Open".into(),
                within: Some(within.into()),
                ..Target::default()
            },
            ..Thing::default()
        };
        let (a, b) = (button("Orders"), button("Mails"));
        let (at, target) = showing
            .check(&b, &Act::Press, &[a.clone(), b.clone()])
            .unwrap();
        assert_eq!((at, target.within.as_deref()), (1, Some("Mails")));
        assert!(showing
            .check(&a, &Act::Press, &[a.clone(), a.clone()])
            .unwrap_err()
            .contains("2 times"));
        let (_, alone) = showing
            .check(&a, &Act::Press, std::slice::from_ref(&a))
            .unwrap();
        assert_eq!(alone.within, None);
    }

    const LOGIN: &str = "https://login.example.org";
    const SSO: &str = "https://login.example.org/authorize?state=1";

    #[test]
    fn other_websites_need_a_yes_and_only_for_signing_in() {
        let mut showing = Showing::new("x", SITE, None, false).unwrap();
        for bad in ["javascript:alert(1)", "http://shop.example.com/"] {
            assert!(!showing.may_open(bad));
            showing.turned_away(bad, Asker::Page);
        }
        assert_eq!(showing.view().asks, None);
        assert!(!showing.may_open(SSO));
        // An advert in the page is no question.
        let advert = "https://ads.example.net";
        showing.turned_away("https://ads.example.net/1", Asker::Part);
        assert_eq!(showing.view().asks, None);
        assert_eq!(showing.view().parts, [advert]);
        assert!(!showing.allow_part("https://other.example.net"));
        assert!(showing.clone().allow_part(advert));
        showing.turned_away(SSO, Asker::Page);
        assert_eq!(showing.view().asks.as_deref(), Some(LOGIN));
        // The question is in the window, and a yes counts for this website only.
        let bar = showing.bar();
        assert!(bar
            .text
            .starts_with("shop.example.com wants to open login.example.org."));
        assert_eq!(
            (bar.button, bar.question.unwrap().site.as_str()),
            (None, LOGIN)
        );
        assert_eq!(showing.answer(advert, true, &[]), None);
        assert!(!showing.may_open(SSO));
        assert!(showing.view().asks.is_some());
        let mut refused = showing.clone();
        assert_eq!(refused.answer(LOGIN, false, &[]), None);
        assert!(!refused.may_open(SSO) && refused.view().asks.is_none());
        let open = GoOn::Open(SSO.into());
        // The page said itself that it goes there, so a frame of it does not matter.
        assert_eq!(showing.answer(LOGIN, true, &[LOGIN.into()]), Some(open));
        assert!(showing.may_open(SSO));
        assert_eq!(showing.bar().button, Some("Start showing"));
        // A sign-in is no place to start, and it is not opened while showing.
        assert!(showing.begin(SSO).is_err());
        showing.looked(&format!("{SITE}/login"), true);
        assert!(showing.begin(&format!("{SITE}/login")).is_err());
        showing.looked(&format!("{SITE}/"), false);
        showing.begin(&format!("{SITE}/")).unwrap();
        assert!(!showing.may_open(SSO));
        showing.turned_away(SSO, Asker::Page);
        assert_eq!(showing.view().asks, None);
    }

    #[test]
    fn a_robot_check_is_shown_in_its_page_and_never_opened_as_one() {
        let check = "https://challenges.cloudflare.com";
        let mut showing = Showing::new("x", SITE, None, false).unwrap();
        showing.looked(&format!("{SITE}/login"), true);
        showing.turned_away(&format!("{check}/turnstile/x"), Asker::Part);
        let view = showing.view();
        assert_eq!(
            (view.asks.as_deref(), view.robot_check),
            (Some(check), true)
        );
        let bar = showing.bar();
        assert!(bar.text.contains("not a robot") && !bar.text.contains("sign in"));
        assert_eq!(bar.question.unwrap().yes, "Show the check");

        // Without it, the question does not come back, but the way to it stays.
        let mut without = showing.clone();
        assert_eq!(without.answer(check, false, &[]), None);
        without.turned_away(&format!("{check}/turnstile/y"), Asker::Part);
        let view = without.view();
        assert_eq!((view.asks, view.robot_check), (None, false));
        assert_eq!(view.parts, [check]);
        assert!(without.allow_part(check) && without.may_open(check));

        assert_eq!(showing.answer(check, true, &[]), Some(GoOn::Reload));
        assert!(showing.may_open(&format!("{check}/turnstile/x")));
        // The sign-in goes on, and the person knows what it means if it does not.
        let bar = showing.bar();
        assert!(bar.text.contains("If the check never ends"));
        assert_eq!(bar.button, Some("Start showing"));
        showing.looked(&format!("{SITE}/login"), true);
        assert!(showing.view().note.is_some());
        showing.looked(&format!("{SITE}/home"), false);
        assert_eq!(showing.view().note, None);
    }

    #[test]
    fn what_could_be_a_frame_is_never_opened_as_a_page() {
        let asked = |asker: Asker, frames: &[String]| {
            let mut showing = Showing::new("x", SITE, None, false).unwrap();
            showing.looked(&format!("{SITE}/login"), true);
            showing.turned_away(SSO, asker);
            let go_on = showing.answer(LOGIN, true, frames);
            assert!(showing.may_open(SSO));
            (go_on, showing.view().note.is_some())
        };
        let open = Some(GoOn::Open(SSO.into()));
        assert_eq!(asked(Asker::SeemsPage, &[]), (open, false));
        // Its frame was there a moment later.
        let again = (Some(GoOn::Reload), true);
        assert_eq!(asked(Asker::SeemsPage, &[LOGIN.into()]), again);
        assert_eq!(asked(Asker::Unclear, &[]), again);
    }

    #[test]
    fn a_question_without_a_page_gets_an_empty_one_and_then_orchevia() {
        let ms = Duration::from_millis;
        let mut showing = Showing::new("x", SITE, None, false).unwrap();
        assert_eq!(showing.place_to_ask(ms(9000), false), None);
        showing.turned_away(SSO, Asker::SeemsPage);
        assert_eq!(showing.place_to_ask(ms(0), false), None);
        assert_eq!(
            showing.place_to_ask(ms(1500), false),
            Some(Place::EmptyPage)
        );
        assert_eq!(showing.place_to_ask(ms(1500), true), None);
        assert_eq!(showing.place_to_ask(ms(6000), true), Some(Place::Orchevia));
        showing.looked("about:blank", false);
        assert!(showing.nothing_open());
        // A page that is only busy is not thrown away.
        showing.looked(&format!("{SITE}/login"), true);
        assert_eq!(showing.place_to_ask(ms(1500), false), None);
        assert_eq!(showing.place_to_ask(ms(6000), false), Some(Place::Orchevia));
    }

    #[test]
    fn a_page_that_is_gone_does_not_hold_back_the_question() {
        let ms = Duration::from_millis;
        let mut showing = Showing::new("x", SITE, None, false).unwrap();
        assert!(showing.sorts_out(false, ms(0)), "there is no page yet");
        showing.looked(&format!("{SITE}/login"), true);
        assert!(showing.sorts_out(true, ms(0)));
        assert!(!showing.sorts_out(false, ms(4000)));
        assert!(showing.sorts_out(false, ms(5000)));
        // Then it is asked in the window of Orchevia at once.
        showing.turned_away(SSO, Asker::SeemsPage);
        assert_eq!(showing.place_to_ask(ms(5000), false), Some(Place::Orchevia));
    }

    #[test]
    fn a_website_that_refuses_the_window_is_named_while_its_page_is_open() {
        let mut showing = Showing::new("x", SITE, None, false).unwrap();
        let login = format!("{SITE}/login");
        showing.looked(&login, false);
        showing.heard(&login, "Your browser is not supported");
        assert!(showing.view().refused);
        assert_eq!(showing.bar().text, REFUSED);
        assert_eq!(showing.bar().button, Some("Start showing"));
        showing.looked(&login, false);
        showing.heard(&login, "Orders");
        assert!(!showing.view().refused);
        // While showing, only the list counts.
        showing.begin(&login).unwrap();
        showing.heard(&login, "Your browser is not supported");
        assert!(!showing.view().refused);
    }

    #[test]
    fn a_sign_in_in_the_middle_starts_again_and_keeps_nothing() {
        let mut showing = started();
        let press = link("Orders", "/orders");
        assert!(showing.may_open(&format!("{SITE}/login")));
        let mut after = settled(&format!("{SITE}/login"));
        after.look.sign_in = true;
        showing.done(press.target.clone(), Act::Press, &after);
        let view = showing.view();
        assert_eq!((view.stage, view.steps.len()), (Stage::Browse, 0));
        assert!(view.note.unwrap().contains("Do that first"));
        assert!(showing.pages.is_empty());

        let mut showing = started();
        let mut after = settled(&format!("{SITE}/home"));
        after.look.turned_away = Some("https://login.example.org/x".into());
        showing.done(press.target, Act::Press, &after);
        assert_eq!(showing.stage(), Stage::Browse);
    }

    #[test]
    fn a_step_without_an_effect_is_left_out() {
        let mut showing = started();
        let after = Settled {
            effect: None,
            new_page: false,
            ..settled(&format!("{SITE}/home"))
        };
        showing.done(link("Menu", "/").target, Act::Press, &after);
        assert!(showing.view().steps.is_empty());
        assert!(showing.bar().text.contains("Nothing happened"));
    }

    #[test]
    fn a_list_that_is_there_twice_cannot_be_chosen() {
        let mut showing = started();
        showing.point_at_list();
        let problem = showing
            .choose(&[table(true), table(false)], &[])
            .unwrap_err();
        assert!(problem.contains("2 of these"), "{problem}");
        let mut empty = table(true);
        empty.rows.clear();
        assert!(showing.choose(&[empty], &[]).is_err());
    }

    #[test]
    fn the_next_page_is_no_number_and_no_button_that_sends() {
        let mut showing = started();
        showing.point_at_list();
        showing
            .choose(&[table(true)], &[link("2", "/orders")])
            .unwrap();
        assert_eq!(showing.view().preview.unwrap().next, None);
        showing.point_at_next();
        assert_eq!(showing.stage(), Stage::Next);
        let two = link("2", "/orders");
        assert!(showing
            .set_next(&two, std::slice::from_ref(&two))
            .unwrap_err()
            .contains("one page only"));
        let more = link("Older entries", "/orders");
        showing.set_next(&more, &[more.clone(), two]).unwrap();
        assert_eq!(showing.stage(), Stage::Chosen);
        assert_eq!(
            showing.view().preview.unwrap().next.as_deref(),
            Some("Older entries")
        );
        showing.leave_next(true);
        assert_eq!(showing.next, None);
    }
}
