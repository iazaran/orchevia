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
