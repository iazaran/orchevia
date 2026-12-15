//! Optional paired workspace. Only an explicit local action grants authority.
//! The relay is untrusted, even after signing in.
mod graph;
use crate::{
    db::{RunStatus, SqliteDb},
    workflow::Workflow,
};
use chrono::Utc;
pub use graph::{digest, identifier, safe_text, Graph};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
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
}
pub fn preview(db: &SqliteDb, id: &str) -> Result<Preview> {
    let w = db
        .get_workflow(id)
        .map_err(storage)?
        .ok_or("Workflow no longer available.")?
        .definition;
    let graph = Graph::from_local(&w)?;
    Ok(Preview {
        fingerprint: digest(&w)?,
        eligible: graph.eligible(&w),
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
        for link in &mut state.links {
            link.grant.can_check = false;
        }
        Ok(state)
    }
    pub fn save(&self, db: &SqliteDb) -> Result<()> {
        let conn = db.connection().map_err(storage)?;
        initialize(&conn)?;
        if self.device_id.is_empty() {
            conn.execute("DELETE FROM paired_workspace", [])
                .map_err(storage)?;
        } else {
            let encoded = serde_json::to_string(self).map_err(storage)?;
            conn.execute("INSERT INTO paired_workspace VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET state=excluded.state",[encoded]).map_err(storage)?;
        }
        Ok(())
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
        let mut grant = Grant {
            id: previous
                .map(|l| l.grant.id.clone())
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            revision: previous.map_or(0, |l| l.grant.revision),
            can_edit: selection.can_edit,
            can_watch: selection.can_watch,
            can_check: selection.can_check,
        };
        // A status-only grant never includes workflow structure or input choices.
        let graph = if selection.can_edit || selection.can_check {
            p.graph
        } else {
            Graph {
                name: p.graph.name,
                inputs: vec![],
                steps: vec![],
                edges: vec![],
            }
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
            expires: now + 30 * 60_000,
        });
        Ok(())
    }
    pub fn outgoing(&mut self, db: &SqliteDb, now: i64, nonce: &str) -> Result<Value> {
        let mut shares = Vec::new();
        for l in &mut self.links {
            let current = db.get_workflow(&l.local_id).map_err(storage)?;
            if current
                .as_ref()
                .and_then(|s| digest(&s.definition).ok())
                .as_ref()
                != Some(&l.fingerprint)
            {
                l.grant.can_check = false;
                l.grant.can_watch = false;
                l.pending = false;
                continue;
            }
            if now >= l.expires {
                l.grant.can_check = false
            }
            if !l.pending && !l.conflict {
                shares.push(l.grant.clone());
            }
        }
        let mut runs = vec![];
        if shares.iter().any(|g| g.can_watch) {
            let mut recent = db.list_active_runs().map_err(storage)?;
            recent.extend(db.list_runs(32).map_err(storage)?);
            let mut seen = HashSet::new();
            for run in recent {
                let Some(l) = self.links.iter().find(|l| {
                    l.local_id == run.workflow_id && l.grant.can_watch && shares.contains(&l.grant)
                }) else {
                    continue;
                };
                if !seen.insert(run.id.clone()) || run.status == RunStatus::Pending {
                    continue;
                }
                let Some(w) = db.get_run_snapshot(&run.id).map_err(storage)? else {
                    continue;
                };
                if digest(&w)? != l.fingerprint {
                    continue;
                }
                let mut steps = Vec::new();
                for row in db
                    .list_node_results(&run.id)
                    .map_err(storage)?
                    .into_iter()
                    .rev()
                    .take(64)
                {
                    if let Some(pos) = w.nodes.iter().position(|n| n.id == row.node_id) {
                        if !identifier(&row.status) {
                            continue;
                        }
                        steps.push(json!({"label":format!("Step {}",pos+1),"status":row.status,"durationMs":row.duration_ms}));
                    }
                }
                steps.reverse();
                let mut item = json!({"id":digest(&(&self.device_id,&run.id))?,"name":l.graph.name,"startedAt":run.started_at.timestamp_millis(),"status":run.status,"steps":steps});
                if let Some(end) = run.finished_at {
                    item["finishedAt"] = json!(end.timestamp_millis())
                }
                runs.push(item);
                if runs.len() >= 16 {
                    break;
                }
            }
        }
        Ok(json!({"v":1,"nonce":nonce,"shares":shares,"runs":runs,"receipts":self.receipts}))
    }
    pub fn pending(&self) -> Option<(&Link, Value)> {
        let link = self.links.iter().find(|l| l.pending && !l.conflict)?;
        Some((
            link,
            json!({"v":1,"draft":{"id":link.grant.id,"baseRevision":link.grant.revision,"graph":link.graph,"deleted":false}}),
        ))
    }
    pub fn accept_saved(&mut self, id: &str, draft: Draft) -> Result<()> {
        draft.validate()?;
        let link = self
            .links
            .iter_mut()
            .find(|l| l.grant.id == id && l.pending)
            .ok_or("Share no longer pending.")?;
        if draft.id != id
            || draft.revision != link.grant.revision.saturating_add(1)
            || draft.graph != link.graph
            || draft.deleted
        {
            link.conflict = true;
            link.grant.can_check = false;
            return Err("The online draft changed. Compare or keep both copies.".into());
        }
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
            if link.grant.revision > 0
                && !link.pending
                && !response.drafts.iter().any(|d| {
                    d.id == link.grant.id
                        && !d.deleted
                        && d.revision == link.grant.revision
                        && d.graph == link.graph
                })
            {
                link.conflict = true;
                link.grant.can_check = false;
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
                    || c.expires > now + 30_000
                {
                    continue;
                }
                let approved = self.links.iter().find(|l| {
                    l.grant.id == c.draft_id
                        && l.grant.revision == c.revision
                        && l.grant.can_check
                        && !l.pending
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
