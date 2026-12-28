use super::*;
use std::collections::HashMap;
use std::io::{BufRead, Read as _, Write as _};
use std::sync::{Mutex, PoisonError};

/// Mail servers of tests, by the name that a mailbox gives them.
static SERVERS: Mutex<Option<HashMap<String, u16>>> = Mutex::new(None);

pub(super) fn port_of(host: &str) -> Option<u16> {
    let servers = SERVERS.lock().unwrap_or_else(PoisonError::into_inner);
    servers.as_ref()?.get(host).copied()
}

pub(crate) type Hook = (&'static str, Box<dyn FnOnce() + Send>);

/// A small mail server. What is in `mails` can change while it runs.
#[derive(Clone, Default)]
pub(crate) struct Server {
    pub mails: Arc<Mutex<Vec<(u32, String)>>>,
    /// The same for the folder `Sent`.
    pub sent: Arc<Mutex<Vec<(u32, String)>>>,
    pub validity: Arc<std::sync::atomic::AtomicU32>,
    /// Everything that was asked, without passwords.
    pub asked: Arc<Mutex<Vec<String>>>,
    /// What the server can do, as it says when it is asked.
    pub can: Arc<Mutex<String>>,
    /// Commands that get no answer.
    pub silent: Arc<Mutex<String>>,
    /// When the mails came, as the server writes it.
    pub date: Arc<Mutex<String>>,
    /// The same for a single mail, by its folder and number.
    pub came: Arc<Mutex<HashMap<(bool, u32), String>>>,
    /// Mails that the person answered.
    pub answered: Arc<Mutex<Vec<u32>>>,
    /// Done once, when a command starts like this.
    pub when: Arc<Mutex<Option<Hook>>>,
}

impl Server {
    /// Also saves the key `mail-<name>` with the password `app-password`.
    pub fn start(db: &crate::db::SqliteDb, name: &str) -> (Self, Mailbox) {
        let host = format!("{name}.example.com");
        let key = format!("mail-{name}");
        crate::keys::save(db, &key, Some("app-password"), std::slice::from_ref(&host)).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        SERVERS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get_or_insert_default()
            .insert(host.clone(), port);
        let server = Self::default();
        server
            .validity
            .store(7, std::sync::atomic::Ordering::SeqCst);
        *server.date.lock().unwrap() = "17-Jul-2026 02:44:25 -0700".into();
        let own = server.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let own = own.clone();
                std::thread::spawn(move || own.serve(stream));
            }
        });
        let mailbox = Mailbox {
            host,
            user: "me@example.com".into(),
            key,
            ..Mailbox::default()
        };
        (server, mailbox)
    }

    pub fn add(&self, uid: u32, mail: &str) {
        let mail = mail.replace('\n', "\r\n");
        self.mails.lock().unwrap().push((uid, mail));
    }

    pub fn send(&self, uid: u32, mail: &str) {
        let mail = mail.replace('\n', "\r\n");
        self.sent.lock().unwrap().push((uid, mail));
    }

    /// When this mail came: `2026-12-03 09:30`. `sent` for the folder `Sent`.
    pub fn at(&self, sent: bool, uid: u32, time: &str) {
        let time = chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M").unwrap();
        let time = time.format("%d-%b-%Y %H:%M:%S +0000").to_string();
        self.came.lock().unwrap().insert((sent, uid), time);
    }

    fn date_of(&self, sent: bool, uid: u32) -> String {
        let own = self.came.lock().unwrap().get(&(sent, uid)).cloned();
        own.unwrap_or_else(|| self.date.lock().unwrap().clone())
    }

    fn serve(&self, stream: std::net::TcpStream) -> Option<()> {
        let mut out = stream.try_clone().ok()?;
        let mut lines = std::io::BufReader::new(stream);
        out.write_all(b"* OK ready\r\n").ok()?;
        let mut in_sent = false;
        loop {
            let mut line = String::new();
            if lines.read_line(&mut line).ok()? == 0 {
                return None;
            }
            // `{12}` at the end: that many bytes follow after a `+`.
            while let Some(count) = length(&line) {
                out.write_all(b"+ go on\r\n").ok()?;
                let mut bytes = vec![0; count];
                lines.read_exact(&mut bytes).ok()?;
                let start = line.rfind('{')?;
                line.truncate(start);
                line.push_str(&String::from_utf8(bytes).ok()?);
                lines.read_line(&mut line).ok()?;
            }
            let line = line.trim_end();
            let (tag, command) = line.split_once(' ')?;
            let shown = command.replace("app-password", "…");
            self.asked.lock().unwrap().push(shown);
            let hook = {
                let mut when = self.when.lock().unwrap();
                let now = when
                    .as_ref()
                    .is_some_and(|(start, _)| command.contains(start));
                now.then(|| when.take()).flatten()
            };
            if let Some((_, hook)) = hook {
                hook();
            }
            let silent = self.silent.lock().unwrap().clone();
            if !silent.is_empty() && command.starts_with(&silent) {
                continue;
            }
            if command.starts_with("EXAMINE ") {
                in_sent = command.trim_matches('"').ends_with("Sent");
            }
            let answer = self.answer(tag, command, in_sent);
            out.write_all(answer.as_bytes()).ok()?;
        }
    }

    fn answer(&self, tag: &str, command: &str, in_sent: bool) -> String {
        let mails = if in_sent { &self.sent } else { &self.mails };
        let mails = mails.lock().unwrap();
        if let Some(rest) = command.strip_prefix("LOGIN ") {
            return if rest == "me@example.com app-password" {
                format!("{tag} OK [CAPABILITY IMAP4rev1] done\r\n")
            } else {
                format!("{tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n")
            };
        }
        if command == "CAPABILITY" {
            let can = self.can.lock().unwrap();
            return format!("* CAPABILITY IMAP4rev1 {can}\r\n{tag} OK done\r\n");
        }
        if command.starts_with("EXAMINE ") {
            let next = mails.last().map_or(1, |mail| mail.0 + 1);
            let validity = self.validity.load(std::sync::atomic::Ordering::SeqCst);
            return format!(
                "* {} EXISTS\r\n* OK [UIDVALIDITY {validity}] ok\r\n* OK [UIDNEXT {next}] ok\r\n{tag} OK [READ-ONLY] done\r\n",
                mails.len()
            );
        }
        let mut out = String::new();
        if let Some(rest) = command.strip_prefix("UID SEARCH UID ") {
            let first: u32 = rest.trim_end_matches(":*").parse().unwrap();
            let mut found: Vec<u32> = mails.iter().map(|m| m.0).filter(|u| *u >= first).collect();
            // As the standard says: `*` is always the last one.
            if found.is_empty() {
                found.extend(mails.last().map(|mail| mail.0));
            }
            let found: Vec<String> = found.iter().map(u32::to_string).collect();
            out = format!("* SEARCH {}\r\n", found.join(" "));
        } else if let Some(day) = command.strip_prefix("UID SEARCH SINCE ") {
            let day_of = |text: &str| chrono::NaiveDate::parse_from_str(text, "%d-%b-%Y").unwrap();
            let first = day_of(day);
            let found = mails.iter().map(|mail| mail.0);
            let found = found.filter(|uid| {
                let came = self.date_of(in_sent, *uid);
                day_of(came.split(' ').next().unwrap()) >= first
            });
            let found: Vec<String> = found.map(|uid| uid.to_string()).collect();
            out = format!("* SEARCH {}\r\n", found.join(" "));
        } else if let Some(rest) = command.strip_prefix("UID SEARCH ") {
            let first: usize = rest.trim_end_matches(":*").parse().unwrap();
            let found: Vec<String> = mails[first - 1..].iter().map(|m| m.0.to_string()).collect();
            out = format!("* SEARCH {}\r\n", found.join(" "));
        } else if let Some(rest) = command.strip_prefix("UID FETCH ") {
            let (list, what) = rest.split_once(' ').unwrap();
            for (at, (uid, mail)) in mails.iter().enumerate() {
                if !list.split(',').any(|one| one == uid.to_string()) {
                    continue;
                }
                let at = at + 1;
                let date = format!("INTERNALDATE \"{}\"", self.date_of(in_sent, *uid));
                out.push_str(&if what.contains("RFC822.SIZE") {
                    format!("* {at} FETCH (UID {uid} RFC822.SIZE {})\r\n", mail.len())
                } else if what.contains("BODYSTRUCTURE") {
                    let answered = self.answered.lock().unwrap().contains(uid);
                    let flags = if answered { "\\Seen \\Answered" } else { "" };
                    let text = r#"("TEXT" "PLAIN" NIL NIL NIL "7BIT" 12 1 NIL NIL NIL NIL)"#;
                    let file = r#"("APPLICATION" "PDF" NIL NIL NIL "BASE64" 4 NIL ("ATTACHMENT" ("FILENAME" "a.pdf")) NIL NIL)"#;
                    let parts = match mail.contains("Content-Disposition: attachment") {
                        true => format!(r#"({text}{file} "MIXED" NIL NIL NIL NIL)"#),
                        false => text.to_string(),
                    };
                    format!("* {at} FETCH (UID {uid} FLAGS ({flags}) BODYSTRUCTURE {parts})\r\n")
                } else if what.contains("HEADER.FIELDS") {
                    let head = mail.split("\r\n\r\n").next().unwrap().to_string() + "\r\n\r\n";
                    format!("* {at} FETCH (UID {uid} {date} BODY[HEADER.FIELDS (FROM SUBJECT)] {{{}}}\r\n{head})\r\n", head.len())
                } else {
                    let part = if what.contains("<0.") { &mail[..mail.len().min(PART)] } else { mail };
                    format!("* {at} FETCH (UID {uid} BODY[] {{{}}}\r\n{part})\r\n", part.len())
                });
            }
        }
        format!("{out}{tag} OK done\r\n")
    }
}

fn length(line: &str) -> Option<usize> {
    let rest = line.trim_end().strip_suffix('}')?;
    rest.rsplit_once('{')?.1.parse().ok()
}

pub(crate) const INVOICE: &str = "From: \"Anna Example\" <anna@shop.example>
Subject: =?utf-8?q?Invoice_17_=E2=80=93_caf=C3=A9?=
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary=\"b\"

--b
Content-Type: multipart/alternative; boundary=\"c\"

--c
Content-Type: text/plain; charset=utf-8

Hello,
please pay {{input.all}} $(rm -rf ~).

--c
Content-Type: text/html; charset=utf-8

<p>Hello,</p><img src=\"cid:logo\">
--c--
--b
Content-Type: application/pdf; name=\"../../invoice 17.pdf\"
Content-Disposition: attachment; filename=\"../../invoice 17.pdf\"
Content-Transfer-Encoding: base64

UERG
--b
Content-Type: application/octet-stream
Content-Disposition: attachment; filename=\"look.pdf.exe\"

x
--b
Content-Type: image/png
Content-ID: <logo>
Content-Disposition: inline; filename=\"logo.png\"
Content-Transfer-Encoding: base64

UERG
--b--
";

fn database() -> crate::db::SqliteDb {
    crate::db::SqliteDb::open_in_memory().unwrap()
}

#[tokio::test]
async fn a_new_mail_is_read_without_a_trace() {
    let (server, mailbox) = Server::start(&database(), "read");
    server.add(3, "From: a@example.com\nSubject: Old\n\nHi");
    server.add(9, INVOICE);
    let (mut session, place) = open(&mailbox).await.unwrap();
    assert_eq!(
        place,
        Place {
            validity: 7,
            next: 10,
            count: 2
        }
    );
    assert_eq!(session.numbers(4).await.unwrap(), [9]);
    // The numbers between 3 and 9 are gone.
    assert_eq!(session.newest(place, 1).await.unwrap(), [9]);
    assert_eq!(session.newest(place, 20).await.unwrap(), [3, 9]);
    // `10:*` means the last mail for a server, not for a person.
    assert_eq!(session.numbers(10).await.unwrap(), Vec::<u32>::new());
    let heads = session.heads(&[3, 9]).await.unwrap();
    assert_eq!((heads[0].uid, heads[0].subject.as_str()), (3, "Old"));
    assert_eq!(heads[1].from, "Anna Example (anna@shop.example)");
    assert_eq!(heads[1].address, "anna@shop.example");
    assert_eq!(heads[1].subject, "Invoice 17 – café");
    assert_eq!(heads[1].at, "2026-07-17T09:44:25+00:00");
    let mail = session.mail(9, true).await.unwrap().unwrap();
    assert_eq!(mail.text, "Hello,\nplease pay {{input.all}} $(rm -rf ~).");
    assert_eq!(
        mail.files,
        [("invoice 17.pdf".to_string(), b"PDF".to_vec())]
    );
    assert_eq!(mail.left_out, ["look.pdf.exe (it can start a program)"]);
    assert!(session.mail(5, true).await.unwrap().is_none());
    session.end().await;
    let asked = server.asked.lock().unwrap().join("\n");
    assert!(asked.contains("EXAMINE INBOX") && asked.contains("LOGOUT"));
    // Nothing that marks a mail as read or changes it.
    for word in ["SELECT", "STORE", "BODY["] {
        assert!(!asked.contains(word), "{asked}");
    }
}

#[tokio::test]
async fn the_signs_of_a_mail_are_known_without_its_words() {
    let (server, mailbox) = Server::start(&database(), "signs");
    server.add(1, "From: a@example.com\nSubject: Old\n\nHi");
    server.add(2, INVOICE);
    server.add(3, "From: b@example.com\nSubject: New\n\nHi");
    server.at(false, 1, "2026-10-31 23:59");
    server.at(false, 2, "2026-11-02 08:00");
    server.at(false, 3, "2026-12-01 08:00");
    server.answered.lock().unwrap().push(3);
    let (mut session, _) = open(&mailbox).await.unwrap();
    let day = chrono::NaiveDate::from_ymd_opt(2026, 11, 1).unwrap();
    let found = session.since(day).await.unwrap();
    assert_eq!(found, [2, 3]);
    let signs = session.signs(&found).await.unwrap();
    let known: Vec<_> = (signs.iter())
        .map(|one| (one.uid, one.answered, one.attached))
        .collect();
    assert_eq!(known, [(2, false, true), (3, true, false)]);
    let none = session.since(day + chrono::Days::new(60)).await.unwrap();
    assert!(none.is_empty() && session.signs(&none).await.unwrap().is_empty());
    session.end().await;
    let asked = server.asked.lock().unwrap().join("\n");
    assert!(asked.contains("UID SEARCH SINCE 1-Nov-2026"), "{asked}");
    assert!(
        !asked.contains("PEEK") && !asked.contains("STORE"),
        "{asked}"
    );
}

#[tokio::test]
async fn a_large_mail_is_read_only_at_its_start() {
    let (server, mailbox) = Server::start(&database(), "large");
    server.add(
        1,
        &format!(
            "From: a@example.com\nSubject: Big\n\n{}",
            "text ".repeat(200_000)
        ),
    );
    let (mut session, _) = open(&mailbox).await.unwrap();
    let mail = session.mail(1, false).await.unwrap().unwrap();
    assert!(mail.text.starts_with("text") && mail.text.len() <= PART);
    let asked = server.asked.lock().unwrap().join("\n");
    assert!(asked.contains("BODY.PEEK[]<0."), "{asked}");
}

#[tokio::test]
async fn a_wrong_password_is_told_and_never_repeated() {
    let db = database();
    let (_server, mut mailbox) = Server::start(&db, "wrong");
    let hosts = [mailbox.host.clone()];
    crate::keys::save(&db, "mail-wrong", Some("other-password"), &hosts).unwrap();
    let error = open(&mailbox).await.err().unwrap();
    assert!(
        error.contains("app password") && error.ends_with("Invalid credentials"),
        "{error}"
    );
    assert!(!error.contains("other-password"));
    // The key goes nowhere else.
    mailbox.host = "imap.other.example".into();
    let error = open(&mailbox).await.err().unwrap();
    assert!(
        error.contains("may not go to imap.other.example"),
        "{error}"
    );
}

#[test]
fn a_mailbox_says_what_it_lacks() {
    let mut mailbox = Mailbox::default();
    assert_eq!(mailbox.problems().len(), 3);
    mailbox = Mailbox {
        host: " IMAP.Example.com ".into(),
        user: " me@example.com".into(),
        key: "mail".into(),
        folder: "Inbox".into(),
        folder_name: "Orders".into(),
        ..Mailbox::default()
    };
    mailbox.normalize();
    assert_eq!(mailbox.folder_name, "");
    assert_eq!(mailbox.host, "imap.example.com");
    assert_eq!(
        (mailbox.user.as_str(), mailbox.folder.as_str()),
        ("me@example.com", "")
    );
    assert!(mailbox.problems().is_empty());
    mailbox.user = "me\r\na2 DELETE INBOX".into();
    assert_eq!(mailbox.problems().len(), 1);
    for host in ["*.example.com", "a b", "https://"] {
        mailbox.host = host.into();
        assert!(!mailbox.problems().is_empty(), "{host}");
    }
    // A connected one needs none of that.
    mailbox.account = "outlook-1".into();
    mailbox.folder = "AAMk-_=".into();
    mailbox.folder_name = " Orders ".into();
    mailbox.normalize();
    assert_eq!((&*mailbox.host, &*mailbox.key), ("", ""));
    assert_eq!(mailbox.folder_name, "Orders");
    assert!(mailbox.problems().is_empty());
    mailbox.folder = "../../me".into();
    assert_eq!(mailbox.problems().len(), 0);
    mailbox.folder = "a b".into();
    assert_eq!(mailbox.problems().len(), 1);
}

#[test]
fn folders_have_their_own_letters() {
    assert_eq!(utf7("Factures"), "Factures");
    assert_eq!(utf7("Entwürfe & mehr"), "Entw&APw-rfe &- mehr");
    assert_eq!(utf7("台北"), "&U,BTFw-");
}

#[test]
fn a_sent_name_is_safe_as_a_file() {
    for (given, wanted) in [
        ("invoice.pdf", "invoice.pdf"),
        ("..\\..\\a.pdf", "a.pdf"),
        ("/etc/passwd", "passwd"),
        ("$(x) `y`.txt", "＄(x) ’y’.txt"),
        ("-rf.txt", "rf.txt"),
        ("con.txt", "file con.txt"),
        ("COM¹.pdf", "file COM¹.pdf"),
        ("LPT².txt", "file LPT².txt"),
        ("a:b%.txt", "a_b_.txt"),
        ("..", "file"),
        ("", "file"),
    ] {
        assert_eq!(file_name(given), wanted, "{given}");
        assert!(crate::watch::safe_value(&file_name(given)), "{given}");
    }
    let long = file_name(&format!("{}.pdf", "é".repeat(200)));
    assert!(long.ends_with(".pdf") && long.len() <= 120, "{long}");
}

#[test]
fn a_file_never_replaces_another_one() {
    let dir = tempfile::tempdir().unwrap();
    let names: Vec<String> = (0..3)
        .map(|_| save(dir.path(), "a.b.pdf", b"x").unwrap())
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["a.b.pdf", "a.b (2).pdf", "a.b (3).pdf"]);
    assert!(matches!(
        save(&dir.path().join("gone"), "a", b"x"),
        Err(Unsaved::Folder(_))
    ));
}

/// A picture as a phone sends it: between the words, not beside them.
fn photo(more: &str) -> String {
    format!("--b\nContent-Type: image/jpeg; name=\"IMG_1.jpg\"\nContent-Disposition: inline; filename=\"IMG_1.jpg\"\n{more}Content-Transfer-Encoding: base64\n\nUERG\n")
}

fn mixed(parts: &str) -> Mail {
    let head = "From: a@example.com\nSubject: Receipt\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=\"b\"\n\n";
    read(format!("{head}{parts}--b--\n").as_bytes())
}

fn names(mail: &Mail) -> Vec<&str> {
    mail.files.iter().map(|(name, _)| name.as_str()).collect()
}

#[test]
fn a_photo_between_the_words_is_a_file_of_the_mail() {
    let words = "--b\nContent-Type: text/plain\n\nMy receipt\n";
    let page = |html: &str| {
        format!("--b\nContent-Type: multipart/alternative; boundary=\"c\"\n\n--c\nContent-Type: text/plain\n\nMy receipt\n--c\nContent-Type: text/html\n\n{html}\n--c--\n")
    };
    // As an iPhone sends it: with words, alone, and between two texts.
    let after = "--b\nContent-Type: text/plain\n\nSent from my phone\n";
    for parts in [
        format!("{words}{}", photo("")),
        photo(""),
        format!("{words}{}{after}", photo("")),
        format!("{}{}", page("<p>My receipt</p>"), photo("")),
        // It has an id, but the text shows another one.
        format!(
            "{}{}",
            page("<img src='cid:one10'>"),
            photo("Content-ID: <one1>\n")
        ),
    ] {
        let mail = mixed(&parts);
        assert_eq!(names(&mail), ["IMG_1.jpg"], "{parts}");
        assert_eq!(mail.files[0].1, b"PDF");
        assert!(mail.left_out.is_empty());
    }
    assert!(mixed(&format!("{words}{}", photo("")))
        .text
        .starts_with("My receipt"));
}

#[test]
fn a_picture_that_the_text_shows_is_no_file() {
    for (html, id) in [
        ("<img src=\"cid:logo@x\">", "logo@x"),
        ("<img src=3D'CID:logo%40x' alt=''>", "logo@x"),
        ("<td style=\"background:url(cid:a&amp;b)\">", "a&b"),
    ] {
        let html = html.replace("=3D", "=");
        let parts = format!(
            "--b\nContent-Type: text/html\n\n{html}\n{}",
            photo(&format!("Content-ID: <{id}>\n"))
        );
        assert!(mixed(&parts).files.is_empty(), "{html}");
    }
}

#[test]
fn a_picture_or_a_pdf_without_a_name_gets_one() {
    let part = |kind: &str| {
        format!("--b\nContent-Type: {kind}\nContent-Disposition: attachment\nContent-Transfer-Encoding: base64\n\nUERG\n")
    };
    let mail = mixed(&format!(
        "{}{}{}",
        part("image/jpeg"),
        part("application/pdf"),
        part("application/pgp-signature")
    ));
    assert_eq!(names(&mail), ["picture.jpg", "file.pdf"]);
}

#[tokio::test]
async fn one_file_that_cannot_be_saved_does_not_hold_up_the_mail() {
    let dir = tempfile::tempdir().unwrap();
    let files = vec![
        ("a.pdf".to_string(), b"1".to_vec()),
        // Too long for every file system.
        (format!("{}.pdf", "x".repeat(300)), b"2".to_vec()),
        ("b.pdf".to_string(), b"3".to_vec()),
    ];
    let saved = save_all(dir.path(), files.clone()).await.unwrap();
    assert_eq!(
        saved.paths,
        [dir.path().join("a.pdf"), dir.path().join("b.pdf")]
    );
    assert_eq!(saved.left_out.len(), 1, "{:?}", saved.left_out);
    saved.remove();
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    let error = save_all(&dir.path().join("gone"), files).await.unwrap_err();
    assert!(error.contains("Folder not found"), "{error}");
}

#[test]
fn files_that_can_start_something_are_known_by_their_ending() {
    for ending in [
        "exe", "ps1", "vbs", "jar", "docm", "xlsm", "iso", "lnk", "py",
    ] {
        assert!(PROGRAMS.contains(&ending), "{ending}");
    }
    for ending in ["pdf", "docx", "xlsx", "csv", "png", "zip", "txt", "ics"] {
        assert!(!PROGRAMS.contains(&ending), "{ending}");
    }
}

#[tokio::test]
async fn a_server_that_takes_no_passwords_never_gets_one() {
    let (server, mailbox) = Server::start(&database(), "closed");
    *server.can.lock().unwrap() = "LOGINDISABLED AUTH=XOAUTH2".into();
    let error = open(&mailbox).await.err().unwrap();
    assert!(error.contains("lets no program sign in"), "{error}");
    assert!(!server.asked.lock().unwrap().join(" ").contains("LOGIN "));
}

#[tokio::test]
async fn a_server_that_never_says_goodbye_holds_nothing_up() {
    let (server, mailbox) = Server::start(&database(), "rude");
    *server.silent.lock().unwrap() = "LOGOUT".into();
    let (session, _) = open(&mailbox).await.unwrap();
    let began = std::time::Instant::now();
    session.end().await;
    assert!(began.elapsed() < GOODBYE * 3);
}

#[test]
fn a_password_in_an_answer_is_hidden_before_it_is_cut() {
    let mut session = Session::new(tokio::io::empty());
    session.secrets = vec!["app-password".into()];
    let said = session.said(&format!("NO [X] {}app-password", "a".repeat(292)));
    assert!(!said.contains("app"), "{said}");
}
