use super::*;
use crate::db::RunStatus;
use crate::workflow::NodeKind;

const NOW: i64 = 1_800_000_000_000;
fn graph() -> Graph {
    serde_json::from_str(include_str!("decision.json")).unwrap()
}
#[test]
fn shared_wire_format_rejects_hidden_text_and_reserved_names() {
    for v in [
        "prototype",
        "__proto__",
        "toLocaleString",
        "__defineSetter__",
    ] {
        assert!(!identifier(v));
    }
    for v in [
        "Bearer status",
        "x\u{0600}",
        "x\u{2065}",
        "x\u{e0041}",
        "bad\u{2028}line",
        "bad\u{2029}line",
        "sk-123456789012345",
    ] {
        assert!(!safe_text(v, 80));
    }
    assert!(safe_text("risk-assessment-report", 80));
    assert!(safe_text("Summary for the hotel", 80));
}
fn ready() -> (SqliteDb, State, Workflow, Check) {
    let db = SqliteDb::open_in_memory().unwrap();
    let mut w = graph().local_copy().unwrap();
    w.name = "Release checklist".into();
    db.upsert_workflow(&w).unwrap();
    let p = preview(&db, &w.id).unwrap();
    assert!(p.eligible, "{:?}", crate::workflow::validate_workflow(&w));
    let mut state = State {
        device_id: "home".into(),
        ..Default::default()
    };
    state
        .queue(
            &db,
            Selection {
                workflow_id: w.id.clone(),
                fingerprint: p.fingerprint,
                can_edit: true,
                can_watch: true,
                can_check: true,
                keep_both: false,
            },
            NOW,
        )
        .unwrap();
    let id = state.links[0].grant.id.clone();
    let saved = Draft {
        id: id.clone(),
        revision: 1,
        updated_at: NOW,
        graph: p.graph,
        deleted: false,
    };
    state.accept_saved(&id, saved.clone()).unwrap();
    state.drafts.push(saved);
    let check = Check {
        id: "request".into(),
        nonce: "current".into(),
        draft_id: id,
        revision: 1,
        expires: NOW + 29000,
        inputs: BTreeMap::from([("backup".into(), "No".into())]),
    };
    (db, state, w, check)
}
fn poll(state: &mut State, db: &SqliteDb, c: Check) {
    state
        .receive(
            db,
            Incoming {
                drafts: state.drafts.clone(),
                requests: vec![c],
            },
            Some("current"),
            NOW,
        )
        .unwrap();
}
#[test]
fn only_bound_choices_can_reach_the_terminal_label() {
    let (db, mut state, _, c) = ready();
    assert_eq!(
        graph()
            .check(&BTreeMap::from([("backup".into(), "Yes".into())]))
            .unwrap(),
        "Ready for review"
    );
    for mut rejected in [c.clone(), c.clone()].into_iter().enumerate() {
        if rejected.0 == 0 {
            rejected.1.nonce = "stale".into()
        } else {
            rejected.1.expires = NOW
        }
        poll(&mut state, &db, rejected.1);
        assert!(state.receipts.is_empty())
    }
    let mut bad = c.clone();
    bad.inputs.insert("text".into(), "not a choice".into());
    poll(&mut state, &db, bad);
    assert_eq!(state.receipts[0].state, "failed");
    poll(&mut state, &db, c.clone());
    assert_eq!(state.receipts[0].result, "Confirm backup first");
    for _ in 0..100 {
        poll(&mut state, &db, c.clone());
        assert_eq!(state.receipts[0].state, "failed");
    }
    let count: i64 = db
        .connection()
        .unwrap()
        .query_row("SELECT count(*) FROM workspace_checks", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
    assert!(
        db.list_runs(100).unwrap().is_empty(),
        "no general engine run"
    );
}
#[test]
fn quota_and_clock_rollback_survive_new_request_ids() {
    let (db, state, _, mut c) = ready();
    for i in 0..7 {
        c.id = format!("request{i}");
        c.nonce = format!("nonce{i}");
        assert_eq!(record_check(&db, &state.links[0], &c, NOW).is_ok(), i < 6)
    }
    assert!(record_check(&db, &state.links[0], &c, NOW - 999999).is_err())
}
#[test]
fn edits_and_restart_disarm_the_grant() {
    let (db, mut s, mut w, c) = ready();
    s.save(&db).unwrap();
    assert!(!State::load(&db).unwrap().links[0].grant.can_check);
    w.name = "Do not share this change".into();
    db.upsert_workflow(&w).unwrap();
    poll(&mut s, &db, c);
    assert_eq!(s.receipts[0].state, "failed");
    let msg = s.outgoing(&db, NOW, "n").unwrap();
    assert!(msg["shares"].as_array().unwrap().is_empty());
    assert!(!msg.to_string().contains(&w.name));
}
#[test]
fn importing_a_reviewed_copy_never_upserts_a_workflow() {
    let (db, mut state, w, _) = ready();
    state.drafts[0].id = w.id.clone();
    let mut changed = state.drafts[0].clone();
    changed.graph.name = "Spoof".into();
    assert!(state.import(&db, &changed).is_err());
    let new = state.import(&db, &state.drafts[0]).unwrap();
    assert!(db.get_setting(&display_key(&new)).unwrap().is_some());
    assert_ne!(new, w.id);
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
    assert_eq!(db.list_workflows().unwrap().len(), 2);
}
#[test]
fn private_fields_and_working_data_never_enter_a_projection() {
    let (db, _, mut w, _) = ready();
    let n = &mut w.nodes[1];
    n.kind = NodeKind::Command;
    n.config = Default::default();
    n.config.script_file = Some("do-not-send".into());
    n.config.working_dir = Some("do-not-send".into());
    n.config.args.push("do-not-send".into());
    w.inputs[0].default = Some("do-not-send".into());
    w.inputs[0].description = Some("do-not-send".into());
    db.upsert_workflow(&w).unwrap();
    let p = preview(&db, &w.id).unwrap();
    assert!(!p.eligible);
    let private = serde_json::to_string(&p.graph).unwrap();
    assert!(!private.contains("do-not-send") && !private.contains(&w.id));
    let mut unsafe_graph = json!(graph());
    unsafe_graph["steps"][0]["executable"] = json!("untrusted");
    assert!(serde_json::from_value::<Graph>(unsafe_graph).is_err());
    assert!(!safe_text("hidden\u{202e}", 80));
}
#[test]
fn untrusted_revisions_and_conflicting_writes_fail_closed() {
    let (db, mut state, _, c) = ready();
    let mut remote = state.drafts[0].clone();
    remote.graph.steps[1].label = "Changed".into();
    assert!(state
        .receive(
            &db,
            Incoming {
                drafts: vec![remote.clone()],
                requests: vec![]
            },
            None,
            NOW
        )
        .is_err());
    remote.revision += 1;
    state
        .receive(
            &db,
            Incoming {
                drafts: vec![remote],
                requests: vec![c],
            },
            Some("current"),
            NOW,
        )
        .unwrap();
    assert!(state.links[0].conflict);
    assert!(state.receipts.is_empty())
}

fn choose(w: &Workflow, edit: bool, watch: bool, check: bool) -> Selection {
    Selection {
        workflow_id: w.id.clone(),
        fingerprint: digest(w).unwrap(),
        can_edit: edit,
        can_watch: watch,
        can_check: check,
        keep_both: false,
    }
}

#[test]
fn expired_paused_or_reloaded_checks_never_publish_pending_outlines() {
    for watch in [false, true] {
        let (db, mut original, w, _) = ready();
        original
            .queue(&db, choose(&w, false, watch, true), NOW)
            .unwrap();
        original.save(&db).unwrap();
        assert!(original.pending().is_some());
        let mut paused = original.clone();
        paused.pause_checks();
        let reloaded = State::load(&db).unwrap();
        let expiry = original.links[0].expires;
        let id = original.links[0].grant.id.clone();
        for mut state in [paused, reloaded, original] {
            let payload = state.outgoing(&db, expiry, "new").unwrap();
            assert!(state.pending().is_none());
            assert_eq!(state.links.len(), 1);
            assert_eq!(
                payload["shares"].as_array().unwrap().len(),
                usize::from(watch)
            );
            if watch {
                assert_ne!(state.links[0].grant.id, id);
                assert!(state.links[0].graph.steps.is_empty());
                assert_eq!(payload["shares"][0]["canCheck"], false);
                assert_eq!(payload["shares"][0]["canWatch"], true);
            } else {
                assert!(state.links[0].suspended);
                assert_eq!(payload["shares"], json!([]));
                state
                    .queue(&db, choose(&w, false, false, true), expiry)
                    .unwrap();
                let (_, upload) = state.pending().unwrap();
                assert_eq!(upload["draft"]["id"], id);
                assert_eq!(upload["draft"]["baseRevision"], 1);
            }
        }
    }
    let (db, mut state, w, _) = ready();
    state
        .queue(&db, choose(&w, true, false, true), NOW)
        .unwrap();
    state.pause_checks();
    assert!(
        state.pending().is_some(),
        "editing still authorizes an upload"
    );
}

#[test]
fn refused_and_locally_changed_links_stay_suspended_until_shared_again() {
    let (db, mut state, w, c) = ready();
    state.queue(&db, choose(&w, true, true, true), NOW).unwrap();
    let mut other = graph().local_copy().unwrap();
    db.upsert_workflow(&other).unwrap();
    state
        .queue(&db, choose(&other, true, false, false), NOW)
        .unwrap();
    state.suspend_upload(&c.draft_id);
    assert!(state.links[0].suspended);
    assert_eq!(state.pending().unwrap().0.local_id, other.id);
    poll(&mut state, &db, c);
    assert!(state.receipts.is_empty());
    state.save(&db).unwrap();
    state = State::load(&db).unwrap();
    assert!(state.links[0].suspended);
    other.name = "Edited offline".into();
    db.upsert_workflow(&other).unwrap();
    let payload = state.outgoing(&db, NOW, "n").unwrap();
    assert!(state.links.iter().all(|link| link.suspended));
    assert!(state.pending().is_none());
    assert_eq!(payload["shares"], json!([]));
    state
        .queue(&db, choose(&w, true, false, false), NOW)
        .unwrap();
    assert_eq!(state.pending().unwrap().0.local_id, w.id);
}

#[test]
fn progress_requires_consent_before_run_and_hides_private_content() {
    let (db, mut state, mut w, _) = ready();
    w.nodes[0].label = Some("private node".into());
    db.upsert_workflow(&w).unwrap();
    let run = db
        .create_run(
            "private-run",
            &w.id,
            &std::collections::HashMap::from([("backup".into(), "private input".into())]),
        )
        .unwrap();
    db.record_node_result(crate::db::NewNodeResult {
        run_id: &run.id,
        node_id: &w.nodes[0].id,
        status: "succeeded",
        exit_code: Some(0),
        stdout: "private stdout",
        stderr: "private stderr",
        error: Some("private error"),
        attempt: 1,
        duration_ms: 17,
        structured_json: r#"{"private":true}"#,
    })
    .unwrap();
    let start = run.started_at.timestamp_millis();
    state
        .queue(&db, choose(&w, false, true, false), start + 1)
        .unwrap();
    assert_eq!(
        state.outgoing(&db, start + 2, "n").unwrap()["runs"],
        json!([])
    );
    state.links.clear();
    state
        .queue(&db, choose(&w, false, true, false), start - 1)
        .unwrap();
    let msg = state.outgoing(&db, start + 2, "n").unwrap();
    assert_eq!(
        msg["runs"][0]["steps"],
        json!([{"label":"Step 1","durationMs":17,"status":"succeeded"}])
    );
    assert_eq!(msg["runs"][0]["startedAt"], start);
    assert!(!msg.to_string().contains("private"));
    assert!(!msg.to_string().contains(&w.id));
    db.connection()
        .unwrap()
        .execute(
            "UPDATE runs SET started_at='invalid' WHERE id=?1",
            [&run.id],
        )
        .unwrap();
    assert_eq!(
        state.outgoing(&db, start + 3, "n").unwrap()["runs"],
        json!([])
    );
}

#[test]
fn renewing_progress_only_preserves_uninterrupted_consent() {
    let (db, mut state, w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
    state
        .queue(&db, choose(&w, false, true, false), now)
        .unwrap();
    let run = db
        .create_run("watched", &w.id, &Default::default())
        .unwrap();
    let later = run.started_at.timestamp_millis() + 1;
    state
        .queue(&db, choose(&w, false, true, false), later)
        .unwrap();
    assert_eq!(state.links[0].shared_at, now);
    assert_eq!(
        state.outgoing(&db, later, "n").unwrap()["runs"][0]["status"],
        "running"
    );
    let interrupt: [fn(&mut Link); 4] = [
        |l| l.suspend(),
        |l| l.grant.can_watch = false,
        |l| l.pending = true,
        |l| l.fingerprint = "other".into(),
    ];
    for change in interrupt {
        let mut changed = state.clone();
        change(&mut changed.links[0]);
        changed
            .queue(&db, choose(&w, false, true, false), later)
            .unwrap();
        assert_eq!(
            changed.outgoing(&db, later, "n").unwrap()["runs"],
            json!([])
        );
    }
}

#[test]
fn paused_runs_leave_space_for_a_recent_finish() {
    let (db, mut state, w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
    state
        .queue(&db, choose(&w, false, true, false), now)
        .unwrap();
    for i in 0..16 {
        let id = format!("paused-{i}");
        db.create_run(&id, &w.id, &Default::default()).unwrap();
        db.pause_for_feedback(&id, "review").unwrap();
    }
    db.create_run("latest", &w.id, &Default::default()).unwrap();
    let before = state.outgoing(&db, now, "n").unwrap();
    assert_eq!(before["runs"][0]["status"], "running");
    db.finish_run("latest", RunStatus::Succeeded).unwrap();
    let after = state.outgoing(&db, now + 5000, "n").unwrap();
    let runs = after["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 16);
    assert_eq!(runs.len(), after["stepOffsets"].as_array().unwrap().len());
    assert!(runs[..15].iter().all(|r| r["status"] == "paused"));
    assert_eq!(runs[15]["id"], before["runs"][0]["id"]);
    assert_eq!(runs[15]["status"], "succeeded");
}

#[test]
fn watched_run_keeps_its_final_update_after_unrelated_starts() {
    use crate::db::NewNodeResult;

    let (db, mut state, w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
    state
        .queue(&db, choose(&w, false, true, false), now)
        .unwrap();
    let run = db
        .create_run("local-run", &w.id, &Default::default())
        .unwrap();
    let step = db.start_node_result(&run.id, &w.nodes[1].id, 1).unwrap();
    db.update_node_output(step, "private output", "private error")
        .unwrap();
    let active = state.outgoing(&db, now, "n").unwrap();
    let current = &active["runs"][0];
    assert_eq!(current["status"], "running");
    assert!(active["stepOffsets"][0][0].is_u64());
    assert!(current.get("finishedAt").is_none());
    assert_eq!(
        current["steps"],
        json!([{"label":"Step 2","status":"running","durationMs":0}])
    );
    assert!(!active.to_string().contains("private"));

    // Other workflows may run frequently while this one is still open.
    let mut other = graph().local_copy().unwrap();
    other.name = "Unshared".into();
    db.upsert_workflow(&other).unwrap();
    for i in 0..33 {
        let id = format!("unshared-{i}");
        db.create_run(&id, &other.id, &Default::default()).unwrap();
        db.finish_run(&id, RunStatus::Succeeded).unwrap();
    }
    db.finish_node_result(
        step,
        NewNodeResult {
            duration_ms: 123,
            stdout: "private output",
            ..NewNodeResult::simple(&run.id, &w.nodes[1].id, "succeeded", Some(0), None)
        },
    )
    .unwrap();
    db.finish_run(&run.id, RunStatus::Succeeded).unwrap();
    let done = state.outgoing(&db, now + 5000, "next").unwrap();
    assert_eq!(done["runs"].as_array().unwrap().len(), 1);
    assert_eq!(done["runs"][0]["id"], current["id"]);
    assert_eq!(done["runs"][0]["status"], "succeeded");
    assert!(done["runs"][0]["finishedAt"].is_number());
    assert_eq!(
        done["runs"][0]["steps"],
        json!([{"label":"Step 2","status":"succeeded","durationMs":123}])
    );
    assert!(!done.to_string().contains("private"));
}

#[test]
fn progress_prioritizes_active_then_recent_finishes_across_watched_versions() {
    let (db, mut state, first, _) = ready();
    state.links.clear();
    let mut second = graph().local_copy().unwrap();
    second.name = "Second workflow".into();
    db.upsert_workflow(&second).unwrap();
    let now = Utc::now().timestamp_millis();
    for w in [&first, &second] {
        state
            .queue(&db, choose(w, false, true, false), now)
            .unwrap();
    }
    db.create_run("active", &first.id, &Default::default())
        .unwrap();
    db.create_run("long", &second.id, &Default::default())
        .unwrap();
    for i in 0..18 {
        let id = format!("quick-{i}");
        db.create_run(&id, &first.id, &Default::default()).unwrap();
        db.finish_run(&id, RunStatus::Succeeded).unwrap();
    }
    db.finish_run("long", RunStatus::Failed).unwrap();
    let msg = state.outgoing(&db, now + 5000, "n").unwrap();
    let runs = msg["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 16);
    assert_eq!(runs[0]["status"], "running");
    assert_eq!(runs[1]["name"], second.name);
    assert_eq!(runs[1]["status"], "failed");
    assert!(runs[2..].iter().all(|r| r["status"] == "succeeded"));

    // Leave the first grant active to exercise per-workflow gating.
    let restrictions: [fn(&mut Link); 4] = [
        |l| l.conflict = true,
        |l| l.pending = true,
        |l| l.suspended = true,
        |l| l.grant.can_watch = false,
    ];
    for restrict in restrictions {
        let mut limited = state.clone();
        // A pending outline must have its own edit or check permission.
        limited.links[1].grant.can_edit = true;
        restrict(&mut limited.links[1]);
        let msg = limited.outgoing(&db, now + 10000, "n").unwrap();
        let runs = msg["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 16);
        assert!(runs.iter().all(|r| r["name"] == first.name));
    }
}

#[test]
fn progress_keeps_only_the_latest_64_step_rows_in_order() {
    use crate::db::NewNodeResult;

    let (db, mut state, w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
    state
        .queue(&db, choose(&w, false, true, false), now)
        .unwrap();
    let run = db
        .create_run("local-run", &w.id, &Default::default())
        .unwrap();
    for duration_ms in 0..66 {
        db.record_node_result(NewNodeResult {
            duration_ms,
            ..NewNodeResult::simple(&run.id, &w.nodes[0].id, "succeeded", Some(0), None)
        })
        .unwrap();
    }
    let msg = state.outgoing(&db, now, "n").unwrap();
    let steps = msg["runs"][0]["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 64);
    assert_eq!(steps[0]["durationMs"], 2);
    assert_eq!(steps[63]["durationMs"], 65);
    assert_eq!(msg["stepOffsets"][0].as_array().unwrap().len(), 64);
}

#[test]
fn unsupported_outline_only_allows_progress_with_a_safe_name() {
    let (db, mut state, mut w, _) = ready();
    w.nodes[0].label = Some("hidden\u{0600}".into());
    db.upsert_workflow(&w).unwrap();
    let p = preview(&db, &w.id).unwrap();
    assert!(!p.outline_available && !p.eligible && p.graph.steps.is_empty());
    for selection in [choose(&w, true, true, false), choose(&w, false, true, true)] {
        assert!(state.queue(&db, selection, NOW).is_err());
    }
    state
        .queue(&db, choose(&w, false, true, false), NOW)
        .unwrap();
    assert!(state.pending().is_none());
    assert_eq!(
        state.outgoing(&db, NOW, "n").unwrap()["shares"][0]["canWatch"],
        true
    );
    w.name = "hidden\u{0600}".into();
    db.upsert_workflow(&w).unwrap();
    assert!(preview(&db, &w.id).is_err());
}

/// Other devices do not know the workflow such a step runs: they may follow a
/// run, never edit the steps or start one that does more than they show.
#[test]
fn a_step_that_runs_another_workflow_only_allows_progress() {
    let (db, mut state, mut w, _) = ready();
    let mut step = w.nodes[0].clone();
    step.id = "each".into();
    step.kind = crate::workflow::NodeKind::Workflow;
    step.config = crate::workflow::NodeConfig {
        workflow_id: Some("leaf".into()),
        ..Default::default()
    };
    w.nodes.push(step);
    db.upsert_workflow(&w).unwrap();
    let p = preview(&db, &w.id).unwrap();
    assert!(!p.outline_available && !p.eligible && p.graph.steps.is_empty());
    assert!(p.reason.unwrap().contains("runs another workflow"));
    for selection in [choose(&w, true, true, false), choose(&w, false, true, true)] {
        assert!(state.queue(&db, selection, NOW).is_err());
    }
    state
        .queue(&db, choose(&w, false, true, false), NOW)
        .unwrap();
}

#[test]
fn clock_skew_is_bounded_and_disconnect_removes_saved_check_data() {
    let (db, mut state, _, mut c) = ready();
    c.expires = NOW + 40_001;
    poll(&mut state, &db, c.clone());
    assert!(state.receipts.is_empty());
    c.expires = NOW + 40_000;
    poll(&mut state, &db, c);
    assert_eq!(state.receipts[0].state, "succeeded");
    state.save(&db).unwrap();
    db.connection()
        .unwrap()
        .execute(
            "UPDATE paired_workspace SET state=json_remove(state,'$.links')",
            [],
        )
        .unwrap();
    assert!(State::load(&db).is_err());
    assert_eq!(State::device_id_for_cleanup(&db).as_deref(), Some("home"));
    State::default().save(&db).unwrap();
    assert!(State::load(&db).unwrap().device_id.is_empty());
    let count: i64 = db
        .connection()
        .unwrap()
        .query_row("SELECT count(*) FROM workspace_checks", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn persisted_positions_keep_their_exact_fingerprint() {
    let (db, mut state, mut w, _) = ready();
    w.nodes[0].position.x = 120.10000000000001;
    db.upsert_workflow(&w).unwrap();
    state
        .queue(&db, choose(&w, true, false, false), NOW)
        .unwrap();
    state.save(&db).unwrap();
    let mut loaded = State::load(&db).unwrap();
    loaded.outgoing(&db, NOW, "n").unwrap();
    let link = loaded.pending().unwrap().0;
    assert_eq!(link.graph.steps[0].x, w.nodes[0].position.x);
    assert_eq!(link.fingerprint, digest(&w).unwrap());
}

#[test]
fn automatic_sync_keeps_revisions_opt_out_and_device_limits() {
    let (db, mut state, mut w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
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
    let id = state.links[0].grant.id.clone();
    assert!(!state.links[0].grant.can_check);
    let saved = Draft {
        id: id.clone(),
        revision: 1,
        updated_at: now,
        deleted: false,
        graph: state.links[0].graph.clone(),
    };
    state.accept_saved(&id, saved).unwrap();
    db.create_run("new", &w.id, &Default::default()).unwrap();
    let msg = state.outgoing(&db, now + 1, "n").unwrap();
    assert_eq!(msg["runs"][0]["shareId"], id);
    assert_eq!(msg["runs"][0]["revision"], 1);
    state.allowed = Some(Scope {
        runs: false,
        ..Scope::ALL
    });
    assert_eq!(
        state.outgoing(&db, now + 2, "n").unwrap()["runs"],
        json!([])
    );
    w.nodes[0].label = Some("New start".into());
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, now + 3, "n").unwrap();
    let (link, upload) = state.pending().unwrap();
    assert_eq!(link.grant.id, id);
    assert_eq!(upload["draft"]["baseRevision"], 1);
    assert_eq!(upload["draft"]["graph"]["steps"][0]["label"], "New start");
    state.exclude(&w.id);
    state.links.clear();
    state.save(&db).unwrap();
    let mut reloaded = State::load(&db).unwrap();
    reloaded.outgoing(&db, now + 4, "n").unwrap();
    assert!(reloaded.links.is_empty());
    w.id = "future".into();
    db.upsert_workflow(&w).unwrap();
    reloaded.outgoing(&db, now + 5, "n").unwrap();
    assert_eq!(reloaded.links.len(), 1);
    assert_eq!(reloaded.links[0].local_id, w.id);
}

#[test]
fn selected_schedules_and_failure_paths_exclude_private_values() {
    let (db, mut state, mut w, _) = ready();
    state.links.clear();
    w.edges[0].label = Some("on failure".into());
    db.upsert_workflow(&w).unwrap();
    let p = preview(&db, &w.id).unwrap();
    assert!(p.outline_available && !p.eligible);
    assert_eq!(p.graph.edges[0].when.as_deref(), Some("failure"));
    assert_eq!(
        p.graph.local_copy().unwrap().edges[0].label.as_deref(),
        Some("failure")
    );
    let schedule=serde_json::from_value(json!({"id":"private-id","workflowId":w.id,"name":"Daily prep","enabled":false,
        "kind":{"kind":"daily","hour":9,"minute":15},"timezone":"utc","inputs":{"backup":"private value"},"lastStatus":"private output"})).unwrap();
    db.upsert_schedule(&schedule).unwrap();
    let mut hidden = schedule.clone();
    hidden.id = "unsafe".into();
    hidden.name = "private".repeat(15);
    db.upsert_schedule(&hidden).unwrap();
    let options = Automatic {
        scope: Scope {
            workflows: false,
            ..Scope::ALL
        },
        only: Some(vec![w.id.clone()]),
    };
    state.configure(&db, options.clone(), NOW).unwrap();
    let payload = state.outgoing(&db, NOW, "n").unwrap();
    assert_eq!(state.skipped_schedules, 1);
    assert_eq!(payload["schedules"][0]["timing"], "Daily at 09:15");
    // Several days, and a zone name longer than the service accepts.
    let mut weekly = schedule.clone();
    weekly.kind = serde_json::from_value(json!({"kind":"cron","expr":"5 9 * * 1,5"})).unwrap();
    weekly.timezone = "America/Argentina/Buenos_Aires".into();
    db.upsert_schedule(&weekly).unwrap();
    let row = state.outgoing(&db, NOW, "n").unwrap()["schedules"][0].clone();
    assert_eq!(row["timing"], "Mon, Fri at 09:05");
    assert_eq!(row["timezone"], "Buenos_Aires");
    db.upsert_schedule(&schedule).unwrap();
    assert_eq!(payload["shares"][0]["revision"], 0);
    assert_eq!(payload["shares"][0]["name"], w.name);
    assert!(!payload.to_string().contains("private"));
    assert!(state.pending().is_none());
    state
        .configure(
            &db,
            Automatic {
                only: Some(vec![]),
                ..options
            },
            NOW,
        )
        .unwrap();
    let payload = state.outgoing(&db, NOW, "n").unwrap();
    assert_eq!(payload["schedules"], json!([]));
    assert_eq!(payload["shares"], json!([]));
}

fn acknowledge_pending(state: &mut State) -> Draft {
    let (l, _) = state.pending().unwrap();
    let saved = Draft {
        id: l.grant.id.clone(),
        revision: l.grant.revision + 1,
        graph: l.graph.clone(),
        updated_at: NOW,
        deleted: false,
    };
    state.accept_saved(&saved.id, saved.clone()).unwrap();
    saved
}

#[test]
fn automatic_reconsent_and_conflict_resolution_follow_later_saves() {
    let (db, mut state, mut w, _) = ready();
    let options = Automatic {
        scope: Scope::ALL,
        only: None,
    };
    let id = state.links[0].grant.id.clone();
    state.exclude(&w.id);
    w.name = "Local edit".into();
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, NOW, "n").unwrap();
    assert!(state.links[0].suspended);
    state.configure(&db, options.clone(), NOW).unwrap();
    assert_eq!(acknowledge_pending(&mut state).id, id);
    state.links[0].conflict = true;
    state.configure(&db, options, NOW).unwrap();
    assert!(state.pending().is_none());
    state
        .share_version(
            &db,
            Selection {
                workflow_id: w.id.clone(),
                fingerprint: digest(&w).unwrap(),
                can_watch: true,
                can_edit: true,
                can_check: false,
                keep_both: true,
            },
            NOW,
            true,
        )
        .unwrap();
    let fork = acknowledge_pending(&mut state);
    assert_ne!(fork.id, id);
    w.name = "Next".into();
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, NOW + 1, "next").unwrap();
    let updated = acknowledge_pending(&mut state);
    assert_eq!(updated.id, fork.id);
    assert_eq!(updated.revision, 2);
}

#[test]
fn repeated_pairing_reuses_24_draft_ids_without_reusing_permissions_or_crossing_accounts() {
    let (db, _, mut w, _) = ready();
    for i in 1..24 {
        w.id = format!("flow{i}");
        db.upsert_workflow(&w).unwrap();
    }
    let mut ids = HashSet::new();
    for pass in 0..4 {
        let mut state = State {
            device_id: format!("pc{pass}"),
            account: if pass == 3 { "other" } else { "owner" }.into(),
            ..Default::default()
        };
        state
            .configure(
                &db,
                Automatic {
                    scope: Scope::ALL,
                    only: None,
                },
                NOW,
            )
            .unwrap();
        assert_eq!(state.links.len(), 24);
        for _ in 0..24 {
            let d = acknowledge_pending(&mut state);
            if pass == 0 {
                ids.insert(d.id.clone());
            }
            assert_eq!(ids.contains(&d.id), pass != 3);
            assert_eq!(d.revision, if pass == 3 { 1 } else { pass + 1 });
        }
        state.save(&db).unwrap();
        State::default().save(&db).unwrap();
        let disconnected = State::load(&db).unwrap();
        assert!(disconnected.device_id.is_empty() && disconnected.links.is_empty());
    }
}

#[test]
fn earlier_watched_runs_use_numbered_steps_after_an_edit_and_exclude_unshared_versions() {
    let (db, mut state, mut w, _) = ready();
    state.links.clear();
    let now = Utc::now().timestamp_millis();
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
    let draft = acknowledge_pending(&mut state);
    db.create_run("before", &w.id, &Default::default()).unwrap();
    w.name = "Intermediate".into();
    db.upsert_workflow(&w).unwrap();
    db.create_run("private", &w.id, &Default::default())
        .unwrap();
    w.name = "Later".into();
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, now + 2, "a").unwrap();
    acknowledge_pending(&mut state);
    let output = state.outgoing(&db, now + 3, "b").unwrap();
    assert_eq!(output["runs"].as_array().unwrap().len(), 1);
    assert_eq!(output["runs"][0]["shareId"], draft.id);
    assert_eq!(output["runs"][0]["revision"], 0);
    assert!(!output.to_string().contains("Intermediate"));
}

#[test]
fn stale_pointers_retry_once_but_deleting_a_live_outline_keeps_only_progress() {
    let (db, mut state, mut w, _) = ready();
    let original = state.links[0].grant.id.clone();
    state.save(&db).unwrap();
    let options = Automatic {
        scope: Scope::ALL,
        only: None,
    };
    state.links.clear();
    state.configure(&db, options.clone(), NOW).unwrap();
    assert_eq!(state.pending().unwrap().0.grant.id, original);
    assert!(state.retry_missing_pointer(&original));
    let retry = state.pending().unwrap().0.grant.id.clone();
    assert_ne!(retry, original);
    assert!(!state.retry_missing_pointer(&retry));
    state
        .receive(
            &db,
            Incoming {
                drafts: vec![],
                requests: vec![],
            },
            None,
            NOW,
        )
        .unwrap();
    assert_eq!(state.pending().unwrap().0.grant.id, retry);
    let fresh = acknowledge_pending(&mut state);
    assert_eq!(fresh.revision, 1);
    state.allowed = Some(Scope {
        workflows: false,
        ..Scope::ALL
    });
    state
        .receive(
            &db,
            Incoming {
                drafts: vec![],
                requests: vec![],
            },
            None,
            NOW,
        )
        .unwrap();
    let grant = state.outgoing(&db, NOW, "a").unwrap()["shares"][0].clone();
    assert_eq!(grant["canWatch"], true);
    assert_eq!(grant["canEdit"], false);
    assert_eq!(grant["revision"], 0);
    assert_ne!(grant["id"], retry);
    state.allowed = Some(Scope::ALL);
    w.name = "Updated local workflow".into();
    db.upsert_workflow(&w).unwrap();
    let next = state.outgoing(&db, NOW + 1, "b").unwrap();
    assert_eq!(next["shares"][0]["name"], w.name);
    assert!(state.pending().is_none());
}

#[test]
fn unchanged_refused_upload_retries_and_a_temporary_check_preserves_automatic_sync() {
    let (db, mut state, w, _) = ready();
    let options = Automatic {
        scope: Scope::ALL,
        only: None,
    };
    state.configure(&db, options.clone(), NOW).unwrap();
    let selection = choose(&w, true, true, true);
    state.share_version(&db, selection, NOW, true).unwrap();
    assert!(state.exceptions.is_empty());
    let id = state.pending().unwrap().0.grant.id.clone();
    state.suspend_upload(&id);
    state.configure(&db, options, NOW).unwrap();
    assert_eq!(state.pending().unwrap().0.grant.id, id);
    acknowledge_pending(&mut state);
    state
        .share_version(&db, choose(&w, true, true, true), NOW, true)
        .unwrap();
    acknowledge_pending(&mut state);
    state.outgoing(&db, NOW + 31 * 60000, "n").unwrap();
    assert!(!state.links[0].grant.can_check);
    assert!(
        state.links[0].grant.can_edit
            && state.links[0].grant.can_watch
            && state.exceptions.is_empty()
    );
}

#[test]
fn online_deletion_during_a_local_edit_preserves_watch_without_republishing() {
    let (db, mut state, mut w, _) = ready();
    state
        .configure(
            &db,
            Automatic {
                scope: Scope::ALL,
                only: None,
            },
            NOW,
        )
        .unwrap();
    w.name = "Offline change".into();
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, NOW, "a").unwrap();
    let id = state.pending().unwrap().0.grant.id.clone();
    let tombstone = Draft {
        id: id.clone(),
        revision: 2,
        updated_at: NOW,
        graph: progress_only("Deleted workflow".into()),
        deleted: true,
    };
    assert!(!state.retry_missing_pointer(&id));
    assert!(state.accept_saved(&id, tombstone).is_err());
    state.suspend_upload(&id);
    state
        .receive(
            &db,
            Incoming {
                drafts: vec![],
                requests: vec![],
            },
            None,
            NOW,
        )
        .unwrap();
    let heartbeat = state.outgoing(&db, NOW + 1, "b").unwrap();
    assert_eq!(heartbeat["shares"][0]["revision"], 0);
    assert_eq!(heartbeat["shares"][0]["canWatch"], true);
    assert!(state.pending().is_none());
}

#[test]
fn automatic_setup_replaces_even_a_temporarily_unavailable_override() {
    let (db, mut state, mut w, _) = ready();
    let mut stopped = w.clone();
    stopped.id = "stopped".into();
    db.upsert_workflow(&stopped).unwrap();
    state.exclude(&stopped.id);
    state
        .share_version(&db, choose(&w, true, false, false), NOW, true)
        .unwrap();
    w.name = "x".repeat(81);
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, NOW + 1, "offline").unwrap();
    assert!(state.links.is_empty());
    w.name = "Ready".into();
    db.upsert_workflow(&w).unwrap();
    state
        .configure(
            &db,
            Automatic {
                scope: Scope::ALL,
                only: None,
            },
            NOW + 2,
        )
        .unwrap();
    assert_eq!(state.exceptions, vec![stopped.id]);
    assert!(state.followed.is_empty());
    assert_eq!(state.links.len(), 1);
    assert_eq!(state.links[0].local_id, w.id);
}

#[test]
fn one_version_grants_keep_policy_visible_after_the_last_follow_is_removed() {
    let (db, mut state, w, _) = ready();
    let mut other = w.clone();
    other.id = "another".into();
    db.upsert_workflow(&other).unwrap();
    state
        .share_version(&db, choose(&other, false, true, false), NOW, true)
        .unwrap();
    state.allowed = Some(Scope {
        workflows: false,
        ..Scope::ALL
    });
    let mixed = state.outgoing(&db, NOW + 1, "mixed").unwrap();
    assert_eq!(mixed["scope"]["workflows"], true);
    assert_eq!(mixed["scope"]["runs"], true);
    assert_eq!(mixed["scope"]["preferences"], false);
    assert_eq!(mixed["scope"]["schedules"], false);
    assert_eq!(mixed["shares"][0]["canEdit"], false);
    state.exclude(&other.id);
    state.links.retain(|l| l.local_id != other.id);
    state
        .share_version(&db, choose(&w, true, false, false), NOW + 2, false)
        .unwrap();
    assert!(state.pending().is_none());
    let scope = state.sync_scope().unwrap();
    assert!(scope.workflows && !scope.runs);
    state.allowed = Some(Scope::ALL);
    assert!(state.pending().is_some());
}

#[test]
fn selected_workflow_permissions_follow_edits_without_granting_checks_or_other_categories() {
    let (db, mut state, mut w, _) = ready();
    state
        .share_version(&db, choose(&w, false, true, false), NOW, true)
        .unwrap();
    state.save(&db).unwrap();
    let mut resumed = State::load(&db).unwrap();
    w.name = "Edited after restart".into();
    db.upsert_workflow(&w).unwrap();
    let mut other = w.clone();
    other.id = "not-selected".into();
    db.upsert_workflow(&other).unwrap();
    let msg = resumed.outgoing(&db, NOW + 1, "refresh").unwrap();
    assert_eq!(
        msg["scope"],
        json!({"workflows":false,"runs":true,"schedules":false,"preferences":false})
    );
    assert_eq!(msg["shares"].as_array().unwrap().len(), 1);
    assert_eq!(msg["shares"][0]["name"], w.name);
    assert_eq!(msg["shares"][0]["canEdit"], false);
    assert!(resumed.pending().is_none());
    resumed
        .share_version(&db, choose(&w, true, true, true), NOW + 2, true)
        .unwrap();
    let draft = acknowledge_pending(&mut resumed);
    w.name = "Further edit".into();
    db.upsert_workflow(&w).unwrap();
    resumed.outgoing(&db, NOW + 3, "later").unwrap();
    let updated = resumed.pending().unwrap().0;
    assert_eq!(updated.grant.id, draft.id);
    assert!(!updated.grant.can_check);
    resumed.exclude(&w.id);
    resumed.links.clear();
    assert_eq!(
        resumed.outgoing(&db, NOW + 4, "stopped").unwrap()["shares"],
        json!([])
    );
}

fn synced_flow() -> (SqliteDb, State, Workflow) {
    let (db, mut s, w, _) = ready();
    s.automatic = Some(Automatic {
        scope: Scope::ALL,
        only: None,
    });
    s.save(&db).unwrap();
    (db, s, w)
}
fn incoming(d: Draft) -> Incoming {
    Incoming {
        drafts: vec![d],
        requests: vec![],
    }
}

#[test]
fn online_layout_waits_for_acceptance_and_restores_as_a_new_revision() {
    let (db, mut s, w) = synced_flow();
    let old = s.drafts[0].clone();
    let mut d = old.clone();
    d.revision += 1;
    d.graph.steps[1].x += 22.;
    d.graph.steps[0].label = "Entry".into();
    d.graph.name = "Saved from another device".into();
    s.receive(&db, incoming(d.clone()), None, NOW + 1).unwrap();
    assert!(s.links[0].conflict);
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
    s.apply_version(&db, &d, &digest(&w).unwrap(), 2, false)
        .unwrap();
    let saved = db.get_workflow(&w.id).unwrap().unwrap().definition;
    assert_eq!(saved.name, d.graph.name);
    assert_eq!(saved.nodes[1].position.x, d.graph.steps[1].x);
    assert_eq!(saved.nodes[1].config, w.nodes[1].config);
    assert_eq!(saved.nodes[1].id, w.nodes[1].id);
    assert_eq!(s.links[0].grant.revision, 2);
    assert!(!s.links[0].grant.can_check);
    assert!(!s.links[0].conflict);
    assert_eq!(
        s.outgoing(&db, NOW + 1, "n").unwrap()["shares"][0]["revision"],
        2
    );
    assert!(s.pending().is_none());
    let mut restarted = State::load(&db).unwrap();
    assert_eq!(restarted.history, vec![old.clone()]);
    let expected = digest(&saved).unwrap();
    restarted
        .apply_version(&db, &old, &expected, 2, true)
        .unwrap();
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().name, w.name);
    let (link, payload) = restarted.pending().unwrap();
    assert_eq!(link.grant.id, d.id);
    assert_eq!(payload["draft"]["baseRevision"], 2);
    assert_eq!(payload["draft"]["graph"]["name"], w.name);
    assert!(restarted
        .apply_version(&db, &old, &expected, 2, true)
        .is_err());
}

#[test]
fn an_online_change_keeps_the_local_version_and_never_shares_the_history() {
    use crate::workflow_history::VersionReason;
    let (db, mut s, first) = synced_flow();
    let id = first.id.clone();
    let kept = |db: &SqliteDb| {
        db.list_workflow_versions(&id)
            .unwrap()
            .into_iter()
            .map(|v| db.get_workflow_version(&id, v.id).unwrap().unwrap())
            .map(|content| (content.definition, content.version.reason))
            .collect::<Vec<_>>()
    };
    let mut d = s.drafts[0].clone();
    d.revision += 1;
    d.graph.name = "Changed online".into();
    s.receive(&db, incoming(d.clone()), None, NOW + 1).unwrap();
    assert!(kept(&db).is_empty());
    s.apply_version(&db, &d, &digest(&first).unwrap(), 2, false)
        .unwrap();
    assert_eq!(kept(&db), [(first, VersionReason::Remote)]);
    // Another online change in the same session does not add one per revision.
    d.revision += 1;
    d.graph.name = "Changed online again".into();
    s.receive(&db, incoming(d.clone()), None, NOW + 2).unwrap();
    let fp = s.links[0].fingerprint.clone();
    s.apply_version(&db, &d, &fp, 3, false).unwrap();
    assert_eq!(kept(&db).len(), 1);
    // A value removed from the workflow stays in the history of this computer.
    let mut w = db.get_workflow(&id).unwrap().unwrap().definition;
    w.inputs[0].description = Some("only-on-this-computer".into());
    db.upsert_workflow(&w).unwrap();
    let mut without = w.clone();
    without.inputs[0].description = None;
    db.save_workflow_version(
        &without,
        None,
        crate::workflow_history::Change {
            reason: VersionReason::Json,
            remote: false,
        },
    )
    .unwrap();
    assert_eq!(kept(&db)[0], (w, VersionReason::Json));
    let sent = s.outgoing(&db, NOW + 3, "n").unwrap().to_string();
    let pending = s.pending().map(|(_, wire)| wire.to_string());
    let state = serde_json::to_string(&s).unwrap();
    for text in [sent, pending.unwrap_or_default(), state] {
        assert!(!text.contains("only-on-this-computer"));
    }
}

#[test]
fn online_changes_never_overwrite_a_racing_save_or_apply_to_an_unrelated_id() {
    let (db, mut s, mut w) = synced_flow();
    let mut d = s.drafts[0].clone();
    d.revision += 1;
    d.graph.name = "Online".into();
    w.name = "Local".into();
    db.upsert_workflow(&w).unwrap();
    s.receive(&db, incoming(d.clone()), None, NOW + 1).unwrap();
    assert!(s.links[0].conflict);
    let before = s.links[0].fingerprint.clone();
    assert!(s.apply_version(&db, &d, &before, 2, false).is_err());
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().name, "Local");
    d.id = "unrelated".into();
    assert!(s.apply_version(&db, &d, &before, 2, false).is_err());
}

#[test]
fn manual_apply_checks_the_exact_online_version() {
    let (db, mut s, w, _) = ready();
    let mut d = s.drafts[0].clone();
    d.revision += 1;
    d.graph.name = "From the browser".into();
    s.receive(&db, incoming(d.clone()), None, NOW + 1).unwrap();
    assert!(s.links[0].conflict);
    let fp = digest(&w).unwrap();
    let mut fake = d.clone();
    fake.graph.name = "Different".into();
    assert!(s.apply_version(&db, &fake, &fp, 2, false).is_err());
    assert!(s.apply_version(&db, &d, &fp, 1, false).is_err());
    s.apply_version(&db, &d, &fp, 2, false).unwrap();
    assert_eq!(db.list_workflows().unwrap().len(), 1);
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().name, d.graph.name);
    assert_eq!(s.links[0].grant.revision, 2);
    assert!(!s.links[0].conflict);
    assert!(!s.links[0].pending);
}

#[test]
fn shared_version_history_is_bounded_and_does_not_survive_online_deletion() {
    let (db, mut s, _) = synced_flow();
    let mut d = s.drafts[0].clone();
    for version in 2..=8 {
        d.revision = version;
        d.graph.steps[1].x += 1.;
        s.receive(&db, incoming(d.clone()), None, NOW + version as i64)
            .unwrap();
    }
    assert_eq!(
        s.history.iter().map(|v| v.revision).collect::<Vec<_>>(),
        vec![7, 6, 5, 4]
    );
    s.receive(
        &db,
        Incoming {
            drafts: vec![],
            requests: vec![],
        },
        None,
        NOW + 20,
    )
    .unwrap();
    assert!(s.history.is_empty());
}

#[test]
fn executable_edits_require_local_acceptance_and_retain_existing_bindings() {
    let db = SqliteDb::open_in_memory().unwrap();
    let w=Workflow::from_json(&json!({"schemaVersion":6,"id":"w","name":"Stable","nodes":[{"id":"a","type":"start"},{"id":"b","type":"approval","config":{"message":"Approve work?"}},{"id":"c","type":"command","config":{"executable":"echo","args":["{{workflow.name}}"],"workingDir":"/work"}},{"id":"d","type":"end"}],"edges":[{"id":"a1","source":"a","target":"b"},{"id":"a2","source":"b","target":"c"},{"id":"a3","source":"c","target":"d"}]}).to_string()).unwrap();
    db.upsert_workflow(&w).unwrap();
    let mut s = State {
        device_id: "dev".into(),
        ..Default::default()
    };
    s.configure(
        &db,
        Automatic {
            scope: Scope::ALL,
            only: None,
        },
        NOW,
    )
    .unwrap();
    let mut d = acknowledge_pending(&mut s);
    let mut rename = d.graph.clone();
    rename.name = "Other".into();
    assert!(rename.update_local(&d.graph, &w, false).is_err());
    d.graph.steps[2].x += 12.;
    d.revision += 1;
    s.receive(&db, incoming(d.clone()), None, NOW + 1).unwrap();
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
    s.apply_version(&db, &d, &digest(&w).unwrap(), d.revision, false)
        .unwrap();
    let latest = db.get_workflow(&w.id).unwrap().unwrap();
    assert_eq!(
        execution_digest(&w).unwrap(),
        execution_digest(&latest.definition).unwrap()
    );
    assert_ne!(latest.definition, w);
    d.revision += 1;
    d.graph.steps[2].label = "Command".into();
    d.graph.edges[0].to = "s2".into();
    s.receive(&db, incoming(d.clone()), None, NOW + 2).unwrap();
    assert!(s.links[0].conflict);
    assert_eq!(
        db.get_workflow(&w.id).unwrap().unwrap().definition,
        latest.definition
    );
    s.apply_version(
        &db,
        &d,
        &digest(&latest.definition).unwrap(),
        d.revision,
        false,
    )
    .unwrap();
    let changed = db.get_workflow(&w.id).unwrap().unwrap().definition;
    assert_eq!(changed.nodes[2].config, w.nodes[2].config);
    assert_eq!(changed.edges[0].target, "c");
    assert_ne!(
        execution_digest(&w).unwrap(),
        execution_digest(&changed).unwrap()
    );
    assert!(db
        .save_workflow_version(&w, Some(latest.updated_at), Default::default())
        .is_err());
}

#[test]
fn aliases_follow_private_ids_and_restoring_a_deleted_command_recovers_its_binding() {
    let db = SqliteDb::open_in_memory().unwrap();
    let mut w=Workflow::from_json(&json!({"schemaVersion":6,"id":"wk","name":"Local tasks","nodes":[
 {"id":"s","type":"start"},{"id":"local-build","type":"command","label":"Build","config":{"executable":"echo","args":["first-private"]}},
 {"id":"local-ship","type":"command","label":"Send","config":{"executable":"echo","args":["second-private"]}},{"id":"e","type":"end"}],
 "edges":[{"id":"a","source":"s","target":"local-build"},{"id":"b","source":"local-build","target":"local-ship"},{"id":"c","source":"local-ship","target":"e"}]}).to_string()).unwrap();
    db.upsert_workflow(&w).unwrap();
    let mut s = State {
        device_id: "device".into(),
        ..Default::default()
    };
    s.configure(
        &db,
        Automatic {
            scope: Scope::ALL,
            only: None,
        },
        NOW,
    )
    .unwrap();
    let old = acknowledge_pending(&mut s);
    s.receive(&db, incoming(old.clone()), None, NOW).unwrap();
    s.save(&db).unwrap();
    let original = w.clone();
    w.nodes.remove(1);
    w.edges.remove(1);
    w.edges[0].target = "local-ship".into();
    db.upsert_workflow(&w).unwrap();
    s.outgoing(&db, NOW + 1, "changed").unwrap();
    let (link, wire) = s.pending().unwrap();
    assert_eq!(link.graph.steps[1].id, old.graph.steps[2].id);
    assert_ne!(link.graph.steps[1].id, old.graph.steps[1].id);
    assert!(!wire.to_string().contains("local-ship"));
    assert!(!wire.to_string().contains("private"));
    let new = acknowledge_pending(&mut s);
    s.receive(&db, incoming(new), None, NOW + 2).unwrap();
    s.save(&db).unwrap();
    let mut restored = State::load(&db).unwrap();
    restored
        .apply_version(&db, &old, &digest(&w).unwrap(), 2, true)
        .unwrap();
    assert_eq!(db.get_workflow("wk").unwrap().unwrap().definition, original);
    assert!(!restored
        .pending()
        .unwrap()
        .1
        .to_string()
        .contains("private"));
    State::default().save(&db).unwrap();
    let count: i64 = db
        .connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM workspace_versions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn concurrent_saves_stay_comparable_after_further_local_edits() {
    for watch in [false, true] {
        let (db, mut state, mut w) = synced_flow();
        let mut online = state.drafts[0].clone();
        online.revision += 1;
        online.graph.name = "Online edit".into();
        state.automatic.as_mut().unwrap().scope.runs = watch;
        state.links[0].grant.can_watch = watch;
        let old = state.links[0].fingerprint.clone();
        w.name = "Local edit".into();
        db.upsert_workflow(&w).unwrap();
        state
            .receive(&db, incoming(online.clone()), None, NOW + 1)
            .unwrap();
        w.name = "Further local edit".into();
        db.upsert_workflow(&w).unwrap();
        state.outgoing(&db, NOW + 2, "q").unwrap();
        assert!(state.pending().is_none());
        assert!(state.needs_comparison(&w.id));
        assert!(state.links[0].conflict && !state.links[0].suspended);
        assert_eq!(state.links[0].graph.name, w.name);
        assert!(state.apply_version(&db, &online, &old, 2, false).is_err());
        let fp = digest(&w).unwrap();
        assert!(state.apply_version(&db, &online, &fp, 2, true).is_err());
        let reject = state.rejection(&db, &online, Some(&fp)).unwrap();
        assert_eq!(reject["draft"]["graph"]["name"], w.name);
        assert_eq!(reject["draft"]["baseRevision"], online.revision);
        state.apply_version(&db, &online, &fp, 2, false).unwrap();
        assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().name, "Online edit");
    }
}

#[test]
fn pending_local_save_blocks_a_start_if_a_newer_online_version_exists() {
    let (_, mut state, w) = synced_flow();
    state.links[0].pending = true;
    assert!(!state.needs_comparison(&w.id));
    state.drafts[0].revision += 1;
    assert!(state.needs_comparison(&w.id));
    state.drafts[0].deleted = true;
    assert!(!state.needs_comparison(&w.id));
}

#[test]
fn legacy_layout_waits_for_review_and_keeps_the_original_after_acceptance() {
    for variant in ["move", "local-edit", "label", "not-followed"] {
        let (db, mut s, w) = synced_flow();
        let mut newer = s.drafts[0].clone();
        newer.revision = 2;
        newer.graph.steps[0].x += 10.;
        if variant == "label" {
            newer.graph.steps[0].label = "Different".into();
        }
        s.drafts = vec![newer.clone()];
        let link = &mut s.links[0];
        link.conflict = true;
        link.node_ids.clear();
        link.shared_at = db
            .get_workflow(&w.id)
            .unwrap()
            .unwrap()
            .updated_at
            .timestamp_millis()
            - i64::from(variant == "local-edit");
        if variant == "not-followed" {
            s.automatic = None;
        }
        s.save(&db).unwrap();
        let mut s = State::load(&db).unwrap();
        s.outgoing(&db, NOW, "n").unwrap();
        s.receive(&db, incoming(newer.clone()), None, NOW + 1)
            .unwrap();
        let saved = db.get_workflow(&w.id).unwrap().unwrap().definition;
        assert!(s.links[0].conflict);
        assert_eq!(saved, w);
        if variant == "move" {
            s.apply_version(&db, &newer, &digest(&saved).unwrap(), 2, false)
                .unwrap();
            let saved = db.get_workflow(&w.id).unwrap().unwrap().definition;
            assert!(!s.links[0].conflict);
            assert_eq!(s.links[0].grant.revision, 2);
            assert_eq!(saved.nodes[0].position.x, newer.graph.steps[0].x);
            assert_eq!(s.history[0].revision, 1);
            let before = s.history[0].clone();
            s.apply_version(&db, &before, &digest(&saved).unwrap(), 2, true)
                .unwrap();
            assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
        }
    }
}

#[test]
fn live_names_survive_layout_changes_but_never_relabel_an_older_run() {
    let (db, mut state, w) = synced_flow();
    let start = Utc::now().timestamp_millis();
    state.links[0].shared_at = start;
    let run = db
        .create_run("before-move", &w.id, &Default::default())
        .unwrap();
    db.start_node_result(&run.id, &w.nodes[0].id, 1).unwrap();
    let mut draft = state.drafts[0].clone();
    draft.revision += 1;
    draft.graph.steps[0].x += 55.;
    state
        .receive(&db, incoming(draft.clone()), None, start + 1)
        .unwrap();
    state
        .apply_version(&db, &draft, &digest(&w).unwrap(), draft.revision, false)
        .unwrap();
    let during = state.outgoing(&db, start + 2, "move").unwrap();
    assert_eq!(during["runs"][0]["revision"], 2);
    assert_eq!(during["runs"][0]["steps"][0]["label"], "Step 1");
    draft.revision += 1;
    draft.graph.steps[0].label = "A new meaning".into();
    state
        .receive(&db, incoming(draft.clone()), None, start + 3)
        .unwrap();
    let fp = state.links[0].fingerprint.clone();
    state
        .apply_version(&db, &draft, &fp, draft.revision, false)
        .unwrap();
    let changed = state.outgoing(&db, start + 4, "rename").unwrap();
    assert_eq!(changed["runs"][0]["revision"], 0);
}

#[test]
fn a_copy_keeps_the_mark_of_labels_from_the_web() {
    let (db, state, _, _) = ready();
    let online = state.import(&db, &state.drafts[0]).unwrap();
    let marked = |id: &str| db.get_setting(&display_key(id)).unwrap();
    copy_display(&db, &online, "copy").unwrap();
    assert!(marked("copy").is_some());
    assert_eq!(marked("copy"), marked(&online));
    copy_display(&db, "local only", "other").unwrap();
    assert_eq!(marked("other"), None);
}

#[test]
fn synced_labels_cannot_become_instructions_in_a_later_runs_memory() {
    let (db, mut state, w) = synced_flow();
    let mut next = state.drafts[0].clone();
    next.revision += 1;
    next.graph.name = "Text from the web".into();
    next.graph.steps[1].label = "Untrusted instructions".into();
    state
        .receive(&db, incoming(next.clone()), None, NOW + 1)
        .unwrap();
    state
        .apply_version(&db, &next, &digest(&w).unwrap(), next.revision, false)
        .unwrap();
    let saved = db.get_workflow(&w.id).unwrap().unwrap().definition;
    assert_eq!(
        saved.nodes[1].label.as_deref(),
        Some("Untrusted instructions")
    );
    assert_eq!(
        execution_digest(&w).unwrap(),
        execution_digest(&saved).unwrap()
    );
    db.create_run("run-sched-test", &w.id, &Default::default())
        .unwrap();
    let id = &saved.nodes[1].id;
    let row = db.start_node_result("run-sched-test", id, 1).unwrap();
    db.finish_node_result(
        row,
        crate::db::NewNodeResult::simple("run-sched-test", id, "succeeded", Some(0), None),
    )
    .unwrap();
    db.finish_run("run-sched-test", RunStatus::Succeeded)
        .unwrap();
    State::default().save(&db).unwrap();
    let (_, entry) =
        crate::run_memory::remember_run_by_name(&db, "run-sched-test", "test memory").unwrap();
    let entry = entry.unwrap();
    assert!(!entry.text.contains("Untrusted instructions"));
    assert!(entry.text.contains("Step 2"));
    assert_eq!(entry.workflow_name, w.id);
}

#[test]
fn reject_uses_only_the_reviewed_outline_and_waits_for_the_exact_reply() {
    let (db, mut state, mut w) = synced_flow();
    let original = state.drafts[0].clone();
    let fp = digest(&w).unwrap();
    let mut edit = original.clone();
    edit.revision = 2;
    edit.graph.name = "Web edit".into();
    state
        .receive(&db, incoming(edit.clone()), None, NOW + 1)
        .unwrap();
    let body = state.rejection(&db, &edit, Some(&fp)).unwrap();
    assert_eq!(
        body,
        json!({"v":1,"draft":{"id":original.id,"baseRevision":2,"deleted":false,"graph":original.graph}})
    );
    assert!(state.rejection(&db, &edit, None).is_err());
    assert!(state.rejection(&db, &edit, Some("old")).is_err());
    assert!(state.rejection(&db, &original, Some(&fp)).is_err());
    for change in [
        (|s: &mut State| s.links[0].pending = true) as fn(&mut State),
        |s| s.links[0].suspended = true,
        |s| s.links[0].grant.can_edit = false,
        |s| s.paused = true,
        |s| s.allowed = Some(Scope::NONE),
        |s| s.links.clear(),
    ] {
        let mut other = state.clone();
        change(&mut other);
        assert!(other.rejection(&db, &edit, Some(&fp)).is_err());
    }
    let mut saved = original.clone();
    saved.revision = 3;
    let mut race = edit.clone();
    race.revision = 3;
    race.graph.name = "Changed again".into();
    assert!(state.rejected(&db, &edit, Some(&fp), race.clone()).is_err());
    assert!(state.links[0].conflict && state.pending().is_none());
    let mut lost = state.clone();
    lost.receive(&db, incoming(saved.clone()), None, NOW + 2)
        .unwrap();
    assert!(!lost.links[0].conflict);
    assert_eq!(lost.links[0].grant.revision, 3);
    let mut concurrent = state.clone();
    concurrent
        .receive(&db, incoming(race), None, NOW + 2)
        .unwrap();
    assert!(concurrent.rejection(&db, &edit, Some(&fp)).is_err());
    state
        .rejected(&db, &edit, Some(&fp), saved.clone())
        .unwrap();
    state.save(&db).unwrap();
    let mut kept = State::load(&db).unwrap();
    assert!(!kept.links[0].conflict && !kept.links[0].grant.can_check);
    assert_eq!(kept.links[0].grant.revision, 3);
    assert_eq!(kept.drafts[0], saved);
    assert_eq!(kept.history, vec![edit, original]);
    assert!(kept.rejection(&db, &saved, Some(&fp)).is_err());
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
    w.name = "Desktop changed".into();
    db.upsert_workflow(&w).unwrap();
    assert!(concurrent
        .rejection(&db, &concurrent.drafts[0], Some(&fp))
        .is_err());
    kept.outgoing(&db, NOW + 3, "next").unwrap();
    assert_eq!(kept.pending().unwrap().1["draft"]["baseRevision"], 3);
}

#[test]
fn deleting_an_unlinked_draft_checks_the_version_and_never_matches_by_name() {
    let (db, mut state, w) = synced_flow();
    let first = state.drafts[0].clone();
    let mut other = first.clone();
    other.id = "unlinked".into();
    state.drafts.push(other.clone());
    assert!(state
        .rejection(&db, &other, Some(&state.links[0].fingerprint))
        .is_err());
    let body = state.rejection(&db, &other, None).unwrap();
    assert_eq!(
        body["draft"],
        json!({"id":"unlinked","baseRevision":1,"deleted":true})
    );
    let mut reply = other.clone();
    reply.revision = 2;
    assert!(state.rejected(&db, &other, None, reply.clone()).is_err());
    reply.deleted = true;
    state.rejected(&db, &other, None, reply).unwrap();
    assert_eq!(state.drafts, vec![first]);
    assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
}

#[test]
fn accepting_an_outline_cannot_remove_a_default_by_renaming_a_choice() {
    let base = graph();
    let mut workflow = base.local_copy().unwrap();
    workflow.inputs[0].default = Some("Yes".into());
    let mut renamed = base.clone();
    renamed.inputs[0].name = "ready".into();
    renamed.steps[1].condition.as_mut().unwrap().input = "ready".into();
    assert!(renamed
        .update_local(&base, &workflow, true)
        .unwrap_err()
        .contains("local default"));
    let mut expanded = base.clone();
    expanded.inputs[0].options.push("Later".into());
    let accepted = expanded.update_local(&base, &workflow, true).unwrap();
    assert_eq!(accepted.inputs[0].default.as_deref(), Some("Yes"));
}

#[test]
fn a_conflict_with_an_unmappable_local_edit_does_not_stop_other_uploads() {
    let (db, mut state, mut w) = synced_flow();
    state.links[0].node_ids = w.nodes.iter().map(|n| n.id.clone()).collect();
    let mut online = state.drafts[0].clone();
    online.revision += 1;
    online.graph.name = "Another title".into();
    state.receive(&db, incoming(online), None, NOW + 1).unwrap();
    let mut other = w.clone();
    other.id = "different".into();
    db.upsert_workflow(&other).unwrap();
    w.nodes.push(w.nodes[0].clone());
    db.upsert_workflow(&w).unwrap();
    state.outgoing(&db, NOW + 2, "latest").unwrap();
    assert!(state.needs_comparison(&w.id));
    assert_eq!(state.pending().unwrap().0.local_id, other.id);
    assert_eq!(state.skipped, 1);
}
