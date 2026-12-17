//! Temporary remote actions. A desktop-only grant pins the saved workflow.
//! The browser signs one command with a separate key, never the pairing token.
use super::{connected, new_id, Result, SqliteDb, Value};
use crate::commands::EngineStarter;
use chrono::Utc;
use orchevia_core::{
    connected::{digest, State},
    engine::Engine,
    scheduler, Workflow,
};
use ring::hmac;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use tokio::sync::Notify;

pub(super) struct Controls {
    pub key: String,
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
    Schedule(Schedule, Workflow),
    Run(String, Workflow, Option<i64>),
}
use orchevia_core::schedule::Schedule;
struct Target {
    id: String,
    version: String,
    actions: Vec<&'static str>,
    subject: Subject,
}
impl Controls {
    pub fn arm(db: &SqliteDb, data: &State, ids: &[String], now: i64) -> Result<Self> {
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
                Ok((
                    l.grant.id.clone(),
                    connected::execution_digest(&w)?,
                    l.grant.revision,
                ))
            })
            .collect::<Result<_>>()?;
        if grants.is_empty() || grants.len() != ids.len() {
            return Err("Select a synced workflow with its outline and progress.".into());
        }
        Ok(Self {
            key: new_id(),
            expires: now + 12 * 3600000,
            grants,
            issued: std::time::Instant::now(),
            last_seen: now,
            challenge: new_id(),
            rotate: now + 90000,
            receipt: None,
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
                .is_some_and(|stored| {
                    connected::execution_digest(&stored.definition).as_ref() == Ok(old)
                })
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
        let schedules = db.list_schedules().map_err(|_| "Cannot read schedules.")?;
        for link in &data.links {
            let id = &link.grant.id;
            if link.pending
                || link.suspended
                || (link.conflict && !data.drafts.iter().any(|d| d.id == *id && !d.deleted))
                || !link.grant.can_edit
                || !link.grant.can_watch
                || !self.grants.iter().any(|(i, _, _)| i == id)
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
            let execution = connected::execution_digest(&w)?;
            if digest(&w)? != link.fingerprint
                || !self.grants.iter().any(|(i, f, revision)| {
                    i == id && *f == execution && *revision <= link.grant.revision
                })
            {
                continue;
            }
            // After an online edit, only allow stopping the pinned local
            // work. Never use an online draft as an executable definition.
            if !link.conflict {
                // Keep the grant visible for the editor's save warning even
                // when a required input prevents a direct start.
                let requires_input = w.inputs.iter().any(|i| i.required && i.default.is_none());
                targets.push(Target {
                    id: id.clone(),
                    version: link.grant.revision.to_string(),
                    actions: if requires_input {
                        vec![]
                    } else {
                        vec!["start"]
                    },
                    subject: Subject::Workflow(w.clone()),
                });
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
                    subject: Subject::Schedule(s.clone(), w.clone()),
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
                if connected::execution_digest(&snapshot)? != execution {
                    continue;
                }
                let gate = db
                    .pending_approval_id(&run.id)
                    .map_err(|_| "Cannot read approval.")?;
                let mut actions = vec!["cancel"];
                if !link.conflict && gate.is_some() {
                    actions.extend(["approve", "reject"]);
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
    pub fn expired(&self, now: i64) -> bool {
        now < self.last_seen
            || now >= self.expires
            || self.issued.elapsed() >= std::time::Duration::from_secs(12 * 3600)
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
        payload["controls"] = json!({"challenge":self.challenge,"expires":self.rotate.min(self.expires),"targets":items});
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
            &hmac::Key::new(hmac::HMAC_SHA256, self.key.as_bytes()),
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
            starter.start_snapshot(w, &Default::default(), false)?;
        }
        Subject::Schedule(s, w) => {
            if action == "fire" {
                let inputs = scheduler::schedule_inputs(db, &s, true)?;
                let run_id = starter.start_snapshot(w, &inputs, true)?;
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
            &hmac::Key::new(hmac::HMAC_SHA256, c.key.as_bytes()),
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
        let result = execute(&runtime, Subject::Schedule(schedule, w), "resume");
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
        assert!(Controls::arm(&db, &data, &[format!("{id}.2")], now).is_err());
        let mut c = Controls::arm(&db, &data, &[format!("{id}.1")], now).unwrap();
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
        db.upsert_workflow(&original).unwrap();
        assert!(c.grants.is_empty());
        assert!(c.targets(&db, &data, &payload).unwrap().is_empty());
    }
}
