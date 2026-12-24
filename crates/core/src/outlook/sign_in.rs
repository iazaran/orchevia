//! Signing in at Microsoft: the person does it in their own browser, and
//! Microsoft sends the browser back to a small page on this computer that
//! lives only as long as this one sign-in (authorization code with PKCE,
//! RFC 7636 and RFC 8252).
//!
//! The page listens only on this computer. An answer counts only with the
//! secret word (`state`) of this sign-in, and the code in it opens nothing
//! without the other half (`code_verifier`), which never leaves this program
//! except to Microsoft.

use super::*;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};

/// Time to find the password and the phone.
const SIGNING_IN: Duration = Duration::from_secs(600);
/// A browser opens connections that it may never use.
const ONE_PAGE: Duration = Duration::from_secs(10);
const MAX_HEAD: usize = 32 * 1024;
/// The tenant of all personal accounts.
const PERSONAL: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

type Ended = Result<Option<AccountInfo>, String>;

/// The one sign-in that is going on.
struct Going {
    stop: watch::Sender<bool>,
    end: Option<oneshot::Receiver<Ended>>,
}
static GOING: Mutex<Option<Going>> = Mutex::new(None);

/// What only this sign-in knows.
pub(crate) struct Secrets {
    pub state: String,
    nonce: String,
    pub verifier: String,
}

impl Secrets {
    pub fn new() -> Self {
        // Each number holds 122 random bits of the operating system.
        let random = |numbers: usize| {
            let bytes: Vec<u8> = (0..numbers)
                .flat_map(|_| uuid::Uuid::new_v4().into_bytes())
                .collect();
            base64url(&bytes)
        };
        Self {
            state: random(2),
            nonce: random(2),
            verifier: random(3),
        }
    }

    /// The half of the verifier that may be seen.
    pub fn challenge(&self) -> String {
        base64url(&Sha256::digest(self.verifier.as_bytes()))
    }
}

fn base64url(bytes: &[u8]) -> String {
    crate::web_request::base64(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

pub(crate) fn from_base64url(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut word, mut bits) = (0u32, 0);
    for byte in text.trim_end_matches('=').bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        word = (word << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(u8::try_from((word >> bits) & 0xff).ok()?);
        }
    }
    Some(out)
}

/// Start a sign-in and return the address to open in the browser. `again` is
/// the mailbox that the person signs in to once more. One that was still going
/// on ends.
pub async fn begin(db: &Arc<SqliteDb>, again: Option<&str>) -> Result<String, String> {
    begin_with(db, again, &[]).await
}

/// [`begin`], and ask for `more` than mail too, such as `Files.ReadWrite`. What
/// the person allowed before stays.
pub async fn begin_with(
    db: &Arc<SqliteDb>,
    again: Option<&str>,
    more: &[String],
) -> Result<String, String> {
    cancel();
    let known_ones = crate::business::microsoft_scopes();
    if let Some(odd) = more.iter().find(|one| !known_ones.contains(&one.as_str())) {
        return Err(format!("Orchevia never asks Microsoft for {odd}."));
    }
    let known = match again {
        Some(id) => Some(find(db, id)?),
        None => None,
    };
    if known.is_none() && accounts(db)?.len() >= MAX_ACCOUNTS {
        return Err(format!("Up to {MAX_ACCOUNTS} mailboxes can be connected."));
    }
    let app = app(db)?;
    let mut all: Vec<String> = known.as_ref().map_or(Vec::new(), |one| one.more.clone());
    for one in more {
        if !all.contains(one) {
            all.push(one.clone());
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| format!("The sign-in cannot start on this computer: {error}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let secrets = Secrets::new();
    let back = format!("http://localhost:{port}");
    let link = link(&app, &secrets, &back, known.as_ref(), &scopes(&all));
    let (stop, stopped) = watch::channel(false);
    let (tell, end) = oneshot::channel();
    let work = SignIn {
        db: Arc::clone(db),
        app,
        secrets,
        back,
        known,
        more: all,
    };
    tokio::spawn(async move {
        let _ = tell.send(work.run(listener, stopped).await);
    });
    *GOING.lock().unwrap_or_else(PoisonError::into_inner) = Some(Going {
        stop,
        end: Some(end),
    });
    Ok(link)
}

/// Wait until the person is done. `None` when the sign-in was cancelled.
pub async fn finish() -> Ended {
    let end = GOING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_mut()
        .and_then(|going| going.end.take());
    match end {
        Some(end) => end.await.unwrap_or(Ok(None)),
        None => Err("No sign-in is going on.".into()),
    }
}

/// End the sign-in that is going on. Nothing is connected.
pub fn cancel() {
    let going = GOING.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(going) = going {
        let _ = going.stop.send(true);
    }
}

fn link(app: &App, secrets: &Secrets, back: &str, known: Option<&Account>, scopes: &str) -> String {
    let tenant = if app.tenant.is_empty() {
        "common"
    } else {
        &app.tenant
    };
    let challenge = secrets.challenge();
    let mut form = vec![
        ("client_id", app.client_id.as_str()),
        ("response_type", "code"),
        ("redirect_uri", back),
        ("response_mode", "query"),
        ("scope", scopes),
        ("state", &secrets.state),
        ("nonce", &secrets.nonce),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ];
    match known {
        Some(account) => form.push(("login_hint", &account.address)),
        // A browser often knows more than one account.
        None => form.push(("prompt", "select_account")),
    }
    format!(
        "{}/{tenant}/oauth2/v2.0/authorize?{}",
        service(&app.client_id).sign_in,
        form_text(&form)
    )
}

struct SignIn {
    db: Arc<SqliteDb>,
    app: App,
    secrets: Secrets,
    back: String,
    /// The mailbox that has to come back.
    known: Option<Account>,
    /// What is asked for besides mail.
    more: Vec<String>,
}

/// What the browser brings back.
pub(crate) enum Back {
    Code(String),
    Refused { error: String, about: String },
}

/// The page on this computer that waits for the browser.
pub(crate) struct Page<'a> {
    /// `http://localhost:4000`
    pub origin: &'a str,
    pub path: &'a str,
    pub state: &'a str,
}

impl Page<'_> {
    /// Answer the browser until it brings what belongs to this sign-in.
    async fn wait(&self, listener: TcpListener) -> Result<(Back, TcpStream), String> {
        let (tell, mut pages) = tokio::sync::mpsc::channel(8);
        loop {
            tokio::select! {
                taken = listener.accept() => {
                    let Ok((mut stream, _)) = taken else {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    };
                    let tell = tell.clone();
                    tokio::spawn(async move {
                        let asked = tokio::time::timeout(ONE_PAGE, asked_for(&mut stream)).await;
                        if let Ok(Some(asked)) = asked {
                            let _ = tell.send((asked, stream)).await;
                        }
                    });
                }
                Some((asked, stream)) = pages.recv() => match self.read(&asked) {
                    Ok(back) => return Ok((back, stream)),
                    Err(status) => {
                        tokio::spawn(show(stream, status, (
                            "This page belongs to no sign-in",
                            "Go back to Orchevia and start the sign-in there.",
                        )));
                    }
                }
            }
        }
    }

    /// The answer in the address that the browser asked for, or the status for
    /// anything else. A wrong word ends nothing: another page could try that.
    fn read(&self, asked: &str) -> Result<Back, u16> {
        let url = reqwest::Url::parse(&format!("{}{asked}", self.origin)).map_err(|_| 400u16)?;
        if url.path() != self.path {
            return Err(404);
        }
        let mut fields: HashMap<String, String> = HashMap::new();
        for (name, value) in url.query_pairs() {
            // Nothing says which of two is right.
            if fields
                .insert(name.into_owned(), value.into_owned())
                .is_some()
            {
                return Err(400);
            }
        }
        if fields.get("state") != Some(&self.state.to_string()) {
            return Err(400);
        }
        if let Some(error) = fields.remove("error") {
            let about = fields.remove("error_description").unwrap_or_default();
            return Ok(Back::Refused { error, about });
        }
        match fields.remove("code") {
            Some(code) if !code.is_empty() => Ok(Back::Code(code)),
            _ => Err(400),
        }
    }
}

/// Wait for the browser, but not forever.
pub(crate) async fn wait_for(
    page: Page<'_>,
    listener: TcpListener,
) -> Result<(Back, TcpStream), String> {
    let wait = tokio::time::timeout(SIGNING_IN, page.wait(listener));
    wait.await.map_err(|_| {
        "The sign-in took longer than 10 minutes, so it was ended. Start it again.".to_string()
    })?
}

/// Tell the person in the browser how it went.
pub(crate) async fn say_done(page: TcpStream, well: bool) {
    let words = if well {
        (
            "You are signed in",
            "You can close this tab and go back to Orchevia.",
        )
    } else {
        (
            "That did not work",
            "Go back to Orchevia to see why. You can close this tab.",
        )
    };
    show(page, 200, words).await;
}

impl SignIn {
    async fn run(self, listener: TcpListener, mut stopped: watch::Receiver<bool>) -> Ended {
        let work = async {
            let page = Page {
                origin: &self.back,
                path: "/",
                state: &self.secrets.state,
            };
            let (back, page) = wait_for(page, listener).await?;
            Ok::<_, String>((self.redeem(back).await, page))
        };
        let (signed_in, page) = tokio::select! {
            // Dropping the work closes the page.
            _ = stopped.wait_for(|stop| *stop) => return Ok(None),
            done = work => done?,
        };
        // From here on it is kept, whatever the person presses.
        let done = match signed_in {
            Ok((account, renewal, pass)) => self.keep(account, renewal, pass).await,
            Err(problem) => Err(problem),
        };
        say_done(page, done.is_ok()).await;
        done.map(Some)
    }

    /// Get the pass for the code and see whose mailbox it opens.
    async fn redeem(&self, back: Back) -> Result<(Account, String, Pass), String> {
        let code = match back {
            Back::Code(code) => code,
            Back::Refused { error, about } => return Err(why(&error, &about)),
        };
        let scopes = scopes(&self.more);
        let form = [
            ("client_id", self.app.client_id.as_str()),
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", self.back.as_str()),
            ("code_verifier", self.secrets.verifier.as_str()),
            ("scope", &scopes),
        ];
        let granted = match ask_for_pass(&self.app, &form).await {
            Err(Problem::SignedOut(_)) => {
                return Err(
                    "Microsoft did not accept this sign-in any more. Start it again.".into(),
                )
            }
            other => other?,
        };
        let claims = granted.id_token.as_deref().and_then(claims);
        let ours = claims.as_ref().is_some_and(|claims| {
            claims["nonce"] == self.secrets.nonce.as_str()
                && claims["aud"]
                    .as_str()
                    .is_some_and(|aud| aud.eq_ignore_ascii_case(&self.app.client_id))
        });
        if !ours {
            return Err("Microsoft's answer does not belong to this sign-in. Nothing was connected. Start it again.".into());
        }
        // `Files.ReadWrite` comes back alone or behind an address.
        let may = |wanted: &str| {
            let wanted = wanted.to_ascii_lowercase();
            granted.scope.as_deref().is_none_or(|scope| {
                scope.split_whitespace().any(|one| {
                    let one = one.to_ascii_lowercase();
                    one.rsplit('/').next() == Some(&wanted)
                })
            })
        };
        if !may("Mail.ReadWrite") {
            return Err("The permission to read mail and write drafts is missing. Start the sign-in again and allow it.".into());
        }
        if !self.more.iter().all(|one| may(one)) {
            return Err("Not everything that the step needs was allowed on Microsoft's page, so nothing was changed. Start the sign-in again and allow it.".into());
        }
        let renewal = granted.renewal.ok_or(
            "Microsoft did not allow Orchevia to stay signed in. Start the sign-in again and allow it.",
        )?;
        let personal = claims.is_some_and(|claims| claims["tid"] == PERSONAL);
        let account = self.whose(&granted.access, personal).await?;
        if let Some(known) = &self.known {
            if known.id != account.id {
                return Err(format!(
                    "You signed in as {}, but this mailbox belongs to {}. Nothing was changed. Sign in again and choose the other account.",
                    account.address, known.address
                ));
            }
        }
        let pass = Pass {
            access: granted.access,
            until: granted.until,
            renewal: renewal.clone(),
            unsaved: false,
        };
        Ok((account, renewal, pass))
    }

    async fn whose(&self, pass: &str, personal: bool) -> Result<Account, String> {
        let client = client()?;
        let base = service(&self.app.client_id).mail;
        let look = async |path: &str| -> Result<Value, String> {
            let call = Call {
                method: Method::GET,
                address: &format!("{base}{path}"),
                pass: Some(pass),
                prefer: "",
                body: None,
                limit: MAX_JSON,
            };
            let answer = send(&client, &call).await.map_err(|lost| lost.text)?;
            let (code, message) = reason(&answer.bytes, pass);
            match answer.status {
                200 => serde_json::from_slice(&answer.bytes)
                    .map_err(|_| "Microsoft's answer cannot be read.".into()),
                _ if code.starts_with("MailboxNot") => Err(
                    "This account has no mailbox at Microsoft. Choose the account that you read your mail with.".into(),
                ),
                _ => Err(format!("Microsoft refused to show the mailbox: {message}")),
            }
        };
        let me = look("/me?$select=id,displayName,mail,userPrincipalName").await?;
        look("/me/mailFolders/inbox?$select=id").await?;
        let text = |name: &str| crate::watch::plain_line(me[name].as_str().unwrap_or(""), 200);
        let id = me["id"]
            .as_str()
            .filter(|id| is_id(id))
            .ok_or("Microsoft did not say whose mailbox this is.")?;
        let address = match text("mail") {
            mail if mail.is_empty() => text("userPrincipalName"),
            mail => mail,
        };
        let name = match text("displayName") {
            name if name.is_empty() => address.clone(),
            name => name,
        };
        let mark: String = Sha256::digest(format!("outlook {id}").as_bytes())
            .iter()
            .take(8)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(Account {
            id: format!("outlook-{mark}"),
            name,
            address,
            connected_at: Utc::now(),
            personal,
            problem: String::new(),
            more: self.more.clone(),
            app: self.app.clone(),
        })
    }

    async fn keep(
        &self,
        account: Account,
        renewal: String,
        pass: Pass,
    ) -> Result<AccountInfo, String> {
        let slot = slot(&account.id);
        let mut held = slot.lock().await;
        super::keep(&account.id, &renewal).await?;
        let new = account.clone();
        let listed = change(&self.db, move |all| {
            match all.iter_mut().find(|one| one.id == new.id) {
                Some(old) => {
                    // What was allowed before still is, for the same app.
                    let before = std::mem::replace(old, new);
                    if before.app == old.app {
                        let kept = before.more.into_iter();
                        let kept: Vec<_> = kept.filter(|one| !old.more.contains(one)).collect();
                        old.more.extend(kept);
                    }
                }
                None => all.push(new),
            }
        });
        if let Err(problem) = listed {
            // Nobody would see that it is still there.
            let id = account.id.clone();
            let _ = apart(move || vault()?.remove(&id)).await;
            return Err(problem);
        }
        *held = Some(pass);
        Ok(account.into())
    }
}

/// Why Microsoft sent the browser back without a code.
fn why(error: &str, about: &str) -> String {
    // 65001, 90094 and 90095: only an administrator can allow it.
    if ["AADSTS90094", "AADSTS90095", "AADSTS65001"]
        .iter()
        .any(|code| about.contains(code))
        || error == "consent_required"
    {
        return "Your company has to allow Orchevia first. Ask your administrator to approve it for you, then sign in again.".into();
    }
    match error {
        "access_denied" => {
            "You did not allow it on Microsoft's page, so nothing was connected.".into()
        }
        "server_error" | "temporarily_unavailable" => {
            "Microsoft is too busy to sign in right now. Try again in a few minutes.".into()
        }
        _ => format!("Microsoft refused the sign-in: {}", said(about, &[])),
    }
}

/// What the `id_token` says. It came straight from Microsoft over a safe
/// connection, so its signature need not be checked (OpenID Connect Core,
/// 3.1.3.7).
fn claims(token: &str) -> Option<Value> {
    let body = crate::web_request::from_base64(token.split('.').nth(1)?)?;
    serde_json::from_slice(&body).ok()
}

/// The address in the first line of a request: `GET /?code=… HTTP/1.1`.
async fn asked_for(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut part = [0; 4096];
    while !head.windows(4).any(|end| end == b"\r\n\r\n") {
        let count = stream.read(&mut part).await.ok()?;
        if count == 0 || head.len() + count > MAX_HEAD {
            return None;
        }
        head.extend_from_slice(part.get(..count)?);
    }
    let head = String::from_utf8(head).ok()?;
    let mut words = head.lines().next()?.split(' ');
    let (method, asked) = (words.next()?, words.next()?);
    (method == "GET" && asked.starts_with('/')).then(|| asked.to_string())
}

/// A plain page. Nothing in it comes from the address.
async fn show(mut stream: TcpStream, status: u16, (title, text): (&str, &str)) {
    let language = crate::language::now();
    let (title, text) = (language.say(title), language.say(text));
    let word = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "Bad Request",
    };
    let body = format!(
        "<!doctype html><html lang=\"{}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>{title} – Orchevia</title><style>:root{{color-scheme:light dark}}body{{font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 1.5em}}</style></head><body><main><h1>{title}</h1><p>{text}</p></main></body></html>",
        language.code()
    );
    let answer = format!(
        "HTTP/1.1 {status} {word}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let write = async {
        stream.write_all(answer.as_bytes()).await?;
        stream.shutdown().await
    };
    let _ = tokio::time::timeout(ONE_PAGE, write).await;
}

#[cfg(test)]
#[test]
fn letters_of_a_token_go_both_ways() {
    for text in ["", "a", "ab", "abc", "{\"nonce\":\"ÿ🙂?>\"}"] {
        let there = base64url(text.as_bytes());
        assert!(!there.contains(['+', '/', '=']));
        assert_eq!(
            crate::web_request::from_base64(&there).unwrap(),
            text.as_bytes()
        );
    }
    assert_eq!(crate::web_request::from_base64("a*b"), None);
    // The example of RFC 7636, appendix B.
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    assert_eq!(
        base64url(&Sha256::digest(verifier.as_bytes())),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
}
