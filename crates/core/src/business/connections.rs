//! The connections to business apps: which app, which account or company, and
//! the name of the key that opens it. The key itself stays in the credential
//! store of the computer (`keys.rs`). The apps of Microsoft use the accounts
//! that are connected for mail (`outlook.rs`).

use super::calls::{Door, Trouble, Way};
use super::catalog::{app, App, SignInKind, Wire, MICROSOFT};
use super::fields;
use super::fill::Scope;
use crate::chats::line::Line;
use crate::db::SqliteDb;
use crate::outlook;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const CONNECTIONS: &str = "apps.connections";
const MAX_CONNECTIONS: usize = 40;

/// The company or the organisation in the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Company {
    pub id: String,
    pub name: String,
}

/// A connection as it is kept. Nothing here opens anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Connection {
    pub app: String,
    pub name: String,
    #[serde(default)]
    pub settings: BTreeMap<String, String>,
    /// The name of its key.
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub company: Option<Company>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<DateTime<Utc>>,
    /// What the person has to do before it works again.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub problem: String,
    /// The stand-in for the app. Only tests have one.
    #[cfg(test)]
    #[serde(default)]
    pub base: String,
}

/// What the interface shows of a connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionInfo {
    /// `microsoft` for all apps of Microsoft.
    pub app: String,
    pub name: String,
    pub settings: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub company: Option<Company>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<DateTime<Utc>>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub problem: String,
    /// The name of its key among the saved ones. Never the key.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub key_name: String,
    /// The mailbox behind an account of Microsoft, and what it allows.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub mailbox: String,
    pub personal: bool,
    pub allowed: Vec<String>,
}

/// A connection that was saved. With several companies the person still has to
/// choose one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub connection: ConnectionInfo,
    pub companies: Vec<Company>,
}

/// What the person fills in.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewConnection {
    pub app: String,
    pub name: String,
    pub settings: BTreeMap<String, String>,
    /// Absent: the key that is saved stays.
    pub key: Option<String>,
    /// The second secret of an app that can have one. Absent: it stays.
    pub second: Option<String>,
}

/// A key with its second secret, as the credential store keeps them.
#[derive(Serialize, Deserialize)]
struct Both {
    key: String,
    second: String,
}

fn together(app: &App, key: String, second: String) -> String {
    if app.sign_in.second.is_none() || second.is_empty() {
        return key;
    }
    serde_json::to_string(&Both {
        key: key.clone(),
        second,
    })
    .unwrap_or(key)
}

fn apart(app: &App, secret: &str) -> (String, String) {
    let both: Option<Both> =
        (app.sign_in.second.as_ref()).and_then(|_| serde_json::from_str(secret).ok());
    both.map_or_else(
        || (secret.to_string(), String::new()),
        |both| (both.key, both.second),
    )
}

impl From<Connection> for ConnectionInfo {
    fn from(one: Connection) -> Self {
        Self {
            app: one.app,
            name: one.name,
            settings: one.settings,
            company: one.company,
            checked_at: one.checked_at,
            problem: one.problem,
            key_name: one.key,
            mailbox: String::new(),
            personal: false,
            allowed: Vec::new(),
        }
    }
}

fn parse(text: Option<&str>) -> Vec<Connection> {
    text.and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default()
}

fn all(db: &SqliteDb) -> Result<Vec<Connection>, String> {
    let text = db.get_setting(CONNECTIONS).map_err(|e| e.to_string())?;
    Ok(parse(text.as_deref()))
}

fn change<R>(db: &SqliteDb, by: impl FnOnce(&mut Vec<Connection>) -> R) -> Result<R, String> {
    db.change_setting(CONNECTIONS, |text| {
        let mut all = parse(text);
        let result = by(&mut all);
        (serde_json::to_string(&all).unwrap_or_default(), result)
    })
    .map_err(|e| e.to_string())
}

/// Every connection, the accounts of Microsoft too.
pub fn list(db: &SqliteDb) -> Result<Vec<ConnectionInfo>, String> {
    let mut found: Vec<ConnectionInfo> = all(db)?.into_iter().map(Into::into).collect();
    for account in outlook::list(db)? {
        found.push(ConnectionInfo {
            app: MICROSOFT.into(),
            name: account.address,
            settings: BTreeMap::new(),
            company: None,
            checked_at: Some(account.connected_at),
            problem: account.problem,
            key_name: String::new(),
            mailbox: account.id,
            personal: account.personal,
            allowed: account.more,
        });
    }
    Ok(found)
}

fn same(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// The connection that a step names.
pub fn find(db: &SqliteDb, app: &App, name: &str) -> Result<ConnectionInfo, String> {
    if app.is_own() {
        return Ok(own(app));
    }
    let family = app.family();
    list(db)?
        .into_iter()
        .find(|one| one.app == family && same(&one.name, name))
        .ok_or_else(|| {
            format!(
                "The connection “{}” to {} is not on this computer. Choose another one in the step, or connect it again.",
                name.trim(),
                app.name
            )
        })
}

/// A part of Orchevia is always there.
fn own(app: &App) -> ConnectionInfo {
    ConnectionInfo {
        app: app.id.clone(),
        name: String::new(),
        settings: BTreeMap::new(),
        company: None,
        checked_at: None,
        problem: String::new(),
        key_name: String::new(),
        mailbox: String::new(),
        personal: false,
        allowed: Vec::new(),
    }
}

/// Which connections there are, for an approval that goes on by itself: with
/// other ones it asks again.
pub(crate) fn rights(db: &SqliteDb) -> serde_json::Value {
    let all = list(db).unwrap_or_default();
    all.iter()
        .map(|one| serde_json::json!([one.app, one.name, one.settings, one.company, one.allowed]))
        .collect()
}

/// The ids of the apps that a step can use on this computer. An account of
/// Microsoft counts for the apps that it allows.
pub fn connected_apps(db: &SqliteDb) -> Vec<String> {
    let all = list(db).unwrap_or_default();
    let allows = |app: &App, one: &ConnectionInfo| {
        one.app == app.family() && app.sign_in.scopes.iter().all(|s| one.allowed.contains(s))
    };
    let has_messages = |one: &ConnectionInfo| app(&one.app).is_some_and(App::has_messages);
    (super::catalog().apps.iter())
        .filter(|app| {
            (app.is_own() && all.iter().any(has_messages)) || all.iter().any(|one| allows(app, one))
        })
        .map(|app| app.id.clone())
        .collect()
}

/// The saved key behind a connection.
pub(crate) fn key_of(db: &SqliteDb, app: &App, name: &str) -> Option<String> {
    kept(db, app, name).ok().map(|one| one.key)
}

/// Why a step with this connection cannot start, if it cannot.
pub fn missing(db: &SqliteDb, app: &App, name: &str, scopes: bool) -> Option<String> {
    // A conversation came over a connection, and the example needs none.
    if app.is_own() {
        return None;
    }
    let found = match find(db, app, name) {
        Ok(found) => found,
        Err(problem) => return Some(problem),
    };
    if !found.problem.is_empty() {
        return Some(format!("{}: {}", found.name, found.problem));
    }
    let lacks = (app.sign_in.scopes.iter()).any(|one| !found.allowed.contains(one));
    if scopes && lacks {
        return Some(format!(
            "{} may not use {} yet. Open the step and choose “Sign in to allow it”.",
            found.name, app.name
        ));
    }
    if app.who.as_ref().is_some_and(|who| who.list.is_some()) && found.company.is_none() {
        return Some(format!(
            "Choose the company of the connection “{}” to {} in Settings under Apps.",
            found.name, app.name
        ));
    }
    None
}

fn name_problem(name: &str) -> Option<&'static str> {
    if name.is_empty() {
        return Some("Give the connection a name.");
    }
    let odd = name.chars().any(char::is_control) || name.contains(['{', '}']);
    (name.chars().count() > 60 || odd)
        .then_some("The name of a connection has up to 60 letters on one line.")
}

/// A name for the key that says what it is for, and that no other key has.
fn key_name(db: &SqliteDb, app: &App, name: &str) -> Result<String, String> {
    let word: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let word: Vec<&str> = word.split('-').filter(|part| !part.is_empty()).collect();
    let mut wanted = format!("{}-{}", app.id, word.join("-"));
    if word.join("-") == app.id || word.is_empty() {
        wanted.clone_from(&app.id);
    }
    wanted.truncate(34);
    let wanted = wanted.trim_end_matches('-').to_string();
    let taken: Vec<String> = (crate::keys::list(db)?.into_iter())
        .map(|key| key.name.to_lowercase())
        .collect();
    let free = |name: &String| !taken.contains(name);
    Ok(std::iter::once(wanted.clone())
        .chain((2..1000).map(|count| format!("{wanted}-{count}")))
        .find(free)
        .unwrap_or(wanted))
}

/// Check the settings of an app as the person typed them.
fn settings_of(
    app: &App,
    typed: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let mut clean = BTreeMap::new();
    for field in &app.settings {
        let text = typed.get(&field.name).map_or("", |text| text.trim());
        let text = if text.is_empty() {
            &field.default
        } else {
            text
        };
        if let Some(value) = fields::one(field, text)? {
            clean.insert(field.name.clone(), super::fill::text_of(&value));
        }
    }
    let old = app.wire == Some(Wire::Odoo) && clean.get("version").is_some_and(|v| v == "old");
    let lacks = |name: &str| !clean.contains_key(name);
    if old && (lacks("database") || lacks("user")) {
        return Err("Odoo 14 to 18 needs the database and the email that you sign in with.".into());
    }
    Ok(clean)
}

/// Where the key of a connection may go.
fn hosts(app: &App, settings: &BTreeMap<String, String>) -> Vec<String> {
    if app.hosts.is_empty() {
        settings.get("address").cloned().into_iter().collect()
    } else {
        app.hosts.clone()
    }
}

/// The host that a saved connection leads to.
pub(crate) fn host_of(db: &SqliteDb, app: &App, name: &str) -> Option<String> {
    let found = find(db, app, name).ok()?;
    hosts(app, &found.settings).into_iter().next()
}

/// Check a connection, with its key, and keep both. An existing one with the
/// same name is changed.
pub async fn save(db: &SqliteDb, new: NewConnection) -> Result<Saved, String> {
    let app = app(&new.app).ok_or("Orchevia does not know this app.")?;
    match app.sign_in.kind {
        SignInKind::Microsoft | SignInKind::Sage => {
            return Err(format!("{} is connected by signing in.", app.name));
        }
        SignInKind::None => return Err(format!("{} needs no connection.", app.name)),
        _ => {}
    }
    let (connection, secret) = prepare(db, app, &new)?;
    keep_checked(db, app, connection, &secret).await
}

/// Read what the person typed, without a request.
pub(super) fn prepare(
    db: &SqliteDb,
    app: &'static App,
    new: &NewConnection,
) -> Result<(Connection, String), String> {
    let name = new.name.trim().to_string();
    if let Some(problem) = name_problem(&name) {
        return Err(problem.into());
    }
    let known = all(db)?;
    let old = known
        .iter()
        .find(|one| one.app == app.id && same(&one.name, &name));
    if old.is_none() && known.len() >= MAX_CONNECTIONS {
        return Err(format!("Up to {MAX_CONNECTIONS} connections can be saved."));
    }
    let settings = settings_of(app, &new.settings)?;
    let typed = new
        .key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty());
    let second = new.second.as_deref().map(|text| text.trim().to_string());
    let saved = |old: &Connection| crate::keys::read(&old.key).map(|key| apart(app, &key.value));
    let secret = match (typed, old) {
        (Some(key), old) => {
            // The second one of before stays when the person left it empty.
            let before = old.filter(|_| app.sign_in.second.is_some());
            let before = before
                .and_then(|old| saved(old).ok())
                .map(|(_, second)| second);
            let second = second.or(before).unwrap_or_default();
            together(app, key.to_string(), second)
        }
        (None, Some(old)) => {
            // A key that is saved goes on only to where it went before.
            if hosts(app, &old.settings) != hosts(app, &settings) {
                return Err(format!(
                    "With another address, paste the {} again.",
                    app.sign_in.key_label
                ));
            }
            let (key, before) = saved(old)?;
            together(app, key, second.unwrap_or(before))
        }
        (None, None) => return Err(format!("Paste the {}.", app.sign_in.key_label)),
    };
    let key = match old {
        Some(old) => old.key.clone(),
        None => key_name(db, app, &name)?,
    };
    let company = old
        .filter(|old| old.settings == settings && typed.is_none())
        .and_then(|old| old.company.clone());
    Ok((
        Connection {
            app: app.id.clone(),
            name: old.map_or(name, |old| old.name.clone()),
            settings,
            key,
            company,
            checked_at: None,
            problem: String::new(),
            #[cfg(test)]
            base: old.map_or(String::new(), |old| old.base.clone()),
        },
        secret,
    ))
}

/// Look whether it opens the app, then keep it.
pub(super) async fn keep_checked(
    db: &SqliteDb,
    app: &'static App,
    mut connection: Connection,
    secret: &str,
) -> Result<Saved, String> {
    let mut door = Door::with(db, app, &connection, secret)?;
    door.typed = true;
    let companies = door.check().await.map_err(|trouble| trouble.message)?;
    let before = (all(db)?.into_iter())
        .find(|one| one.app == app.id && same(&one.name, &connection.name))
        .and_then(|one| one.company);
    choose(&mut connection, &companies);
    let id = |one: &Company| one.id.clone();
    let now = connection.company.as_ref();
    if let Some(before) = before.filter(|one| app.has_messages() && Some(id(one)) != now.map(id)) {
        let words = |error: crate::db::DbError| error.to_string();
        if db.has_chats(&app.id, &connection.name).map_err(words)? {
            // The same customer can write to both, and each has its own history.
            return Err(format!(
                "“{}” belongs to {} and has conversations from there. For another account, add a connection of its own.",
                connection.name, before.name
            ));
        }
        // Another bot has other messages.
        db.forget_line(&app.id, &connection.name).map_err(words)?;
    }
    connection.checked_at = Some(Utc::now());
    crate::keys::save(
        db,
        &connection.key,
        Some(secret),
        &hosts(app, &connection.settings),
    )?;
    forget_companies();
    put(db, connection.clone())?;
    Ok(saved(connection, companies))
}

fn saved(connection: Connection, companies: Vec<Company>) -> Saved {
    let chosen = connection.company.is_some();
    Saved {
        connection: connection.into(),
        companies: if chosen { Vec::new() } else { companies },
    }
}

/// The company that was chosen before, or the only one.
fn choose(connection: &mut Connection, companies: &[Company]) {
    let before = connection.company.take();
    let same = before.and_then(|before| companies.iter().find(|one| one.id == before.id));
    let only = match companies {
        [only] => Some(only),
        _ => None,
    };
    connection.company = same.or(only).cloned();
}

fn put(db: &SqliteDb, new: Connection) -> Result<(), String> {
    change(db, |all| {
        match (all.iter_mut()).find(|one| one.app == new.app && same(&one.name, &new.name)) {
            Some(old) => *old = new,
            None => all.push(new),
        }
    })
}

fn kept(db: &SqliteDb, app: &App, name: &str) -> Result<Connection, String> {
    all(db)?
        .into_iter()
        .find(|one| one.app == app.id && same(&one.name, name))
        .ok_or_else(|| format!("The connection “{}” is not on this computer.", name.trim()))
}

/// Keep what a look found out. An app can take its time to answer: what the
/// person removed or changed meanwhile stays as they left it.
fn keep_look(
    db: &SqliteDb,
    was: &Connection,
    found: impl FnOnce(&mut Connection),
) -> Result<(), String> {
    let kept = change(db, |all| {
        let is_same = |one: &&mut Connection| {
            (&one.app, &one.name, &one.settings, &one.key, &one.company)
                == (&was.app, &was.name, &was.settings, &was.key, &was.company)
        };
        all.iter_mut().find(is_same).map(found).is_some()
    })?;
    if kept {
        return Ok(());
    }
    Err(format!(
        "The connection “{}” was removed or changed while Orchevia looked at it. Check it again.",
        was.name
    ))
}

/// Look whether a connection still works, and which company it opens now.
pub async fn check(db: &SqliteDb, app_id: &str, name: &str) -> Result<Saved, String> {
    let app = app(app_id).ok_or("Orchevia does not know this app.")?;
    let was = kept(db, app, name)?;
    let looked = match Door::of(db, app, &was) {
        Ok(door) => door.check().await,
        Err(problem) => Err(Trouble::here(problem)),
    };
    forget_companies();
    match looked {
        Ok(companies) => {
            // The person asked for this look, so what it opens now counts.
            let mut connection = was.clone();
            choose(&mut connection, &companies);
            connection.checked_at = Some(Utc::now());
            connection.problem = String::new();
            keep_look(db, &was, |one| *one = connection.clone())?;
            Ok(saved(connection, companies))
        }
        Err(trouble) => {
            if matches!(trouble.status, 401) {
                keep_look(db, &was, |one| {
                    // Not about a key that was saved meanwhile.
                    if one.checked_at == was.checked_at {
                        one.problem.clone_from(&trouble.message);
                    }
                })?;
            }
            Err(trouble.message)
        }
    }
}

/// Choose one of several companies.
pub async fn choose_company(
    db: &SqliteDb,
    app_id: &str,
    name: &str,
    company: &str,
) -> Result<ConnectionInfo, String> {
    let app = app(app_id).ok_or("Orchevia does not know this app.")?;
    let was = kept(db, app, name)?;
    let door = Door::of(db, app, &was)?;
    let companies = door.check().await.map_err(|trouble| trouble.message)?;
    let chosen = companies.into_iter().find(|one| one.id == company);
    let mut connection = was.clone();
    connection.company = Some(chosen.ok_or("The key does not open this company any more.")?);
    connection.checked_at = Some(Utc::now());
    connection.problem = String::new();
    forget_companies();
    keep_look(db, &was, |one| *one = connection.clone())?;
    Ok(connection.into())
}

/// Forget a connection and its key. The key goes first: it must not stay
/// behind unseen.
pub async fn remove(db: &SqliteDb, app_id: &str, name: &str) -> Result<(), String> {
    let app = app(app_id).ok_or("Orchevia does not know this app.")?;
    let connection = kept(db, app, name)?;
    if app.sign_in.kind == SignInKind::Sage {
        super::sage::forget(&connection.key).await?;
    }
    crate::keys::remove(db, &connection.key)?;
    forget_companies();
    if app.has_messages() {
        db.delete_chats_of(&app.id, &connection.name)
            .map_err(|error| error.to_string())?;
    }
    change(db, |all| {
        all.retain(|one| !(one.app == connection.app && one.name == connection.name));
    })
}

// -- Opening the door -------------------------------------------------------------

/// The way to a service with messages, for the part that collects them.
pub(crate) fn line(db: &SqliteDb, app: &'static App, name: &str) -> Result<Line, String> {
    let door = Door::of(db, app, &kept(db, app, name)?)?;
    door.line()
        .ok_or_else(|| format!("{} has no messages.", app.name))
}

/// The connections to services with messages: the id of the app and the name.
pub(crate) fn lines(db: &SqliteDb) -> Vec<(&'static App, String)> {
    let all = all(db).unwrap_or_default().into_iter();
    all.filter_map(|one| Some((app(&one.app).filter(|app| app.has_messages())?, one.name)))
        .collect()
}

impl<'a> Door<'a> {
    /// The way into an app with the connection that a step names.
    pub fn open(db: &'a SqliteDb, app: &'static App, name: &str) -> Result<Self, String> {
        if app.is_own() {
            let (scope, base) = (Scope::default(), String::new());
            return Ok(Self::new(db, app, String::new(), scope, base, Way::Own));
        }
        if app.sign_in.kind == SignInKind::Microsoft {
            let account = find(db, app, name)?;
            if let Some(problem) = missing(db, app, name, true) {
                return Err(problem);
            }
            return Ok(Self::new(
                db,
                app,
                account.name,
                Scope::default(),
                String::new(),
                Way::Microsoft {
                    mailbox: account.mailbox,
                },
            ));
        }
        if let Some(problem) = missing(db, app, name, true) {
            return Err(problem);
        }
        Self::of(db, app, &kept(db, app, name)?)
    }

    pub(super) fn of(
        db: &'a SqliteDb,
        app: &'static App,
        connection: &Connection,
    ) -> Result<Self, String> {
        let key = crate::keys::read(&connection.key)?;
        // What the credential store allows counts, not the list.
        for host in hosts(app, &connection.settings) {
            if !crate::keys::may_go_to(&key.hosts, &host) {
                return Err(format!(
                    "The key '{}' may not go to {host}. Add this address to the key in Settings under Keys if you trust it.",
                    connection.key
                ));
            }
        }
        Self::with(db, app, connection, &key.value)
    }

    /// With a key that may not be saved yet.
    pub(super) fn with(
        db: &'a SqliteDb,
        app: &'static App,
        connection: &Connection,
        secret: &str,
    ) -> Result<Self, String> {
        let mut scope = Scope::default();
        for (name, value) in &connection.settings {
            scope.set(format!("settings.{name}"), value.clone().into());
        }
        if let Some(company) = &connection.company {
            // Odoo and Billit want a number.
            let id = &company.id;
            let id = id
                .parse::<i64>()
                .map_or_else(|_| id.clone().into(), Into::into);
            scope.set("connection.company", id);
        }
        let base = super::fill::fill_path(&app.base.clone().into(), &scope)?;
        #[cfg(test)]
        let base = if connection.base.is_empty() {
            base
        } else {
            connection.base.clone()
        };
        let way = match crate::chats::Service::of(&app.id).filter(|_| app.has_messages()) {
            Some(service) => {
                let (key, second) = apart(app, secret);
                Way::Chat(Box::new(Line {
                    service,
                    app,
                    account: connection.name.clone(),
                    settings: connection.settings.clone(),
                    key,
                    second,
                    us: None,
                    base: base.clone(),
                    typed: false,
                    cancel: Arc::default(),
                }))
            }
            None => Way::of(app, connection, &scope, secret)?,
        };
        let mut door = Self::new(db, app, connection.name.clone(), scope, base, way);
        door.company.clone_from(&connection.company);
        Ok(door)
    }

    /// Before something is changed: the key still opens the company that the
    /// person connected.
    pub async fn same_company(&self) -> Result<(), Trouble> {
        // A bot has no company that could be another one: its key is the bot.
        let Some(company) = self.company.as_ref().filter(|_| self.app.who.is_some()) else {
            return Ok(());
        };
        let place = format!("{}\0{}\0{}", self.app.id, self.name, company.id);
        if seen_lately(&place) {
            return Ok(());
        }
        let companies = self.check().await?;
        if companies.iter().any(|one| one.id == company.id) {
            see(place);
            return Ok(());
        }
        let now: Vec<&str> = companies.iter().map(|one| one.name.as_str()).collect();
        Err(Trouble::here(format!(
            "The connection “{}” was made for {}, but its key now opens {}. Nothing was changed. Choose “Check” in Settings under Apps if this is right.",
            self.name,
            company.name,
            if now.is_empty() { "no company".into() } else { now.join(", ") }
        )))
    }
}

/// Which connections were looked at a moment ago.
static LOOKED: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);
const LATELY: Duration = Duration::from_secs(120);

fn seen_lately(place: &str) -> bool {
    let looked = LOOKED.lock().unwrap_or_else(PoisonError::into_inner);
    (looked.as_ref().and_then(|all| all.get(place))).is_some_and(|at| at.elapsed() < LATELY)
}

fn see(place: String) {
    let mut looked = LOOKED.lock().unwrap_or_else(PoisonError::into_inner);
    looked
        .get_or_insert_with(HashMap::new)
        .insert(place, Instant::now());
}

fn forget_companies() {
    *LOOKED.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

/// For work that goes on after the caller is gone.
pub(super) type Db = Arc<SqliteDb>;

/// Tests connect without a request.
#[cfg(test)]
pub(crate) fn connect(
    db: &SqliteDb,
    app_id: &str,
    name: &str,
    base: &str,
    settings: &[(&str, &str)],
    company: Option<(&str, &str)>,
    secret: &str,
) {
    let app = app(app_id).unwrap();
    let settings: BTreeMap<String, String> = (settings.iter())
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    let key = key_name(db, app, name).unwrap();
    crate::keys::save(db, &key, Some(secret), &hosts(app, &settings)).unwrap();
    forget_companies();
    put(
        db,
        Connection {
            app: app.id.clone(),
            name: name.into(),
            settings,
            key,
            company: company.map(|(id, name)| Company {
                id: id.into(),
                name: name.into(),
            }),
            checked_at: None,
            problem: String::new(),
            base: base.into(),
        },
    )
    .unwrap();
}
