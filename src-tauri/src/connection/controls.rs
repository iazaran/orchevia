//! Persistent start permission is separate from temporary management.
//! A signed challenge authorizes exactly one action against a pinned snapshot.
use super::browser;
use super::{connected, new_id, Result, SqliteDb, Value};
use crate::commands::EngineStarter;
use chrono::Utc;
use orchevia_core::{
    connected::{digest, State},
    engine::Engine,
    no_answer, scheduler, Workflow,
};
use orchevia_core::{schedule::Schedule, workflow::NodeKind, workspace};
use ring::hmac;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tokio::sync::Notify;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Choice {
    pub workflow_id: String,
    pub updated_at: chrono::DateTime<Utc>,
}

/// What a grant covers: the workflow and every one that its steps run.
fn execution(db: &SqliteDb, w: &Workflow) -> Result<String> {
    let own = execution_of(db, w)?;
    let below = orchevia_core::nested::below(db, w);
    if below.is_empty() {
        return Ok(own);
    }
    let nested = below
        .values()
        .map(|w| execution_of(db, w))
        .collect::<Result<Vec<_>>>()?;
    digest(&(own, nested))
}

// Profile and MCP configuration can change independently of a saved workflow.
fn execution_of(db: &SqliteDb, w: &Workflow) -> Result<String> {
    let agents = w
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Agent)
        .collect::<Vec<_>>();
    let mut profiles = vec![];
    if !agents.is_empty() {
        profiles = db
            .list_effective_agent_profiles()
            .map_err(|_| "Cannot read profiles.")?;
        let mut used = profiles.clone();
        used.retain(|p| {
            agents.iter().any(|n| {
                let checkers = n.config.second_opinion.iter().flat_map(|one| &one.by);
                // The second choice of its AI can do the step in its place.
                no_answer::with_seconds(&n.config.agent_profile_id, &profiles)
                    .into_iter()
                    .chain(checkers)
                    .any(|id| *id == p.id)
                    || (n.config.agent_role.is_some() && n.config.agent_role == p.role)
            })
        });
        profiles = used;
    }
    let mut servers = vec![];
    for id in w
        .nodes
        .iter()
        .filter_map(|n| n.config.mcp_server_id.as_ref())
    {
        servers.push(
            db.get_mcp_server(id)
                .map_err(|_| "Cannot read tool settings.")?,
        );
    }
    let root = workspace::workflow_uses_workspace(w, &profiles).then(|| workspace::root(db));
    digest(&(connected::execution_digest(w)?, profiles, servers, root))
}

pub(super) fn allow_start(db: &SqliteDb, data: &mut State, choice: &Choice) -> Result<()> {
    let saved = db
        .get_workflow(&choice.workflow_id)
        .map_err(|_| "Cannot read workflow.")?
        .ok_or("Workflow missing.")?;
    let link = data.links.iter().find(|l| {
        l.local_id == choice.workflow_id
            && l.grant.can_edit
            && l.grant.can_watch
            && !l.conflict
            && !l.suspended
    }).ok_or_else(|| {
        format!(
            "Cannot enable web runs for “{}”. Share its outline and progress first, or deselect it.",
            saved.name
        )
    })?;
    if saved.updated_at != choice.updated_at || digest(&saved.definition)? != link.fingerprint {
        return Err(format!("“{}” changed. Review it again.", saved.name));
    }
    data.starts.insert(
        choice.workflow_id.clone(),
        (link.grant.id.clone(), execution(db, &saved.definition)?),
    );
    Ok(())
}

pub(super) fn prune(db: &SqliteDb, data: &mut State) {
    data.starts.retain(|id, (share, approved)| {
        // A failed upload suspends both flags. A later successful sync of
        // the same binding can resume it. targets() checks live access again.
        if !data.links.iter().any(|l| {
            l.local_id == *id
                && l.grant.id == *share
                && (l.suspended || (l.grant.can_edit && l.grant.can_watch))
        }) {
            return false;
        }
        match db.get_workflow(id) {
            Ok(None) => false,
            Ok(Some(w)) => execution(db, &w.definition).map_or(true, |hash| hash == *approved),
            Err(_) => true,
        }
    });
}
pub(super) struct Controls {
    key: [u8; 32],
    start_key: [u8; 32],
    pub expires: i64,
    grants: Vec<(String, String, u32)>,
    issued: std::time::Instant,
    last_seen: i64,
    challenge: String,
    rotate: i64,
    pub receipt: Option<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Order {
    challenge: String,
    action: String,
    target: String,
    version: String,
    signature: String,
}
enum Subject {
    Workflow(Workflow),
    Schedule(Box<Schedule>, Workflow),
    Run(String, Workflow, Option<i64>),
}
struct Target {
    id: String,
    version: String,
    actions: Vec<&'static str>,
    subject: Subject,
}
impl Controls {
    pub fn paired(data: &State, secret: &str, now: i64) -> Result<Self> {
        Ok(Self {
            key: browser::derive(secret, &data.device_id, "manage")?,
            start_key: browser::derive(secret, &data.device_id, "start")?,
            expires: 0,
            grants: vec![],
            issued: std::time::Instant::now(),
            last_seen: now,
            challenge: new_id(),
            rotate: now + 90000,
            receipt: None,
        })
    }
    pub fn arm(
        db: &SqliteDb,
        data: &State,
        ids: &[String],
        now: i64,
        secret: &str,
    ) -> Result<Self> {
        let grants: Vec<_> = data
            .links
            .iter()
            .filter(|l| {
                ids.contains(&format!("{}.{}", l.grant.id, l.grant.revision))
                    && l.grant.can_edit
                    && l.grant.can_watch
                    && l.grant.revision > 0
                    && !l.suspended
                    && !l.pending
                    && !l.conflict
            })
            .map(|l| {
                let w = db
                    .get_workflow(&l.local_id)
                    .ok()
                    .flatten()
                    .ok_or("Sync the saved workflow before allowing controls.")?
                    .definition;
                if digest(&w)? != l.fingerprint {
                    return Err(
                        "The local workflow changed. Sync it before allowing controls.".into(),
                    );
                }
                Ok((l.grant.id.clone(), execution(db, &w)?, l.grant.revision))
            })
            .collect::<Result<_>>()?;
        if grants.is_empty() || grants.len() != ids.len() {
            return Err("Select a synced workflow with its outline and progress.".into());
        }
        Ok(Self {
            expires: now + 12 * 3600000,
            grants,
            ..Self::paired(data, secret, now)?
        })
    }
    pub fn revoke_changed(&mut self, db: &SqliteDb, data: &State) {
        self.grants.retain(|(id, old, _)| {
            let Some(link) = data.links.iter().find(|l| &l.grant.id == id) else {
                return false;
            };
            if link.suspended || !link.grant.can_edit || !link.grant.can_watch {
                return false;
            }
            db.get_workflow(&link.local_id)
                .ok()
                .flatten()
                .is_some_and(|stored| execution(db, &stored.definition).as_ref() == Ok(old))
        });
    }
    fn targets(&self, db: &SqliteDb, data: &State, payload: &Value) -> Result<Vec<Target>> {
        let mut targets = Vec::new();
        if data.allowed.is_some_and(|s| !s.workflows || !s.runs) {
            return Ok(targets);
        }
        let active = db
            .list_active_runs()
            .map_err(|_| "Cannot read active runs.")?;
        let schedules = if self.grants.is_empty() {
            vec![]
        } else {
            db.list_schedules().map_err(|_| "Cannot read schedules.")?
        };
        for link in &data.links {
            let id = &link.grant.id;
            if link.pending
                || link.suspended
                || (link.conflict && !data.drafts.iter().any(|d| d.id == *id && !d.deleted))
                || !link.grant.can_edit
                || !link.grant.can_watch
                || link.grant.revision == 0
                || (!data.starts.contains_key(&link.local_id)
                    && !self.grants.iter().any(|(i, _, _)| i == id))
            {
                continue;
            }
            let Some(stored) = db
                .get_workflow(&link.local_id)
                .map_err(|_| "Cannot read workflow.")?
            else {
                continue;
            };
            let w = stored.definition;
            // An unreadable profile or tool blocks this workflow, not the
            // other workflows, reports and acknowledgements in this sync.
            let Ok(approved) = execution(db, &w) else {
                continue;
            };
            if digest(&w)? != link.fingerprint {
                continue;
            }
            let can_start = data
                .starts
                .get(&link.local_id)
                .is_some_and(|(share, hash)| share == id && *hash == approved);
            if can_start && !link.conflict {
                // Keep the grant visible for the editor's save warning even
                // when a required input prevents a direct start.
                let requires_input = w.inputs.iter().any(|i| i.required && i.default.is_none());
                targets.push(Target {
                    id: id.clone(),
                    version: link.grant.revision.to_string(),
                    actions: if data.input_access.is_some() && !w.inputs.is_empty() {
                        vec!["input"]
                    } else if requires_input {
                        vec![]
                    } else {
                        vec!["start"]
                    },
                    subject: Subject::Workflow(w.clone()),
                });
            }
            if !self.grants.iter().any(|(i, f, revision)| {
                i == id && *f == approved && *revision <= link.grant.revision
            }) {
                continue;
            }
            for s in schedules.iter().filter(|s| s.workflow_id == w.id) {
                let target = digest(&(&data.device_id, "schedule", &s.id))?;
                let version = connected::schedule_version(&data.device_id, s, &w)?;
                if !payload["schedules"].as_array().is_some_and(|list| {
                    list.iter()
                        .any(|item| item["id"] == target && item["version"] == version)
                }) {
                    continue;
                }
                if link.conflict && !s.enabled {
                    continue;
                }
                targets.push(Target {
                    id: target,
                    version,
                    actions: if link.conflict {
                        vec!["pause"]
                    } else {
                        vec![if s.enabled { "pause" } else { "resume" }, "fire"]
                    },
                    subject: Subject::Schedule(Box::new(s.clone()), w.clone()),
                });
            }
            for run in active.iter().filter(|r| r.workflow_id == w.id) {
                let target = digest(&(&data.device_id, &run.id))?;
                if !payload["runs"]
                    .as_array()
                    .is_some_and(|rs| rs.iter().any(|r| r["id"] == target && r["shareId"] == *id))
                {
                    continue;
                }
                let Some(snapshot) = db
                    .get_run_snapshot(&run.id)
                    .map_err(|_| "Cannot read the run snapshot.")?
                else {
                    continue;
                };
                if execution(db, &snapshot)? != approved {
                    continue;
                }
                let gate = db
                    .pending_approval_id(&run.id)
                    .map_err(|_| "Cannot read approval.")?;
                let mut actions = vec!["cancel"];
                if !link.conflict && gate.is_some() {
                    // This view cannot show the exact words, so it offers no yes.
                    if !db
                        .waits_for_exact(&run.id)
                        .map_err(|_| "Cannot read approval.")?
                    {
                        actions.push("approve");
                    }
                    actions.push("reject");
                }
                targets.push(Target {
                    id: target,
                    version: digest(&(&run.id, gate, run.status))?,
                    actions,
                    subject: Subject::Run(run.id.clone(), snapshot, gate),
                });
            }
        }
        Ok(targets)
    }
    /// Whether the next sync offers a signed challenge or replaces an expired
    /// one. A challenge rotates, so it needs regular syncs.
    pub fn offers(&self, db: &SqliteDb, data: &State, payload: &Value) -> bool {
        self.expired(Utc::now().timestamp_millis())
            || self
                .targets(db, data, payload)
                .map_or(true, |targets| !targets.is_empty())
    }
    pub(super) fn form(
        &self,
        db: &SqliteDb,
        data: &State,
        args: &Value,
        now: i64,
    ) -> Result<Workflow> {
        if data.input_access.is_none()
            || self.expired(now)
            || now >= self.rotate
            || args["challenge"] != self.challenge
        {
            return Err("Run authorization refreshed. Try again.".into());
        }
        self.targets(db, data, &Value::Null)?
            .into_iter()
            .find_map(|target| {
                if args["target"] == target.id
                    && args["version"] == target.version
                    && target.actions.contains(&"input")
                {
                    if let Subject::Workflow(w) = target.subject {
                        return Some(w);
                    }
                }
                None
            })
            .ok_or_else(|| "Workflow or permission changed. Sync and try again.".into())
    }
    pub fn invalidate(&mut self, now: i64) {
        self.challenge = new_id();
        self.rotate = now + 90000;
    }
    pub fn expired(&self, now: i64) -> bool {
        now < self.last_seen
            || (self.expires != 0
                && (now >= self.expires
                    || self.issued.elapsed() >= std::time::Duration::from_secs(12 * 3600)))
    }
    pub fn offer(
        &mut self,
        db: &SqliteDb,
        data: &State,
        payload: &mut Value,
        now: i64,
    ) -> Result<()> {
        if self.expired(now) {
            return Ok(());
        }
        self.revoke_changed(db, data);
        self.last_seen = now;
        if now >= self.rotate {
            self.challenge = new_id();
            self.rotate = now + 90000;
        }
        let items = self
            .targets(db, data, payload)?
            .into_iter()
            .map(|t| json!({"id":t.id,"version":t.version,"actions":t.actions}))
            .collect::<Vec<_>>();
        let expires = if self.expires == 0 {
            self.rotate
        } else {
            self.rotate.min(self.expires)
        };
        if !items.is_empty() {
            payload["controls"] =
                json!({"challenge":self.challenge,"expires":expires,"targets":items});
        }
        payload["ack"] = json!(self.receipt);
        Ok(())
    }
    fn verify(&self, device: &str, order: &Order, now: i64) -> bool {
        if order.challenge != self.challenge
            || now >= self.rotate
            || self.expired(now)
            || order.signature.len() != 64
            || ![&order.action, &order.version, &order.target]
                .iter()
                .all(|v| connected::identifier(v))
            || !order.signature.bytes().all(|v| v.is_ascii_hexdigit())
        {
            return false;
        }
        let signature = (0..64)
            .step_by(2)
            .filter_map(|i| u8::from_str_radix(&order.signature[i..i + 2], 16).ok())
            .collect::<Vec<_>>();
        let message = [
            "orchevia-v1",
            device,
            &order.challenge,
            &order.action,
            &order.target,
            &order.version,
        ]
        .join(".");
        hmac::verify(
            &hmac::Key::new(
                hmac::HMAC_SHA256,
                if order.action == "start" {
                    &self.start_key
                } else {
                    &self.key
                },
            ),
            message.as_bytes(),
            &signature,
        )
        .is_ok()
    }
    pub fn apply(
        &mut self,
        runtime: &(EngineStarter, Arc<Notify>),
        data: &State,
        payload: &Value,
        order: Order,
        now: i64,
    ) {
        if order.challenge != self.challenge {
            return;
        }
        let verified = self.verify(&data.device_id, &order, now);
        // Consume before dispatch. A lost response or a second poll must not replay a run.
        self.challenge = new_id();
        self.rotate = now + 90000;
        let accepted = verified
            && self
                .targets(&runtime.0.db, data, payload)
                .ok()
                .and_then(|ts| {
                    ts.into_iter().find(|t| {
                        t.id == order.target
                            && t.version == order.version
                            && t.actions.contains(&order.action.as_str())
                    })
                })
                .is_some_and(|target| execute(runtime, target.subject, &order.action).is_ok());
        self.receipt = Some(
            json!({"challenge":order.challenge,"state":if accepted{"applied"}else{"rejected"}}),
        );
    }
}

fn execute(
    (starter, wake): &(EngineStarter, Arc<Notify>),
    subject: Subject,
    action: &str,
) -> Result<()> {
    let db = &starter.db;
    let now = Utc::now();
    match subject {
        Subject::Workflow(w) => {
            starter.start_snapshot(w, &Default::default(), false, None)?;
        }
        Subject::Schedule(s, w) => {
            if action == "fire" {
                let inputs = scheduler::schedule_inputs(db, &s, true)?;
                let run_id = starter.start_snapshot(w, &inputs, true, None)?;
                let _ = scheduler::record_manual_run(db, &s.id, &run_id, now);
            } else {
                let mut next = s.clone();
                next.enabled = action == "resume";
                next.prepare_save(Some(&s), now);
                if next.enabled {
                    if let Some(reason) = next.one_time_spent(now) {
                        return Err(reason.into());
                    }
                    scheduler::schedule_inputs(db, &next, false)?;
                }
                if !next.validate().is_empty()
                    || !db
                        .record_schedule_check(&s, &next)
                        .map_err(|_| "Cannot save schedule.")?
                {
                    return Err("Schedule changed.".into());
                }
            }
            wake.notify_one();
        }
        Subject::Run(id, w, approval) => {
            let engine = Engine::new(Arc::clone(db), starter.cancel.clone());
            if action == "cancel" {
                if !engine.cancel_run(&id).map_err(|_| "Cannot cancel.")? {
                    return Err("Run ended.".into());
                }
            } else if let Some(next) = engine
                .claim_approval(
                    &id,
                    action == "approve",
                    None,
                    Some(approval.ok_or("No approval.")?),
                    None,
                    w,
                )
                .map_err(|_| "Approval changed.")?
            {
                tokio::spawn(async move {
                    engine.execute(next, id).await;
                });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use orchevia_core::connected::{Automatic, Draft, Scope};
    use orchevia_core::db::RunStatus;
    fn sign(c: &Controls, data: &State, target: &Value, action: &str) -> Order {
        let version = target["version"].as_str().unwrap();
        let id = target["id"].as_str().unwrap();
        let message = format!(
            "orchevia-v1.{}.{}.{action}.{id}.{version}",
            data.device_id, c.challenge
        );
        let signature = hmac::sign(
            &hmac::Key::new(
                hmac::HMAC_SHA256,
                if action == "start" {
                    &c.start_key
                } else {
                    &c.key
                },
            ),
            message.as_bytes(),
        )
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
        Order {
            challenge: c.challenge.clone(),
            target: id.into(),
            version: version.into(),
            action: action.into(),
            signature,
        }
    }
    /// A grant ends when a workflow that a step runs changes, however deep.
    #[test]
    fn what_a_grant_covers_includes_the_workflows_that_steps_run() {
        let db = SqliteDb::open_in_memory().unwrap();
        let flow = |id: &str, step: Value| {
            let w = json!({"schemaVersion":6,"id":id,"name":id,
              "nodes":[{"id":"a","type":"start"},step,{"id":"c","type":"end"}],
              "edges":[{"id":"ab","source":"a","target":"b"},{"id":"bc","source":"b","target":"c"}]});
            let w = Workflow::from_json(&w.to_string()).unwrap();
            db.upsert_workflow(&w).unwrap();
            w
        };
        let run = |id: &str| json!({"id":"b","type":"workflow","config":{"workflowId":id}});
        let command = |arg: &str| json!({"id":"b","type":"command","config":{"executable":"echo","args":[arg]}});
        let alone = flow("deep", command("one"));
        // Without such steps a grant stays what it was in earlier versions.
        assert_eq!(execution(&db, &alone), execution_of(&db, &alone));
        flow("child", run("deep"));
        let top = flow("top", run("child"));
        let before = execution(&db, &top).unwrap();
        assert_eq!(execution(&db, &top).unwrap(), before);
        flow("deep", command("two"));
        assert_ne!(execution(&db, &top).unwrap(), before);
    }
    /// The second choice of its AI can do a step too, so a grant ends when that
    /// one changes.
    #[test]
    fn what_a_grant_covers_includes_the_second_choice_of_an_ai() {
        let db = SqliteDb::open_in_memory().unwrap();
        let save = |id: &str, second: Option<&str>, model: &str| {
            let profile = json!({"id":id,"name":id,"adapter":"claude","model":model,
              "secondChoice":second});
            let profile = serde_json::from_value(profile).unwrap();
            db.upsert_agent_profile(&profile).unwrap();
        };
        let w = json!({"schemaVersion":6,"id":"w","name":"w",
          "nodes":[{"id":"a","type":"start"},
            {"id":"b","type":"agent","config":{"agentProfileId":"first","prompt":"Hi"}},
            {"id":"c","type":"end"}],
          "edges":[{"id":"ab","source":"a","target":"b"},{"id":"bc","source":"b","target":"c"}]});
        let w = Workflow::from_json(&w.to_string()).unwrap();
        db.upsert_workflow(&w).unwrap();
        save("other", None, "opus");
        save("first", None, "opus");
        let alone = execution(&db, &w).unwrap();
        save("other", None, "sonnet");
        assert_eq!(execution(&db, &w).unwrap(), alone);
        save("first", Some("other"), "opus");
        let both = execution(&db, &w).unwrap();
        assert_ne!(both, alone);
        save("other", None, "opus");
        assert_ne!(execution(&db, &w).unwrap(), both);
    }
    #[tokio::test]
    async fn persistent_starts_are_local_and_never_authorize_schedule_or_approval_actions() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let runtime = (
            EngineStarter {
                db: db.clone(),
                cancel: Default::default(),
            },
            Arc::new(Notify::new()),
        );
        let w=Workflow::from_json(&json!({"schemaVersion":6,"id":"daily","name":"Daily",
          "nodes":[{"id":"a","type":"start"},{"id":"b","type":"approval","label":"Review","config":{"message":"Ready?"}},{"id":"c","type":"end"}],
          "edges":[{"id":"ab","source":"a","target":"b"},{"id":"bc","source":"b","target":"c"}]}).to_string()).unwrap();
        db.upsert_workflow(&w).unwrap();
        db.upsert_schedule(&serde_json::from_value(json!({"id":"s","workflowId":"daily","name":"Daily","enabled":true,"kind":{"kind":"daily","hour":9,"minute":0}})).unwrap()).unwrap();
        let now = Utc::now().timestamp_millis();
        let mut state = State {
            device_id: "pc".into(),
            ..Default::default()
        };
        state
            .configure(
                &db,
                Automatic {
                    scope: Scope::ALL,
                    only: None,
                },
                now,
            )
            .unwrap();
        let secret = super::super::reports::generate().unwrap();
        let id = state.links[0].grant.id.clone();
        let mut d = Draft {
            id: id.clone(),
            revision: 1,
            graph: state.links[0].graph.clone(),
            updated_at: now,
            deleted: false,
        };
        let choice = Choice {
            workflow_id: w.id.clone(),
            updated_at: db.get_workflow(&w.id).unwrap().unwrap().updated_at,
        };
        // Pairing can pin a local selection before the first upload.
        let mut c = Controls::paired(&state, &secret, now).unwrap();
        assert!(c.targets(&db, &state, &json!({})).unwrap().is_empty());
        allow_start(&db, &mut state, &choice).unwrap();
        assert!(c.targets(&db, &state, &json!({})).unwrap().is_empty());
        let mut suspended = state.clone();
        suspended.suspend_upload(&id);
        prune(&db, &mut suspended);
        assert!(suspended.starts.contains_key(&w.id));
        assert!(c.targets(&db, &suspended, &json!({})).unwrap().is_empty());
        state.accept_saved(&id, d.clone()).unwrap();
        let mut payload = state.outgoing(&db, now, "hello").unwrap();
        c.offer(&db, &state, &mut payload, now).unwrap();
        let old = sign(&c, &state, &payload["controls"]["targets"][0], "start");
        state.save(&db).unwrap();
        let mut state = State::load(&db).unwrap();
        let later = now + 86400000;
        let mut c = Controls::paired(&state, &secret, later).unwrap();
        assert!(!c.verify("pc", &old, later));
        d.revision = 2;
        d.graph.steps[1].label = "Review updated".into();
        state
            .receive(
                &db,
                connected::Incoming {
                    drafts: vec![d.clone()],
                    requests: vec![],
                },
                None,
                later,
            )
            .unwrap();
        assert!(state.links[0].conflict);
        assert!(c.targets(&db, &state, &json!({})).unwrap().is_empty());
        let fp = state.links[0].fingerprint.clone();
        state
            .apply_version(&db, &d, &fp, d.revision, false)
            .unwrap();
        prune(&db, &mut state);
        let mut payload = state.outgoing(&db, later, "new").unwrap();
        c.offer(&db, &state, &mut payload, later).unwrap();
        assert_eq!(
            payload["controls"]["targets"],
            json!([{"id":id,"actions":["start"],"version":"2"}])
        );
        let target = &payload["controls"]["targets"][0];
        for action in ["pause", "resume", "fire", "approve", "reject", "cancel"] {
            let order = sign(&c, &state, target, action);
            c.apply(&runtime, &state, &payload, order, later);
            assert_eq!(c.receipt.as_ref().unwrap()["state"], "rejected");
        }
        let order = sign(&c, &state, target, "start");
        let mut revoked = state.clone();
        revoked.links[0].grant.can_watch = false;
        prune(&db, &mut revoked);
        assert!(revoked.starts.is_empty());
        let mut reduced = suspended.clone();
        reduced
            .configure(
                &db,
                Automatic {
                    scope: Scope {
                        runs: false,
                        ..Scope::ALL
                    },
                    only: None,
                },
                later,
            )
            .unwrap();
        prune(&db, &mut reduced);
        assert!(reduced.starts.is_empty());
        suspended.links.clear();
        prune(&db, &mut suspended);
        assert!(suspended.starts.is_empty());
        c.apply(&runtime, &revoked, &payload, order, later);
        assert!(db.list_active_runs().unwrap().is_empty());
        let order = sign(&c, &state, target, "start");
        d.revision = 3;
        d.graph.edges[0].to = d.graph.steps[2].id.clone();
        state
            .receive(
                &db,
                connected::Incoming {
                    drafts: vec![d],
                    requests: vec![],
                },
                None,
                later,
            )
            .unwrap();
        c.apply(&runtime, &state, &payload, order, later);
        assert!(state.links[0].conflict);
        assert!(db.list_active_runs().unwrap().is_empty());
        // The next scheduled run still loads the original route and approval.
        assert_eq!(
            db.get_workflow("daily").unwrap().unwrap().definition.edges,
            w.edges
        );
        assert!(db.get_schedule("s").unwrap().unwrap().enabled);
        assert!(allow_start(&db, &mut state, &choice).is_err());
    }

    #[test]
    fn restored_write_schedules_need_desktop_trust_even_with_a_remote_grant() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let runtime = (
            EngineStarter {
                db: db.clone(),
                cancel: Default::default(),
            },
            Arc::new(Notify::new()),
        );
        let w = Workflow::from_json(
            &json!({"schemaVersion":6,"id":"write","name":"Write",
        "nodes":[{"id":"a","type":"command","config":{"executable":"example"}}],"edges":[]})
            .to_string(),
        )
        .unwrap();
        db.upsert_workflow(&w).unwrap();
        let schedule:Schedule=serde_json::from_value(json!({"id":"s","workflowId":"write","name":"Test","kind":{"kind":"daily","hour":9,"minute":0}})).unwrap();
        db.upsert_schedule(&schedule).unwrap();
        let result = execute(&runtime, Subject::Schedule(Box::new(schedule), w), "resume");
        assert!(result.unwrap_err().contains("explicit trust"));
        assert!(!db.get_schedule("s").unwrap().unwrap().enabled);
    }
    #[tokio::test]
    async fn signed_actions_are_scoped_one_shot_and_cannot_resume_a_different_approval() {
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let runtime = (
            EngineStarter {
                db: db.clone(),
                cancel: Default::default(),
            },
            Arc::new(Notify::new()),
        );
        let w=Workflow::from_json(&json!({
            "schemaVersion":6,"id":"plan","name":"Test",
            "nodes":[{"id":"a","type":"start"},{"id":"b","type":"approval","label":"Review first","config":{"message":"First?"}},
            {"id":"c","type":"approval","label":"Review second","config":{"message":"Second?"}},{"id":"d","type":"end"}],
            "edges":[{"id":"ab","source":"a","target":"b"},{"id":"bc","source":"b","target":"c"},{"id":"cd","source":"c","target":"d"}]
        }).to_string()).unwrap();
        db.upsert_workflow(&w).unwrap();
        let now = Utc::now().timestamp_millis();
        let mut data = State {
            device_id: "first".into(),
            ..Default::default()
        };
        data.configure(
            &db,
            Automatic {
                scope: Scope::ALL,
                only: None,
            },
            now,
        )
        .unwrap();
        let link = &data.links[0];
        let id = link.grant.id.clone();
        let saved = Draft {
            id: id.clone(),
            revision: 1,
            graph: link.graph.clone(),
            updated_at: now,
            deleted: false,
        };
        data.accept_saved(&id, saved.clone()).unwrap();
        let secret = super::super::reports::generate().unwrap();
        allow_start(
            &db,
            &mut data,
            &Choice {
                workflow_id: w.id.clone(),
                updated_at: db.get_workflow(&w.id).unwrap().unwrap().updated_at,
            },
        )
        .unwrap();
        assert!(Controls::arm(&db, &data, &[format!("{id}.2")], now, &secret).is_err());
        let mut c = Controls::arm(&db, &data, &[format!("{id}.1")], now, &secret).unwrap();
        let mut saved = saved;
        saved.revision += 1;
        saved.graph.steps[1].y += 35.;
        data.receive(
            &db,
            connected::Incoming {
                drafts: vec![saved.clone()],
                requests: vec![],
            },
            None,
            now,
        )
        .unwrap();
        assert!(data.links[0].conflict);
        let fp = data.links[0].fingerprint.clone();
        data.apply_version(&db, &saved, &fp, saved.revision, false)
            .unwrap();
        let mut payload = data.outgoing(&db, now, "a").unwrap();
        c.offer(&db, &data, &mut payload, now).unwrap();
        let workflow = &payload["controls"]["targets"][0];
        assert_eq!(workflow["version"], "2");
        let mut tampered = sign(&c, &data, workflow, "start");
        assert!(!c.verify("second", &tampered, now));
        assert!(!c.verify("first", &tampered, now + 90000));
        assert!(!c.verify("first", &tampered, now - 1));
        tampered.action = "fire".into();
        c.apply(&runtime, &data, &payload, tampered, now);
        assert!(db.list_active_runs().unwrap().is_empty());
        let run = sign(&c, &data, workflow, "start");
        let replay = sign(&c, &data, workflow, "start");
        c.apply(&runtime, &data, &payload, run, now);
        c.apply(&runtime, &data, &payload, replay, now);
        let runs = db.list_active_runs().unwrap();
        assert_eq!(runs.len(), 1);
        let run_id = &runs[0].id;
        assert!(run_id.starts_with("run-remote-"));
        for stage in 0..2 {
            for _ in 0..100 {
                if db.pending_approval_id(run_id).unwrap().is_some() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            assert!(db.pending_approval_id(run_id).unwrap().is_some());
            // Send a heartbeat before the layout save. A signed action
            // can arrive in the same response as that new revision.
            let mut current = data.outgoing(&db, now, "q").unwrap();
            c.offer(&db, &data, &mut current, now).unwrap();
            if stage == 0 {
                saved.revision += 1;
                saved.graph.steps[1].x += 50.;
                data.receive(
                    &db,
                    connected::Incoming {
                        drafts: vec![saved.clone()],
                        requests: vec![],
                    },
                    None,
                    now,
                )
                .unwrap();
                assert!(data.links[0].conflict);
                let fp = data.links[0].fingerprint.clone();
                data.apply_version(&db, &saved, &fp, saved.revision, false)
                    .unwrap();
            }
            let gate = &current["controls"]["targets"][1];
            assert_eq!(gate["actions"], json!(["cancel", "approve", "reject"]));
            if stage == 0 {
                let order = sign(&c, &data, gate, "approve");
                c.apply(&runtime, &data, &current, order, now);
                payload = current;
            } else {
                let stale = sign(&c, &data, &payload["controls"]["targets"][1], "approve");
                c.apply(&runtime, &data, &current, stale, now);
                assert_eq!(c.receipt.as_ref().unwrap()["state"], "rejected");
                let mut online = saved.clone();
                online.revision += 1;
                // Route around the first approval. Unlike a position update,
                // this must never inherit the current execution grant.
                online.graph.edges[0].to = online.graph.steps[2].id.clone();
                data.receive(
                    &db,
                    connected::Incoming {
                        drafts: vec![online],
                        requests: vec![],
                    },
                    None,
                    now,
                )
                .unwrap();
                assert!(data.links[0].conflict);
                let mut after_edit = data.outgoing(&db, now, "changed").unwrap();
                c.offer(&db, &data, &mut after_edit, now).unwrap();
                let remaining = after_edit["controls"]["targets"].as_array().unwrap();
                assert_eq!(remaining.len(), 1);
                assert_eq!(remaining[0]["actions"], json!(["cancel"]));
                let cancel = sign(&c, &data, gate, "cancel");
                c.apply(&runtime, &data, &current, cancel, now);
                assert_eq!(
                    db.get_run(run_id).unwrap().unwrap().status,
                    RunStatus::Cancelled
                );
            }
        }
        let original = db.get_workflow(&w.id).unwrap().unwrap().definition;
        let mut edited = original.clone();
        edited.nodes[1].config.message = Some("Changed approval".into());
        db.upsert_workflow(&edited).unwrap();
        c.revoke_changed(&db, &data);
        prune(&db, &mut data);
        assert!(data.starts.is_empty());
        db.upsert_workflow(&original).unwrap();
        assert!(c.grants.is_empty());
        assert!(c.targets(&db, &data, &payload).unwrap().is_empty());
    }
}
