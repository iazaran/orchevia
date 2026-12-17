//! Optional paired workspace. Only an explicit local action grants authority.
//! The relay is untrusted, even after signing in.
mod graph;
mod setup;
mod sync;
use crate::{db::SqliteDb, workflow::Workflow};
use chrono::Utc;
pub use graph::{digest, identifier, safe_text, Graph};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
pub use setup::Setup;
use std::collections::{BTreeMap, HashSet};
pub use sync::{schedule_version, Appearance, Automatic, Scope};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
fn storage(_: impl std::fmt::Display) -> String {
    "Workspace data is unavailable on this computer.".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Draft {
    pub id: String,
    pub revision: u32,
    pub updated_at: i64,
    pub deleted: bool,
    pub graph: Graph,
}
impl Draft {
    fn validate(&self) -> Result<()> {
        if !identifier(&self.id)
            || self.revision == 0
            || self.updated_at < 0
            || self.updated_at > 8_640_000_000_000_000
        {
            return Err("Invalid online revision.".into());
        }
        self.graph.validate()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Grant {
    pub id: String,
    pub revision: u32,
    pub can_check: bool,
    pub can_edit: bool,
    pub can_watch: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Link {
    pub local_id: String,
    pub fingerprint: String,
    pub grant: Grant,
    pub graph: Graph,
    pub expires: i64,
    pub pending: bool,
    pub conflict: bool,
    #[serde(default)]
    pub suspended: bool,
    #[serde(default)]
    pub shared_at: i64,
    /// Previously watched automatic versions, never sent to the browser.
    #[serde(default)]
    prior_versions: Vec<String>,
    #[serde(default)]
    relinking: bool,
    #[serde(default)]
    outline_removed: bool,
}
impl Link {
    fn suspend(&mut self) {
        self.pending = false;
        self.suspended = true;
        self.grant.can_check = false;
        self.grant.can_watch = false;
        self.grant.can_edit = false;
    }
    fn can_upload(&self) -> bool {
        self.pending
            && !self.conflict
            && !self.suspended
            && (self.grant.can_edit || self.grant.can_check)
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct State {
    pub device_id: String,
    pub account: String,
    pub links: Vec<Link>,
    pub drafts: Vec<Draft>,
    pub last_sync: Option<i64>,
    pub receipts: Vec<Receipt>,
    #[serde(default)]
    pub automatic: Option<Automatic>,
    /// Workflow-specific choices override the pairing defaults. Never infer
    /// these from expired or suspended version grants when upgrading.
    #[serde(default)]
    pub followed: BTreeMap<String, Scope>,
    #[serde(default)]
    pub allowed: Option<Scope>,
    #[serde(default)]
    pub exceptions: Vec<String>,
    #[serde(default)]
    pub since: i64,
    #[serde(default)]
    pub skipped: usize,
    #[serde(default)]
    pub skipped_schedules: usize,
    #[serde(default)]
    pub appearance: Option<Appearance>,
    #[serde(default)]
    pub paused: bool,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Check {
    pub id: String,
    pub draft_id: String,
    pub nonce: String,
    pub revision: u32,
    pub inputs: BTreeMap<String, String>,
    pub expires: i64,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Receipt {
    pub id: String,
    pub state: String,
    pub result: String,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Incoming {
    pub drafts: Vec<Draft>,
    pub requests: Vec<Check>,
}
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Selection {
    pub workflow_id: String,
    pub fingerprint: String,
    pub can_edit: bool,
    pub can_watch: bool,
    pub can_check: bool,
    #[serde(default)]
    pub keep_both: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub fingerprint: String,
    pub graph: Graph,
    pub eligible: bool,
    pub outline_available: bool,
    pub reason: Option<String>,
}
fn progress_only(name: String) -> Graph {
    Graph {
        name,
        inputs: vec![],
        steps: vec![],
        edges: vec![],
    }
}
pub fn preview(db: &SqliteDb, id: &str) -> Result<Preview> {
    let w = db
        .get_workflow(id)
        .map_err(storage)?
        .ok_or("Workflow no longer available.")?
        .definition;
    let (graph, reason) = match Graph::from_local(&w) {
        Ok(graph) => (graph, None),
        Err(msg) if safe_text(&w.name, 80) => (progress_only(w.name.clone()), Some(msg)),
        Err(error) => return Err(error),
    };
    let outline_available = reason.is_none();
    Ok(Preview {
        reason,
        fingerprint: digest(&w)?,
        outline_available,
        eligible: outline_available && graph.eligible(&w),
        graph,
    })
}
fn initialize(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS paired_workspace(singleton INTEGER PRIMARY KEY CHECK(singleton=1),state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS workspace_checks(id TEXT PRIMARY KEY, nonce TEXT UNIQUE NOT NULL, approved_at INTEGER NOT NULL, snapshot TEXT NOT NULL, receipt TEXT NOT NULL);").map_err(storage)
}
impl State {
    pub fn load(db: &SqliteDb) -> Result<Self> {
        let conn = db.connection().map_err(storage)?;
        initialize(&conn)?;
        let value: Option<String> = conn
            .query_row(
                "SELECT state FROM paired_workspace WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage)?;
        let mut state: Self = match value {
            Some(raw) => serde_json::from_str(&raw).map_err(storage)?,
            None => return Ok(Self::default()),
        };
        // Restart, restore and reconnect never inherit check permission.
        // Legacy links have no trustworthy start time for sharing progress.
        for link in &mut state.links {
            if link.shared_at <= 0 {
                link.suspend();
            }
        }
        state.pause_checks();
        Ok(state)
    }
    pub fn pause_checks(&mut self) {
        self.expire_checks(i64::MAX);
    }
    fn expire_checks(&mut self, now: i64) {
        self.links.retain_mut(|link| {
            if now >= link.expires {
                link.grant.can_check = false;
            }
            if !link.grant.can_check && !link.grant.can_edit {
                // Keep the revision for renewal without advertising a grant.
                // A renewal must compare with the online copy, not fork it.
                if !link.grant.can_watch && !link.conflict && link.grant.revision > 0 {
                    link.suspend();
                }
                if link.pending {
                    link.pending = false;
                    link.graph = progress_only(link.graph.name.clone());
                    link.grant.id = Uuid::new_v4().to_string();
                    link.grant.revision = 0;
                }
                return link.grant.can_watch || link.suspended || link.conflict;
            }
            true
        });
    }
    // Disconnect can still remove the OS credential if other saved fields
    // fail to deserialize. Never use a partial record to resume a session.
    pub fn device_id_for_cleanup(db: &SqliteDb) -> Option<String> {
        let conn = db.connection().ok()?;
        let id: String = conn
            .query_row(
                "SELECT json_extract(state,'$.deviceId') FROM paired_workspace WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .ok()?;
        identifier(&id).then_some(id)
    }
    pub fn save(&self, db: &SqliteDb) -> Result<()> {
        let mut conn = db.connection().map_err(storage)?;
        initialize(&conn)?;
        if self.device_id.is_empty() {
            let tx = conn.transaction().map_err(storage)?;
            tx.execute("DELETE FROM paired_workspace", [])
                .map_err(storage)?;
            tx.execute("DELETE FROM workspace_checks", [])
                .map_err(storage)?;
            tx.commit().map_err(storage)?;
        } else {
            let encoded = serde_json::to_string(self).map_err(storage)?;
            let tx = conn.transaction().map_err(storage)?;
            // Keep only an opaque pointer to an acknowledged draft, never a grant,
            // pairing secret or workflow body. Re-pairing still requires consent.
            for link in &self.links {
                if link.grant.can_edit
                    && link.grant.revision > 0
                    && !link.pending
                    && !link.conflict
                    && !link.suspended
                {
                    let key = self.draft_key(&link.local_id)?;
                    let pointer = serde_json::to_string(&(&link.grant.id, link.grant.revision))
                        .map_err(storage)?;
                    tx.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",params![key,pointer]).map_err(storage)?;
                }
            }
            tx.execute("INSERT INTO paired_workspace VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET state=excluded.state",[encoded]).map_err(storage)?;
            tx.commit().map_err(storage)?;
        }
        Ok(())
    }
    fn draft_key(&self, local_id: &str) -> Result<String> {
        Ok(format!(
            "workspace.draft.{}",
            digest(&(
                option_env!("ORCHEVIA_WORKSPACE_ORIGIN"),
                &self.account,
                local_id
            ))?
        ))
    }
    pub fn share_version(
        &mut self,
        db: &SqliteDb,
        selection: Selection,
        now: i64,
        follow: bool,
    ) -> Result<()> {
        let id = selection.workflow_id.clone();
        let scope = Scope {
            workflows: selection.can_edit,
            runs: selection.can_watch,
            ..Scope::NONE
        };
        self.queue(db, selection, now)?;
        let covered = self.automatic.as_ref().is_some_and(|a| {
            a.includes(&id) && a.scope.workflows == scope.workflows && a.scope.runs == scope.runs
        }) && !self.exceptions.contains(&id);
        self.followed.remove(&id);
        if follow && (scope.workflows || scope.runs) {
            if !covered {
                self.exclude(&id);
                self.followed.insert(id, scope);
            }
        } else {
            self.exclude(&id);
        }
        Ok(())
    }
    pub fn sync_scope(&self) -> Option<Scope> {
        let mut scope = self.automatic.as_ref().map_or(Scope::NONE, |a| a.scope);
        for selected in self.followed.values() {
            scope.runs |= selected.runs;
            scope.workflows |= selected.workflows;
        }
        // A single-version grant can outlive the last followed workflow.
        // Keep fetching web restrictions and allow the owner to resume it.
        for link in &self.links {
            if !link.suspended {
                scope.runs |= link.grant.can_watch;
                scope.workflows |= link.grant.can_edit || link.grant.can_check;
            }
        }
        (self.automatic.is_some() || scope != Scope::NONE).then_some(scope)
    }
    pub fn queue(&mut self, db: &SqliteDb, selection: Selection, now: i64) -> Result<()> {
        if self.device_id.is_empty() {
            return Err("Connect this computer first.".into());
        }
        if !selection.can_check && !selection.can_watch && !selection.can_edit {
            return Err("Select at least one permission.".into());
        }
        let p = preview(db, &selection.workflow_id)?;
        if p.fingerprint != selection.fingerprint {
            return Err("This workflow changed. Review it again.".into());
        }
        if !p.outline_available && (selection.can_edit || selection.can_check) {
            return Err("Only progress can be shared for this workflow.".into());
        }
        if selection.can_check && !p.eligible {
            return Err("Only a decision tree with fixed choices can run as a check.".into());
        }
        let previous = self
            .links
            .iter()
            .find(|link| link.local_id == selection.workflow_id);
        if previous.is_none() && self.links.len() >= 24 {
            return Err("Share up to 24 workflows.".into());
        }
        if previous.is_some_and(|link| link.conflict) && !selection.keep_both {
            return Err("Keep both versions to preserve online changes.".into());
        }
        let previous = previous.filter(|_| !selection.keep_both);
        // Renewing a check must not drop a run already in progress. Only
        // uninterrupted consent for this exact local version carries over.
        let shared_at = previous
            .filter(|l| {
                selection.can_watch
                    && l.grant.can_watch
                    && !l.suspended
                    && !l.pending
                    && l.fingerprint == p.fingerprint
            })
            .map_or(now, |l| l.shared_at);
        let mut grant = Grant {
            id: previous
                .map(|l| l.grant.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            revision: previous.map_or(0, |l| l.grant.revision),
            can_edit: selection.can_edit,
            can_watch: selection.can_watch,
            can_check: selection.can_check,
        };
        let mut relinking = previous.is_some_and(|l| l.relinking);
        if selection.can_edit
            && !selection.keep_both
            && grant.revision == 0
            && !previous.is_some_and(|l| l.pending)
        {
            if let Some(pointer) = db
                .get_setting(&self.draft_key(&selection.workflow_id)?)
                .map_err(storage)?
            {
                let (id, revision): (String, u32) =
                    serde_json::from_str(&pointer).map_err(storage)?;
                if identifier(&id) && revision > 0 {
                    grant.id = id;
                    grant.revision = revision;
                    relinking = true;
                }
            }
        }
        // A status-only grant never includes workflow structure or input choices.
        let graph = if selection.can_edit || selection.can_check {
            p.graph
        } else {
            progress_only(p.graph.name)
        };
        let pending = selection.can_edit || selection.can_check;
        if !pending {
            grant.revision = 0;
            grant.id = Uuid::new_v4().to_string();
        }
        self.links.retain(|l| l.local_id != selection.workflow_id);
        self.links.push(Link {
            local_id: selection.workflow_id,
            grant,
            graph,
            fingerprint: p.fingerprint,
            pending,
            conflict: false,
            suspended: false,
            shared_at,
            prior_versions: vec![],
            relinking: pending && relinking,
            outline_removed: false,
            expires: now + 30 * 60_000,
        });
        Ok(())
    }
    pub fn outgoing(&mut self, db: &SqliteDb, now: i64, nonce: &str) -> Result<Value> {
        self.expire_checks(now);
        self.refresh_automatic(db, now)?;
        let mut shares = Vec::new();
        let mut watched = Vec::new();
        for l in &mut self.links {
            // An online edit freezes uploads and new execution, but the
            // still-approved local version can finish under observation.
            let edited = l.conflict
                && l.grant.can_watch
                && (self.followed.get(&l.local_id).is_some_and(|s| s.runs)
                    || (self
                        .automatic
                        .as_ref()
                        .is_some_and(|a| a.scope.runs && a.includes(&l.local_id))
                        && !self.exceptions.contains(&l.local_id)))
                && self.drafts.iter().any(|d| d.id == l.grant.id && !d.deleted);
            if l.suspended || (l.conflict && !edited) {
                continue;
            }
            let current = db.get_workflow(&l.local_id).map_err(storage)?;
            if current
                .as_ref()
                .and_then(|s| digest(&s.definition).ok())
                .as_ref()
                != Some(&l.fingerprint)
            {
                l.suspend();
                continue;
            }
            if !l.pending || self.allowed.is_some_and(|a| !a.workflows) {
                shares.push(l.grant.clone());
                if l.grant.can_watch && self.allowed.is_none_or(|a| a.runs) {
                    watched.push(l.local_id.as_str());
                }
            }
        }
        let mut runs = vec![];
        if !watched.is_empty() {
            use crate::db::RunStatus;
            const MAX_RUNS: usize = 16;
            for (id, workflow_id, run) in db.workspace_run_stamps(&watched).map_err(storage)? {
                let active = matches!(run.status, RunStatus::Running | RunStatus::Paused);
                if active && runs.len() == MAX_RUNS {
                    continue;
                }
                let Some(l) = self.links.iter().find(|l| {
                    l.local_id == workflow_id
                        && run.started_at.timestamp_millis() >= l.shared_at
                        && l.grant.can_watch
                        && shares.contains(&l.grant)
                }) else {
                    continue;
                };
                let Some(w) = db.get_run_snapshot(&id).map_err(storage)? else {
                    continue;
                };
                let fingerprint = digest(&w)?;
                let current = fingerprint == l.fingerprint;
                if !current && !l.prior_versions.contains(&fingerprint) {
                    continue;
                }
                let mut steps = Vec::new();
                for (node_id, status, duration) in db.workspace_step_stamps(&id).map_err(storage)? {
                    if let Some(pos) = w.nodes.iter().position(|n| n.id == node_id) {
                        if !matches!(
                            status.as_str(),
                            "running"
                                | "succeeded"
                                | "failed"
                                | "cancelled"
                                | "paused"
                                | "retrying"
                                | "skipped"
                                | "approved"
                                | "rejected"
                                | "checked"
                        ) {
                            continue;
                        }
                        steps.push(json!({"label":format!("Step {}",pos+1),"status":status,"durationMs":duration}));
                    }
                }
                steps.reverse();
                // Zero always renders numbered steps. Never relabel history
                // using the new draft or grant controls for a past version.
                let revision = if current { l.grant.revision } else { 0 };
                let mut item = json!({"shareId":l.grant.id,"revision":revision,"id":digest(&(&self.device_id,&id))?,"name":l.graph.name,"startedAt":run.started_at.timestamp_millis(),"status":run.status,"steps":steps});
                if let Some(end) = run.finished_at {
                    item["finishedAt"] = json!(end.timestamp_millis())
                }
                // With a full queue of active runs, leave room for the most
                // recent eligible finish so the browser sees its outcome.
                if runs.len() == MAX_RUNS {
                    runs.pop();
                }
                runs.push(item);
                if !active && runs.len() == MAX_RUNS {
                    break;
                }
            }
        }
        let allowed = self.allowed.unwrap_or(Scope::ALL);
        let mut grants = vec![];
        for mut grant in shares {
            grant.can_watch &= allowed.runs;
            grant.can_edit &= allowed.workflows;
            grant.can_check &= allowed.workflows;
            if !(grant.can_edit || grant.can_check || grant.can_watch) {
                continue;
            }
            let mut item = json!(grant);
            if grant.can_watch {
                if let Some(link) = self.links.iter().find(|l| l.grant.id == grant.id) {
                    item["name"] = json!(link.graph.name);
                }
            }
            grants.push(item);
        }
        if !allowed.runs {
            runs.clear();
        }
        let mut result = json!({"v":1,"failureRoutes":true,"nonce":nonce,"shares":grants,"runs":runs,"receipts":self.receipts});
        self.skipped_schedules = 0;
        if let Some(scope) = self.sync_scope() {
            result["scope"] = json!(scope);
        }
        if let Some(options) = &self.automatic {
            if allowed.schedules && options.scope.schedules {
                let (rows, skipped) = self.schedule_summaries(db, options)?;
                self.skipped_schedules = skipped;
                result["schedules"] = json!(rows);
            }
        }
        Ok(result)
    }
    pub fn pending(&self) -> Option<(&Link, Value)> {
        if self.allowed.is_some_and(|s| !s.workflows) {
            return None;
        }
        let link = self.links.iter().find(|l| l.can_upload())?;
        Some((
            link,
            json!({"v":1,"draft":{"id":link.grant.id,"baseRevision":link.grant.revision,"graph":link.graph,"deleted":false}}),
        ))
    }
    /// Only a newly consented upload based on a remembered ID may retry
    /// as a new draft. A deletion during an active link must stay deleted.
    pub fn retry_missing_pointer(&mut self, id: &str) -> bool {
        let Some(link) = self
            .links
            .iter_mut()
            .find(|l| l.grant.id == id && l.can_upload() && l.relinking)
        else {
            return false;
        };
        link.grant.id = Uuid::new_v4().to_string();
        link.grant.revision = 0;
        link.relinking = false;
        true
    }
    pub fn suspend_upload(&mut self, id: &str) {
        if let Some(link) = self
            .links
            .iter_mut()
            .find(|l| l.grant.id == id && l.can_upload())
        {
            link.suspend();
        }
    }
    pub fn accept_saved(&mut self, id: &str, draft: Draft) -> Result<()> {
        draft.validate()?;
        let link = self
            .links
            .iter_mut()
            .find(|l| l.grant.id == id && l.can_upload())
            .ok_or("Share no longer pending.")?;
        if draft.id != id
            || draft.revision != link.grant.revision.saturating_add(1)
            || draft.graph != link.graph
            || draft.deleted
        {
            link.conflict = true;
            link.pending = false;
            link.grant.can_check = false;
            return Err("The online draft changed. Compare or keep both copies.".into());
        }
        link.relinking = false;
        link.grant.revision = draft.revision;
        link.pending = false;
        Ok(())
    }
    pub fn receive(
        &mut self,
        db: &SqliteDb,
        response: Incoming,
        session: Option<&str>,
        now: i64,
    ) -> Result<()> {
        let mut ids = HashSet::new();
        if response.drafts.len() > 48 || response.requests.len() > 1 {
            return Err("Workspace response exceeds limits.".into());
        }
        for d in &response.drafts {
            d.validate()?;
            if !ids.insert(&d.id) {
                return Err("Duplicate online revision.".into());
            }
            if let Some(old) = self.drafts.iter().find(|old| old.id == d.id) {
                if old.revision > d.revision || old.revision == d.revision && old != d {
                    return Err("The online history changed unexpectedly.".into());
                }
            }
        }
        for link in &mut self.links {
            if !link.suspended
                && link.grant.revision > 0
                && !link.pending
                && !response.drafts.iter().any(|d| {
                    d.id == link.grant.id
                        && !d.deleted
                        && d.revision == link.grant.revision
                        && d.graph == link.graph
                })
            {
                link.grant.can_check = false;
                if link.grant.can_watch
                    && !response
                        .drafts
                        .iter()
                        .any(|d| d.id == link.grant.id && !d.deleted)
                {
                    link.outline_removed = true;
                    link.conflict = false;
                    link.grant.can_edit = false;
                    link.grant.id = Uuid::new_v4().to_string();
                    link.grant.revision = 0;
                    link.graph = progress_only(link.graph.name.clone());
                } else {
                    link.conflict = true;
                }
            }
        }
        self.receipts.clear();
        self.drafts = response.drafts;
        self.last_sync = Some(now);
        if let Some(session) = session {
            for c in response.requests {
                if !identifier(&c.id)
                    || session.is_empty()
                    || c.nonce != session
                    || c.expires <= now
                    // Allow ten seconds of server clock lead, never an expired request.
                    || c.expires > now + 40_000
                {
                    continue;
                }
                let approved = self.links.iter().find(|l| {
                    l.grant.id == c.draft_id
                        && l.grant.revision == c.revision
                        && l.grant.can_check
                        && !l.pending
                        && !l.suspended
                        && !l.conflict
                        && l.expires > now
                });
                let Some(l) = approved else { continue };
                let receipt = record_check(db, l, &c, now).unwrap_or_else(|_| Receipt {
                    id: c.id,
                    state: "failed".into(),
                    result: "Check unavailable on this computer.".into(),
                });
                self.receipts.push(receipt);
            }
        }
        Ok(())
    }
    /// The UI supplies the full reviewed snapshot. Never accept a newer draft
    /// via the same ID or allow a network-selected local workflow ID.
    pub fn import(&self, db: &SqliteDb, reviewed: &Draft) -> Result<String> {
        if reviewed.deleted || !self.drafts.contains(reviewed) {
            return Err("Review the current draft before saving a copy.".into());
        }
        let w = reviewed.graph.local_copy()?;
        let now = Utc::now().to_rfc3339();
        let encoded = serde_json::to_string(&w).map_err(storage)?;
        db.connection()
            .map_err(storage)?
            .execute(
                "INSERT INTO workflows(id,name,definition,created_at,updated_at) VALUES(?,?,?,?,?)",
                params![w.id, w.name, encoded, now, now],
            )
            .map_err(storage)?;
        Ok(w.id)
    }
}

fn record_check(db: &SqliteDb, link: &Link, c: &Check, now: i64) -> Result<Receipt> {
    let mut conn = db.connection().map_err(storage)?;
    initialize(&conn)?;
    let tx = conn.transaction().map_err(storage)?;
    let stored: String = tx
        .query_row(
            "SELECT definition FROM workflows WHERE id=?",
            [&link.local_id],
            |r| r.get(0),
        )
        .map_err(storage)?;
    let w: Workflow = serde_json::from_str(&stored).map_err(storage)?;
    if digest(&w)? != link.fingerprint
        || Graph::from_local(&w)? != link.graph
        || !link.graph.eligible(&w)
    {
        return Err("Review the current workflow.".into());
    }
    let used: u32 = tx
        .query_row(
            "SELECT count(*) FROM workspace_checks WHERE approved_at>?",
            [now - 60000],
            |r| r.get(0),
        )
        .map_err(storage)?;
    if used >= 6 {
        return Err("Too many checks.".into());
    }
    // Pure evaluation has no external effects. Commit snapshot, request ID,
    // per-session nonce, quota consumption and result as a single receipt.
    let receipt = Receipt {
        id: c.id.clone(),
        state: "succeeded".into(),
        result: link.graph.check(&c.inputs)?,
    };
    tx.execute(
        "INSERT INTO workspace_checks(id,nonce,approved_at,snapshot,receipt) VALUES(?,?,?,?,?)",
        params![
            c.id,
            c.nonce,
            now,
            serde_json::to_string(&(&link.graph, &c.inputs)).map_err(storage)?,
            serde_json::to_string(&receipt).map_err(storage)?
        ],
    )
    .map_err(storage)?;
    tx.execute(
        "DELETE FROM workspace_checks WHERE approved_at<?",
        [now - 86400000],
    )
    .map_err(storage)?;
    tx.commit().map_err(storage)?;
    Ok(receipt)
}

#[cfg(test)]
mod tests;
