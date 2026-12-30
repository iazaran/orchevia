//! A separate, explicit encrypted transfer. Never accept executable contents
//! from the outline protocol or merge them into an existing definition.
use super::{storage, Result, State};
use crate::{
    agents::{AdapterKind, AgentProfile, PermissionLevel, WorkingDirMode},
    db::SqliteDb,
    schedule::Schedule,
    workflow::{Workflow, CURRENT_SCHEMA_VERSION},
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Setup {
    workflows: Vec<Workflow>,
    profiles: Vec<AgentProfile>,
    schedules: Vec<Schedule>,
}
impl Setup {
    pub fn capture(db: &SqliteDb, ids: &[String]) -> Result<Self> {
        let workflows: Vec<_> = db
            .list_workflows()
            .map_err(storage)?
            .into_iter()
            .filter(|w| ids.contains(&w.id))
            .map(|w| w.definition)
            .collect();
        if workflows.is_empty() || workflows.len() != ids.len() {
            return Err("Select the saved workflows to transfer.".into());
        }
        let mut value = Self {
            workflows,
            profiles: db.list_agent_profiles().map_err(storage)?,
            schedules: db
                .list_schedules()
                .map_err(storage)?
                .into_iter()
                .filter(|s| ids.contains(&s.workflow_id))
                .collect(),
        };
        value.migrate()?;
        value.portable();
        if let Some(profile) = value
            .profiles
            .iter()
            .find(|p| !p.validate_for_save().is_empty())
        {
            return Err(format!(
                "Look at the AI ‘{}’ before you transfer this setup.",
                profile.name
            ));
        }
        Ok(value)
    }
    fn migrate(&mut self) -> Result<()> {
        for w in &mut self.workflows {
            if w.schema_version > CURRENT_SCHEMA_VERSION {
                return Err("Update Orchevia before transferring a newer workflow.".into());
            }
            if w.schema_version < CURRENT_SCHEMA_VERSION {
                *w = Workflow::from_json(&w.to_json().map_err(storage)?).map_err(storage)?;
            }
        }
        Ok(())
    }
    fn portable(&mut self) {
        // A custom CLI requires an executable path, and an AI service a key that
        // is saved on one computer. Never copy the binding or resolve its role to an unrelated local profile on another computer.
        let custom: std::collections::HashSet<_> = self
            .profiles
            .iter()
            .filter(|p| matches!(p.adapter, AdapterKind::Custom | AdapterKind::Direct))
            .map(|p| p.id.clone())
            .collect();
        let mut used = std::collections::HashSet::new();
        for w in &mut self.workflows {
            for n in &mut w.nodes {
                if let Some(id) = &n.config.agent_profile_id {
                    if custom.contains(id) {
                        n.config.agent_profile_id = None;
                        n.config.agent_role = None;
                    } else {
                        used.insert(id.clone());
                    }
                }
                if let Some(setting) = &mut n.config.second_opinion {
                    // Without any, the step says that one has to be chosen.
                    setting.by.retain(|id| !custom.contains(id));
                    used.extend(setting.by.iter().cloned());
                }
            }
        }
        // The second choice of an AI comes along with it.
        let seconds: Vec<String> = (self.profiles.iter())
            .filter(|p| used.contains(&p.id))
            .filter_map(|p| p.second_choice.clone())
            .filter(|id| !custom.contains(id))
            .collect();
        used.extend(seconds);
        self.profiles.retain(|p| used.contains(&p.id));
        let kept: std::collections::HashSet<_> =
            self.profiles.iter().map(|p| p.id.clone()).collect();
        for p in &mut self.profiles {
            p.second_choice = p.second_choice.take().filter(|id| kept.contains(id));
            p.executable = None;
            p.extra_args.clear();
            p.skills.clear();
            p.working_dir_mode = WorkingDirMode::Node;
            p.working_dir = None;
            p.permission_level = PermissionLevel::CliSettings;
            p.allowed_tools.clear();
            p.browser = Some(false);
        }
        for w in &mut self.workflows {
            if let Some(defaults) = &mut w.defaults {
                defaults.memory = None;
            }
            for node in &mut w.nodes {
                node.config.mcp_server_id = None;
            }
        }
        for s in &mut self.schedules {
            s.trusted = false;
            s.approved_risks.clear();
            s.enabled = false;
            s.inputs.clear();
            s.last_status = None;
            s.last_run_at = None;
            s.next_run_at = None;
            s.deferred_slot = None;
        }
    }
    pub fn restore(mut self, db: &SqliteDb, state: &mut State, receipt: &str) -> Result<()> {
        self.migrate()?;
        self.portable();
        let mut profiles = HashMap::new();
        let mut workflows = HashMap::new();
        for p in &mut self.profiles {
            let new_id = Uuid::new_v4().to_string();
            profiles.insert(p.id.clone(), new_id.clone());
            p.id = new_id;
            if !p.validate_for_save().is_empty() {
                return Err(format!(
                    "Look at the AI ‘{}’ before you restore this setup.",
                    p.name
                ));
            }
        }
        for p in &mut self.profiles {
            let second = p.second_choice.take();
            p.second_choice = second.and_then(|id| profiles.get(&id).cloned());
        }
        for w in &mut self.workflows {
            let new_id = Uuid::new_v4().to_string();
            workflows.insert(w.id.clone(), new_id.clone());
            w.id = new_id;
            state.exclude(&w.id);
            for n in &mut w.nodes {
                n.config.agent_profile_id = n
                    .config
                    .agent_profile_id
                    .as_ref()
                    .and_then(|id| profiles.get(id).cloned());
                if let Some(setting) = &mut n.config.second_opinion {
                    let by = setting.by.iter();
                    setting.by = by.filter_map(|id| profiles.get(id).cloned()).collect();
                }
            }
        }
        for n in self.workflows.iter_mut().flat_map(|w| &mut w.nodes) {
            // A workflow that did not come along is chosen again here.
            let id = n.config.workflow_id.take();
            n.config.workflow_id = id.and_then(|id| workflows.get(&id).cloned());
        }
        for s in &mut self.schedules {
            s.id = Uuid::new_v4().to_string();
            s.workflow_id = workflows
                .get(&s.workflow_id)
                .ok_or("Missing schedule workflow.")?
                .clone();
            // Old versions accepted a blank list entry as a wildcard. Validate
            // that legacy spelling on a copy only. Keep the original paused,
            // with the error visible, until its owner chooses the intended time.
            let mut checked = s.clone();
            if let crate::schedule::ScheduleKind::Cron { expr } = &mut checked.kind {
                *expr = expr
                    .split_whitespace()
                    .map(|field| {
                        field
                            .split(',')
                            .map(|part| if part.is_empty() { "*" } else { part })
                            .collect::<Vec<_>>()
                            .join(",")
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
            }
            if !checked.validate().is_empty() {
                return Err("This setup has an incompatible schedule.".into());
            }
        }
        let mut conn = db.connection().map_err(storage)?;
        let tx = conn.transaction().map_err(storage)?;
        tx.execute(
            "CREATE TABLE IF NOT EXISTS restored_setups(receipt TEXT PRIMARY KEY)",
            [],
        )
        .map_err(storage)?;
        if tx
            .execute(
                "INSERT OR IGNORE INTO restored_setups(receipt) VALUES(?)",
                [receipt],
            )
            .map_err(storage)?
            != 1
        {
            return Err("This setup copy was already restored on this computer.".into());
        }
        let now = Utc::now().to_rfc3339();
        let insert = |table: &str,
                      id: &str,
                      name: &str,
                      definition: serde_json::Result<String>|
         -> Result<()> {
            tx.execute(&format!("INSERT INTO {table}(id,name,definition,created_at,updated_at) VALUES(?,?,?,?,?)"),
            rusqlite::params![id,name,definition.map_err(storage)?,now,now]).map_err(storage)?;
            Ok(())
        };
        for p in self.profiles {
            insert("agent_profiles", &p.id, &p.name, serde_json::to_string(&p))?;
        }
        for w in self.workflows {
            insert("workflows", &w.id, &w.name, serde_json::to_string(&w))?;
            // Older encrypted copies carry no provenance for display text.
            super::mark_display(&tx, &w.id)?;
        }
        for s in self.schedules {
            insert("schedules", &s.id, &s.name, serde_json::to_string(&s))?;
        }
        tx.execute(
            "UPDATE paired_workspace SET state=? WHERE singleton=1",
            [serde_json::to_string(state).map_err(storage)?],
        )
        .map_err(storage)?;
        tx.commit().map_err(storage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transfers_only_referenced_profiles_and_leaves_custom_clis_unbound() {
        let db = SqliteDb::open_in_memory().unwrap();
        let graph: super::super::Graph =
            serde_json::from_str(include_str!("decision.json")).unwrap();
        let mut w = graph.local_copy().unwrap();
        let custom:AgentProfile=serde_json::from_value(serde_json::json!({"id":"pc-cli","name":"Computer CLI","adapter":"custom","executable":"tool"})).unwrap();
        assert!(custom.validate_for_save().is_empty());
        db.upsert_agent_profile(&custom).unwrap();
        db.upsert_workflow(&w).unwrap();
        assert!(Setup::capture(&db, std::slice::from_ref(&w.id))
            .unwrap()
            .profiles
            .is_empty());
        let builtin: AgentProfile = serde_json::from_value(
            serde_json::json!({"id":"portable","name":"Reviewer","adapter":"codex"}),
        )
        .unwrap();
        db.upsert_agent_profile(&builtin).unwrap();
        w.nodes[0].config.agent_profile_id = Some(custom.id.clone());
        w.nodes[0].config.agent_role = Some("reviewer".into());
        w.nodes[1].config.agent_profile_id = Some(builtin.id.clone());
        db.upsert_workflow(&w).unwrap();
        let copy = Setup::capture(&db, std::slice::from_ref(&w.id)).unwrap();
        assert_eq!(copy.profiles.len(), 1);
        assert_eq!(copy.profiles[0].id, builtin.id);
        let cfg = &copy.workflows[0].nodes[0].config;
        assert!(cfg.agent_profile_id.is_none() && cfg.agent_role.is_none());
        assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
    }
    #[test]
    fn the_second_choice_of_an_ai_comes_along_with_it() {
        let db = SqliteDb::open_in_memory().unwrap();
        let ai = |id: &str, adapter: &str, second: Option<&str>| {
            let profile = serde_json::json!({"id": id, "name": id, "adapter": adapter,
                "executable": "tool", "secondChoice": second});
            let profile: AgentProfile = serde_json::from_value(profile).unwrap();
            db.upsert_agent_profile(&profile).unwrap();
        };
        ai("first", "claude", Some("second"));
        ai("second", "codex", Some("other"));
        ai("other", "gemini", None);
        let mut w = crate::workflow::sample_workflow();
        w.nodes[1].kind = crate::workflow::NodeKind::Agent;
        w.nodes[1].config =
            serde_json::from_value(serde_json::json!({"agentProfileId": "first", "prompt": "Hi"}))
                .unwrap();
        db.upsert_workflow(&w).unwrap();
        let capture = || Setup::capture(&db, std::slice::from_ref(&w.id)).unwrap();
        let copy = capture();
        let ids: Vec<&str> = copy.profiles.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["first", "second"]);
        // Nobody asks the second choice of the second one, so it stays here.
        assert_eq!(copy.profiles[1].second_choice, None);
        let known: Vec<String> = (db.list_agent_profiles().unwrap().into_iter())
            .map(|p| p.id)
            .collect();
        let mut state = State {
            device_id: "computer".into(),
            ..State::default()
        };
        state.save(&db).unwrap();
        copy.restore(&db, &mut state, "receipt").unwrap();
        let mut added = db.list_agent_profiles().unwrap();
        added.retain(|p| !known.contains(&p.id));
        let first = added.iter().find(|p| p.second_choice.is_some()).unwrap();
        let second = added.iter().find(|p| p.second_choice.is_none()).unwrap();
        assert_eq!(first.second_choice.as_ref(), Some(&second.id));

        // A program that only this computer knows does not come along.
        ai("second", "custom", None);
        let copy = capture();
        assert_eq!(copy.profiles.len(), 1);
        assert_eq!(copy.profiles[0].second_choice, None);
    }
    #[test]
    fn a_legacy_cron_arrives_unchanged_and_stays_paused() {
        let db = SqliteDb::open_in_memory().unwrap();
        let workflow = crate::workflow::sample_workflow();
        db.upsert_workflow(&workflow).unwrap();
        let mut copy = Setup::capture(&db, std::slice::from_ref(&workflow.id)).unwrap();
        copy.schedules.push(serde_json::from_value(serde_json::json!({"id":"old","name":"Morning","workflowId":workflow.id,"enabled":true,"kind":{"kind":"cron","expr":"0 8 * * 1,"}})).unwrap());
        let kind = copy.schedules[0].kind.clone();
        let mut state = State {
            device_id: "computer".into(),
            ..State::default()
        };
        state.save(&db).unwrap();
        copy.restore(&db, &mut state, "receipt").unwrap();
        assert_eq!(db.list_workflows().unwrap().len(), 2);
        let saved = db.list_schedules().unwrap().pop().unwrap();
        assert!(!saved.enabled && saved.next_run_at.is_none());
        assert_eq!(saved.kind, kind);
        assert!(saved.kind.problem().is_some());
    }

    #[test]
    fn steps_that_run_a_workflow_follow_its_copy_or_ask_again() {
        let db = SqliteDb::open_in_memory().unwrap();
        let mut child = crate::workflow::sample_workflow();
        child.id = "child".into();
        let mut top = child.clone();
        top.id = "top".into();
        top.nodes[1].kind = crate::workflow::NodeKind::Workflow;
        top.nodes[1].config =
            serde_json::from_value(serde_json::json!({"workflowId": "child", "forEach": "a\nb"}))
                .unwrap();
        db.upsert_workflow(&child).unwrap();
        db.upsert_workflow(&top).unwrap();
        let mut state = State {
            device_id: "computer".into(),
            ..State::default()
        };
        state.save(&db).unwrap();
        let restored = |ids: &[&str], receipt: &str, state: &mut State| {
            let ids: Vec<String> = ids.iter().map(|id| id.to_string()).collect();
            let known: Vec<_> = db.list_workflows().unwrap();
            let setup = Setup::capture(&db, &ids).unwrap();
            setup.restore(&db, state, receipt).unwrap();
            let mut added = db.list_workflows().unwrap();
            added.retain(|w| known.iter().all(|k| k.id != w.id));
            added
        };
        let is_top = |w: &crate::db::StoredWorkflow| {
            w.definition.nodes[1].kind == crate::workflow::NodeKind::Workflow
        };
        let both = restored(&["top", "child"], "both", &mut state);
        let copy = both.iter().find(|w| is_top(w)).unwrap();
        let other = both.iter().find(|w| !is_top(w)).unwrap();
        let config = &copy.definition.nodes[1].config;
        assert_eq!(config.workflow_id.as_ref(), Some(&other.id));
        assert_eq!(config.for_each.as_deref(), Some("a\nb"));
        // Never the workflow that has that id on this computer.
        let alone = restored(&["top"], "alone", &mut state);
        assert_eq!(alone[0].definition.nodes[1].config.workflow_id, None);
    }
    #[test]
    fn older_setups_are_migrated_and_newer_ones_are_rejected_before_writing() {
        let db = SqliteDb::open_in_memory().unwrap();
        let graph: super::super::Graph =
            serde_json::from_str(include_str!("decision.json")).unwrap();
        let w = graph.local_copy().unwrap();
        db.upsert_workflow(&w).unwrap();
        let mut state = State {
            device_id: "computer".into(),
            ..State::default()
        };
        state.save(&db).unwrap();
        let mut old = Setup::capture(&db, std::slice::from_ref(&w.id)).unwrap();
        old.workflows[0].schema_version = CURRENT_SCHEMA_VERSION - 1;
        old.restore(&db, &mut state, "old").unwrap();
        assert_eq!(db.list_workflows().unwrap().len(), 2);
        let mut newer = Setup::capture(&db, std::slice::from_ref(&w.id)).unwrap();
        newer.workflows[0].schema_version = CURRENT_SCHEMA_VERSION + 1;
        assert!(newer.restore(&db, &mut state, "future").is_err());
        assert_eq!(db.list_workflows().unwrap().len(), 2);
    }
}
