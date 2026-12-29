//! Optional paired workspace. Only an explicit local action grants authority.
//! The relay is untrusted, even after signing in.
mod graph;
mod setup;
mod sync;
use crate::{
    db::SqliteDb,
    workflow::Workflow,
    workflow_history::{self, Change},
};
use chrono::Utc;
pub use graph::{digest, execution_digest, identifier, safe_text, Graph};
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
    node_ids: Vec<String>,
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
    /// Preserve the original layout when accepting an edit first seen
    /// by an older client without version history.
    fn legacy_layout(&self, db: &SqliteDb, draft: &Draft) -> Option<Draft> {
        if !self.node_ids.is_empty()
            || self.relinking
            || self.shared_at <= 0
            || self.grant.revision != 1
            || self.graph.steps.len() != draft.graph.steps.len()
        {
            return None;
        }
        let mut layout = self.graph.clone();
        for (step, next) in layout.steps.iter_mut().zip(&draft.graph.steps) {
            step.x = next.x;
            step.y = next.y;
        }
        if layout != draft.graph
            || db
                .get_workflow(&self.local_id)
                .ok()??
                .updated_at
                .timestamp_millis()
                > self.shared_at
        {
            return None;
        }
        Some(Draft {
            id: self.grant.id.clone(),
            revision: self.grant.revision,
            updated_at: self.shared_at,
            deleted: false,
            graph: self.graph.clone(),
        })
    }

    fn updated_workflow(
        &mut self,
        db: &SqliteDb,
        draft: &Draft,
        explicit: bool,
        restore: bool,
    ) -> Result<(String, Workflow)> {
        let current = db
            .get_workflow(&self.local_id)
            .map_err(storage)?
            .ok_or("Workflow no longer available.")?
            .definition;
        if digest(&current)? != self.fingerprint {
            return Err("Local changes arrived. Sync before accepting a different version.".into());
        }
        let saved = if restore {
            let conn = db.connection().map_err(storage)?;
            initialize(&conn)?;
            conn.query_row("SELECT definition FROM workspace_versions WHERE workflow_id=? AND share=? AND revision=? AND graph_hash=?",
                params![self.local_id,draft.id,draft.revision,digest(&draft.graph)?],|r|r.get::<_,String>(0)).optional().map_err(storage)?
        } else {
            None
        };
        let updated = if let Some(raw) = saved {
            let w = Workflow::from_json(&raw).map_err(storage)?;
            if w.id != self.local_id {
                return Err("Version belongs to a different workflow.".into());
            }
            w
        } else {
            draft.graph.update_local(&self.graph, &current, explicit)?
        };
        if explicit
            && crate::workflow::validate_workflow(&updated)
                .iter()
                .any(|issue| issue.severity == crate::workflow::ValidationSeverity::Error)
        {
            return Err("This version needs configuration. Save a separate copy and fix the flagged steps before replacing the workflow.".into());
        }
        self.node_ids = updated.nodes.iter().map(|n| n.id.clone()).collect();
        let new_hash = digest(&updated)?;
        let previous = std::mem::replace(&mut self.fingerprint, new_hash);
        if self.grant.can_watch && self.fingerprint != previous {
            self.prior_versions.insert(0, previous.clone());
            self.prior_versions.truncate(16);
        }
        self.graph = draft.graph.clone();
        self.grant.can_check = false;
        self.grant.revision = draft.revision;
        self.pending = restore;
        self.conflict = false;
        self.relinking = false;
        Ok((previous, updated))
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
    /// Four preceding shared outlines, plus the current version in drafts.
    #[serde(default)]
    pub history: Vec<Draft>,
    #[serde(default)]
    pub applied: u64,
    #[serde(default)]
    pub reports: bool,
    /// Public confirmation tag only. The ECDH secret stays in the OS vault.
    #[serde(default)]
    pub browser_id: Option<String>,
    /// A separate, desktop-only grant. Public rotation IDs, never credentials.
    #[serde(default)]
    pub workspace_access: Option<String>,
    /// V2 grants are opt-in. Older clients reject this field rather than
    /// interpreting the account grant as an original-browser grant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_access: Option<String>,
    #[serde(default)]
    pub input_access: Option<String>,
    #[serde(default)]
    pub report_salt: Option<String>,
    /// Local workflow -> (shared outline, approved execution digest). Never
    /// transferred by an outline, setup copy or web permissions update.
    #[serde(default)]
    pub starts: BTreeMap<String, (String, String)>,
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
    #[serde(skip)]
    node_ids: Vec<String>,
    pub fingerprint: String,
    pub graph: Graph,
    pub eligible: bool,
    pub outline_available: bool,
    pub reason: Option<String>,
}
fn step_aliases(ids: &[String], previous: Option<&Link>) -> Vec<String> {
    ids.iter()
        .map(|local| {
            previous
                .and_then(|old| {
                    old.node_ids
                        .iter()
                        .position(|id| id == local)
                        .and_then(|i| old.graph.steps.get(i))
                })
                .map_or_else(
                    || Uuid::new_v4().simple().to_string(),
                    |step| step.id.clone(),
                )
        })
        .collect()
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
        node_ids: w.nodes.iter().map(|n| n.id.clone()).collect(),
        reason,
        fingerprint: digest(&w)?,
        outline_available,
        eligible: outline_available && graph.eligible(&w),
        graph,
    })
}
pub(crate) fn display_key(id: &str) -> String {
    format!("workspace.online-labels.{id}")
}

fn mark_display(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<()> {
    tx.execute(
        "INSERT OR IGNORE INTO settings(key,value) VALUES(?,'1')",
        [display_key(id)],
    )
    .map_err(storage)?;
    Ok(())
}
/// A copy shows the same names and step labels as its source. If some of them
/// came from the web, they stay out of shared memory there too.
pub fn copy_display(db: &SqliteDb, source: &str, copy: &str) -> Result<()> {
    db.connection()
        .map_err(storage)?
        .execute(
            "INSERT OR IGNORE INTO settings(key,value) SELECT ?,value FROM settings WHERE key=?",
            [display_key(copy), display_key(source)],
        )
        .map_err(storage)?;
    Ok(())
}
fn initialize(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS paired_workspace(singleton INTEGER PRIMARY KEY CHECK(singleton=1),state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS workspace_versions(workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,share TEXT NOT NULL,revision INTEGER NOT NULL,graph_hash TEXT NOT NULL,definition TEXT NOT NULL,PRIMARY KEY(workflow_id,share,revision));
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
        self.save_changes(db, &[])
    }
    fn save_changes(&self, db: &SqliteDb, changes: &[(String, Workflow)]) -> Result<()> {
        let mut conn = db.connection().map_err(storage)?;
        initialize(&conn)?;
        if self.device_id.is_empty() {
            let tx = conn.transaction().map_err(storage)?;
            tx.execute("DELETE FROM paired_workspace", [])
                .map_err(storage)?;
            tx.execute("DELETE FROM workspace_versions", [])
                .map_err(storage)?;
            tx.execute("DELETE FROM workspace_checks", [])
                .map_err(storage)?;
            // The service removes a disconnected computer's report links.
            tx.execute("DELETE FROM shared_reports", [])
                .map_err(storage)?;
            tx.commit().map_err(storage)?;
        } else {
            let encoded = serde_json::to_string(self).map_err(storage)?;
            let tx = conn.transaction().map_err(storage)?;
            // The local definition and its acknowledged online revision
            // must advance together, even if the application is restarted.
            for (before, w) in changes {
                let raw: String = tx
                    .query_row(
                        "SELECT definition FROM workflows WHERE id=?",
                        [&w.id],
                        |r| r.get(0),
                    )
                    .map_err(storage)?;
                let current = Workflow::from_json(&raw).map_err(storage)?;
                if digest(&current)? != *before {
                    return Err("Local changes arrived. Compare the latest versions.".into());
                }
                // A synced display label must never become instructions to
                // an agent via the next run's shared memory. Keep provenance
                // after disconnect, even if a run finishes much later.
                if w.name != current.name
                    || w.nodes
                        .iter()
                        .zip(&current.nodes)
                        .any(|(a, b)| a.label != b.label)
                    || w.nodes.len() != current.nodes.len()
                {
                    mark_display(&tx, &w.id)?;
                }
                let definition = serde_json::to_string(w).map_err(storage)?;
                let now = Utc::now();
                let change = Change {
                    remote: true,
                    ..Change::default()
                };
                workflow_history::keep(&tx, w, change, now).map_err(storage)?;
                tx.execute(
                    "UPDATE workflows SET name=?1,definition=?2,updated_at=?3,remote_at=?3 WHERE id=?4",
                    params![w.name, definition, now.to_rfc3339(), w.id],
                )
                .map_err(storage)?;
            }
            // Keep private, executable history in SQLite only. Never serialize
            // these snapshots, or workflow_history, into a workspace view,
            // export or sync request.
            tx.execute("DELETE FROM workspace_versions WHERE share NOT IN (SELECT json_extract(value,'$.grant.id') FROM json_each(?,'$.links'))",[&encoded]).map_err(storage)?;
            // Keep only an opaque pointer to an acknowledged draft, never a grant,
            // pairing secret or workflow body. Re-pairing still requires consent.
            for link in &self.links {
                if link.grant.can_edit
                    && link.grant.revision > 0
                    && !link.pending
                    && !link.conflict
                    && !link.suspended
                {
                    let raw:Option<String>=tx.query_row("SELECT definition FROM workflows WHERE id=? AND NOT EXISTS(SELECT 1 FROM workspace_versions WHERE workflow_id=? AND share=? AND revision=?)",
                        params![link.local_id,link.local_id,link.grant.id,link.grant.revision],|r|r.get(0)).optional().map_err(storage)?;
                    if let Some(raw) = raw {
                        if Workflow::from_json(&raw)
                            .ok()
                            .is_some_and(|w| digest(&w).as_ref() == Ok(&link.fingerprint))
                        {
                            tx.execute(
                                "INSERT OR IGNORE INTO workspace_versions VALUES(?,?,?,?,?)",
                                params![
                                    link.local_id,
                                    link.grant.id,
                                    link.grant.revision,
                                    digest(&link.graph)?,
                                    raw
                                ],
                            )
                            .map_err(storage)?;
                            tx.execute("DELETE FROM workspace_versions WHERE workflow_id=?1 AND share=?2 AND revision NOT IN (SELECT revision FROM workspace_versions WHERE workflow_id=?1 AND share=?2 ORDER BY revision DESC LIMIT 5)",params![link.local_id,link.grant.id]).map_err(storage)?;
                        }
                    }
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
            let mut graph = p.graph;
            if grant.revision > 0 {
                graph.aliases(step_aliases(&p.node_ids, previous))?;
            }
            graph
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
            node_ids: p.node_ids,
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
                // A conflict can be compared again after the local editor
                // fixes unsupported fields. Never upload an unmatched outline.
                if !l.conflict {
                    l.suspend();
                }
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
        let mut step_offsets = vec![];
        if !watched.is_empty() {
            use crate::db::RunStatus;
            const MAX_RUNS: usize = 16;
            for (id, run) in db.workspace_run_stamps(&watched).map_err(storage)? {
                let workflow_id = &run.workflow_id;
                let active = matches!(run.status, RunStatus::Running | RunStatus::Paused);
                if active && runs.len() == MAX_RUNS {
                    continue;
                }
                let Some(l) = self.links.iter().find(|l| {
                    &l.local_id == workflow_id
                        && run.started_at.timestamp_millis() >= l.shared_at
                        && l.grant.can_watch
                        && shares.contains(&l.grant)
                }) else {
                    continue;
                };
                let Some(mut w) = db.get_run_snapshot(&id).map_err(storage)? else {
                    continue;
                };
                let fingerprint = digest(&w)?;
                let current = fingerprint == l.fingerprint;
                if !current && !l.prior_versions.contains(&fingerprint) {
                    continue;
                }
                // The revision here identifies the matching outline used
                // for labels. A previously watched snapshot must match the
                // entire current definition after changing only coordinates.
                let same_outline = if current {
                    true
                } else if l.grant.can_edit && w.nodes.len() == l.graph.steps.len() {
                    for (node, step) in w.nodes.iter_mut().zip(&l.graph.steps) {
                        node.position.x = step.x;
                        node.position.y = step.y;
                    }
                    digest(&w)? == l.fingerprint
                } else {
                    false
                };
                let mut steps = Vec::new();
                let mut offsets = Vec::new();
                for crate::db::StepStamp {
                    node_id,
                    status,
                    duration,
                    start,
                } in db.workspace_step_stamps(&id).map_err(storage)?
                {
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
                        offsets.push(start.and_then(|s| {
                            u64::try_from(s.timestamp_millis() - run.started_at.timestamp_millis())
                                .ok()
                        }));
                        steps.push(json!({"label":format!("Step {}",pos+1),"status":status,"durationMs":duration}));
                    }
                }
                steps.reverse();
                // Zero always renders numbered steps. Never relabel
                // history from a different or conflicting definition.
                let revision = if same_outline && !l.conflict {
                    l.grant.revision
                } else {
                    0
                };
                let mut item = json!({"shareId":l.grant.id,"revision":revision,"id":digest(&(&self.device_id,&id))?,"name":l.graph.name,"startedAt":run.started_at.timestamp_millis(),"status":run.status,"steps":steps});
                if let Some(end) = run.finished_at {
                    item["finishedAt"] = json!(end.timestamp_millis())
                }
                // With a full queue of active runs, leave room for the most
                // recent eligible finish so the browser sees its outcome.
                if runs.len() == MAX_RUNS {
                    runs.pop();
                    step_offsets.pop();
                }
                offsets.reverse();
                step_offsets.push(offsets);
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
        // Keep offsets separate so an older relay can still accept the
        // original strict RunSummary shape. Never send them for withheld runs.
        if allowed.runs && !step_offsets.is_empty() {
            result["stepOffsets"] = json!(step_offsets);
        }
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
    /// Only terminal runs already in this exact, consented progress batch.
    /// The map stays on desktop. The wire ID is opaque to the website.
    pub fn report_runs(&self, db: &SqliteDb, payload: &Value) -> Result<Vec<(String, String)>> {
        if !self.reports || self.paused || self.allowed.is_some_and(|a| !a.runs) {
            return Ok(vec![]);
        }
        let ids: Vec<_> = self
            .links
            .iter()
            .filter(|l| l.grant.can_watch && !l.suspended)
            .map(|l| l.local_id.as_str())
            .collect();
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut result = vec![];
        for (id, run) in db.workspace_run_stamps(&ids).map_err(storage)? {
            if run.finished_at.is_none() || run.status != crate::db::RunStatus::Succeeded {
                continue;
            }
            let opaque = digest(&(&self.device_id, &id))?;
            if payload["runs"].as_array().is_some_and(|runs| {
                runs.iter()
                    .any(|r| r["id"] == opaque && r["finishedAt"].is_number())
            }) {
                result.push((opaque, id));
            }
        }
        Ok(result)
    }
    /// The poll can upload only one queued workflow. A second pending
    /// local save may already be behind an online edit in the same batch.
    pub fn needs_comparison(&self, local_id: &str) -> bool {
        self.links.iter().any(|l| {
            l.local_id == local_id
                && l.grant.can_edit
                && self.drafts.iter().any(|d| {
                    !d.deleted
                        && d.id == l.grant.id
                        && (l.conflict || d.revision > l.grant.revision)
                })
        })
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
    /// The service stored an upload whose answer got lost, and the workflow
    /// changed here since. `draft` is that upload, so nobody else wrote there:
    /// the change follows it as the next version.
    pub fn continue_from(&mut self, id: &str, draft: &Draft) -> bool {
        let Some(link) = self
            .links
            .iter_mut()
            .find(|l| l.grant.id == id && l.can_upload())
        else {
            return false;
        };
        if draft.id != id
            || draft.deleted
            || draft.revision != link.grant.revision.saturating_add(1)
            || draft.graph == link.graph
            || draft.validate().is_err()
        {
            return false;
        }
        link.relinking = false;
        link.grant.revision = draft.revision;
        true
    }
    fn keep_previous(&mut self, d: &Draft) {
        if let Some(old) = self
            .drafts
            .iter()
            .find(|x| x.id == d.id && !x.deleted && x.revision < d.revision)
        {
            self.history
                .retain(|v| v.id != old.id || v.revision != old.revision);
            self.history.insert(0, old.clone());
        }
        let mut count = 0;
        self.history.retain(|v| {
            if v.id != d.id {
                return true;
            }
            count += 1;
            count < 5 && v.revision < d.revision
        });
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
        for d in &response.drafts {
            if !d.deleted {
                self.keep_previous(d);
            }
        }
        self.history
            .retain(|v| response.drafts.iter().any(|d| !d.deleted && d.id == v.id));
        for link in &mut self.links {
            // Receiving an outline never edits the saved workflow. A newer
            // identical outline (e.g. a lost reply to Reject) needs no review.
            if !link.pending && !link.suspended && link.grant.can_edit && link.grant.revision > 0 {
                if let Some(same) = response.drafts.iter().find(|d| {
                    d.id == link.grant.id
                        && !d.deleted
                        && d.revision > link.grant.revision
                        && d.graph == link.graph
                }) {
                    link.grant.revision = same.revision;
                    link.grant.can_check = false;
                    link.conflict = false;
                    link.relinking = false;
                }
            }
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
    /// Prepare a single conditional write. Never queue a rejection for a
    /// later sync. An absent fingerprint means delete an unlinked draft only.
    pub fn rejection(
        &self,
        db: &SqliteDb,
        draft: &Draft,
        fingerprint: Option<&str>,
    ) -> Result<Value> {
        if self.device_id.is_empty()
            || self.paused
            || self.allowed.is_some_and(|s| !s.workflows)
            || draft.deleted
            || !self.drafts.contains(draft)
        {
            return Err("Check the current draft and sharing permissions.".into());
        }
        let found = self.links.iter().find(|link| link.grant.id == draft.id);
        if found.is_none() && fingerprint.is_none() {
            return Ok(
                json!({"v":1,"draft":{"id":draft.id,"baseRevision":draft.revision,"deleted":true}}),
            );
        }
        let link = found
            .filter(|l| {
                l.grant.can_edit
                    && !l.suspended
                    && !l.pending
                    && (l.conflict || l.grant.revision > 0)
                    && l.grant.revision < draft.revision
                    && Some(l.fingerprint.as_str()) == fingerprint
            })
            .ok_or("This workflow changed. Compare it again.")?;
        let mut local = preview(db, &link.local_id)?;
        local
            .graph
            .aliases(link.graph.steps.iter().map(|s| s.id.clone()).collect())?;
        if !local.outline_available
            || local.fingerprint != link.fingerprint
            || local.graph != link.graph
        {
            return Err("This workflow changed. Compare it again.".into());
        }
        Ok(
            json!({"v":1,"draft":{"id":draft.id,"baseRevision":draft.revision,"graph":link.graph,"deleted":false}}),
        )
    }

    /// The service also returns the current version on conflict. Acknowledge
    /// only the requested result, never advance to an unseen edit.
    pub fn rejected(
        &mut self,
        db: &SqliteDb,
        draft: &Draft,
        fingerprint: Option<&str>,
        saved: Draft,
    ) -> Result<()> {
        self.rejection(db, draft, fingerprint)?;
        if saved.id != draft.id
            || saved.revision != draft.revision.saturating_add(1)
            || saved.deleted != fingerprint.is_none()
        {
            return Err("The online version changed. Compare it again.".into());
        }
        if saved.deleted {
            self.drafts.retain(|d| d.id != draft.id);
            self.history.retain(|d| d.id != draft.id);
        } else {
            saved.validate()?;
            let link = self
                .links
                .iter_mut()
                .find(|l| l.grant.id == draft.id && l.graph == saved.graph)
                .ok_or("The online version changed. Compare it again.")?;
            link.grant.revision = saved.revision;
            link.grant.can_check = false;
            link.conflict = false;
            link.relinking = false;
            self.keep_previous(&saved);
            self.drafts.retain(|d| d.id != draft.id);
            self.drafts.push(saved);
        }
        Ok(())
    }

    /// Apply a reviewed online draft or republish a retained revision.
    /// Neither the relay nor the renderer gets to select the local row.
    pub fn apply_version(
        &mut self,
        db: &SqliteDb,
        draft: &Draft,
        expected: &str,
        latest: u32,
        restore: bool,
    ) -> Result<()> {
        let online = self
            .drafts
            .iter()
            .find(|d| d.id == draft.id && !d.deleted && d.revision == latest)
            .ok_or("The online version changed. Compare it again.")?;
        if (restore && (draft.revision >= latest || !self.history.contains(draft)))
            || (!restore && draft != online)
            || self.paused
            || self.allowed.is_some_and(|s| !s.workflows)
        {
            return Err("Check the current draft and sharing permissions.".into());
        }
        let mut next = self.clone();
        let link = next
            .links
            .iter_mut()
            .find(|l| {
                l.grant.id == draft.id
                    && l.grant.can_edit
                    && !l.suspended
                    && !l.pending
                    && l.fingerprint == expected
            })
            .ok_or("This workflow changed. Compare it again.")?;
        if !restore {
            if !link.conflict && (link.grant.revision == 0 || draft.revision <= link.grant.revision)
            {
                return Err("The online version changed. Compare it again.".into());
            }
            if let Some(old) = link.legacy_layout(db, draft) {
                if !next.history.iter().any(|d| d.id == old.id) {
                    next.history.insert(0, old);
                }
            }
        }
        let change = link.updated_workflow(db, draft, true, restore)?;
        if restore {
            link.grant.revision = latest;
        }
        next.applied = next.applied.wrapping_add(1);
        next.save_changes(db, &[change])?;
        *self = next;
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
        let mut conn = db.connection().map_err(storage)?;
        let tx = conn.transaction().map_err(storage)?;
        tx.execute(
            "INSERT INTO workflows(id,name,definition,created_at,updated_at) VALUES(?,?,?,?,?)",
            params![w.id, w.name, encoded, now, now],
        )
        .map_err(storage)?;
        mark_display(&tx, &w.id)?;
        tx.commit().map_err(storage)?;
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
    let mut projected = Graph::from_local(&w)?;
    projected.aliases(link.graph.steps.iter().map(|s| s.id.clone()).collect())?;
    if digest(&w)? != link.fingerprint || projected != link.graph || !link.graph.eligible(&w) {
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
