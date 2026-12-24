//! Signing in to Sage Accounting. Sage has no key for one person: each program
//! is registered at developer.sage.com, and then the person signs in. Whoever
//! uses this registers it for themselves and keeps the secret, because a secret
//! inside a public program is none.
//!
//! From developer.sage.com (December 2026): an authorization code with PKCE,
//! an access that lasts five minutes, and a renewal that is replaced with each
//! use and ends after 31 days without one.

use super::calls::Trouble;
use super::catalog::app;
use super::connections::{self, Connection, Db, NewConnection, Saved};
use crate::outlook::sign_in::{say_done, wait_for, Back, Page, Secrets};
use crate::web_request::{percent, send_prepared, Method, Prepared};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch};

/// Sage sends the browser only to an address that stands in the registration,
/// so it cannot change from one sign-in to the next.
const PORT: u16 = 47_813;
const PATH: &str = "/sage";
/// An access that ends so soon is renewed first.
const SPARE: Duration = Duration::from_secs(30);

/// What the person enters at Sage as the callback address.
pub fn callback() -> String {
    format!("http://localhost:{PORT}{PATH}")
}

type Ended = Result<Option<Saved>, String>;

struct Going {
    stop: watch::Sender<bool>,
    end: Option<oneshot::Receiver<Ended>>,
}
static GOING: Mutex<Option<Going>> = Mutex::new(None);

/// Where Sage is. Only tests put something else here.
fn places(connection: &Connection) -> (String, String) {
    #[cfg(test)]
    if !connection.base.is_empty() {
        return (
            format!("{}/authorize?filter=apiv3.1", connection.base),
            format!("{}/token", connection.base),
        );
    }
    let _ = connection;
    (
        "https://www.sageone.com/oauth2/auth/central?filter=apiv3.1".into(),
        "https://oauth.accounting.sage.com/token".into(),
    )
}

struct Tokens {
    access: String,
    until: Instant,
    renewal: String,
}

type Slot = Arc<tokio::sync::Mutex<Option<Tokens>>>;
static PASSES: Mutex<Option<HashMap<String, Slot>>> = Mutex::new(None);

fn slot(key: &str) -> Slot {
    let mut passes = PASSES.lock().unwrap_or_else(PoisonError::into_inner);
    let passes = passes.get_or_insert_with(HashMap::new);
    Arc::clone(passes.entry(key.to_string()).or_default())
}

/// Where the renewal is in the credential store.
fn place(key: &str) -> String {
    format!("app-{key}")
}

/// What opens Sage for one connection.
#[derive(Clone)]
pub(super) struct Pass {
    client: String,
    secret: String,
    /// The name of the key, which the renewal is kept under too.
    key: String,
    token: String,
}

const AGAIN: &str =
    "Sage asks you to sign in again. Open Settings under Keys and choose “Sign in again”.";

impl Pass {
    pub fn of(connection: &Connection, secret: &str) -> Result<Self, String> {
        let client = connection.settings.get("client").cloned();
        Ok(Self {
            client: client.ok_or("The Client ID is missing.")?,
            secret: secret.to_string(),
            key: connection.key.clone(),
            token: places(connection).1,
        })
    }

    /// The access that Sage takes now, renewed when it ends or when `refused`
    /// is the one that Sage just did not take.
    pub async fn access(&self, refused: Option<&str>) -> Result<String, Trouble> {
        let mut held = slot(&self.key).lock_owned().await;
        if let Some(tokens) = held.as_ref() {
            if tokens.until > Instant::now() + SPARE && refused != Some(tokens.access.as_str()) {
                return Ok(tokens.access.clone());
            }
        }
        let own = self.clone();
        // It goes on when nobody waits any more: the new renewal must be kept.
        let renewed = tokio::spawn(async move {
            let renewal = match held.as_ref() {
                Some(tokens) => tokens.renewal.clone(),
                None => {
                    let name = place(&own.key);
                    crate::outlook::apart(move || crate::outlook::vault()?.read(&name))
                        .await?
                        .ok_or_else(|| signed_out(AGAIN))?
                }
            };
            let tokens = own
                .tokens(&[("grant_type", "refresh_token"), ("refresh_token", &renewal)])
                .await?;
            keep(&own.key, &tokens.renewal).await?;
            let access = tokens.access.clone();
            *held = Some(tokens);
            Ok(access)
        });
        renewed
            .await
            .unwrap_or_else(|_| Err(Trouble::here("The sign-in could not be renewed.")))
    }

    async fn tokens(&self, form: &[(&str, &str)]) -> Result<Tokens, Trouble> {
        let who = [
            ("client_id", self.client.as_str()),
            ("client_secret", self.secret.as_str()),
        ];
        let body: Vec<String> = who
            .iter()
            .chain(form)
            .map(|(name, value)| format!("{name}={}", percent(value)))
            .collect();
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/x-www-form-urlencoded"),
        );
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        let request = Prepared {
            method: Method::Post,
            url: reqwest::Url::parse(&self.token)
                .map_err(|_| Trouble::here("The address of Sage is not valid."))?,
            headers,
            body: Some(body.join("&").into_bytes()),
            signed: true,
            follow: false,
            typed: cfg!(test),
        };
        let fetched = send_prepared(request, Duration::from_secs(30), 1024 * 1024)
            .await
            .map_err(|failed| Trouble {
                again: true,
                ..Trouble::here(failed.message)
            })?;
        let value: Value = serde_json::from_slice(&fetched.bytes).unwrap_or_default();
        let text = |name: &str| value[name].as_str().unwrap_or("").to_string();
        let status = fetched.status.as_u16();
        if fetched.status.is_success() && !text("access_token").is_empty() {
            let lasts = value["expires_in"].as_u64().unwrap_or(300).min(86_400);
            return Ok(Tokens {
                access: text("access_token"),
                until: Instant::now() + Duration::from_secs(lasts),
                renewal: text("refresh_token"),
            });
        }
        Err(match text("error").as_str() {
            "invalid_grant" => signed_out(AGAIN),
            "invalid_client" | "unauthorized_client" => Trouble {
                status: 401,
                ..Trouble::here("Sage does not accept the Client ID or the Client Secret. Copy both again from your app at developer.sage.com.")
            },
            _ if status == 429 || status >= 500 => Trouble {
                again: true,
                status,
                ..Trouble::here("Sage is too busy to sign in right now. Try again in a few minutes.")
            },
            _ => Trouble::here(format!("Sage refused the sign-in (error {status}).")),
        })
    }
}

fn signed_out(text: &str) -> Trouble {
    Trouble {
        status: 401,
        ..Trouble::here(text)
    }
}

async fn keep(key: &str, renewal: &str) -> Result<(), String> {
    let (name, renewal) = (place(key), renewal.to_string());
    crate::outlook::apart(move || crate::outlook::vault()?.write(&name, &renewal)).await
}

pub(super) async fn forget(key: &str) -> Result<(), String> {
    let slot = slot(key);
    let mut held = slot.lock().await;
    let name = place(key);
    crate::outlook::apart(move || crate::outlook::vault()?.remove(&name)).await?;
    *held = None;
    Ok(())
}

/// Start a sign-in and return the page to open in the browser.
pub async fn begin(db: &Db, new: NewConnection) -> Result<String, String> {
    let app = app("sage").ok_or("Orchevia does not know this app.")?;
    let (connection, secret) = connections::prepare(db, app, &new)?;
    start(db, connection, secret, PORT).await
}

pub(super) async fn start(
    db: &Db,
    connection: Connection,
    secret: String,
    port: u16,
) -> Result<String, String> {
    cancel();
    let app = app("sage").ok_or("Orchevia does not know this app.")?;
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(|_| {
        format!("Another program on this computer uses the address localhost:{port}. Close it, or wait a moment, and start the sign-in again.")
    })?;
    let secrets = Secrets::new();
    let origin = format!("http://localhost:{port}");
    let back = format!("{origin}{PATH}");
    let pass = Pass::of(&connection, &secret)?;
    let form = [
        ("client_id", pass.client.as_str()),
        ("response_type", "code"),
        ("redirect_uri", &back),
        ("scope", "full_access"),
        ("state", &secrets.state),
        ("code_challenge", &secrets.challenge()),
        ("code_challenge_method", "S256"),
    ];
    let form: Vec<String> = (form.iter())
        .map(|(name, value)| format!("{name}={}", percent(value)))
        .collect();
    let link = format!("{}&{}", places(&connection).0, form.join("&"));
    let (stop, mut stopped) = watch::channel(false);
    let (tell, end) = oneshot::channel();
    let db = Arc::clone(db);
    tokio::spawn(async move {
        let page = Page {
            origin: &origin,
            path: PATH,
            state: &secrets.state,
        };
        let waited = tokio::select! {
            _ = stopped.wait_for(|stop| *stop) => None,
            waited = wait_for(page, listener) => Some(waited),
        };
        let ended = match waited {
            None => Ok(None),
            Some(Err(problem)) => Err(problem),
            Some(Ok((answer, page))) => {
                let done = async {
                    let code = match answer {
                        Back::Code(code) => code,
                        Back::Refused { .. } => return Err(
                            "You did not allow it on the page of Sage, so nothing was connected."
                                .to_string(),
                        ),
                    };
                    let tokens = pass
                        .tokens(&[
                            ("grant_type", "authorization_code"),
                            ("code", &code),
                            ("redirect_uri", &back),
                            ("code_verifier", &secrets.verifier),
                        ])
                        .await
                        .map_err(|trouble| trouble.message)?;
                    if tokens.renewal.is_empty() {
                        return Err("Sage did not allow Orchevia to stay signed in.".into());
                    }
                    keep(&connection.key, &tokens.renewal).await?;
                    *slot(&connection.key).lock().await = Some(tokens);
                    connections::keep_checked(&db, app, connection, &secret).await
                };
                let done = done.await;
                say_done(page, done.is_ok()).await;
                done.map(Some)
            }
        };
        let _ = tell.send(ended);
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

pub fn cancel() {
    let going = GOING.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(going) = going {
        let _ = going.stop.send(true);
    }
}
