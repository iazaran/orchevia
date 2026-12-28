//! The way through a website: open the first page, do the steps, wait for the
//! list, compare it, read it, and go on to its next pages. Everything that is
//! not clear stops here, before a wrong table can leave.

use super::address::looks_like_sign_in;
use super::columns::{compare, new_columns, which_list};
use super::{
    next_page_fits, page_of, pick, refusal, shown, site_name, table_of, Act, Effect, RawList,
    Reading, Stop, Table, Target, Thing, WebsiteExport, WebsiteStep, Why,
};
use std::collections::HashSet;
use std::future::Future;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::{Duration, Instant};

/// One, none or several.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Way<T> {
    One(T),
    Missing,
    Many(usize),
}

/// How the page is right now.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Look {
    /// Another one for each page that the website loads.
    pub visit: String,
    pub address: String,
    /// The page is there, and it is not on its way to another one.
    pub ready: bool,
    /// For how long nothing on it has changed.
    pub quiet: Duration,
    /// Counts the changes of this visit.
    pub changes: u64,
    /// Counts how often a press only hid or showed something.
    pub views: u64,
    /// It asks for a password or a code.
    pub sign_in: bool,
    /// The page that the window did not open since the last [`Site::press`] or
    /// [`Site::open`], because it was not shown.
    pub turned_away: Option<String>,
}

/// The window with the website. `Err` ends the work, such as a closed window.
pub trait Site: Send {
    fn open(&mut self, address: &str) -> impl Future<Output = Result<(), Stop>> + Send;
    fn look(&mut self) -> impl Future<Output = Result<Look, Stop>> + Send;
    /// Everything of this kind that a person could see and press. `None`: the
    /// page did not answer, which says nothing about what is on it.
    fn things(
        &mut self,
        like: &Target,
    ) -> impl Future<Output = Result<Option<Vec<Thing>>, Stop>> + Send;
    /// Do it with the thing at this place of the last [`Site::things`].
    /// `false`: it is gone or says something else by now.
    fn press(&mut self, at: usize, act: &Act) -> impl Future<Output = Result<bool, Stop>> + Send;
    /// The lists on the page, each with its first `rows` rows. `None`: the page
    /// did not answer.
    fn lists(
        &mut self,
        rows: usize,
    ) -> impl Future<Output = Result<Option<Vec<RawList>>, Stop>> + Send;
    /// Nothing was found while nobody can see the window. Show it, because
    /// some websites load nothing before. `false`: it was seen already.
    fn show(&mut self) -> impl Future<Output = Result<bool, Stop>> + Send;
}

/// How long to wait. Tests are quicker.
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    /// Between two looks.
    pub look: Duration,
    /// A page that did not change for so long is complete.
    pub quiet: Duration,
    /// What is not there after so long without a change does not come.
    pub gone: Duration,
    /// The longest wait for one page.
    pub most: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            look: Duration::from_millis(200),
            quiet: Duration::from_millis(700),
            gone: Duration::from_secs(5),
            most: Duration::from_secs(30),
        }
    }
}

const SIGN_IN: &str = "The website asks you to sign in again.";
pub const NO_ANSWER: &str = "The website did not answer in time.";

fn no_answer() -> Stop {
    Stop::new(Why::Failed, NO_ANSWER)
}

fn turned_away(address: &str) -> Stop {
    if looks_like_sign_in(address) {
        return Stop::new(Why::SignIn, SIGN_IN);
    }
    Stop::new(
        Why::Changed,
        format!(
            "The website wanted to open {}, which was not part of what you showed. Orchevia did not open it.",
            page_of(address).unwrap_or_else(|| site_name(address))
        ),
    )
}

/// The page to be on after opening or pressing.
struct Expected<'a> {
    fits: &'a (dyn Fn(&str) -> bool + Send + Sync),
    /// How a message names it.
    name: String,
    /// What was there before, and the step that has to do what it did while
    /// showing: a list that is loaded again still shows the old rows for a while.
    after: Option<(&'a Look, &'a WebsiteStep)>,
}

/// Wait until the website is on the expected page and settled there.
async fn arrive<S: Site>(site: &mut S, pace: Pace, to: Expected<'_>) -> Result<(), Stop> {
    let began = Instant::now();
    let mut since: Option<(String, Instant)> = None;
    // Without another page, one can still be on its way. The showing waited too.
    let least = match to.after {
        Some((_, step)) if step.effect != Effect::Page => pace.gone / 2,
        _ => Duration::ZERO,
    };
    loop {
        let look = site.look().await?;
        let there = page_of(&look.address).is_some_and(|page| (to.fits)(&page));
        let new = to.after.is_none_or(|(before, step)| {
            let changed = look.changes > before.changes;
            look.visit != before.visit
                || match step.effect {
                    Effect::Page => !step.new_page && changed,
                    Effect::View => changed || look.views > before.views,
                    Effect::Field => true,
                }
        });
        if look.ready && there && new {
            // Some pages never rest.
            let steady = match &since {
                Some((visit, since)) if *visit == look.visit => since.elapsed() >= pace.gone,
                _ => {
                    since = Some((look.visit.clone(), Instant::now()));
                    false
                }
            };
            if began.elapsed() >= least && (steady || look.quiet >= pace.quiet) {
                return Ok(());
            }
        }
        if look.sign_in && !there && look.ready && look.quiet >= pace.quiet {
            return Err(Stop::new(Why::SignIn, SIGN_IN));
        }
        let over = began.elapsed() >= pace.most;
        let nowhere = look.address.is_empty() || look.address == "about:blank";
        let settled = look.ready && look.quiet >= pace.gone;
        // Nothing can come any more when the only way was not opened.
        let ended = settled || (nowhere && look.turned_away.is_some());
        if over || (ended && began.elapsed() >= pace.gone) {
            if let Some(address) = &look.turned_away {
                return Err(turned_away(address));
            }
            if look.sign_in {
                return Err(Stop::new(Why::SignIn, SIGN_IN));
            }
            if !there && !nowhere {
                return Err(Stop::new(
                    Why::Changed,
                    format!(
                        "The website opened {} instead of {}. Its addresses changed.",
                        page_of(&look.address).unwrap_or_else(|| site_name(&look.address)),
                        to.name
                    ),
                ));
            }
            if there && !new {
                return Err(Stop::new(
                    Why::Changed,
                    "Nothing happened on the website after a step that you showed.",
                ));
            }
            if over {
                return Err(Stop::new(
                    Why::Failed,
                    format!("The website did not open {} in time.", to.name),
                ));
            }
        }
        tokio::time::sleep(pace.look).await;
    }
}

/// Something to look for on a page.
trait Seek<S: Site>: Sync {
    type Got: Send + PartialEq;
    fn find(&self, site: &mut S) -> impl Future<Output = Result<Found<Self::Got>, Stop>> + Send;
}

enum Found<T> {
    Yes(T),
    /// Good only when nothing more comes, such as an empty list.
    Later(T),
    /// Not there yet. A window that is seen can help.
    Not(Stop),
    /// There, and different from what was shown.
    No(Stop),
}

/// Look again and again, until it is there or the page has settled without
/// it. In a window that nobody sees, once more after it is shown.
async fn wait_for<S: Site, F: Seek<S>>(
    site: &mut S,
    pace: Pace,
    notes: &mut Vec<String>,
    seek: &F,
) -> Result<F::Got, Stop> {
    let mut began = Instant::now();
    let mut seen = false;
    // A page with a clock or an advert never rests. What is looked for does.
    let mut same: Option<(F::Got, Instant)> = None;
    loop {
        let look = site.look().await?;
        let found = if look.ready {
            Some(seek.find(site).await?)
        } else {
            None
        };
        let long = began.elapsed() >= pace.gone && look.quiet >= pace.gone;
        let over = began.elapsed() >= pace.most;
        match found {
            Some(Found::Yes(got)) if look.quiet >= pace.quiet => {
                if seen {
                    notes.push(SEEN.into());
                }
                return Ok(got);
            }
            // It can still change.
            Some(Found::Yes(got)) => match same {
                Some((before, since)) if before == got => {
                    if since.elapsed() >= pace.gone {
                        return Ok(got);
                    }
                    same = Some((before, since));
                }
                _ if over => return Err(Stop::new(Why::Failed, SLOW)),
                _ => same = Some((got, Instant::now())),
            },
            Some(Found::No(_) | Found::Not(_)) if (long || over) && look.sign_in => {
                return Err(Stop::new(Why::SignIn, SIGN_IN));
            }
            Some(Found::No(stop)) if long || over => return Err(stop),
            Some(Found::Later(_) | Found::Not(_)) if !long && !over => {}
            _ if !long && !over => {}
            // A website can hold its list back while nobody sees the window.
            rest => {
                if site.show().await? {
                    seen = true;
                    began = Instant::now();
                } else {
                    return match rest {
                        Some(Found::Later(got)) => Ok(got),
                        Some(Found::Not(stop)) => Err(stop),
                        _ => Err(Stop::new(Why::Failed, SLOW)),
                    };
                }
            }
        }
        tokio::time::sleep(pace.look).await;
    }
}

const SLOW: &str = "The website did not finish loading in time.";
const SEEN: &str = "This website shows its list only in a window that can be seen, so Orchevia showed the window for a moment.";

/// The one thing that is meant, or why there is none.
pub(super) fn the_one(target: &Target, things: &[Thing]) -> Result<usize, Stop> {
    let name = shown(&target.name);
    match pick(target, things) {
        Way::One(at) => Ok(at),
        Way::Missing => Err(Stop::new(
            Why::Changed,
            format!("{name} is not on the page any more."),
        )),
        Way::Many(count) => Err(Stop::new(
            Why::Unclear,
            format!(
                "{name} is on the page {count} times. Orchevia cannot tell which one you mean."
            ),
        )),
    }
}

struct ToPress<'a>(&'a Target);

impl<S: Site> Seek<S> for ToPress<'_> {
    type Got = (usize, Thing);
    async fn find(&self, site: &mut S) -> Result<Found<Self::Got>, Stop> {
        let Some(things) = site.things(self.0).await? else {
            return Ok(Found::Not(no_answer()));
        };
        Ok(match the_one(self.0, &things) {
            Ok(at) if things[at].disabled => Found::Not(Stop::new(
                Why::Changed,
                format!("{} cannot be pressed now.", shown(&self.0.name)),
            )),
            Ok(at) => Found::Yes((at, things[at].clone())),
            Err(stop) if stop.why == Why::Changed => Found::Not(stop),
            Err(stop) => Found::No(stop),
        })
    }
}

/// Find it, make sure that it only leads somewhere, and do it. Gives how the
/// page was before.
async fn press<S: Site>(
    site: &mut S,
    pace: Pace,
    target: &Target,
    act: &Act,
    notes: &mut Vec<String>,
) -> Result<Look, Stop> {
    let began = Instant::now();
    loop {
        let (at, thing) = wait_for(site, pace, notes, &ToPress(target)).await?;
        if let Some(problem) = refusal(&thing) {
            return Err(Stop::new(Why::Refused, problem));
        }
        let before = site.look().await?;
        if site.press(at, act).await? {
            return Ok(before);
        }
        // It changed in between. Look for it once more.
        if began.elapsed() >= pace.most {
            return Err(Stop::new(
                Why::Changed,
                format!("{} keeps changing on the page.", shown(&target.name)),
            ));
        }
    }
}

async fn follow_step<S: Site>(
    site: &mut S,
    pace: Pace,
    step: &WebsiteStep,
    notes: &mut Vec<String>,
) -> Result<(), Stop> {
    let before = press(site, pace, &step.target, &step.act, notes).await?;
    let fits = |page: &str| page == step.to;
    let to = Expected {
        fits: &fits,
        name: step.to.clone(),
        after: Some((&before, step)),
    };
    arrive(site, pace, to).await?;
    // Another page or other rows can come although the choice did not count.
    if step.forgets {
        return Ok(());
    }
    insist(site, pace, step).await
}

/// Stop unless the field says what the step chose in it. One that is not on
/// the page any more says nothing about it.
async fn insist<S: Site>(site: &mut S, pace: Pace, step: &WebsiteStep) -> Result<(), Stop> {
    if step.act == Act::Press {
        return Ok(());
    }
    let began = Instant::now();
    loop {
        let things = answered(site, pace, &step.target).await?;
        if says(&step.target, &step.act, &things) != Says::Other {
            return Ok(());
        }
        if began.elapsed() >= pace.gone {
            let back = format!(
                "{} went back to something else after Orchevia changed it as you showed.",
                shown(&step.target.name)
            );
            let twice = the_one(&step.target, &things).err();
            return Err(twice.unwrap_or_else(|| Stop::new(Why::Changed, back)));
        }
        tokio::time::sleep(pace.look).await;
    }
}

/// What is on the page, for a question that must not be answered with nothing.
async fn answered<S: Site>(site: &mut S, pace: Pace, like: &Target) -> Result<Vec<Thing>, Stop> {
    let began = Instant::now();
    loop {
        if let Some(things) = site.things(like).await? {
            return Ok(things);
        }
        if began.elapsed() >= pace.most {
            return Err(no_answer());
        }
        tokio::time::sleep(pace.look).await;
    }
}

/// What a field says about the choice of a step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Says {
    It,
    /// Something else, or there are two of them now.
    Other,
    /// It is not on the page, or the step only pressed something.
    Nothing,
}

pub(super) fn says(target: &Target, act: &Act, things: &[Thing]) -> Says {
    if *act == Act::Press {
        return Says::Nothing;
    }
    match pick(target, things) {
        Way::Missing => Says::Nothing,
        Way::One(at) if things[at].keeps(act) => Says::It,
        _ => Says::Other,
    }
}

fn mark(rows: &[Vec<String>]) -> u64 {
    let mut hasher = DefaultHasher::new();
    rows.hash(&mut hasher);
    hasher.finish()
}

struct ToRead<'a> {
    export: &'a WebsiteExport,
    /// The rows of the page before, which have to be gone.
    before: Option<u64>,
}

impl<S: Site> Seek<S> for ToRead<'_> {
    type Got = (Table, Vec<usize>);
    async fn find(&self, site: &mut S) -> Result<Found<Self::Got>, Stop> {
        let Some(lists) = site.lists(self.export.max_rows as usize + 1).await? else {
            return Ok(Found::Not(no_answer()));
        };
        let found = which_list(self.export, &lists).and_then(|at| {
            let table = table_of(&lists[at]);
            compare(self.export, &table).map(|places| (table, places))
        });
        Ok(match found {
            Err(stop) if lists.is_empty() => Found::Not(stop),
            Err(stop) => Found::No(stop),
            Ok((table, _)) if self.before == Some(mark(&table.rows)) => Found::Not(Stop::new(
                Why::Changed,
                "The next page shows the same rows again, so Orchevia cannot tell whether the list is complete.",
            )),
            // It can still be loading.
            Ok(found) if found.0.rows.is_empty() => Found::Later(found),
            Ok(found) => Found::Yes(found),
        })
    }
}

/// Do what was shown and read the list. The caller limits the time and stops
/// the work by dropping it.
pub async fn repeat<S: Site>(
    site: &mut S,
    export: &WebsiteExport,
    pace: Pace,
) -> Result<Reading, Stop> {
    super::check(export).map_err(|problem| Stop::new(Why::Failed, problem))?;
    let mut notes = Vec::new();
    site.open(&export.start).await?;
    let fits = |page: &str| page == export.lands;
    let to = Expected {
        fits: &fits,
        name: export.lands.clone(),
        after: None,
    };
    arrive(site, pace, to).await?;
    for step in &export.steps {
        follow_step(site, pace, step, &mut notes).await?;
    }

    let mut reading = Reading {
        columns: columns_of(export),
        ..Reading::default()
    };
    let mut seen = HashSet::new();
    let mut before = None;
    let mut odd = 0;
    let mut total = 0;
    let most = export.max_rows as usize;
    loop {
        let to_read = ToRead { export, before };
        let (table, places) = wait_for(site, pace, &mut notes, &to_read).await?;
        // A later step or the next page can take a choice back. Then these are
        // the rows of another question.
        for step in export.steps.iter().filter(|step| step.stays) {
            insist(site, pace, step).await?;
        }
        total = total.max(table.total);
        if reading.pages == 0 {
            let new = new_columns(export, &table);
            if !new.is_empty() {
                notes.push(format!(
                    "The list has new columns that you did not choose: {}. Show it again if you want them.",
                    new.join(", ")
                ));
            }
        }
        let now = mark(&table.rows);
        if !table.rows.is_empty() && !seen.insert(now) {
            return Err(Stop::new(
                Why::Changed,
                "A page of the list came up a second time, so Orchevia cannot tell whether the list is complete.",
            ));
        }
        reading.pages += 1;
        odd += table.odd;
        let mut cut = false;
        for row in table.rows {
            if reading.rows.len() == most {
                cut = true;
                break;
            }
            let cells = places.iter().map(|&at| row.get(at).cloned());
            reading
                .rows
                .push(cells.map(Option::unwrap_or_default).collect());
        }
        let (more, has_button) = next_page(site, pace, export).await?;
        if cut || (reading.rows.len() == most && more.is_some()) {
            notes.push(format!(
                "It stopped after {most} rows, as you set. The list has more."
            ));
            break;
        }
        let Some(next) = more else {
            let read = reading.rows.len() + odd;
            // A short list has no button for more. Nor has a long one after the
            // website gave it another name.
            let unsure = reading.pages == 1 && !has_button && read > 0;
            if total > read {
                notes.push(format!(
                    "The website says that this list has {total} rows, and it showed only {read}. Some lists show more only when a person scrolls. A filter can make the list shorter."
                ));
            } else if let Some(next) = export.next.as_ref().filter(|_| unsure) {
                notes.push(format!(
                    "There was no {} on the page, so it read only one page. If the list has more, show it again.",
                    shown(&next.name)
                ));
            }
            break;
        };
        if reading.pages == export.max_pages {
            notes.push(format!(
                "It stopped after {}, as you set. The list has more.",
                pages(export.max_pages)
            ));
            break;
        }
        let place = site.look().await?;
        press(site, pace, next, &Act::Press, &mut notes).await?;
        let list = page_of(&place.address).unwrap_or_default();
        let fits = |page: &str| next_page_fits(&list, page);
        let to = Expected {
            fits: &fits,
            name: "the next page of the list".into(),
            // The rows say whether it is another page.
            after: None,
        };
        arrive(site, pace, to).await?;
        before = Some(now);
    }
    if odd > 0 {
        notes.push(format!(
            "{} left out because {} not have the columns of the list, for example a total.",
            if odd == 1 {
                "1 row was".to_string()
            } else {
                format!("{odd} rows were")
            },
            if odd == 1 { "it does" } else { "they do" },
        ));
    }
    reading.notes = notes;
    Ok(reading)
}

fn pages(count: u32) -> String {
    if count == 1 {
        "1 page".into()
    } else {
        format!("{count} pages")
    }
}

/// The names of the chosen columns, as they are in the result.
pub(super) fn columns_of(export: &WebsiteExport) -> Vec<String> {
    let read = export.columns.iter().filter(|column| column.read);
    read.map(|column| column.name.trim().to_string()).collect()
}

/// What leads to the next page, when there is one. The last page has none, or
/// one that cannot be pressed: then the second answer is `true`.
async fn next_page<'a, S: Site>(
    site: &mut S,
    pace: Pace,
    export: &'a WebsiteExport,
) -> Result<(Option<&'a Target>, bool), Stop> {
    let Some(next) = &export.next else {
        return Ok((None, false));
    };
    let began = Instant::now();
    loop {
        let mut things = answered(site, pace, next).await?;
        let has_button = !matches!(pick(next, &things), Way::Missing);
        things.retain(|thing| !thing.disabled);
        match the_one(next, &things) {
            Ok(_) => return Ok((Some(next), true)),
            Err(stop) if stop.why == Why::Changed => return Ok((None, has_button)),
            // Two of them for a moment, while the page changes.
            Err(stop) if began.elapsed() >= pace.gone => return Err(stop),
            Err(_) => tokio::time::sleep(pace.look).await,
        }
    }
}

/// What pressing something did, while showing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settled {
    pub look: Look,
    pub new_page: bool,
    /// `None`: nothing at all.
    pub effect: Option<Effect>,
    /// The field itself says something else than what was chosen in it.
    pub forgets: bool,
}

/// Wait until the page has settled after something was pressed.
pub async fn settle<S: Site>(site: &mut S, pace: Pace, before: &Look) -> Result<Settled, Stop> {
    let began = Instant::now();
    loop {
        tokio::time::sleep(pace.look).await;
        let look = site.look().await?;
        let new_page = look.visit != before.visit;
        let effect = if new_page || look.changes > before.changes {
            Some(Effect::Page)
        } else if look.views > before.views {
            Some(Effect::View)
        } else {
            None
        };
        let quiet = look.ready && look.quiet >= pace.quiet;
        // Without another page, one can still be on its way.
        let wait = if effect == Some(Effect::Page) {
            pace.quiet
        } else {
            pace.gone / 2
        };
        if (quiet && began.elapsed() >= wait) || began.elapsed() >= pace.most {
            return Ok(Settled {
                look,
                new_page,
                effect,
                forgets: false,
            });
        }
    }
}

/// [`settle`] after a step that a person showed. A field can change alone, for
/// a button that comes later.
pub async fn after_step<S: Site>(
    site: &mut S,
    pace: Pace,
    before: &Look,
    target: &Target,
    act: &Act,
) -> Result<Settled, Stop> {
    let mut after = settle(site, pace, before).await?;
    if *act == Act::Press {
        return Ok(after);
    }
    let said = match answered(site, pace, target).await {
        Ok(things) => says(target, act, &things),
        // Something came, and nobody knows what the field says.
        Err(_) if after.effect.is_some() => Says::Other,
        Err(stop) => return Err(stop),
    };
    if after.effect.is_none() && said == Says::It {
        after.effect = Some(Effect::Field);
    }
    after.forgets = said == Says::Other;
    Ok(after)
}
