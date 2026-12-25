//! A link to one run report that anyone with the link can read.
//!
//! The report is encrypted here with a new key for each link. The relay gets
//! the encrypted bytes, a random id and the number of days to keep them. The
//! key is only in the local list of links and in the link itself, after `#`,
//! which a browser never sends.
use super::{origin, post, Connector, Result, Session, SqliteDb, LIMITED, REVOKED};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chrono::{SecondsFormat, Utc};
use orchevia_core::{
    db::RunStatus,
    run_report::shared_text,
    shared_reports::{SharedReport, MAX_SHARED_REPORTS},
};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

/// Device routes of the relay.
pub(super) const CREATE: &str = "share-report";
pub(super) const DELETE: &str = "unshare-report";
/// The relay refuses more, counted in encoded characters.
const MAX_DATA: usize = 200_000;
const DAYS: [u32; 3] = [1, 7, 30];

const FAILED: &str = "Could not encrypt the report.";
const NO_SERVICE: &str = "This build of Orchevia has no workspace service for report links.";
const CONNECT: &str =
    "To share a link, connect this computer first in Settings under Connected devices.";
const OFFLINE: &str =
    "This computer is not connected right now. Check Connected devices in Settings.";
const NEWER: &str = "Report links need a newer workspace service.";
const FULL: &str =
    "Your account has 20 active report links. Delete one on this or another computer first.";
const TOO_LONG: &str = "This report is too long for a link. Save it as a file instead.";

/// What a refused request means. An older relay does not know these routes,
/// and it turns a large request away before it looks at the route.
pub(super) fn refusal(status: u16) -> &'static str {
    if status == 409 {
        FULL
    } else {
        NEWER
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    id: String,
    url: String,
    run_id: String,
    title: String,
    /// Unix milliseconds.
    created_at: i64,
    expires_at: i64,
}
#[derive(Debug, Serialize)]
pub struct Links {
    /// Why no link can be made or deleted now.
    issue: Option<String>,
    links: Vec<Link>,
}
impl Link {
    fn new(base: &str, saved: SharedReport) -> Self {
        Self {
            url: format!("{base}/r/{}#{}", saved.id, saved.secret),
            id: saved.id,
            run_id: saved.run_id,
            title: saved.title,
            created_at: saved.created_at,
            expires_at: saved.expires_at,
        }
    }
}

const LOCAL: &str = "Nothing of this run may leave this computer, so its report gets no link. You can copy the text or save it as a file.";

/// What a reader sees. The relay cannot read any of it, also not the title.
#[derive(Serialize)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "camelCase")]
struct Content {
    title: String,
    text: String,
    finished_at: Option<String>,
}
impl Content {
    fn read(db: &SqliteDb, run_id: &str, result_id: i64) -> Result<Self> {
        let failed = |e: orchevia_core::db::DbError| e.to_string();
        let run = db
            .get_run(run_id)
            .map_err(failed)?
            .ok_or("This run is no longer in Orchevia.")?;
        if !matches!(
            run.status,
            RunStatus::Succeeded | RunStatus::Failed | RunStatus::Cancelled
        ) {
            return Err("Wait until the run has finished.".into());
        }
        // The service cannot read a report, but it would hold it.
        if orchevia_core::private_mode::of_run(db, run_id).is_local() {
            return Err(LOCAL.into());
        }
        let text = db
            .list_node_results(run_id)
            .map_err(failed)?
            .into_iter()
            .find(|row| row.id == result_id)
            .map(|row| shared_text(&row.stdout, run.execution.options.note()))
            .filter(|text| !text.trim().is_empty())
            .ok_or("This run has no report.")?;
        // The name shown in Runs: today's, or the saved one of a deleted workflow.
        let title = match db.get_workflow(&run.workflow_id).map_err(failed)? {
            Some(workflow) => Some(workflow.name),
            None => db.get_run_snapshot(run_id).map_err(failed)?.map(|w| w.name),
        };
        Ok(Self {
            title: title.unwrap_or(run.workflow_id),
            text,
            finished_at: run
                .finished_at
                .map(|at| at.to_rfc3339_opts(SecondsFormat::Secs, true)),
        })
    }
    /// `iv` must be new for each use of `key`.
    fn seal(&self, key: &[u8; 32], iv: [u8; 12], id: &str) -> Result<String> {
        let mut bytes = serde_json::to_vec(self).map_err(|_| FAILED)?;
        LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).map_err(|_| FAILED)?)
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(iv),
                Aad::from(format!("orchevia-share-v1.{id}")),
                &mut bytes,
            )
            .map_err(|_| FAILED)?;
        Ok(B64.encode([&iv[..], &bytes].concat()))
    }
}
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| FAILED)?;
    Ok(bytes)
}

#[derive(Deserialize)]
struct Created {
    expires: i64,
}
impl Session {
    /// The credential and id of the connected computer.
    fn sharing(&mut self, db: &SqliteDb) -> Result<(Arc<String>, String)> {
        origin().ok_or(NO_SERVICE)?;
        let device = self.read(db)?.device_id;
        if device.is_empty() {
            return Err(CONNECT.into());
        }
        Ok((self.active.clone().ok_or(OFFLINE)?, device))
    }
}
impl Connector {
    pub async fn shared_reports(&self, db: &SqliteDb) -> Result<Links> {
        let mut session = self.inner.lock().await;
        let issue = session.sharing(db).err();
        let device = session.read(db)?.device_id;
        let saved = db
            .shared_reports(&device, Utc::now().timestamp_millis())
            .map_err(|e| e.to_string())?;
        let base = origin().unwrap_or_default();
        Ok(Links {
            issue,
            links: saved.into_iter().map(|s| Link::new(base, s)).collect(),
        })
    }
    pub async fn share_report(
        &self,
        db: &SqliteDb,
        run_id: String,
        result_id: i64,
        days: u32,
    ) -> Result<Link> {
        if !DAYS.contains(&days) {
            return Err("Choose 1, 7 or 30 days.".into());
        }
        let base = origin().ok_or(NO_SERVICE)?;
        let (token, device) = self.inner.lock().await.sharing(db)?;
        let created_at = Utc::now().timestamp_millis();
        let active = db.shared_reports(&device, created_at);
        if active.map_err(|e| e.to_string())?.len() >= MAX_SHARED_REPORTS {
            return Err(FULL.into());
        }
        let content = Content::read(db, &run_id, result_id)?;
        let key = random()?;
        let id = B64.encode(random::<16>()?);
        let data = content.seal(&key, random()?, &id)?;
        if data.len() > MAX_DATA {
            return Err(TOO_LONG.into());
        }
        let request = json!({"v": 1, "id": id, "days": days, "data": data});
        let sent = post::<Created>(&token, CREATE, request).await;
        // The lock keeps a disconnect from forgetting the links in between.
        let mut session = self.inner.lock().await;
        let made = sent.and_then(|created| {
            if session.read(db)?.device_id != device {
                return Err("Pairing changed.".into());
            }
            let link = SharedReport {
                id: id.clone(),
                secret: B64.encode(key),
                run_id,
                title: content.title,
                device,
                created_at,
                expires_at: created.expires,
            };
            db.save_shared_report(&link).map_err(|e| e.to_string())?;
            Ok(Link::new(base, link))
        });
        drop(session);
        if made
            .as_ref()
            .is_err_and(|e| ![FULL, NEWER, LIMITED, REVOKED].contains(&e.as_str()))
        {
            // The relay may have kept a report that nobody can open or find.
            let _ = post::<Value>(&token, DELETE, json!({"v": 1, "id": id})).await;
        }
        made
    }
    pub async fn delete_shared_report(&self, db: &SqliteDb, id: String) -> Result<()> {
        let (token, _) = self.inner.lock().await.sharing(db)?;
        post::<Value>(&token, DELETE, json!({"v": 1, "id": id})).await?;
        db.forget_shared_report(&id).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests;
