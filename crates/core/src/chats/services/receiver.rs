//! Meta and Microsoft bring messages only to a public address. The person has
//! a small receiver for that in their own account at Cloudflare
//! (`crate::receiver`), and this computer takes the messages from there.

use super::{teams, whatsapp, Collected, Looking, Service};
use crate::business::Trouble;
use crate::chats::line::Line;
use serde_json::Value;

/// The part of the address that tells two connections apart. It says nothing
/// about the person.
pub(crate) fn source(line_app: &str, account: &str) -> String {
    use sha2::{Digest, Sha256};
    let name = account.trim().to_lowercase();
    let digest = Sha256::digest(format!("{line_app}\0{name}").as_bytes());
    let short: String = digest
        .iter()
        .take(5)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{line_app}-{short}")
}

/// What the person copies to Meta or Microsoft, with the word that Meta asks for.
pub(crate) fn address(
    db: &crate::db::SqliteDb,
    app: &str,
    account: &str,
) -> Result<Option<(String, String)>, String> {
    let Some(receiver) = crate::chats::setup::saved(db)? else {
        return Ok(None);
    };
    let key = crate::chats::setup::key(&receiver)?;
    let source = source(app, account);
    Ok(Some((
        crate::receiver::inbound_address(&receiver.address, &key, &source),
        crate::receiver::verify_word(&key),
    )))
}

pub(super) async fn collect(line: &Line, looking: Looking<'_>) -> Result<Collected, Trouble> {
    let Looking { db, state, .. } = looking;
    let receiver = crate::chats::setup::saved(db)?.ok_or_else(|| {
        line.trouble(format!(
            "{} brings messages only to a public address. Set up your receiver in Settings under Apps.",
            line.app.name
        ))
    })?;
    let key = crate::chats::setup::key(&receiver)?;
    if line.service == Service::WhatsApp {
        whatsapp::needs_secret(line)?;
    }
    let after = state["after"].as_i64().unwrap_or(0);
    let source = source(&line.app.id, &line.account);
    let taken = crate::receiver::take(&receiver.address, &key, &source, after);
    let taken = taken.await.map_err(|problem| Trouble {
        again: true,
        ..line.trouble(problem)
    })?;
    let mut found = Collected {
        more: taken.more,
        ..Collected::default()
    };
    let mut doubtful = false;
    for letter in &taken.letters {
        let body: Value = serde_json::from_str(&letter.body).unwrap_or_default();
        let header = |name: &str| letter.headers.get(name).map_or("", String::as_str);
        match line.service {
            Service::WhatsApp => {
                let signature = header("x-hub-signature-256");
                if whatsapp::is_signed(line, &letter.body, signature) {
                    whatsapp::read(line, &body, &mut found);
                    doubtful = false;
                } else if signature.is_empty() {
                    eprintln!("[messages] a delivery without the signature of Meta was left out");
                } else {
                    // Somebody else sent it, or the app secret is wrong. A later
                    // one that fits shows that the secret is right. Until then
                    // it stays at the receiver, for seven days at most.
                    doubtful = true;
                }
            }
            Service::Teams => {
                let said =
                    teams::is_from_microsoft(line, &body, header("authorization"), letter.at);
                match said.await {
                    Ok(true) => found.letters.extend(teams::read(state, line, &body)),
                    Ok(false) => {
                        eprintln!("[messages] a delivery that is not from Microsoft was left out");
                    }
                    // Without its keys nobody can tell. It stays at the receiver.
                    Err(trouble) if found.letters.is_empty() => return Err(trouble),
                    Err(_) => return Ok(found),
                }
            }
            _ => {}
        }
        if !doubtful {
            // The receiver forgets it with the next question.
            state["after"] = letter.id.into();
        }
    }
    if doubtful && state["after"].as_i64().unwrap_or(0) == after {
        return Err(line.trouble(format!(
            "Messages arrive at your receiver, but the app secret of the connection “{}” does not fit them, so nobody can tell whether they come from Meta. Copy the app secret of your Meta app again, from App settings and Basic, and save it in Settings under Apps. The messages wait at the receiver for 7 days.",
            line.account
        )));
    }
    Ok(found)
}
