//! Reading new mails over IMAP, for watchers that start a workflow when a mail
//! arrives (v1.2.0).
//!
//! The mailbox is opened to read only, so nothing in it changes: a mail stays
//! unread. The password is a saved key and goes only to the server that the
//! key allows, always encrypted. Everything the server sends has a limit.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

type Result<T> = std::result::Result<T, String>;

/// One answer of a server without a mail in it. A mail has its own limit.
const MAX_ANSWER: usize = 2 * 1024 * 1024;
/// What is read of a mail when nobody wants its files.
const PART: usize = 512 * 1024;
/// The largest mail whose files are saved. Most services stop at 25 MB, which
/// is a third more on its way.
pub(crate) const MAX_MAIL: usize = 36 * 1024 * 1024;
const MAX_FILES: usize = 20;
const READ_STEP: usize = 16 * 1024;

/// How long the goodbye may take. Nobody waits for it.
const GOODBYE: std::time::Duration = std::time::Duration::from_secs(3);
/// How long saving the files of one mail may take. A network drive that went
/// away can take for ever.
const SAVING: std::time::Duration = std::time::Duration::from_secs(60);

/// Endings of programs, scripts, installers, shortcuts, disk images, settings
/// and documents with macros: opening one can start something. Most mail
/// services refuse the same ones.
const PROGRAMS: &[&str] = &[
    "accda",
    "accde",
    "accdr",
    "action",
    "ade",
    "adp",
    "apk",
    "app",
    "appimage",
    "application",
    "applescript",
    "appref-ms",
    "appx",
    "appxbundle",
    "asp",
    "aspx",
    "bash",
    "bat",
    "bin",
    "cab",
    "chm",
    "class",
    "cmd",
    "com",
    "command",
    "cpl",
    "csh",
    "deb",
    "desktop",
    "diagcab",
    "dll",
    "dmg",
    "docm",
    "dotm",
    "dylib",
    "elf",
    "ex",
    "ex_",
    "exe",
    "fish",
    "flatpakref",
    "gadget",
    "hlp",
    "hta",
    "img",
    "inf",
    "ins",
    "iso",
    "isp",
    "jar",
    "jnlp",
    "js",
    "jse",
    "ksh",
    "lib",
    "library-ms",
    "lnk",
    "lua",
    "mde",
    "mjs",
    "msc",
    "msh",
    "msi",
    "msix",
    "msixbundle",
    "msp",
    "mst",
    "msu",
    "nsh",
    "osd",
    "phar",
    "php",
    "pif",
    "pkg",
    "pl",
    "potm",
    "ppam",
    "ppsm",
    "pptm",
    "prg",
    "ps1",
    "ps1xml",
    "ps2",
    "psc1",
    "psd1",
    "psm1",
    "py",
    "pyc",
    "pyo",
    "pyw",
    "pyz",
    "pyzw",
    "rb",
    "reg",
    "rgs",
    "rpm",
    "run",
    "scf",
    "scpt",
    "scptd",
    "scr",
    "sct",
    "search-ms",
    "service",
    "settingcontent-ms",
    "sh",
    "shb",
    "shs",
    "sldm",
    "snap",
    "so",
    "sys",
    "terminal",
    "theme",
    "themepack",
    "tool",
    "udl",
    "url",
    "vb",
    "vbe",
    "vbs",
    "vhd",
    "vhdx",
    "vsto",
    "vxd",
    "webloc",
    "website",
    "workflow",
    "ws",
    "wsc",
    "wsf",
    "wsh",
    "xbap",
    "xlam",
    "xll",
    "xlsm",
    "xltm",
    "xnk",
    "zsh",
];

/// Where the mails are. The password is a saved key.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Mailbox {
    /// The server for incoming mail, such as `imap.gmail.com`.
    pub host: String,
    pub user: String,
    pub key: String,
    /// The folder in the mailbox; empty is the inbox. For Outlook its id.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub folder: String,
    /// A connected Outlook mailbox (`outlook.rs`) instead of a server, an
    /// address and a password.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub account: String,
    /// How the person knows an Outlook folder.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub folder_name: String,
}

impl Mailbox {
    /// The same folder of the same mailbox, whatever Outlook calls it now.
    pub(crate) fn same_place(&self, other: &Self) -> bool {
        self.host == other.host
            && self.user == other.user
            && self.key == other.key
            && self.account == other.account
            && self.folder == other.folder
    }

    pub fn normalize(&mut self) {
        for text in [
            &mut self.host,
            &mut self.user,
            &mut self.key,
            &mut self.folder,
            &mut self.account,
            &mut self.folder_name,
        ] {
            *text = text.trim().to_string();
        }
        if self.is_outlook() {
            for text in [&mut self.host, &mut self.user, &mut self.key] {
                text.clear();
            }
        } else {
            self.folder_name.clear();
        }
        if let Ok(host) = crate::keys::clean_host(&self.host) {
            self.host = host;
        }
        if self.folder.eq_ignore_ascii_case("inbox") {
            self.folder.clear();
        }
    }

    /// Whether it is a connected Outlook mailbox.
    pub fn is_outlook(&self) -> bool {
        !self.account.trim().is_empty()
    }

    /// Mirrors `mailboxProblems` in `src/lib/watch.ts`.
    pub fn problems(&self) -> Vec<String> {
        let mut problems = Vec::new();
        if self.is_outlook() {
            let id = |text: &str| text.is_empty() || crate::outlook::is_id(text);
            if !id(self.account.trim()) || !id(self.folder.trim()) {
                problems.push("Choose the mailbox and its folder again.".into());
            }
            return problems;
        }
        let host = self.host.trim();
        if host.is_empty() {
            problems.push("Enter the server for incoming mail, such as imap.gmail.com.".into());
        } else if host.starts_with('*') || crate::keys::clean_host(host).is_err() {
            problems.push(format!(
                "'{host}' is not a mail server. Write a name such as imap.gmail.com."
            ));
        }
        if self.user.trim().is_empty() {
            problems.push("Enter your email address.".into());
        }
        if self.key.trim().is_empty() {
            problems.push("Choose the key that holds the password of this mailbox.".into());
        }
        let odd = |text: &str| text.len() > 320 || text.chars().any(char::is_control);
        if odd(&self.user) || odd(&self.folder) {
            problems.push("The email address or the folder is not valid.".into());
        }
        problems
    }

    fn folder(&self) -> &str {
        if self.folder.is_empty() {
            "INBOX"
        } else {
            &self.folder
        }
    }
}

/// Where a mailbox stands: mails get rising numbers for as long as `validity`
/// stays the same.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub validity: u32,
    /// The number that the next mail gets.
    pub next: u32,
    /// How many mails there are.
    pub count: u32,
}

/// What a list shows of a mail.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Head {
    pub uid: u32,
    pub from: String,
    #[serde(default)]
    pub address: String,
    pub subject: String,
    /// When the server got it.
    #[serde(default)]
    pub at: String,
}

/// What a mail server knows about a mail beside its head.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Signs {
    pub uid: u32,
    pub answered: bool,
    pub attached: bool,
}

/// What says which mail answers which.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Thread {
    pub uid: u32,
    /// The id that its writer gave it, without `<` and `>`.
    pub id: String,
    /// The ids of the mails that it answers.
    pub answers: Vec<String>,
    pub to: Vec<String>,
    pub subject: String,
    pub at: String,
}

#[derive(Debug, Default)]
pub struct Mail {
    pub from: String,
    pub address: String,
    pub subject: String,
    pub text: String,
    pub files: Vec<(String, Vec<u8>)>,
    /// Names of files that are not saved, with the reason.
    pub left_out: Vec<String>,
}

pub struct Session<S> {
    stream: S,
    held: Vec<u8>,
    tag: u32,
    /// What no message of the server may repeat.
    secrets: Vec<String>,
}

/// One line of an answer. A text in it that has its own length follows as is.
#[derive(Debug, Default)]
struct Line {
    text: String,
    long: Vec<Vec<u8>>,
}

pub trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}

pub type Open = Session<Box<dyn Stream>>;

/// Sign in and open the folder to read.
pub async fn open(mailbox: &Mailbox) -> Result<(Open, Place)> {
    if let Some(problem) = mailbox.problems().into_iter().next() {
        return Err(problem);
    }
    let name = mailbox.key.clone();
    let key = tokio::task::spawn_blocking(move || crate::keys::read(&name))
        .await
        .map_err(|_| crate::keys::NO_ANSWER.to_string())??;
    let host = mailbox.host.as_str();
    if !crate::keys::may_go_to(&key.hosts, host) {
        return Err(format!(
            "The key '{}' may not go to {host}. Add this address to the key in Settings under Keys.",
            mailbox.key
        ));
    }
    let mut session = Session::new(dial(host).await?);
    let place = session.begin(mailbox, &key.value).await?;
    Ok((session, place))
}

/// Whether a mail server answers. Nobody signs in, and nothing is asked.
pub(crate) async fn answers(host: &str) -> Result<()> {
    dial(host).await.map(drop)
}

async fn dial(host: &str) -> Result<Box<dyn Stream>> {
    #[cfg(test)]
    if let Some(port) = tests::port_of(host) {
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await;
        return Ok(Box::new(tcp.map_err(lost)?));
    }
    let no_answer = |_| format!("{host} does not answer. Check the server and your connection.");
    let tcp = tokio::net::TcpStream::connect((host, 993))
        .await
        .map_err(no_answer)?;
    encrypted(host, tcp).await
}

/// A connection that stays open, to a service with messages. `plain`: a
/// stand-in on this computer.
pub(crate) async fn open_stream(host: &str, port: u16, plain: bool) -> Result<Box<dyn Stream>> {
    let tcp = tokio::net::TcpStream::connect((host, port));
    let tcp = tokio::time::timeout(std::time::Duration::from_secs(20), tcp).await;
    let tcp = tcp.ok().and_then(std::result::Result::ok);
    let tcp = tcp.ok_or_else(|| format!("{host} does not answer. Check your connection."))?;
    if plain && cfg!(test) {
        return Ok(Box::new(tcp));
    }
    encrypted(host, tcp).await
}

async fn encrypted(host: &str, tcp: tokio::net::TcpStream) -> Result<Box<dyn Stream>> {
    let name = rustls::pki_types::ServerName::try_from(host.to_string())
        .map_err(|_| format!("'{host}' is not a mail server."))?;
    let stream = tls()?.connect(name, tcp).await.map_err(|error| {
        format!("The connection to {host} is not safe, so nothing was sent: {error}")
    })?;
    Ok(Box::new(stream))
}

fn tls() -> Result<tokio_rustls::TlsConnector> {
    use rustls_platform_verifier::BuilderVerifierExt;
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .and_then(BuilderVerifierExt::with_platform_verifier)
        .map_err(|error| format!("A safe connection is not possible: {error}"))?
        .with_no_client_auth();
    Ok(Arc::new(config).into())
}

impl<S: AsyncRead + AsyncWrite + Unpin> Session<S> {
    pub fn new(stream: S) -> Self {
        Self {
            stream,
            held: Vec::new(),
            tag: 0,
            secrets: Vec::new(),
        }
    }

    pub async fn begin(&mut self, mailbox: &Mailbox, password: &str) -> Result<Place> {
        self.secrets = vec![password.to_string()];
        let greeting = self.line(&mut 0, MAX_ANSWER).await?;
        let greeting = greeting.text.to_ascii_uppercase();
        if !greeting.starts_with("* OK") {
            return Err(format!("{} takes no connections now.", mailbox.host));
        }
        let closed = |text: &str| {
            text.split([' ', '[', ']'])
                .any(|word| word.eq_ignore_ascii_case("LOGINDISABLED"))
        };
        let told = greeting.contains("[CAPABILITY ");
        if closed(&greeting)
            || (!told
                && self
                    .ask(&[Part::Raw("CAPABILITY")], MAX_ANSWER)
                    .await?
                    .iter()
                    .any(|line| closed(&line.text)))
        {
            return Err(format!(
                "{} lets no program sign in with a password. Forward these mails to a mailbox that does, such as Gmail or iCloud, and choose that one here.",
                mailbox.host
            ));
        }
        self.ask(&[Part::Raw("LOGIN "), Part::Text(&mailbox.user), Part::Raw(" "), Part::Text(password)], MAX_ANSWER)
            .await
            .map_err(|answer| {
                format!(
                    "{} refused the sign-in. Most services need an app password instead of your own one. It said: {answer}",
                    mailbox.host
                )
            })?;
        let folder = utf7(mailbox.folder());
        let lines = self
            .ask(&[Part::Raw("EXAMINE "), Part::Text(&folder)], MAX_ANSWER)
            .await
            .map_err(|answer| {
                format!(
                    "The folder '{}' cannot be opened: {answer}",
                    mailbox.folder()
                )
            })?;
        let number = |name: &str| {
            lines
                .iter()
                .find_map(|line| after(&line.text, name)?.parse::<u32>().ok())
        };
        let validity = number("UIDVALIDITY ").unwrap_or(0);
        let count = lines
            .iter()
            .find_map(|line| {
                let (count, word) = line.text.strip_prefix("* ")?.split_once(' ')?;
                let exists = word.trim().eq_ignore_ascii_case("EXISTS");
                exists.then(|| count.parse::<u32>().ok())?
            })
            .unwrap_or(0);
        let mut place = Place {
            validity,
            next: 1,
            count,
        };
        place.next = match number("UIDNEXT ") {
            Some(next) => next,
            // Old servers do not say it.
            None => self
                .newest(place, 1)
                .await?
                .last()
                .map_or(1, |last| last.saturating_add(1)),
        };
        Ok(place)
    }

    /// The numbers of the last `wanted` mails, rising. The numbers have gaps
    /// where mails were deleted, so these are counted from the end.
    pub async fn newest(&mut self, place: Place, wanted: u32) -> Result<Vec<u32>> {
        if place.count == 0 {
            return Ok(Vec::new());
        }
        let first = place.count.saturating_sub(wanted.saturating_sub(1)).max(1);
        self.search(&format!("{first}:*")).await
    }

    /// The numbers of the mails from `first` on, rising.
    pub async fn numbers(&mut self, first: u32) -> Result<Vec<u32>> {
        let mut found = self.search(&format!("UID {first}:*")).await?;
        // `9:*` also names the last mail when it is older than 9.
        found.retain(|number| *number >= first);
        Ok(found)
    }

    /// The numbers of the mails that came on this day or later, rising. A day
    /// begins where the server is, so a few can be older.
    pub(crate) async fn since(&mut self, day: chrono::NaiveDate) -> Result<Vec<u32>> {
        // The names of the months are always English here.
        let day = day.format("%-d-%b-%Y");
        self.search(&format!("SINCE {day}")).await
    }

    async fn search(&mut self, what: &str) -> Result<Vec<u32>> {
        let lines = self
            .ask(&[Part::Raw(&format!("UID SEARCH {what}"))], MAX_ANSWER)
            .await?;
        let mut found: Vec<u32> = lines
            .iter()
            .filter_map(|line| after(&line.text, "* SEARCH"))
            .flat_map(str::split_whitespace)
            .filter_map(|number| number.parse().ok())
            .collect();
        found.sort_unstable();
        found.dedup();
        Ok(found)
    }

    /// Sender and subject, in the order of `numbers`.
    pub async fn heads(&mut self, numbers: &[u32]) -> Result<Vec<Head>> {
        if numbers.is_empty() {
            return Ok(Vec::new());
        }
        let list: Vec<String> = numbers.iter().map(u32::to_string).collect();
        let lines = self
            .ask(
                &[Part::Raw(&format!(
                    "UID FETCH {} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT)])",
                    list.join(",")
                ))],
                MAX_ANSWER,
            )
            .await?;
        let mut heads: Vec<Head> = lines
            .iter()
            .filter_map(|line| {
                let uid = after(&line.text, "UID ")?.parse().ok()?;
                let mail = read(line.long.first()?);
                // Many of them are kept while they wait for their run.
                let short = |text: String| text.chars().take(300).collect();
                Some(Head {
                    uid,
                    from: short(mail.from),
                    address: short(mail.address),
                    subject: short(mail.subject),
                    at: received(&line.text),
                })
            })
            .filter(|head| numbers.contains(&head.uid))
            .collect();
        heads.sort_by_key(|head| head.uid);
        heads.dedup_by_key(|head| head.uid);
        Ok(heads)
    }

    /// Which mails these answer. Their words are not read.
    pub(crate) async fn threads(&mut self, numbers: &[u32]) -> Result<Vec<Thread>> {
        if numbers.is_empty() {
            return Ok(Vec::new());
        }
        let list: Vec<String> = numbers.iter().map(u32::to_string).collect();
        let lines = self
            .ask(
                &[Part::Raw(&format!(
                    "UID FETCH {} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES TO SUBJECT)])",
                    list.join(",")
                ))],
                MAX_ANSWER,
            )
            .await?;
        let mut found: Vec<Thread> = lines
            .iter()
            .filter_map(|line| {
                let uid = after(&line.text, "UID ")?.parse().ok()?;
                Some(thread(uid, received(&line.text), line.long.first()?))
            })
            .filter(|one| numbers.contains(&one.uid))
            .collect();
        found.sort_by_key(|one| one.uid);
        found.dedup_by_key(|one| one.uid);
        Ok(found)
    }

    /// Whether these were answered, and whether files hang on them. No word of
    /// them is read.
    pub(crate) async fn signs(&mut self, numbers: &[u32]) -> Result<Vec<Signs>> {
        if numbers.is_empty() {
            return Ok(Vec::new());
        }
        let list: Vec<String> = numbers.iter().map(u32::to_string).collect();
        let ask = format!("UID FETCH {} (UID FLAGS BODYSTRUCTURE)", list.join(","));
        let lines = self.ask(&[Part::Raw(&ask)], MAX_ANSWER).await?;
        let mut found: Vec<Signs> = lines
            .iter()
            .filter_map(|line| {
                let uid = after(&line.text, "UID ")?.parse().ok()?;
                let text = line.text.to_ascii_lowercase();
                Some(Signs {
                    uid,
                    answered: text.contains("\\answered"),
                    // How the structure names a part that is a file.
                    attached: text.contains("(\"attachment\""),
                })
            })
            .filter(|one| numbers.contains(&one.uid))
            .collect();
        found.sort_by_key(|one| one.uid);
        found.dedup_by_key(|one| one.uid);
        Ok(found)
    }

    /// `None` when the mail is not there any more.
    pub async fn mail(&mut self, uid: u32, files: bool) -> Result<Option<Mail>> {
        let size = self
            .ask(
                &[Part::Raw(&format!("UID FETCH {uid} (UID RFC822.SIZE)"))],
                MAX_ANSWER,
            )
            .await?
            .iter()
            .find_map(|line| after(&line.text, "RFC822.SIZE ")?.parse::<usize>().ok());
        let Some(size) = size else {
            return Ok(None);
        };
        let whole = size <= PART || (files && size <= MAX_MAIL);
        let part = if whole {
            "BODY.PEEK[]".to_string()
        } else {
            format!("BODY.PEEK[]<0.{PART}>")
        };
        let limit = if whole {
            MAX_MAIL + MAX_ANSWER
        } else {
            MAX_ANSWER
        };
        let lines = self
            .ask(
                &[Part::Raw(&format!("UID FETCH {uid} (UID {part})"))],
                limit,
            )
            .await?;
        let Some(raw) = lines.iter().find_map(|line| line.long.first()) else {
            return Ok(None);
        };
        let mut mail = read(raw);
        if !whole {
            // The last file ends somewhere in the middle.
            mail.files.clear();
            if files {
                mail.left_out
                    .push("the files of this mail (they are too large)".into());
            }
        }
        Ok(Some(mail))
    }

    pub async fn end(mut self) {
        let goodbye = self.ask(&[Part::Raw("LOGOUT")], MAX_ANSWER);
        let _ = tokio::time::timeout(GOODBYE, goodbye).await;
    }

    /// Send a command and read up to its answer. An error is what the server
    /// says.
    async fn ask(&mut self, parts: &[Part<'_>], limit: usize) -> Result<Vec<Line>> {
        self.tag += 1;
        let tag = format!("a{}", self.tag);
        let mut total = 0;
        let mut out = format!("{tag} ");
        for part in parts {
            match part {
                Part::Raw(text) => out.push_str(text),
                // With its length in front, any text is only a text.
                Part::Text(text) => {
                    out.push_str(&format!("{{{}}}\r\n", text.len()));
                    self.write(&out).await?;
                    out = (*text).to_string();
                    loop {
                        let line = self.line(&mut total, limit).await?;
                        if line.text.starts_with('+') {
                            break;
                        }
                        if let Some(answer) = line.text.strip_prefix(&format!("{tag} ")) {
                            return Err(self.said(answer));
                        }
                    }
                }
            }
        }
        out.push_str("\r\n");
        self.write(&out).await?;
        let mut lines = Vec::new();
        loop {
            let line = self.line(&mut total, limit).await?;
            if let Some(answer) = line.text.strip_prefix(&format!("{tag} ")) {
                let fine = answer
                    .get(..2)
                    .is_some_and(|word| word.eq_ignore_ascii_case("ok"));
                return if fine {
                    Ok(lines)
                } else {
                    Err(self.said(answer))
                };
            }
            lines.push(line);
        }
    }

    /// `NO [AUTHENTICATIONFAILED] Invalid credentials` as a person reads it.
    /// A password in it goes first: a cut could leave half of it.
    fn said(&self, answer: &str) -> String {
        let answer = crate::keys::hide(answer, &self.secrets);
        let text = answer
            .split_once(' ')
            .map_or(answer.as_str(), |(_, rest)| rest)
            .trim();
        let text = match text.strip_prefix('[').and_then(|rest| rest.split_once(']')) {
            Some((_, rest)) if !rest.trim().is_empty() => rest.trim(),
            _ => text,
        };
        let shown: String = text.chars().filter(|c| !c.is_control()).collect();
        crate::keys::hide(&shown, &self.secrets)
            .chars()
            .take(300)
            .collect()
    }

    async fn write(&mut self, text: &str) -> Result<()> {
        let sent = async {
            self.stream.write_all(text.as_bytes()).await?;
            self.stream.flush().await
        };
        sent.await.map_err(lost)
    }

    async fn line(&mut self, total: &mut usize, limit: usize) -> Result<Line> {
        let mut line = Line::default();
        loop {
            let end = loop {
                if let Some(at) = self.held.iter().position(|byte| *byte == b'\n') {
                    break at + 1;
                }
                self.more(total, limit).await?;
            };
            let part: Vec<u8> = self.held.drain(..end).collect();
            let part = String::from_utf8_lossy(&part);
            let part = part.trim_end_matches(['\r', '\n']);
            line.text.push_str(part);
            let length = part
                .strip_suffix('}')
                .and_then(|rest| rest.rsplit_once('{'))
                .and_then(|(_, number)| number.trim_end_matches('+').parse::<usize>().ok());
            let Some(length) = length else {
                return Ok(line);
            };
            if length > limit {
                return Err(TOO_LONG.into());
            }
            while self.held.len() < length {
                self.more(total, limit).await?;
            }
            line.long.push(self.held.drain(..length).collect());
        }
    }

    async fn more(&mut self, total: &mut usize, limit: usize) -> Result<()> {
        // Straight into the list: an array here would sit in every task that
        // reads mails, up to the check that started it.
        self.held.reserve(READ_STEP);
        let count = self.stream.read_buf(&mut self.held).await.map_err(lost)?;
        if count == 0 {
            return Err("The mail server ended the connection.".into());
        }
        *total += count;
        if *total > limit {
            return Err(TOO_LONG.into());
        }
        Ok(())
    }
}

const TOO_LONG: &str = "The mail server sent more than Orchevia reads.";

enum Part<'a> {
    Raw(&'a str),
    Text(&'a str),
}

fn lost(error: std::io::Error) -> String {
    format!("The connection to the mail server was lost: {error}")
}

/// `INTERNALDATE "17-Jul-2026 02:44:25 -0700"` as every other time here.
fn received(text: &str) -> String {
    let date = after(text, "INTERNALDATE")
        .and_then(|rest| rest.split('"').nth(1))
        .and_then(|date| {
            chrono::DateTime::parse_from_str(date.trim(), "%d-%b-%Y %H:%M:%S %z").ok()
        });
    date.map_or_else(String::new, |date| {
        date.with_timezone(&chrono::Utc).to_rfc3339()
    })
}

/// The word that follows `name`.
fn after<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let at = text.to_ascii_uppercase().find(name)?;
    let rest = &text[at + name.len()..];
    if name.ends_with(' ') {
        rest.split([' ', ')', ']']).next()
    } else {
        Some(rest)
    }
}

/// Names of folders in the encoding of IMAP (RFC 3501, 5.1.3).
fn utf7(name: &str) -> String {
    let mut out = String::new();
    let mut other: Vec<u8> = Vec::new();
    let close = |other: &mut Vec<u8>, out: &mut String| {
        if !other.is_empty() {
            let text = crate::web_request::base64(other);
            out.push('&');
            out.push_str(&text.trim_end_matches('=').replace('/', ","));
            out.push('-');
            other.clear();
        }
    };
    for c in name.chars() {
        if (' '..='~').contains(&c) {
            close(&mut other, &mut out);
            out.push(c);
            if c == '&' {
                out.push('-');
            }
        } else {
            for unit in c.encode_utf16(&mut [0; 2]) {
                other.extend(unit.to_be_bytes());
            }
        }
    }
    close(&mut other, &mut out);
    out
}

/// Read a mail as a person sees it.
pub fn read(raw: &[u8]) -> Mail {
    use mail_parser::{MessageParser, PartKind, PartRole};
    let Some(message) = MessageParser::default().parse(raw) else {
        return Mail::default();
    };
    let mut mail = Mail::default();
    if let Some(sender) = message.from().and_then(|from| from.first()) {
        mail.address = sender.address().unwrap_or_default().to_string();
        mail.from = match sender.name().map(str::trim) {
            Some(name) if !name.is_empty() => format!("{name} ({})", mail.address),
            _ => mail.address.clone(),
        };
    }
    mail.subject = message.subject().unwrap_or_default().trim().to_string();
    for part in message.root().text_body() {
        let text = part.text().unwrap_or_default();
        let text = match part.kind() {
            PartKind::Text => text.replace("\r\n", "\n"),
            PartKind::Html => crate::web_text::page(&text, None),
            _ => continue,
        };
        if !mail.text.is_empty() {
            mail.text.push_str("\n\n");
        }
        mail.text.push_str(text.trim());
    }
    let shown: Vec<String> = (message.root().parts())
        .filter(|part| matches!(part.kind(), PartKind::Html))
        .filter_map(|part| part.text())
        .flat_map(|html| shown(&html))
        .collect();
    for part in message.root().parts() {
        // A picture that a phone puts between the words is in the list of the
        // words, not in the one of the files.
        let is_file = part.is_attachment() || part.role() == PartRole::MediaBody;
        // Logos and pictures that the text shows belong to it.
        let is_shown = is_picture(&part) && (part.content_id()).is_some_and(|id| shows(&shown, id));
        if !is_file || is_shown {
            continue;
        }
        let Some(name) = (part.attachment_name().map(str::to_string)).or_else(|| unnamed(&part))
        else {
            continue;
        };
        match takes(&name, mail.files.len()) {
            Ok(name) => mail.files.push((name, part.decoded().into_owned())),
            Err(problem) => mail.left_out.push(problem),
        }
    }
    mail
}

fn is_picture(part: &mail_parser::MessagePart<'_>) -> bool {
    part.content_type()
        .is_some_and(|kind| kind.ctype().eq_ignore_ascii_case("image"))
}

/// A name for a picture or a PDF that was sent without one.
fn unnamed(part: &mail_parser::MessagePart<'_>) -> Option<String> {
    let kind = part.content_type()?;
    let ending = kind.subtype()?.to_ascii_lowercase();
    match (is_picture(part), ending.as_str()) {
        (true, "jpeg") => Some("picture.jpg".into()),
        (true, "png" | "gif" | "webp" | "heic" | "tiff") => Some(format!("picture.{ending}")),
        (false, "pdf") => Some("file.pdf".into()),
        _ => None,
    }
}

/// The parts of a mail that its page shows, by their `Content-ID`:
/// `<img src="cid:logo@example">`.
pub(crate) fn shown(html: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find("cid:").or_else(|| rest.find("CID:")) {
        rest = rest.get(at + 4..).unwrap_or_default();
        let ends = |c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | ')');
        let id = rest.split(ends).next().unwrap_or_default();
        let id = id.trim_end_matches("&quot;").replace("&amp;", "&");
        found.push(crate::workflow::percent_decode(&id).unwrap_or(id));
    }
    found
}

/// Whether the part with this `Content-ID` is one of the [`shown`] ones.
pub(crate) fn shows(shown: &[String], id: &str) -> bool {
    let id = id.trim().trim_start_matches('<').trim_end_matches('>');
    !id.is_empty() && shown.iter().any(|one| one.eq_ignore_ascii_case(id))
}

fn thread(uid: u32, at: String, raw: &[u8]) -> Thread {
    let mut found = Thread {
        uid,
        at,
        ..Thread::default()
    };
    let Some(message) = mail_parser::MessageParser::default().parse(raw) else {
        return found;
    };
    // Some mail names hundreds of earlier ones. The last ones are the nearest.
    let ids = |list: Option<mail_parser::TextList<'_>>| -> Vec<String> {
        let all = list.iter().flat_map(|list| list.iter());
        let all: Vec<String> = all.map(|id| id.chars().take(300).collect()).collect();
        all[all.len().saturating_sub(50)..].to_vec()
    };
    found.id = (message.message_id().unwrap_or_default().chars())
        .take(300)
        .collect();
    found.answers = ids(message.in_reply_to());
    for id in ids(message.references()) {
        if !found.answers.contains(&id) {
            found.answers.push(id);
        }
    }
    found.subject = message.subject().unwrap_or_default().trim().to_string();
    let to = message.to().into_iter().flat_map(|all| all.mailboxes());
    found.to = to
        .filter_map(|one| one.address())
        .take(20)
        .map(str::to_string)
        .collect();
    found
}

/// The safe name of a sent file, or why it is left out. `before` counts the
/// files of this mail that were taken.
pub(crate) fn takes(name: &str, before: usize) -> Result<String> {
    let name = file_name(name);
    let ending = Path::new(&name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if PROGRAMS.contains(&ending.as_str()) {
        Err(format!("{name} (it can start a program)"))
    } else if before >= MAX_FILES {
        Err(format!("{name} (too many files)"))
    } else {
        Ok(name)
    }
}

/// The name of a sent file, safe for every system and as a workflow input.
pub fn file_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    // A long name loses letters, never its ending.
    let last = match last.rsplit_once('.') {
        Some((stem, ending)) if ending.len() <= 12 => {
            format!("{}.{ending}", crate::watch::plain_line(stem, 100))
        }
        _ => last.to_string(),
    };
    let clean: String = crate::watch::plain_line(&last, 120)
        .chars()
        .map(|c| if matches!(c, ':' | '%' | '/') { '_' } else { c })
        .collect();
    let clean = clean.trim_matches(['.', ' ', '–']).to_string();
    if clean.is_empty() || crate::paths::unusable_on_windows(&clean) {
        format!("file {clean}").trim().to_string()
    } else {
        clean
    }
}

/// What became of the files of a mail.
#[derive(Debug, Default)]
pub struct Saved {
    pub paths: Vec<PathBuf>,
    /// Names of files that this folder does not take, with the reason.
    pub left_out: Vec<String>,
}

impl Saved {
    pub fn remove(&self) {
        for path in &self.paths {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Save the files of a mail without holding up anything else. An error is
/// one of the folder, so the mail waits for it. A single file that cannot be
/// saved is left out.
pub async fn save_all(folder: &Path, files: Vec<(String, Vec<u8>)>) -> Result<Saved> {
    use std::sync::atomic::{AtomicBool, Ordering};
    if files.is_empty() {
        return Ok(Saved::default());
    }
    let given_up = Arc::new(AtomicBool::new(false));
    let (own, stop) = (folder.to_path_buf(), Arc::clone(&given_up));
    let work = tokio::task::spawn_blocking(move || {
        let mut saved = Saved::default();
        if !own.is_dir() {
            return Err(format!("Folder not found: {}", own.display()));
        }
        for (name, bytes) in &files {
            let done = save(&own, name, bytes);
            if let Ok(path) = &done {
                saved.paths.push(path.clone());
            }
            // Nobody knows about these files any more.
            if stop.load(Ordering::SeqCst) {
                saved.remove();
                return Err(String::new());
            }
            match done {
                Ok(_) => {}
                Err(Unsaved::Folder(problem)) => {
                    saved.remove();
                    return Err(problem);
                }
                Err(Unsaved::File(problem)) => saved.left_out.push(problem),
            }
        }
        Ok(saved)
    });
    match tokio::time::timeout(SAVING, work).await {
        Ok(done) => done.map_err(|_| "The files of a mail could not be saved.".to_string())?,
        Err(_) => {
            given_up.store(true, Ordering::SeqCst);
            Err(format!(
                "The folder {} does not answer. Check the drive that it is on.",
                folder.display()
            ))
        }
    }
}

/// Why a file was not saved.
#[derive(Debug, PartialEq, Eq)]
pub enum Unsaved {
    /// No file can be saved there now.
    Folder(String),
    /// Only this one cannot.
    File(String),
}

impl Unsaved {
    fn new(folder: &Path, name: &str, error: &std::io::Error) -> Self {
        use std::io::ErrorKind;
        let folder = match error.kind() {
            ErrorKind::StorageFull
            | ErrorKind::QuotaExceeded
            | ErrorKind::ReadOnlyFilesystem
            | ErrorKind::TimedOut => true,
            // A virus scanner also refuses a single file this way.
            ErrorKind::NotFound | ErrorKind::PermissionDenied => !takes_files(folder),
            _ => false,
        };
        if folder {
            Self::Folder(format!("The file '{name}' cannot be saved: {error}"))
        } else {
            Self::File(format!("{name} ({error})"))
        }
    }
}

/// Whether an empty file can be made there, and taken away again.
fn takes_files(folder: &Path) -> bool {
    let path = folder.join(format!(".orchevia-{}", uuid::Uuid::new_v4().simple()));
    let made = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .is_ok();
    made && std::fs::remove_file(&path).is_ok()
}

/// Save a file under its name, or the next free one. It never replaces a file.
pub fn save(folder: &Path, name: &str, bytes: &[u8]) -> std::result::Result<PathBuf, Unsaved> {
    use std::io::Write;
    let (stem, ending) = match name.rsplit_once('.') {
        Some((stem, ending)) if !stem.is_empty() => (stem, format!(".{ending}")),
        _ => (name, String::new()),
    };
    for number in 1..1000 {
        let path = folder.join(if number == 1 {
            name.to_string()
        } else {
            format!("{stem} ({number}){ending}")
        });
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path);
        match file {
            Ok(mut file) => {
                return match file.write_all(bytes).and_then(|()| file.sync_all()) {
                    Ok(()) => Ok(path),
                    Err(error) => {
                        drop(file);
                        let _ = std::fs::remove_file(&path);
                        Err(Unsaved::new(folder, name, &error))
                    }
                };
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(Unsaved::new(folder, name, &error)),
        }
    }
    Err(Unsaved::File(format!(
        "{name} (there are too many files with this name)"
    )))
}

#[cfg(test)]
#[path = "mailbox_tests.rs"]
pub(crate) mod tests;
