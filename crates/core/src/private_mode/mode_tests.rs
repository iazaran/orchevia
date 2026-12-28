use super::strict::{checker_conflict, conflict, filled_conflict};
use super::*;
use crate::mcp::McpServerConfig;
use crate::plain_steps_tests::{flow, step};
use crate::rehearsal::Filled;
use serde_json::{json, Value};

fn db() -> SqliteDb {
    SqliteDb::open_in_memory().unwrap()
}

fn privacy(value: Value) -> Privacy {
    serde_json::from_value(value).unwrap()
}

fn profile(value: Value) -> AgentProfile {
    serde_json::from_value(value).unwrap()
}

fn shared() -> Value {
    serde_json::from_str(include_str!("../../../../src/test/private-mode.json")).unwrap()
}

#[test]
fn the_page_and_the_engine_know_where_an_ai_works() {
    for case in shared()["providers"].as_array().unwrap() {
        let to = provider(&profile(case["profile"].clone()));
        assert_eq!(json!(to), case["to"], "{}", case["profile"]["name"]);
    }
}

#[test]
fn the_page_and_the_engine_refuse_the_same_steps() {
    let shared = shared();
    for case in shared["steps"].as_array().unwrap() {
        let mut node = case["step"].clone();
        node["position"] = json!({"x": 0, "y": 0});
        let node = serde_json::from_value(node).unwrap();
        let ai = case.get("profile").cloned().map(profile);
        let server: Option<McpServerConfig> = case
            .get("server")
            .map(|server| serde_json::from_value(server.clone()).unwrap());
        for may_leave in ["everything", "hide", "local"] {
            let chosen = privacy(json!({ "mayLeave": may_leave }));
            let found = conflict(&chosen, &node, ai.as_ref(), server.as_ref());
            let found = found
                .map(|one| json!({ "code": one.code, "problem": one.problem, "fix": one.fix }));
            assert_eq!(
                json!(found),
                case.get(may_leave).cloned().unwrap_or_default(),
                "{may_leave}: {}",
                case["name"]
            );
        }
    }
}

#[test]
fn the_page_and_the_engine_refuse_the_same_ais_that_check() {
    for case in shared()["checkers"].as_array().unwrap() {
        let ai = profile(case["profile"].clone());
        for may_leave in ["everything", "hide", "local"] {
            let chosen = privacy(json!({ "mayLeave": may_leave }));
            let found = checker_conflict(&chosen, &ai)
                .map(|one| json!({ "code": one.code, "problem": one.problem, "fix": one.fix }));
            assert_eq!(
                json!(found),
                case.get(may_leave).cloned().unwrap_or_default(),
                "{may_leave}: {}",
                case["name"]
            );
        }
    }
    let ai = profile(json!({"id": "c", "name": "Claude", "adapter": "claude"}));
    let allowed = privacy(json!({"mayLeave": "hide", "openFiles": true}));
    assert_eq!(checker_conflict(&allowed, &ai), None);
}

#[test]
fn values_that_are_filled_in_can_lead_outside() {
    let local = privacy(json!({"mayLeave": "local"}));
    let node = |config: Value| {
        let mut node = step("s", "command", config);
        node["position"] = json!({"x": 0, "y": 0});
        serde_json::from_value(node).unwrap()
    };
    let plain = node(json!({}));
    let marked = node(json!({"staysLocal": true}));
    let command = |program: &str, args: &[&str]| {
        let args = args.iter().map(|arg| arg.to_string()).collect();
        Filled::Command(program.into(), args)
    };
    for (filled, fine) in [
        (Filled::Address("http://127.0.0.1:80/a".into()), true),
        (Filled::Address("https://example.com/a".into()), false),
        (
            Filled::Address("http://127.0.0.1.example.com/".into()),
            false,
        ),
        (Filled::Address("no address".into()), false),
        (command("cat", &["notes.txt"]), true),
        (command("curl", &["https://example.com"]), false),
        (command("gh", &["pr", "list"]), false),
    ] {
        assert_eq!(
            filled_conflict(&local, &plain, &filled).is_none(),
            fine,
            "{filled:?}"
        );
    }
    let curl = command("curl", &["https://example.com"]);
    assert_eq!(filled_conflict(&local, &marked, &curl), None);
    // The word of a person is about programs. An address says it itself.
    let address = Filled::Address("https://example.com/a".into());
    assert!(filled_conflict(&local, &marked, &address).is_some());
}

#[test]
fn of_two_choices_the_stricter_one_counts() {
    let everything = privacy(json!({"mayLeave": "everything"}));
    let hide = privacy(json!({"mayLeave": "hide", "shown": ["mail", "phone"], "openFiles": true}));
    let tight = privacy(json!({"mayLeave": "hide", "shown": ["phone", "iban"]}));
    let local = privacy(json!({"mayLeave": "local"}));
    assert_eq!(everything.clone().and(hide.clone()), hide);
    assert_eq!(hide.clone().and(everything), hide);
    assert_eq!(hide.clone().and(local.clone()), local);
    assert_eq!(
        hide.and(tight),
        privacy(json!({"mayLeave": "hide", "shown": ["phone"]}))
    );
}

#[test]
fn a_workflow_without_a_choice_follows_the_one_for_all() {
    let db = db();
    let mut workflow = flow("w", vec![]);
    assert_eq!(of(&db, &workflow), Privacy::default());
    let hide = privacy(json!({"mayLeave": "hide", "shown": ["mail"]}));
    set_for_all(&db, hide.clone()).unwrap();
    assert_eq!(of(&db, &workflow), hide);
    set_own(&mut workflow, Some(Privacy::default()));
    assert_eq!(of(&db, &workflow), Privacy::default());
    set_own(&mut workflow, None);
    assert!(workflow.limits.is_none());
    // One of a newer Orchevia protects as much as possible.
    db.set_setting(DEFAULT, "{\"mayLeave\":\"nothingAtAll\"}")
        .unwrap();
    assert!(of(&db, &workflow).is_local());
}

#[test]
fn a_file_or_a_draft_can_only_make_it_stricter() {
    let with = |choice: Option<Value>| {
        let mut workflow = flow("w", vec![]);
        set_own(&mut workflow, choice.map(privacy));
        workflow
    };
    let everything = json!({"mayLeave": "everything"});
    let hide = json!({"mayLeave": "hide"});
    let open = json!({"mayLeave": "hide", "shown": ["mail"], "openFiles": true});
    let local = json!({"mayLeave": "local"});
    for (new, before, kept) in [
        (None, None, None),
        (Some(&everything), None, None),
        (Some(&hide), None, Some(&hide)),
        (Some(&open), None, Some(&hide)),
        (Some(&local), None, Some(&local)),
        (None, Some(&local), Some(&local)),
        (Some(&everything), Some(&hide), Some(&hide)),
        (Some(&open), Some(&open), Some(&open)),
        (Some(&open), Some(&hide), Some(&hide)),
        (Some(&local), Some(&open), Some(&local)),
        (Some(&everything), Some(&everything), Some(&everything)),
    ] {
        let mut workflow = with(new.cloned());
        let known = with(before.cloned());
        keep_choice(&mut workflow, before.map(|_| &known));
        assert_eq!(
            own(&workflow).cloned(),
            kept.cloned().map(privacy),
            "{new:?} {before:?}"
        );
    }
}

#[test]
fn own_words_are_tidied_and_too_short_ones_are_refused() {
    let db = db();
    let words = |list: &[&str]| -> Vec<String> { list.iter().map(|w| w.to_string()).collect() };
    let saved = set_own_words(
        &db,
        &words(&["  Blue   Falcon ", "", "blue falcon", "Ünal"]),
    );
    assert_eq!(saved.unwrap(), ["Blue Falcon", "Ünal"]);
    assert_eq!(own_words(&db), ["Blue Falcon", "Ünal"]);
    assert!(set_own_words(&db, &words(&["a"])).is_err());
    assert!(set_own_words(&db, &words(&[&"x".repeat(201)])).is_err());
    // Nothing was lost.
    assert_eq!(own_words(&db), ["Blue Falcon", "Ünal"]);
}

#[test]
fn a_question_outside_of_a_run_follows_the_choice_too() {
    let db = db();
    let cloud = profile(json!({"id": "a", "name": "Writer", "adapter": "direct",
        "connection": {"service": "anthropic"}}));
    let here = profile(
        json!({"id": "b", "name": "Own", "adapter": "direct", "model": "tiny",
        "connection": {"service": "ollama"}}),
    );
    let program = profile(json!({"id": "c", "name": "Claude", "adapter": "claude"}));
    let local = privacy(json!({"mayLeave": "local"}));
    let hide = privacy(json!({"mayLeave": "hide"}));
    let refused = Apart::new(&db, &local, &cloud).err().unwrap();
    assert!(
        refused.contains("Choose an AI on this computer"),
        "{refused}"
    );
    assert!(Apart::new(&db, &local, &program).is_err());
    assert!(Apart::new(&db, &hide, &program).is_err());
    let open = privacy(json!({"mayLeave": "hide", "openFiles": true}));
    assert!(Apart::new(&db, &open, &program).is_ok());

    let text = "From: Jan Peeters\nWrite a workflow.";
    let own = Apart::new(&db, &local, &here).unwrap();
    assert_eq!(own.hide(text).unwrap(), text);
    let apart = Apart::new(&db, &hide, &cloud).unwrap();
    let sent = apart.hide(text).unwrap();
    assert!(!sent.contains("Jan"), "{sent}");
    assert!(
        sent.ends_with("From: Person 1\nWrite a workflow."),
        "{sent}"
    );
    assert_eq!(
        apart.restore("{\"a\": \"Person 1\"}".into()),
        "{\"a\": \"Jan Peeters\"}"
    );
}

/// Most of the text that asks for a draft is the same for everybody. Rules
/// must not take its examples for private values.
#[test]
fn the_question_for_a_draft_keeps_the_words_of_orchevia() {
    let roles = crate::workflow::well_known_roles();
    let kinds = ["start", "command", "agent", "message", "end"];
    let goal = "Answer the mails of Jan Peeters <jan@example.com>.";
    let question =
        |goal| crate::generation::build_generator_prompt(goal, &roles, &kinds, None, "", "");
    let db = db();
    let cloud = profile(
        json!({"id": "a", "name": "Big", "adapter": "direct", "model": "big",
        "connection": {"service": "anthropic"}}),
    );
    let hide = privacy(json!({"mayLeave": "hide"}));
    let apart = Apart::new(&db, &hide, &cloud).unwrap();
    let sent = apart
        .hide_beside(&question(goal), crate::generation::is_own_line)
        .unwrap();
    let hidden = question("Answer the mails of Person 1 <Mail address 1>.");
    assert!(sent.ends_with(&hidden), "{sent}");
}

#[test]
fn a_memory_keeps_the_strictest_choice_of_its_runs() {
    let db = db();
    let memory = db.ensure_memory("Guests").unwrap();
    assert_eq!(of_memory(&db, &memory.id), Privacy::default());
    let hide = privacy(json!({"mayLeave": "hide", "shown": ["mail"]}));
    db.tighten_memory(&memory.id, &hide).unwrap();
    // Without notes there is nothing to protect.
    assert_eq!(of_memory(&db, &memory.id), Privacy::default());
    db.tighten_memory(&memory.id, &hide).unwrap();
    db.add_memory_entry(&memory.id, None, "w", "succeeded", "Notes")
        .unwrap();
    assert_eq!(of_memory(&db, &memory.id), hide);
    db.tighten_memory(&memory.id, &Privacy::default()).unwrap();
    assert_eq!(of_memory(&db, &memory.id), hide);
    db.tighten_memory(&memory.id, &privacy(json!({"mayLeave": "local"})))
        .unwrap();
    assert!(of_memory(&db, &memory.id).is_local());
    db.delete_memory(&memory.id).unwrap();
    assert_eq!(of_memory(&db, &memory.id), Privacy::default());
}
