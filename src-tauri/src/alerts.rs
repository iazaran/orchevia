//! Alerts outside this computer: chat services, paired phones and browsers,
//! ntfy, email, or any other webhook.
//!
//! The same events that reach the Inbox and the desktop notifications are sent,
//! straight from this computer to the service the person chose. An address is
//! often all that is needed to post there, so it lives in the credential store
//! of the operating system. The database keeps only what the list shows.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use orchevia_core::db::SqliteDb;
use orchevia_core::language::say;
use orchevia_core::notify::{Delivered, Message, Outgoing, Receipt, Received};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;

const SETTING: &str = orchevia_core::notify::SERVICES_SETTING;
/// Paired browsers have their own list: a version from before them could not
/// read a list that names them, and would then send no alert at all.
const BROWSERS: &str = orchevia_core::notify::BROWSERS_SETTING;
const MAX_CHANNELS: usize = 10;
/// Paired phones and browsers, on top of the services.
const MAX_BROWSERS: usize = 16;
/// Waiting alerts. More than this at once is a flood, not news.
const QUEUE: usize = 50;
const LEFT_OUT: &str = "It was changed or switched off at that moment.";
/// Pauses before another try when a service cannot be reached.
#[cfg(not(test))]
const RETRIES: [Duration; 2] = [Duration::from_secs(5), Duration::from_secs(30)];
#[cfg(test)]
const RETRIES: [Duration; 2] = [Duration::from_millis(5), Duration::from_millis(5)];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChannelKind {
    Slack,
    Discord,
    Teams,
    Ntfy,
    Email,
    Webhook,
    /// A paired phone or browser. It adds and removes itself.
    Browser,
}

/// What the list shows. Never the address itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    #[serde(default)]
    pub id: String,
    pub kind: ChannelKind,
    pub name: String,
    pub enabled: bool,
    /// The service's host, or the shortened address that gets the email.
    #[serde(default)]
    pub target: String,
    /// Names the address in the credential store. Every new address gets its
    /// own, so a restored list never points at an address entered later.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub address_id: String,
    /// Why the last alert did not arrive; absent when it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    /// The paired browser that gets these alerts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub browser: Option<String>,
}

/// Kept in the credential store.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Address {
    Url {
        url: String,
    },
    Email {
        host: String,
        port: u16,
        user: String,
        password: String,
        from: String,
        to: String,
    },
    Browser(crate::push::Subscription),
}

/// The credential store, or a stand-in for it in tests.
pub trait Vault: Send + Sync {
    fn read(&self, id: &str) -> Result<Option<String>>;
    fn write(&self, id: &str, secret: &str) -> Result<()>;
    fn remove(&self, id: &str) -> Result<()>;
}

struct Keychain;

impl Keychain {
    fn entry(id: &str) -> Result<keyring::Entry> {
        if cfg!(test) {
            return Err("Tests never open the credential store of this computer.".into());
        }
        keyring::Entry::new("dev.orchevia.app.alerts", id)
            .map_err(|_| "The credential store of this computer is not available.".to_string())
    }
}

const LOCKED: &str =
    "The credential store of this computer is locked or not available. Unlock it and try again.";

impl Vault for Keychain {
    fn read(&self, id: &str) -> Result<Option<String>> {
        match Self::entry(id)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(LOCKED.into()),
        }
    }
    fn write(&self, id: &str, secret: &str) -> Result<()> {
        Self::entry(id)?
            .set_password(secret)
            .map_err(|_| LOCKED.into())
    }
    fn remove(&self, id: &str) -> Result<()> {
        match Self::entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(LOCKED.into()),
        }
    }
}

/// One queue for each service.
type Lines = HashMap<String, tokio::sync::mpsc::Sender<Outgoing>>;

/// Whether a paired browser may get alerts now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Standing {
    /// With the id of this computer, for the address that an alert opens.
    Allowed(String),
    /// Web access is paused, or the credential store is not open yet.
    Later,
    /// It lost its access.
    Gone,
    /// Only the open app is connected to the web.
    AppClosed,
}
pub type Answer<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Standing> + Send + 'a>>;
pub trait Access: Send + Sync {
    fn standing<'a>(&'a self, browser: &'a str) -> Answer<'a>;
}

pub struct Alerts {
    db: Arc<SqliteDb>,
    access: Arc<dyn Access>,
    vault: Arc<dyn Vault>,
    /// Read once, so that alerts do not ask to unlock the store again.
    known: Mutex<HashMap<String, Address>>,
    /// One change to the stored list at a time.
    edit: Mutex<()>,
}

impl Alerts {
    /// Send what the core announces from now on.
    pub fn start(db: Arc<SqliteDb>, access: Arc<dyn Access>) -> Arc<Self> {
        let alerts = Arc::new(Self::new(db, Arc::new(Keychain), access));
        let (sender, mut receiver) = tokio::sync::mpsc::channel::<Outgoing>(QUEUE);
        orchevia_core::notify::set_forwarder(move |event| {
            let _ = sender.try_send(event);
        });
        // What was found out before anybody could send it.
        orchevia_core::notify::send_waiting(&alerts.db);
        alerts.carry_messages();
        let worker = Arc::clone(&alerts);
        tauri::async_runtime::spawn(async move {
            let mut lines = Lines::new();
            while let Some(event) = receiver.recv().await {
                worker.distribute(&mut lines, &event);
            }
        });
        alerts
    }

    /// For a run in a terminal while the app is closed: only the messages of
    /// its steps.
    pub fn deliver_only(db: Arc<SqliteDb>) {
        struct NoWeb;
        impl Access for NoWeb {
            fn standing<'a>(&'a self, _browser: &'a str) -> Answer<'a> {
                Box::pin(async { Standing::AppClosed })
            }
        }
        Arc::new(Self::new(db, Arc::new(Keychain), Arc::new(NoWeb))).carry_messages();
    }

    fn carry_messages(self: &Arc<Self>) {
        let courier = Arc::clone(self);
        orchevia_core::notify::set_messenger(move |message| {
            Box::pin(Arc::clone(&courier).message(message))
        });
    }

    fn new(db: Arc<SqliteDb>, vault: Arc<dyn Vault>, access: Arc<dyn Access>) -> Self {
        Self {
            db,
            access,
            vault,
            known: Mutex::default(),
            edit: Mutex::default(),
        }
    }

    pub fn list(&self) -> Result<Vec<Channel>> {
        let mut channels = Vec::new();
        for key in [SETTING, BROWSERS] {
            if let Some(text) = self.db.get_setting(key).map_err(|e| e.to_string())? {
                let stored: Vec<Channel> = serde_json::from_str(&text)
                    .map_err(|_| "The list of alerts cannot be read.")?;
                channels.extend(stored);
            }
        }
        Ok(channels)
    }

    fn change<T>(&self, apply: impl FnOnce(&mut Vec<Channel>) -> Result<T>) -> Result<T> {
        let _one = self
            .edit
            .lock()
            .map_err(|_| "Restart Orchevia and try again.")?;
        let mut channels = self.list()?;
        let result = apply(&mut channels)?;
        let (browsers, services): (Vec<_>, Vec<_>) = channels
            .into_iter()
            .partition(|c| c.kind == ChannelKind::Browser);
        for (key, list) in [(SETTING, services), (BROWSERS, browsers)] {
            let text = serde_json::to_string(&list).map_err(|e| e.to_string())?;
            let stored = self.db.get_setting(key).map_err(|e| e.to_string())?;
            if stored.as_ref() != Some(&text) && !(stored.is_none() && list.is_empty()) {
                self.db.set_setting(key, &text).map_err(|e| e.to_string())?;
            }
        }
        Ok(result)
    }

    /// Add or change a service. Without an address, the stored one stays.
    pub fn save(&self, mut channel: Channel, address: Option<Address>) -> Result<Channel> {
        let own = matches!(address, Some(Address::Browser(_)));
        if own != (channel.kind == ChannelKind::Browser && address.is_some()) {
            return Err("Turn on alerts on the phone or browser itself.".into());
        }
        channel.name = channel.name.trim().to_string();
        if channel.name.is_empty() || channel.name.chars().count() > 60 {
            return Err("Enter a name of up to 60 characters.".into());
        }
        let address = address.map(|a| checked(channel.kind, a)).transpose()?;
        let is_new = channel.id.is_empty();
        if is_new {
            if address.is_none() {
                return Err("Enter the address of the service.".into());
            }
            channel.id = uuid::Uuid::new_v4().to_string();
        }
        let mut replaced = None;
        let saved = self.change(|channels| {
            let index = channels.iter().position(|c| c.id == channel.id);
            match index.map(|index| &channels[index]) {
                None if !is_new => return Err("This service was removed. Add it again.".into()),
                None if own => {
                    let others = channels.iter().filter(|c| c.kind == ChannelKind::Browser);
                    if others.count() >= MAX_BROWSERS {
                        return Err(format!("Up to {MAX_BROWSERS} browsers can get alerts."));
                    }
                }
                None if channels
                    .iter()
                    .filter(|c| c.kind != ChannelKind::Browser)
                    .count()
                    >= MAX_CHANNELS =>
                {
                    return Err(format!("Up to {MAX_CHANNELS} services are possible."))
                }
                Some(old) if old.kind != channel.kind && address.is_none() => {
                    return Err("Enter the address of the service.".into())
                }
                Some(old) => {
                    channel.target.clone_from(&old.target);
                    channel.address_id.clone_from(&old.address_id);
                    channel.last_error.clone_from(&old.last_error);
                    channel.browser.clone_from(&old.browser);
                }
                None => {}
            }
            if let Some(address) = &address {
                let secret = serde_json::to_string(address).map_err(|e| e.to_string())?;
                let id = uuid::Uuid::new_v4().to_string();
                self.vault.write(&id, &secret)?;
                self.remember(&id, Some(address.clone()));
                replaced = Some(std::mem::replace(&mut channel.address_id, id));
                channel.target = shown(address);
                channel.last_error = None;
            }
            match index {
                Some(index) => channels[index] = channel.clone(),
                None => channels.push(channel.clone()),
            }
            Ok(channel)
        })?;
        if let Some(old) = replaced.filter(|id| !id.is_empty()) {
            let _ = self.vault.remove(&old);
            self.remember(&old, None);
        }
        Ok(saved)
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        // The address first: a secret must not stay behind unseen.
        for channel in self.list()?.iter().filter(|c| c.id == id) {
            self.vault.remove(&channel.address_id)?;
            self.remember(&channel.address_id, None);
        }
        self.change(|channels| {
            channels.retain(|c| c.id != id);
            Ok(())
        })
    }

    /// The alerts of one paired browser.
    pub fn of_browser(&self, browser: &str) -> Result<Option<Channel>> {
        let mut channels = self.list()?.into_iter();
        Ok(channels.find(|c| c.browser.as_deref() == Some(browser)))
    }

    /// A paired browser turned its own alerts on, or gave a new address.
    pub fn subscribe(
        &self,
        browser: &str,
        name: &str,
        address: crate::push::Subscription,
    ) -> Result<Channel> {
        let prior = self.of_browser(browser)?;
        let channel = Channel {
            id: prior.map(|c| c.id).unwrap_or_default(),
            kind: ChannelKind::Browser,
            name: name.chars().take(60).collect(),
            enabled: true,
            target: String::new(),
            address_id: String::new(),
            last_error: None,
            browser: Some(browser.to_string()),
        };
        self.save(channel, Some(Address::Browser(address)))
    }

    /// Forget the addresses of browsers that lost their access.
    pub async fn drop_browsers(&self) {
        for channel in self.list().unwrap_or_default() {
            let Some(browser) = &channel.browser else {
                continue;
            };
            if self.access.standing(browser).await == Standing::Gone {
                let _ = self.forget(&channel).await;
            }
        }
    }

    /// Like `remove`, without holding up other work while the store is closed.
    pub async fn forget(&self, channel: &Channel) -> Result<()> {
        let (vault, key) = (Arc::clone(&self.vault), channel.address_id.clone());
        tokio::task::spawn_blocking(move || vault.remove(&key))
            .await
            .map_err(|e| e.to_string())??;
        self.remember(&channel.address_id, None);
        self.change(|channels| {
            channels.retain(|c| c.id != channel.id);
            Ok(())
        })
    }

    fn remember(&self, id: &str, address: Option<Address>) {
        if let Ok(mut known) = self.known.lock() {
            match address {
                Some(address) => known.insert(id.to_string(), address),
                None => known.remove(id),
            };
        }
    }

    async fn address(&self, id: &str) -> Result<Address> {
        if let Some(address) = self.known.lock().ok().and_then(|k| k.get(id).cloned()) {
            return Ok(address);
        }
        let (vault, key) = (Arc::clone(&self.vault), id.to_string());
        // The store may wait for the person to unlock it.
        let secret = tokio::task::spawn_blocking(move || vault.read(&key))
            .await
            .map_err(|e| e.to_string())??;
        let address: Address = secret
            .and_then(|text| serde_json::from_str(&text).ok())
            .ok_or("Its address is not stored on this computer. Enter it again.")?;
        self.remember(id, Some(address.clone()));
        Ok(address)
    }

    pub async fn test(&self, id: &str) -> Result<()> {
        let channel = self
            .list()?
            .into_iter()
            .find(|c| c.id == id)
            .ok_or("This service was removed. Add it again.")?;
        let event = if channel.kind == ChannelKind::Browser {
            Outgoing {
                kind: "sample".into(),
                title: say("Sample: approval needed"),
                body: say("This is how a workflow asks for you. Tap to see it."),
                run_id: None,
            }
        } else {
            Outgoing {
                kind: "test".into(),
                title: say("Orchevia is connected"),
                body: say("You get a message here when a workflow needs you."),
                run_id: None,
            }
        };
        match self.send(&channel, &event).await {
            Ok(_) => {
                self.record(id, None);
                Ok(())
            }
            Err(failure) => {
                if failure.gone {
                    let _ = self.forget(&channel).await;
                } else {
                    self.record(id, Some(&failure.text));
                }
                Err(failure.text)
            }
        }
    }

    /// Hand an event to every service that is on now. Each has its own queue:
    /// one that cannot be reached never holds up the others, and a service
    /// added later gets no older alerts.
    fn distribute(self: &Arc<Self>, lines: &mut Lines, event: &Outgoing) {
        let channels = self.list().unwrap_or_default();
        lines.retain(|id, _| channels.iter().any(|c| c.enabled && &c.id == id));
        for channel in channels.iter().filter(|channel| channel.enabled) {
            let line = lines.entry(channel.id.clone()).or_insert_with(|| {
                let (sender, mut receiver) = tokio::sync::mpsc::channel::<Outgoing>(QUEUE);
                let (alerts, id) = (Arc::clone(self), channel.id.clone());
                tokio::spawn(async move {
                    while let Some(event) = receiver.recv().await {
                        alerts.deliver(&id, &event).await;
                    }
                });
                sender
            });
            if line.try_send(event.clone()).is_err() {
                self.record(
                    &channel.id,
                    Some(&"Too many alerts were waiting, so some were left out.".to_string()),
                );
            }
        }
    }

    /// What a Send a message step sends. The run waits for the answer, so a
    /// step only succeeds when the message arrived.
    async fn message(self: Arc<Self>, message: Message) -> Result<Delivered> {
        let mut channels = self.list()?;
        let mut missed = Vec::new();
        let mut left_out = Vec::new();
        if let Some(id) = &message.to {
            channels.retain(|channel| &channel.id == id);
            match channels.first() {
                None => return Err(
                    "The service this message goes to was removed. Choose another one in the step."
                        .into(),
                ),
                Some(channel) if !channel.enabled => {
                    return Err(format!(
                        "{} is switched off. Switch it on in Settings under Alerts.",
                        channel.name
                    ))
                }
                Some(_) => {}
            }
        }
        let listed = channels.clone();
        channels.retain(|channel| channel.enabled);
        // Somebody that was added or changed since the engine looked gets
        // nothing. `send` leaves out who is removed from now on.
        if let Some(only) = &message.only {
            let known = |channel: &Channel| {
                (only.iter())
                    .any(|(id, address)| (id, address) == (&channel.id, &channel.address_id))
            };
            channels.retain(known);
            for (id, _) in only {
                if message.to.is_none() && !channels.iter().any(|channel| &channel.id == id) {
                    left_out.push(Receipt {
                        to: id.clone(),
                        result: Received::No(LEFT_OUT.into()),
                    });
                    let name = (listed.iter().find(|channel| &channel.id == id))
                        .map_or("A service that is removed now", |channel| &channel.name);
                    missed.push(format!(
                        "{name} did not get it: it was changed or switched off at that moment."
                    ));
                }
            }
            if message.to.is_some() && channels.is_empty() {
                return Err(
                    "Who gets this message changed at that moment, so nothing was sent. Run the workflow again."
                        .into(),
                );
            }
        }
        let event = Outgoing {
            kind: "message".into(),
            title: message.title,
            body: message.body,
            run_id: Some(message.run_id),
        };
        let mut sends = tokio::task::JoinSet::new();
        for channel in channels {
            let (alerts, event) = (Arc::clone(&self), event.clone());
            sends.spawn(async move {
                let result = alerts.post_message(&channel, &event).await;
                let error = match &result {
                    Received::Yes => None,
                    Received::No(problem) | Received::Maybe(problem) => Some(problem.clone()),
                };
                if channel.last_error != error {
                    alerts.record(&channel.id, error.as_ref());
                }
                (channel, result)
            });
        }
        let mut done = Delivered {
            missed,
            receipts: left_out,
            ..Delivered::default()
        };
        while let Some(sent) = sends.join_next().await {
            // One that broke off has no receipt, and then nobody can tell.
            let Ok((channel, result)) = sent else {
                continue;
            };
            let name = &channel.name;
            match &result {
                Received::Yes => done.to.push(name.clone()),
                Received::No(problem) => {
                    done.missed
                        .push(format!("{name} did not get it: {problem}"));
                }
                Received::Maybe(problem) => done
                    .missed
                    .push(format!("{name} may not have got it: {problem}")),
            }
            done.receipts.push(Receipt {
                to: channel.id,
                result,
            });
        }
        done.to.sort();
        done.missed.sort();
        Ok(done)
    }

    async fn post_message(&self, channel: &Channel, event: &Outgoing) -> Received {
        let mut waits = RETRIES.iter();
        loop {
            match self.send(channel, event).await {
                Ok(true) => return Received::Yes,
                Ok(false) => {
                    return Received::No(LEFT_OUT.into());
                }
                // A missed alert is worse than a second one. A message can go
                // to customers, so it is not sent again when it may be there.
                Err(failure) => match waits.next() {
                    Some(wait) if failure.passing && !failure.unsure => {
                        tokio::time::sleep(*wait).await;
                    }
                    _ if failure.unsure => return Received::Maybe(failure.text),
                    _ => return Received::No(failure.text),
                },
            }
        }
    }

    /// The service as it is now, unless it was removed or switched off.
    fn active(&self, id: &str) -> Option<Channel> {
        let mut channels = self.list().ok()?.into_iter();
        channels.find(|channel| channel.id == id && channel.enabled)
    }

    async fn deliver(&self, id: &str, event: &Outgoing) {
        let mut waits = RETRIES.iter();
        let error = loop {
            let Some(channel) = self.active(id) else {
                return;
            };
            let failure = match self.send(&channel, event).await {
                Ok(_) => break None,
                Err(failure) if failure.gone => {
                    let _ = self.forget(&channel).await;
                    return;
                }
                Err(failure) => failure,
            };
            match waits.next() {
                Some(wait) if failure.passing => tokio::time::sleep(*wait).await,
                _ => break Some(failure.text),
            }
        };
        if self
            .active(id)
            .is_some_and(|channel| channel.last_error != error)
        {
            self.record(id, error.as_ref());
        }
    }

    /// Which computer the browser of this channel belongs to, if it may still
    /// get alerts. Nothing for a service.
    async fn allowed(&self, channel: &Channel) -> std::result::Result<String, Failure> {
        let Some(browser) = &channel.browser else {
            return Ok(String::new());
        };
        let (text, gone) = match self.access.standing(browser).await {
            Standing::Allowed(computer) => return Ok(computer),
            Standing::Later => (
                "Web access was paused or not ready on this computer.",
                false,
            ),
            Standing::Gone => ("This browser no longer has access.", true),
            Standing::AppClosed => {
                return Err(Failure {
                    text: "Open Orchevia to reach a phone or browser.".into(),
                    ..Failure::default()
                })
            }
        };
        Err(Failure {
            text: text.into(),
            passing: !gone,
            gone,
            ..Failure::default()
        })
    }

    /// `false` when the service was removed, changed or switched off meanwhile.
    async fn send(
        &self,
        channel: &Channel,
        event: &Outgoing,
    ) -> std::result::Result<bool, Failure> {
        self.allowed(channel).await?;
        let address = self.address(&channel.address_id).await;
        // The credential store can ask the person first and take long. What
        // counts is what is allowed and turned on now.
        let computer = self.allowed(channel).await?;
        let same = |now: &Channel| {
            now.address_id == channel.address_id && (now.enabled || !channel.enabled)
        };
        if !self
            .list()
            .is_ok_and(|all| all.iter().any(|now| now.id == channel.id && same(now)))
        {
            return Ok(false);
        }
        match address.map_err(|text| Failure {
            text,
            ..Failure::default()
        })? {
            Address::Url { url } => post(channel.kind, &url, event).await,
            address @ Address::Email { .. } => mail(&address, event).await,
            Address::Browser(browser) => push(&browser, event, &computer).await,
        }
        .map(|()| true)
    }

    fn record(&self, id: &str, error: Option<&String>) {
        let _ = self.change(|channels| {
            if let Some(channel) = channels.iter_mut().find(|c| c.id == id) {
                channel.last_error = error.cloned();
            }
            Ok(())
        });
    }
}

/// The host of a web address, or the mailbox, for the list.
fn shown(address: &Address) -> String {
    match address {
        Address::Url { url } => reqwest::Url::parse(url)
            .ok()
            .and_then(|url| url.host_str().map(str::to_string))
            .unwrap_or_default(),
        // Enough to recognise it. The list is stored outside the credential store.
        Address::Email { to, .. } => {
            let bare = to.rsplit('<').next().unwrap_or(to).trim_end_matches('>');
            let (name, host) = bare.rsplit_once('@').unwrap_or(("", bare));
            let first: String = name.chars().take(1).collect();
            format!("{first}…@{host}")
        }
        // The address itself would let others use up its allowance.
        Address::Browser(_) => String::new(),
    }
}

/// This computer or the home or office network.
fn is_near(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        std::net::IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(ip) => is_near(ip.into()),
            // Unique local (fc00::/7) and link local (fe80::/10) addresses.
            None => {
                let first = ip.segments()[0];
                ip.is_loopback() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
            }
        },
    }
}

/// Plain `http` shows the message and the address to the network, so it is
/// only for a service on this computer or in the home or office network.
fn is_local(url: &reqwest::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<std::net::IpAddr>() {
        Ok(ip) => is_near(ip),
        Err(_) => {
            host == "localhost"
                || [".localhost", ".local", ".lan", ".home.arpa", ".internal"]
                    .iter()
                    .any(|end| host.ends_with(end))
        }
    }
}

fn checked(kind: ChannelKind, address: Address) -> Result<Address> {
    match address {
        Address::Browser(address) if kind == ChannelKind::Browser => {
            address.checked().map(Address::Browser)
        }
        Address::Url { url } if !matches!(kind, ChannelKind::Email | ChannelKind::Browser) => {
            let url = url.trim();
            let parsed = reqwest::Url::parse(url)
                .map_err(|_| "Enter the full address, starting with https://.")?;
            if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_local(&parsed)) {
                return Err("The address must start with https://.".into());
            }
            let host = parsed.host_str().unwrap_or_default();
            let path = parsed.path();
            let fits = match kind {
                ChannelKind::Slack => {
                    matches!(host, "hooks.slack.com" | "hooks.slack-gov.com") && path.len() > 1
                }
                ChannelKind::Discord => {
                    (host == "discord.com"
                        || host.ends_with(".discord.com")
                        || host == "discordapp.com")
                        && path.starts_with("/api/webhooks/")
                }
                ChannelKind::Ntfy => {
                    let topic = path.trim_matches('/');
                    !topic.is_empty() && !topic.contains('/')
                }
                _ => true,
            };
            if !fits {
                return Err(match kind {
                    ChannelKind::Slack => {
                        "Paste the incoming webhook address from Slack. It starts with https://hooks.slack.com/."
                    }
                    ChannelKind::Discord => {
                        "Paste the webhook address from Discord. It starts with https://discord.com/api/webhooks/."
                    }
                    _ => "Enter the server and one topic, for example https://ntfy.sh/my-topic.",
                }
                .into());
            }
            Ok(Address::Url { url: url.into() })
        }
        Address::Email {
            host,
            port,
            user,
            password,
            from,
            to,
        } if kind == ChannelKind::Email => {
            let host = host.trim().to_string();
            if host.is_empty() || host.contains(['/', ' ', '@']) {
                return Err("Enter the outgoing mail server, for example smtp.example.com.".into());
            }
            let (from, to) = (from.trim().to_string(), to.trim().to_string());
            for mailbox in [&from, &to] {
                if mailbox.parse::<lettre::message::Mailbox>().is_err() {
                    return Err(format!("“{mailbox}” is not an email address."));
                }
            }
            Ok(Address::Email {
                host,
                port,
                user: user.trim().to_string(),
                password,
                from,
                to,
            })
        }
        _ => Err("Enter the address of the service.".into()),
    }
}

#[derive(Default)]
struct Failure {
    text: String,
    /// Another try may work.
    passing: bool,
    /// This address will never work again.
    gone: bool,
    /// The message may have arrived.
    unsure: bool,
}

/// Why no answer came. The error text of the library holds the address.
fn no_answer(error: &reqwest::Error, who: &str) -> Failure {
    let unsure = !error.is_connect();
    Failure {
        text: if unsure {
            format!("{who} did not answer in time. The message may have arrived.")
        } else {
            format!("{who} could not be reached.")
        },
        passing: true,
        unsure,
        ..Failure::default()
    }
}

/// What a service can also answer after it took the message. Some send whoever
/// asks on to another address then.
fn is_unsure(code: u16) -> bool {
    code == 408 || code >= 500 || (300..400).contains(&code)
}

fn payload(kind: ChannelKind, event: &Outgoing) -> Value {
    let Outgoing {
        title,
        body,
        kind: what,
        run_id,
    } = event;
    match kind {
        ChannelKind::Slack => {
            // Slack reads these three as markup.
            let plain = |text: &str| {
                text.replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            };
            json!({"text": format!("*{}*\n{}", plain(title), plain(body))})
        }
        // A workflow name must not call people in a channel. Discord takes
        // 2,000 characters as a message and 4,096 in a box below it. A step
        // sends less than that, so nothing is ever cut.
        ChannelKind::Discord => {
            let content = format!("**{title}**\n{body}");
            let mut message = json!({"allowed_mentions": {"parse": []}});
            if content.encode_utf16().count() <= 2000 {
                message["content"] = content.into();
            } else {
                message["embeds"] = json!([{"title": title, "description": body}]);
            }
            message
        }
        ChannelKind::Teams => json!({
            "type": "message",
            "attachments": [{
                "contentType": "application/vnd.microsoft.card.adaptive",
                "content": {
                    "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
                    "type": "AdaptiveCard",
                    "version": "1.4",
                    "body": [
                        {"type": "TextBlock", "text": title, "weight": "Bolder", "wrap": true},
                        {"type": "TextBlock", "text": body, "wrap": true},
                    ],
                },
            }],
        }),
        ChannelKind::Ntfy => json!({
            "title": title,
            "message": body,
            // Four makes a phone ring; the other events can wait.
            "priority": if matches!(what.as_str(), "approval" | "failure") { 4 } else { 3 },
        }),
        ChannelKind::Webhook | ChannelKind::Email | ChannelKind::Browser => json!({
            "app": "orchevia",
            "event": what,
            "title": title,
            "body": body,
            "runId": run_id,
            "sentAt": chrono::Utc::now().to_rfc3339(),
        }),
    }
}

async fn post(kind: ChannelKind, url: &str, event: &Outgoing) -> std::result::Result<(), Failure> {
    let wrong = || Failure {
        text: "The stored address is not valid. Enter it again.".into(),
        ..Failure::default()
    };
    let mut target = reqwest::Url::parse(url).map_err(|_| wrong())?;
    let mut message = payload(kind, event);
    if kind == ChannelKind::Ntfy {
        // JSON goes to the server itself and names the topic.
        message["topic"] = json!(target.path().trim_matches('/'));
        target.set_path("/");
    }
    let mut client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15));
    if target.scheme() == "http" {
        // A local name must also lead to a local address, and to that one only.
        let host = target.host_str().unwrap_or_default().to_string();
        let port = target.port_or_known_default().unwrap_or(80);
        if host.parse::<std::net::IpAddr>().is_err() && !host.starts_with('[') {
            let found = tokio::net::lookup_host((host.as_str(), port)).await;
            let near: Vec<_> = found
                .map(|all| all.filter(|address| is_near(address.ip())).collect())
                .unwrap_or_default();
            if near.is_empty() {
                return Err(Failure {
                    text: "This name was not found in your own network. Use an https:// address."
                        .into(),
                    passing: true,
                    ..Failure::default()
                });
            }
            client = client.no_proxy().resolve_to_addrs(&host, &near);
        }
    }
    let response = client
        .build()
        .map_err(|_| wrong())?
        .post(target)
        .header("Content-Type", "application/json")
        .header("User-Agent", "Orchevia")
        .body(message.to_string())
        .send()
        .await
        .map_err(|error| no_answer(&error, "The service"))?;
    let status = response.status();
    if status.is_success() {
        return Ok(());
    }
    let code = status.as_u16();
    Err(Failure {
        text: match code {
            400..=404 | 410 => {
                format!("The service refused the message ({code}). Check its address.")
            }
            300..=399 => {
                format!("The service answered with another address ({code}) and did not say whether it took the message.")
            }
            429 => "The service asks for fewer messages.".into(),
            _ => format!("The service answered with an error ({code})."),
        },
        passing: code == 408 || code == 429 || code >= 500,
        unsure: is_unsure(code),
        ..Failure::default()
    })
}

async fn push(
    browser: &crate::push::Subscription,
    event: &Outgoing,
    computer: &str,
) -> std::result::Result<(), Failure> {
    let failure = |text: String| Failure {
        text,
        ..Failure::default()
    };
    let request = browser
        .request(event, computer, chrono::Utc::now().timestamp())
        .map_err(failure)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| failure("Alerts are unavailable on this computer.".into()))?;
    let response = request
        .build(&client)
        .send()
        .await
        .map_err(|error| no_answer(&error, "The browser's push service"))?;
    match response.status().as_u16() {
        200..=299 => Ok(()),
        // The answer of RFC 8030 for a subscription that ended.
        404 | 410 => Err(Failure {
            text: "Alerts are off in this browser. Turn them on again there.".into(),
            gone: true,
            ..Failure::default()
        }),
        code => Err(Failure {
            text: format!("The browser's push service answered with an error ({code})."),
            passing: code == 408 || code == 429 || code >= 500,
            unsure: is_unsure(code),
            ..Failure::default()
        }),
    }
}

async fn mail(address: &Address, event: &Outgoing) -> std::result::Result<(), Failure> {
    use lettre::transport::smtp::authentication::Credentials;
    use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
    let Address::Email {
        host,
        port,
        user,
        password,
        from,
        to,
    } = address
    else {
        return Err(Failure {
            text: "Enter the mail server again.".into(),
            ..Failure::default()
        });
    };
    let lasting = |text: String| Failure {
        text,
        ..Failure::default()
    };
    let mailbox = |text: &str| {
        text.parse::<lettre::message::Mailbox>()
            .map_err(|_| lasting(format!("“{text}” is not an email address.")))
    };
    let message = Message::builder()
        .from(mailbox(from)?)
        .to(mailbox(to)?)
        .subject(format!("Orchevia: {}", event.title))
        .header(lettre::message::header::ContentType::TEXT_PLAIN)
        .body(event.body.clone())
        .map_err(|e| lasting(format!("The email could not be written: {e}")))?;
    // Both are encrypted. A server without it gets no password.
    let builder = if *port == 465 {
        AsyncSmtpTransport::<Tokio1Executor>::relay(host)
    } else {
        AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)
    }
    .map_err(|_| lasting("The mail server's name is not valid.".into()))?;
    let mut builder = builder.port(*port).timeout(Some(Duration::from_secs(20)));
    if !user.is_empty() {
        builder = builder.credentials(Credentials::new(user.clone(), password.clone()));
    }
    builder.build().send(message).await.map_err(|error| {
        let refused = error.is_permanent();
        Failure {
            text: if refused {
                "The mail server refused the message. Check the user name, password and sender. \
                 Many providers need an app password."
                    .into()
            } else {
                "The mail server could not be reached. Check its name and port.".into()
            },
            passing: !refused,
            // Only an answer of the server says that it did not take it.
            unsure: !refused && !error.is_transient() && !error.is_tls(),
            ..Failure::default()
        }
    })?;
    Ok(())
}

#[tauri::command]
pub fn list_alert_channels(alerts: tauri::State<Arc<Alerts>>) -> Result<Vec<Channel>> {
    alerts.list()
}

#[tauri::command]
pub async fn save_alert_channel(
    alerts: tauri::State<'_, Arc<Alerts>>,
    channel: Channel,
    address: Option<Address>,
) -> Result<Channel> {
    if matches!(address, Some(Address::Browser(_))) {
        return Err("Turn on alerts on the phone or browser itself.".into());
    }
    let alerts = Arc::clone(&alerts);
    tokio::task::spawn_blocking(move || alerts.save(channel, address))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_alert_channel(alerts: tauri::State<'_, Arc<Alerts>>, id: String) -> Result<()> {
    let alerts = Arc::clone(&alerts);
    tokio::task::spawn_blocking(move || alerts.remove(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn test_alert_channel(alerts: tauri::State<'_, Arc<Alerts>>, id: String) -> Result<()> {
    alerts.test(&id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[derive(Default)]
    struct Memory(Mutex<HashMap<String, String>>);

    impl Vault for Memory {
        fn read(&self, id: &str) -> Result<Option<String>> {
            Ok(self.0.lock().unwrap().get(id).cloned())
        }
        fn write(&self, id: &str, secret: &str) -> Result<()> {
            self.0.lock().unwrap().insert(id.into(), secret.into());
            Ok(())
        }
        fn remove(&self, id: &str) -> Result<()> {
            self.0.lock().unwrap().remove(id);
            Ok(())
        }
    }

    /// What the list of paired browsers says about every one of them.
    struct Browsers(Mutex<Standing>);
    impl Access for Browsers {
        fn standing<'a>(&'a self, _: &'a str) -> Answer<'a> {
            Box::pin(async { self.0.lock().unwrap().clone() })
        }
    }

    fn alerts() -> (Arc<Memory>, Alerts) {
        let vault = Arc::new(Memory::default());
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let nobody = Arc::new(Browsers(Mutex::new(Standing::Gone)));
        (Arc::clone(&vault), Alerts::new(db, vault, nobody))
    }

    fn channel(kind: ChannelKind) -> Channel {
        Channel {
            id: String::new(),
            kind,
            name: "Mine".into(),
            enabled: true,
            target: String::new(),
            address_id: String::new(),
            last_error: None,
            browser: None,
        }
    }

    fn url(url: &str) -> Address {
        Address::Url { url: url.into() }
    }

    fn event(kind: &str) -> Outgoing {
        Outgoing {
            kind: kind.into(),
            title: "Approval needed".into(),
            body: "Workflow '<Ship> & @everyone' waits for approval.".into(),
            run_id: Some("run-1".into()),
        }
    }

    /// Answers each request with the next status and keeps what it received.
    async fn service(answers: Vec<u16>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let mut requests = Vec::new();
            for status in answers {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut text = String::new();
                loop {
                    let mut buffer = [0u8; 4096];
                    let read = stream.read(&mut buffer).await.unwrap();
                    text.push_str(&String::from_utf8_lossy(&buffer[..read]));
                    let Some((head, body)) = text.split_once("\r\n\r\n") else {
                        continue;
                    };
                    let length: usize = head
                        .lines()
                        .find_map(|line| {
                            let line = line.to_ascii_lowercase();
                            line.strip_prefix("content-length: ")?.trim().parse().ok()
                        })
                        .unwrap();
                    if body.len() >= length {
                        break;
                    }
                }
                requests.push(text);
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
                stream.write_all(reply.as_bytes()).await.unwrap();
            }
            requests
        });
        (address, task)
    }

    #[test]
    fn the_address_stays_out_of_the_database() {
        let (vault, alerts) = alerts();
        let secret = "https://hooks.slack.com/services/T0/B0/secret-part";
        let saved = alerts
            .save(channel(ChannelKind::Slack), Some(url(secret)))
            .unwrap();
        assert_eq!(saved.target, "hooks.slack.com");
        let stored = alerts.db.get_setting(SETTING).unwrap().unwrap();
        assert!(!stored.contains("secret-part"), "{stored}");
        assert!(vault
            .read(&saved.address_id)
            .unwrap()
            .unwrap()
            .contains("secret-part"));

        // A new name keeps the address; the list never needs it again.
        let mut renamed = saved.clone();
        renamed.name = " Team ".into();
        renamed.target = "elsewhere".into();
        let renamed = alerts.save(renamed, None).unwrap();
        assert_eq!(
            (renamed.name.as_str(), renamed.target.as_str()),
            ("Team", "hooks.slack.com")
        );
        let mut other = renamed.clone();
        other.kind = ChannelKind::Discord;
        assert!(alerts.save(other, None).is_err());

        alerts.remove(&saved.id).unwrap();
        assert!(alerts.list().unwrap().is_empty());
        assert!(vault.0.lock().unwrap().is_empty());
        assert!(alerts.save(renamed, None).is_err());
        assert!(alerts.save(channel(ChannelKind::Slack), None).is_err());
    }

    #[test]
    fn accepts_only_an_address_that_fits_the_service() {
        use ChannelKind::{Discord, Email, Ntfy, Slack, Webhook};
        for (kind, address, fits) in [
            (Slack, "https://hooks.slack.com/services/a", true),
            (Slack, "https://hooks.slack-gov.com/services/a", true),
            (Slack, "https://example.com/services/a", false),
            (
                Slack,
                "https://hooks.slack.com.example.com/services/a",
                false,
            ),
            (Slack, "https://hooks.slackers.com/services/a", false),
            (Discord, "https://discord.com/api/webhooks/1/a", true),
            (Discord, "https://discord.com/channels/1", false),
            (Ntfy, "https://ntfy.sh/my-topic", true),
            (Ntfy, "http://192.168.1.4:8080/my-topic", true),
            (Ntfy, "http://nas.local/my-topic", true),
            (Ntfy, "https://ntfy.sh/", false),
            (Ntfy, "http://ntfy.sh/my-topic", false),
            (Webhook, "https://example.com", true),
            (Webhook, "http://example.com/hook", false),
            (Webhook, "http://8.8.8.8/hook", false),
            (Webhook, "ftp://example.com/hook", false),
            (Webhook, "example.com/hook", false),
            (Email, "https://example.com", false),
        ] {
            assert_eq!(checked(kind, url(address)).is_ok(), fits, "{address}");
        }
        let email = |host: &str, to: &str| Address::Email {
            host: host.into(),
            port: 587,
            user: "me".into(),
            password: "secret".into(),
            from: "Orchevia <me@example.com>".into(),
            to: to.into(),
        };
        assert!(checked(Email, email("smtp.example.com", "me@example.com")).is_ok());
        // The list is in the database and in backups: no full address there.
        for to in ["someone@example.com", "Some One <someone@example.com>"] {
            assert_eq!(shown(&email("smtp.example.com", to)), "s…@example.com");
        }
        assert!(checked(Email, email("smtp.example.com", "me")).is_err());
        assert!(checked(Email, email("https://smtp.example.com", "me@example.com")).is_err());
        assert!(checked(Webhook, email("smtp.example.com", "me@example.com")).is_err());
    }

    #[test]
    fn a_workflow_name_is_only_text_in_every_service() {
        let slack = payload(ChannelKind::Slack, &event("approval"));
        assert_eq!(
            slack["text"],
            "*Approval needed*\nWorkflow '&lt;Ship&gt; &amp; @everyone' waits for approval."
        );
        let discord = payload(ChannelKind::Discord, &event("approval"));
        assert_eq!(discord["allowed_mentions"]["parse"], json!([]));
        assert_eq!(
            discord["content"],
            "**Approval needed**\nWorkflow '<Ship> & @everyone' waits for approval."
        );
        let teams = payload(ChannelKind::Teams, &event("approval"));
        let card = &teams["attachments"][0]["content"];
        assert_eq!(card["body"][0]["text"], "Approval needed");
        let webhook = payload(ChannelKind::Webhook, &event("approval"));
        assert_eq!(
            (&webhook["event"], &webhook["runId"]),
            (&json!("approval"), &json!("run-1"))
        );
        assert_eq!(
            payload(ChannelKind::Ntfy, &event("failure"))["priority"],
            json!(4)
        );
        assert_eq!(
            payload(ChannelKind::Ntfy, &event("findings"))["priority"],
            json!(3)
        );
    }

    #[tokio::test]
    async fn tries_again_when_a_service_is_busy_and_says_when_it_refuses() {
        let (_, alerts) = alerts();
        let (address, busy) = service(vec![503, 429, 200]).await;
        let mut topic = channel(ChannelKind::Ntfy);
        topic.name = "Phone".into();
        let topic = alerts
            .save(topic, Some(url(&format!("{address}/my-topic"))))
            .unwrap();
        alerts.deliver(&topic.id, &event("approval")).await;
        let requests = busy.await.unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests[2].starts_with("POST / HTTP/1.1"));
        assert!(requests[2].contains(r#""topic":"my-topic""#));
        assert_eq!(alerts.list().unwrap()[0].last_error, None);

        // A wrong address does not get better, so it is tried once.
        let (address, gone) = service(vec![404]).await;
        alerts
            .save(topic.clone(), Some(url(&format!("{address}/other"))))
            .unwrap();
        alerts.deliver(&topic.id, &event("approval")).await;
        assert_eq!(gone.await.unwrap().len(), 1);
        let error = alerts.list().unwrap()[0].last_error.clone().unwrap();
        assert!(error.contains("404"), "{error}");

        // Nothing is sent to a service that is switched off.
        let mut off = topic.clone();
        off.enabled = false;
        alerts.save(off, None).unwrap();
        alerts.deliver(&topic.id, &event("approval")).await;

        let (address, works) = service(vec![200]).await;
        alerts
            .save(topic.clone(), Some(url(&format!("{address}/other"))))
            .unwrap();
        alerts.test(&topic.id).await.unwrap();
        assert!(works.await.unwrap()[0].contains("Orchevia is connected"));
    }

    /// The longest message that a step can send, to every service.
    #[test]
    fn nothing_of_a_long_message_is_left_out() {
        let end = "This offer ends on Friday.";
        for length in [100, 2_000, 2_500, 3_500] {
            let filler = "a".repeat(length - end.len());
            let long = Outgoing {
                title: "Offer".into(),
                body: format!("{filler}{end}"),
                ..event("message")
            };
            for kind in [
                ChannelKind::Slack,
                ChannelKind::Discord,
                ChannelKind::Teams,
                ChannelKind::Ntfy,
                ChannelKind::Webhook,
            ] {
                let sent = payload(kind, &long);
                assert!(sent.to_string().contains(&long.body), "{kind:?} {length}");
                assert!(sent.to_string().contains("Offer"), "{kind:?} {length}");
                // Discord takes 2,000 characters as a message and 4,096 in a box.
                let content = sent["content"].as_str().unwrap_or_default();
                assert!(content.chars().count() <= 2_000, "{length}");
                if kind == ChannelKind::Discord {
                    assert_eq!(sent["allowed_mentions"]["parse"], json!([]));
                }
            }
        }
    }

    #[tokio::test]
    async fn a_message_is_not_sent_twice_and_says_who_missed_it() {
        let (_, alerts) = alerts();
        let alerts = Arc::new(alerts);
        let message = |to: Option<&str>| Message {
            to: to.map(String::from),
            only: None,
            title: "News".into(),
            body: "Two new orders.".into(),
            run_id: "run-1".into(),
        };
        // It was not taken, so it can be sent again.
        let (address, busy) = service(vec![429, 429, 200]).await;
        let mut team = channel(ChannelKind::Webhook);
        team.name = "Team".into();
        let team = alerts.save(team, Some(url(&address))).unwrap();
        let sent = Arc::clone(&alerts).message(message(None)).await.unwrap();
        assert_eq!((sent.to, sent.missed), (vec!["Team".to_string()], vec![]));
        assert_eq!(busy.await.unwrap().len(), 3);

        // Only those that the approval was about get it, at the same address.
        let known = |address: &str| Some(vec![(team.id.clone(), address.to_string())]);
        for only in [Some(vec![]), known("another")] {
            let to_all = Message {
                only: only.clone(),
                ..message(None)
            };
            let expected: Vec<String> = (only.iter().flatten())
                .map(|_| {
                    "Team did not get it: it was changed or switched off at that moment.".into()
                })
                .collect();
            let left_out = expected.len();
            let sent = Arc::clone(&alerts).message(to_all).await.unwrap();
            assert_eq!((sent.to, sent.missed), (vec![], expected));
            // It surely did not go there, and the record can say so.
            let told = |one: &Receipt| matches!(one.result, Received::No(_)) && one.to == team.id;
            assert!(sent.receipts.iter().all(told));
            assert_eq!(sent.receipts.len(), left_out);
            let to_one = Message {
                only,
                ..message(Some(&team.id))
            };
            let error = Arc::clone(&alerts).message(to_one).await.unwrap_err();
            assert!(error.contains("nothing was sent"), "{error}");
        }
        let (address, taken) = service(vec![200]).await;
        let team = alerts.save(team.clone(), Some(url(&address))).unwrap();
        let to_known = Message {
            only: Some(vec![(team.id.clone(), team.address_id.clone())]),
            ..message(None)
        };
        let sent = Arc::clone(&alerts).message(to_known).await.unwrap();
        assert_eq!(sent.to, vec!["Team".to_string()]);
        assert_eq!(taken.await.unwrap().len(), 1);

        // It may be there already.
        let (address, broken) = service(vec![503]).await;
        alerts.save(team.clone(), Some(url(&address))).unwrap();
        let only = message(Some(&team.id));
        let told = Arc::clone(&alerts).message(only).await.unwrap();
        assert!(told.to.is_empty());
        assert!(
            told.missed[0].starts_with("Team may not have got it"),
            "{told:?}"
        );
        assert!(matches!(told.receipts[0].result, Received::Maybe(_)));
        assert_eq!(broken.await.unwrap().len(), 1);

        // Some take a message and answer with another address.
        for status in [302, 307] {
            let (address, moved) = service(vec![status]).await;
            alerts.save(team.clone(), Some(url(&address))).unwrap();
            let only = message(Some(&team.id));
            let told = Arc::clone(&alerts).message(only).await.unwrap();
            assert!(
                matches!(told.receipts[0].result, Received::Maybe(_)),
                "{status} {told:?}"
            );
            assert_eq!(moved.await.unwrap().len(), 1);
        }

        // It was switched off while the message was on its way.
        let mut off = team.clone();
        off.enabled = false;
        alerts.save(off, None).unwrap();
        let outgoing = event("message");
        let Received::No(problem) = alerts.post_message(&team, &outgoing).await else {
            panic!("nobody was asked");
        };
        assert!(problem.contains("switched off"), "{problem}");
    }

    #[tokio::test]
    async fn a_browser_gets_alerts_only_while_it_has_access() {
        let (vault, mut alerts) = alerts();
        let access = Arc::new(Browsers(Mutex::new(Standing::Later)));
        alerts.access = Arc::clone(&access) as _;
        let (subscription, _) = crate::push::tests::browser("https://fcm.googleapis.com/send/a");
        let saved = alerts
            .subscribe("phone", "Safari on iPhone", subscription.clone())
            .unwrap();
        assert_eq!((saved.enabled, saved.target.as_str()), (true, ""));
        let stored = alerts.db.get_setting(BROWSERS).unwrap().unwrap();
        assert!(!stored.contains("fcm.googleapis.com"), "{stored}");
        // An older version reads the services only, without any browser.
        assert_eq!(alerts.db.get_setting(SETTING).unwrap(), None);
        let service = alerts
            .save(
                channel(ChannelKind::Webhook),
                Some(url("https://example.com")),
            )
            .unwrap();
        let stored = alerts.db.get_setting(SETTING).unwrap().unwrap();
        assert!(!stored.contains("browser\":\"phone"), "{stored}");
        alerts.remove(&service.id).unwrap();
        // Read back from the credential store after a restart.
        alerts.remember(&saved.address_id, None);
        assert!(
            matches!(alerts.address(&saved.address_id).await, Ok(Address::Browser(a)) if a == subscription)
        );
        // A new address replaces the old one.
        alerts
            .subscribe("phone", "Safari on iPhone", subscription.clone())
            .unwrap();
        assert_eq!(alerts.list().unwrap().len(), 1);
        assert_eq!(vault.0.lock().unwrap().len(), 1);
        // Paused access waits. It neither sends nor forgets.
        alerts.deliver(&saved.id, &event("approval")).await;
        let error = alerts.of_browser("phone").unwrap().unwrap().last_error;
        assert!(error.unwrap().contains("paused"));
        alerts.drop_browsers().await;
        assert_eq!(alerts.list().unwrap().len(), 1);
        // Turned off while the credential store was asking: nothing is sent.
        *access.0.lock().unwrap() = Standing::Allowed("pc".into());
        let mut before = alerts.of_browser("phone").unwrap().unwrap();
        before.address_id = "older".into();
        alerts.remember("older", Some(Address::Browser(subscription.clone())));
        assert!(alerts.send(&before, &event("approval")).await.is_ok());
        // A browser that lost its access leaves nothing behind.
        *access.0.lock().unwrap() = Standing::Gone;
        alerts.deliver(&saved.id, &event("approval")).await;
        assert!(alerts.list().unwrap().is_empty());
        assert!(vault.0.lock().unwrap().is_empty());
        alerts
            .subscribe("phone", "Safari on iPhone", subscription.clone())
            .unwrap();
        alerts.drop_browsers().await;
        assert!(alerts.list().unwrap().is_empty());
        // Nobody else can add a browser, or point a service at its address.
        let browser = || Some(Address::Browser(subscription.clone()));
        assert!(alerts
            .save(channel(ChannelKind::Webhook), browser())
            .is_err());
        assert!(alerts
            .save(
                channel(ChannelKind::Browser),
                Some(url("https://example.com"))
            )
            .is_err());
    }

    /// Needs the internet: proves that both kinds of encryption start. It
    /// signs in nowhere and sends nothing.
    #[tokio::test]
    #[ignore]
    async fn mail_servers_accept_the_encrypted_connection() {
        use lettre::{AsyncSmtpTransport, Tokio1Executor};
        for (port, builder) in [
            (
                465,
                AsyncSmtpTransport::<Tokio1Executor>::relay("smtp.gmail.com"),
            ),
            (
                587,
                AsyncSmtpTransport::<Tokio1Executor>::starttls_relay("smtp.gmail.com"),
            ),
        ] {
            let transport: AsyncSmtpTransport<Tokio1Executor> = builder.unwrap().port(port).build();
            assert!(transport.test_connection().await.unwrap(), "{port}");
        }
    }

    #[tokio::test]
    async fn a_restored_list_asks_for_the_address_again() {
        let (vault, alerts) = alerts();
        let saved = alerts
            .save(
                channel(ChannelKind::Webhook),
                Some(url("https://example.com")),
            )
            .unwrap();
        vault.remove(&saved.address_id).unwrap();
        alerts.remember(&saved.address_id, None);
        let error = alerts.test(&saved.id).await.unwrap_err();
        assert!(error.contains("Enter it again"), "{error}");
        assert_eq!(alerts.list().unwrap()[0].last_error, Some(error));
    }

    #[tokio::test]
    async fn a_restored_list_never_sends_to_an_address_entered_later() {
        let (_, alerts) = alerts();
        let (first, _unused) = service(vec![200]).await;
        let saved = alerts
            .save(channel(ChannelKind::Webhook), Some(url(&first)))
            .unwrap();
        let backup = alerts.db.get_setting(SETTING).unwrap().unwrap();
        let (second, _also_unused) = service(vec![200]).await;
        alerts.save(saved.clone(), Some(url(&second))).unwrap();
        alerts.db.set_setting(SETTING, &backup).unwrap();
        alerts.deliver(&saved.id, &event("approval")).await;
        let error = alerts.list().unwrap()[0].last_error.clone().unwrap();
        assert!(error.contains("Enter it again"), "{error}");
    }

    #[tokio::test]
    async fn a_service_that_hangs_does_not_hold_up_the_others() {
        let (_, alerts) = alerts();
        let alerts = Arc::new(alerts);
        // Accepts the connection and never answers.
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let silent_address = format!("http://{}", silent.local_addr().unwrap());
        let (address, works) = service(vec![200, 200]).await;
        let mut lines = Lines::new();
        for to in [&silent_address, &address] {
            alerts
                .save(channel(ChannelKind::Webhook), Some(url(to)))
                .unwrap();
        }
        alerts.distribute(&mut lines, &event("approval"));
        alerts.distribute(&mut lines, &event("failure"));
        let received = tokio::time::timeout(Duration::from_secs(5), works)
            .await
            .expect("not held up")
            .unwrap();
        assert!(received[0].contains("approval") && received[1].contains("failure"));
        assert_eq!(lines.len(), 2);

        // A service that was removed loses its queue with the next alert.
        for channel in alerts.list().unwrap() {
            alerts.remove(&channel.id).unwrap();
        }
        alerts.distribute(&mut lines, &event("approval"));
        assert!(lines.is_empty());
    }

    #[test]
    fn plain_http_stays_in_the_own_network() {
        for (address, near) in [
            ("127.0.0.1", true),
            ("192.168.1.4", true),
            ("169.254.1.1", true),
            ("8.8.8.8", false),
            ("::1", true),
            ("fe80::1", true),
            ("fd00::1", true),
            ("::ffff:10.0.0.1", true),
            ("::ffff:8.8.8.8", false),
            ("2606:4700::1", false),
        ] {
            assert_eq!(is_near(address.parse().unwrap()), near, "{address}");
        }
    }
}
