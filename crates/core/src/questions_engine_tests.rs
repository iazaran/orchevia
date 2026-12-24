//! AI steps that ask the person questions, end to end through the real
//! engine (v0.5.3): a fake Claude CLI asks on its first round, the run waits,
//! the answers continue it, and only the final reply becomes the output.
use crate::{
    agents::{AdapterKind, AgentProfile},
    db::{NewNodeResult, RunStatus, StoredNodeResult},
    engine::{CancellationRegistry, Engine, EngineError},
    questions::{Answer, ANSWERED, ASKING},
    run_controls::RunOptions,
    SqliteDb, Workflow,
};
use serde_json::json;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

struct Harness {
    db: Arc<SqliteDb>,
    engine: Arc<Engine>,
    dir: tempfile::TempDir,
}

const ASK_TEXT: &str = "Before I write it I need two choices.\n```orchevia-questions\n{\"questions\":[{\"id\":\"tone\",\"header\":\"Tone\",\"question\":\"Which tone should the post use?\",\"options\":[{\"label\":\"Friendly\",\"description\":\"Warm and casual\"},{\"label\":\"Formal\"}]},{\"id\":\"channels\",\"header\":\"Channels\",\"question\":\"Where will it be posted?\",\"options\":[{\"label\":\"Blog\"},{\"label\":\"Newsletter\"},{\"label\":\"Social\"}],\"multiSelect\":true}]}\n```";

fn result_line(text: &str) -> String {
    json!({"type":"result","is_error":false,"result":text,"usage":{"input_tokens":1}}).to_string()
}

/// A fake Claude CLI: asks on round 1 (and again on round 2 when
/// `ask-again` exists), answers DONE once it has answers, DECIDED once it may
/// not ask any more and PLAIN when it was not offered questions at all.
fn harness() -> Harness {
    use crate::process::test_support::PermissionsExt;
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path();
    std::fs::write(
        path.join("ask.jsonl"),
        format!("{}\n", result_line(ASK_TEXT)),
    )
    .expect("ask");
    for (name, text) in [("done", "DONE"), ("decided", "DECIDED"), ("plain", "PLAIN")] {
        std::fs::write(
            path.join(format!("{name}.jsonl")),
            format!("{}\n", result_line(text)),
        )
        .expect("reply");
    }
    // Session groups: `--resume <id>` continues a session, otherwise a new
    // one starts; the id goes in the init and result lines like Claude's.
    let script = r#"#!/bin/sh
dir=@DIR@
input=$(cat)
printf '%s\n----\n' "$input" >> "$dir/prompts.log"
printf '%s\n' "$@" >> "$dir/argv.log"
sid=
next=0
for arg in "$@"; do
  if [ "$next" = 1 ]; then sid=$arg; next=0; fi
  case "$arg" in --resume) next=1;; esac
done
if [ -z "$sid" ]; then
  count=$(cat "$dir/sessions" 2>/dev/null || printf 0)
  count=$((count+1))
  printf '%s' "$count" > "$dir/sessions"
  sid=$(printf '00000000-0000-4000-8000-%012d' "$count")
fi
printf '{"type":"system","subtype":"init","session_id":"%s"}\n' "$sid"
case "$input" in
  *"you have asked all the questions"*) reply=decided ;;
  *"(round 2 of"*)
    if [ -e "$dir/ask-again" ]; then reply=ask; else reply=done; fi ;;
  *"(round 1 of"*) reply=ask ;;
  *) reply=plain ;;
esac
sed "s/\"type\":\"result\"/\"type\":\"result\",\"session_id\":\"$sid\"/" "$dir/$reply.jsonl"
"#
    .replace("@DIR@", &shell_escape::unix::escape(path.to_string_lossy()));
    let cli = path.join("fake-claude");
    std::fs::write(&cli, script).expect("script");
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let db = Arc::new(SqliteDb::open_in_memory().expect("db"));
    db.upsert_agent_profile(&AgentProfile {
        connection: None,
        second_choice: None,
        id: "fake".into(),
        name: "Fake Claude".into(),
        adapter: AdapterKind::Claude,
        executable: Some(cli.to_string_lossy().into_owned()),
        model: None,
        effort: None,
        best_for: None,
        speed: None,
        extra_args: vec![],
        skills: vec![],
        working_dir_mode: crate::agents::WorkingDirMode::Inherit,
        working_dir: None,
        default_timeout_secs: 60,
        role: None,
        permission_level: Default::default(),
        allowed_tools: vec![],
        browser: None,
    })
    .expect("profile");
    let engine = Arc::new(Engine::new(
        Arc::clone(&db),
        CancellationRegistry::default(),
    ));
    Harness { db, engine, dir }
}

/// start → write (AI, may ask) → publish (uses its output) → end, with a
/// parallel command that sleeps `side_delay`.
fn writing_workflow(ask: bool, rounds: Option<u32>, side_delay: &str) -> Workflow {
    let mut config = json!({"agentProfileId":"fake","prompt":"Write the launch post."});
    if ask {
        config["askQuestions"] = json!(true);
    }
    if let Some(rounds) = rounds {
        config["maxQuestionRounds"] = json!(rounds);
    }
    Workflow::from_json(
        &json!({"schemaVersion":6,"id":"wf-questions","name":"Questions",
        "nodes":[
          {"id":"start","type":"start"},
          {"id":"write","type":"agent","label":"Write post","config":config},
          {"id":"publish","type":"command","label":"Publish","config":{"executable":"echo","args":["published: {{node.write.output}}"]}},
          {"id":"side","type":"command","label":"Side work","config":{"executable":"sh","args":["-c",format!("sleep {side_delay}; echo side ok")]}},
          {"id":"end","type":"end"}],
        "edges":[
          {"id":"e1","source":"start","target":"write"},
          {"id":"e2","source":"write","target":"publish"},
          {"id":"e3","source":"start","target":"side"},
          {"id":"e4","source":"publish","target":"end"},
          {"id":"e5","source":"side","target":"end"}]})
        .to_string(),
    )
    .expect("workflow")
}

fn start(h: &Harness, wf: &Workflow, run_id: &str) -> tokio::task::JoinHandle<()> {
    h.db.upsert_workflow(wf).expect("upsert");
    h.engine
        .start_run_with_options(wf, run_id, &Default::default(), &RunOptions::default())
        .expect("start");
    let engine = Arc::clone(&h.engine);
    let wf = wf.clone();
    let id = run_id.to_string();
    tokio::spawn(async move { engine.execute(wf, id).await })
}

async fn wait_until(
    h: &Harness,
    run_id: &str,
    what: &str,
    check: impl Fn(&[StoredNodeResult]) -> bool,
) {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows = h.db.list_node_results(run_id).expect("rows");
        if check(&rows) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {what}: {rows:#?}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn rows(h: &Harness, run_id: &str) -> Vec<StoredNodeResult> {
    h.db.list_node_results(run_id).expect("rows")
}

fn asking_row(h: &Harness, run_id: &str) -> StoredNodeResult {
    rows(h, run_id)
        .into_iter()
        .rev()
        .find(|r| r.status == ASKING)
        .expect("asking row")
}

fn run_status(h: &Harness, run_id: &str) -> RunStatus {
    h.db.get_run(run_id).expect("get").expect("run").status
}

fn answer(id: &str, choices: &[&str], text: &str) -> Answer {
    Answer {
        id: id.into(),
        choices: choices.iter().map(|c| c.to_string()).collect(),
        text: text.into(),
    }
}

fn prompts(h: &Harness) -> Vec<String> {
    std::fs::read_to_string(h.dir.path().join("prompts.log"))
        .unwrap_or_default()
        .split("\n----\n")
        .filter(|p| !p.trim().is_empty())
        .map(str::to_string)
        .collect()
}

fn publish_output(h: &Harness, run_id: &str) -> String {
    rows(h, run_id)
        .into_iter()
        .find(|r| r.node_id == "publish" && r.status == "succeeded")
        .map(|r| r.stdout.trim().to_string())
        .unwrap_or_default()
}

#[tokio::test]
async fn a_step_that_asks_pauses_the_run_until_the_answers_continue_it() {
    let h = harness();
    let wf = writing_workflow(true, None, "0");
    start(&h, &wf, "q-pause").await.expect("run");
    // Everything that could run did; the run waits for the answers.
    let run = h.db.get_run("q-pause").expect("get").expect("run");
    assert_eq!(run.status, RunStatus::Paused);
    assert!(run.execution.questions_pause.is_some());
    let all = rows(&h, "q-pause");
    assert!(all
        .iter()
        .any(|r| r.node_id == "side" && r.status == "succeeded"));
    assert!(!all.iter().any(|r| r.node_id == "publish"), "{all:#?}");
    let asked = asking_row(&h, "q-pause");
    let round = crate::questions::round_of(&asked).expect("round");
    assert_eq!(round.round, 1);
    assert_eq!(round.intro, "Before I write it I need two choices.");
    assert_eq!(round.items.len(), 2);
    assert!(round.items[1].multi_select);
    // The first prompt offered questions.
    assert!(prompts(&h)[0].contains("(round 1 of 3)"));
    // An approval decision cannot continue a run that waits for answers.
    assert!(h
        .engine
        .approve_run("q-pause", true, None, wf.clone())
        .await
        .is_err());

    h.engine
        .answer_questions(
            "q-pause",
            asked.id,
            &[
                answer("tone", &["Friendly"], ""),
                answer("channels", &["Blog", "Social"], "Also our forum"),
            ],
        )
        .await
        .expect("answer");
    assert_eq!(run_status(&h, "q-pause"), RunStatus::Succeeded);
    // The second attempt read the answers and could ask once more.
    let second = prompts(&h).pop().expect("second prompt");
    assert!(second.contains("Your questions in round 1 and the person's answers:"));
    assert!(second.contains("What you wrote before asking:\nBefore I write it I need two choices."));
    assert!(second.contains("1. Tone — Which tone should the post use?\n   Answer: Friendly"));
    assert!(second.contains("   Answer: Blog; Social — Also our forum"));
    assert!(second.contains("(round 2 of 3)"));
    // Only the final reply is the step's output; the questions are not.
    assert_eq!(publish_output(&h, "q-pause"), "published: DONE");
    let statuses: Vec<_> = rows(&h, "q-pause")
        .into_iter()
        .filter(|r| r.node_id == "write")
        .map(|r| r.status)
        .collect();
    assert_eq!(statuses, [ASKING, ANSWERED, "succeeded"]);
}

#[tokio::test]
async fn answers_that_arrive_while_other_steps_run_never_pause_the_run() {
    let h = harness();
    let wf = writing_workflow(true, None, "1.5");
    let run = start(&h, &wf, "q-live");
    wait_until(&h, "q-live", "questions", |rows| {
        rows.iter().any(|r| r.status == ASKING)
    })
    .await;
    assert_eq!(run_status(&h, "q-live"), RunStatus::Running);
    let asked = asking_row(&h, "q-live");
    h.engine
        .answer_questions("q-live", asked.id, &[answer("tone", &["Formal"], "")])
        .await
        .expect("answer");
    run.await.expect("run");
    let run = h.db.get_run("q-live").expect("get").expect("run");
    assert_eq!(run.status, RunStatus::Succeeded);
    assert!(run.execution.questions_pause.is_none());
    // An unanswered question is the AI's to decide.
    let second = prompts(&h).pop().expect("second prompt");
    assert!(second.contains("Answer: Formal"));
    assert!(second.contains("2. Channels — Where will it be posted?\n   No answer: decide this yourself and say what you assumed."));
}

#[tokio::test]
async fn the_last_allowed_round_tells_the_ai_to_decide_instead_of_asking() {
    let h = harness();
    std::fs::write(h.dir.path().join("ask-again"), "").expect("ask again");
    let wf = writing_workflow(true, Some(2), "0");
    start(&h, &wf, "q-rounds").await.expect("run");
    let first = asking_row(&h, "q-rounds");
    h.engine
        .answer_questions("q-rounds", first.id, &[])
        .await
        .expect("answer round 1");
    // Round 2 asked again; the run waits once more.
    assert_eq!(run_status(&h, "q-rounds"), RunStatus::Paused);
    let second = asking_row(&h, "q-rounds");
    assert_ne!(first.id, second.id);
    assert_eq!(
        crate::questions::round_of(&second).map(|r| r.round),
        Some(2)
    );
    h.engine
        .answer_questions("q-rounds", second.id, &[answer("tone", &["Formal"], "")])
        .await
        .expect("answer round 2");
    assert_eq!(run_status(&h, "q-rounds"), RunStatus::Succeeded);
    let last = prompts(&h).pop().expect("last prompt");
    assert!(last.contains("Your questions in round 1"));
    assert!(last.contains("Your questions in round 2"));
    assert!(last.contains("you have asked all the questions this step allows"));
    assert_eq!(publish_output(&h, "q-rounds"), "published: DECIDED");
}

#[tokio::test]
async fn a_step_without_questions_never_waits_for_answers() {
    let h = harness();
    let wf = writing_workflow(false, None, "0");
    start(&h, &wf, "q-off").await.expect("run");
    assert_eq!(run_status(&h, "q-off"), RunStatus::Succeeded);
    assert!(!prompts(&h)[0].contains("Questions for the person"));
    assert_eq!(publish_output(&h, "q-off"), "published: PLAIN");
}

#[tokio::test]
async fn answers_are_checked_against_the_questions_and_count_once() {
    let h = harness();
    let wf = writing_workflow(true, None, "0");
    start(&h, &wf, "q-check").await.expect("run");
    let asked = asking_row(&h, "q-check");
    let invalid = |answers: Vec<Answer>| {
        h.engine
            .claim_answers("q-check", asked.id, &answers)
            .expect_err("invalid answers")
    };
    for (answers, message) in [
        (
            vec![answer("budget", &[], "10")],
            "There is no question 'budget' to answer.",
        ),
        (
            vec![answer("tone", &["Friendly", "Formal"], "")],
            "'Tone' takes one choice.",
        ),
        (
            vec![answer("tone", &["Casual"], "")],
            "'Casual' is not one of the choices.",
        ),
    ] {
        match invalid(answers) {
            EngineError::Validation(text) => assert_eq!(text, message),
            other => panic!("unexpected error {other:?}"),
        }
    }
    // A step result that did not ask cannot be answered.
    let side = rows(&h, "q-check")
        .into_iter()
        .find(|r| r.node_id == "side")
        .expect("side");
    assert!(matches!(
        h.engine.claim_answers("q-check", side.id, &[]),
        Err(EngineError::Validation(text)) if text == "These questions were already answered."
    ));
    h.engine
        .answer_questions("q-check", asked.id, &[])
        .await
        .expect("answer");
    assert_eq!(run_status(&h, "q-check"), RunStatus::Succeeded);
    // Finished: the same questions cannot be answered again.
    assert!(matches!(
        h.engine.claim_answers("q-check", asked.id, &[]),
        Err(EngineError::Validation(text)) if text == "This run is no longer waiting for answers."
    ));
}

#[tokio::test]
async fn cancelling_a_run_that_waits_for_answers_ends_it() {
    let h = harness();
    let wf = writing_workflow(true, None, "0");
    start(&h, &wf, "q-cancel").await.expect("run");
    assert_eq!(run_status(&h, "q-cancel"), RunStatus::Paused);
    assert!(h.engine.cancel_run("q-cancel").expect("cancel"));
    assert_eq!(run_status(&h, "q-cancel"), RunStatus::Cancelled);
    let asked = asking_row(&h, "q-cancel");
    assert!(h.engine.claim_answers("q-cancel", asked.id, &[]).is_err());
}

/// A started run in which `write` and `side` both asked; returns the newest
/// row id, as the scheduler would have read it, and `write`'s asking row id.
fn two_steps_asking(h: &Harness, run_id: &str) -> (i64, i64) {
    let wf = writing_workflow(true, None, "0");
    h.db.upsert_workflow(&wf).expect("upsert");
    h.engine
        .start_run_with_options(&wf, run_id, &Default::default(), &RunOptions::default())
        .expect("start");
    let metadata = json!({"questions": {"round": 1, "intro": "", "items": [
        {"id": "tone", "header": "Tone", "question": "Which tone?", "options": [], "multiSelect": false}
    ]}})
    .to_string();
    for node in ["write", "side"] {
        h.db.record_node_result(NewNodeResult {
            run_id,
            node_id: node,
            status: ASKING,
            exit_code: Some(0),
            stdout: "",
            stderr: "",
            error: None,
            attempt: 1,
            duration_ms: 0,
            structured_json: &metadata,
        })
        .expect("asking");
    }
    let all = rows(h, run_id);
    let write = all
        .iter()
        .find(|r| r.node_id == "write")
        .expect("write row");
    let seen = all.iter().map(|r| r.id).max().expect("rows");
    (seen, write.id)
}

/// Two steps ask; one is answered after the scheduler stopped but before the
/// run paused. That answer did not resume anything (the run was running), so
/// pausing now would leave the answered step waiting for the other step's
/// answers: the run must go on instead.
#[test]
fn a_run_with_unused_answers_does_not_pause() {
    let h = harness();
    let (seen, write) = two_steps_asking(&h, "q-race");
    // Answered while running: recorded, nothing to resume.
    assert!(!h.db.answer_questions("q-race", write, &[]).expect("answer"));
    assert!(!h.db.pause_for_questions("q-race", seen).expect("pause"));
    assert_eq!(run_status(&h, "q-race"), RunStatus::Running);
    // Once the answered step ran again, the other step's questions pause it.
    h.db.record_node_result(NewNodeResult::simple(
        "q-race",
        "write",
        "succeeded",
        Some(0),
        None,
    ))
    .expect("rerun");
    assert!(h.db.pause_for_questions("q-race", seen).expect("pause"));
    assert_eq!(run_status(&h, "q-race"), RunStatus::Paused);
}

/// Answers the scheduler already saw but could not use yet (the step was held
/// by a feedback correction) do not keep the run from pausing for the other
/// step's questions; declining would make the engine retry without end.
#[test]
fn answers_the_scheduler_saw_do_not_block_the_pause() {
    let h = harness();
    let (_, write) = two_steps_asking(&h, "q-held");
    assert!(!h.db.answer_questions("q-held", write, &[]).expect("answer"));
    let seen = rows(&h, "q-held").iter().map(|r| r.id).max().expect("rows");
    assert!(h.db.pause_for_questions("q-held", seen).expect("pause"));
    assert_eq!(run_status(&h, "q-held"), RunStatus::Paused);
}

/// Answers sent while a long parallel step runs are used at once: the asking
/// step runs again without waiting for the other step to finish.
#[tokio::test]
async fn answers_continue_a_step_while_a_long_parallel_step_still_runs() {
    let h = harness();
    let wf = writing_workflow(true, None, "6");
    let run = start(&h, &wf, "q-soon");
    wait_until(&h, "q-soon", "questions", |rows| {
        rows.iter().any(|r| r.status == ASKING)
    })
    .await;
    let asked = asking_row(&h, "q-soon");
    h.engine
        .answer_questions("q-soon", asked.id, &[answer("tone", &["Formal"], "")])
        .await
        .expect("answer");
    wait_until(&h, "q-soon", "the step's final reply", |rows| {
        rows.iter()
            .any(|r| r.node_id == "write" && r.status == "succeeded")
    })
    .await;
    // The side step sleeps for six seconds: it has not finished yet.
    assert!(!rows(&h, "q-soon")
        .iter()
        .any(|r| r.node_id == "side" && r.status == "succeeded"));
    run.await.expect("run");
    assert_eq!(run_status(&h, "q-soon"), RunStatus::Succeeded);
}

/// A step in a session group that asked continues the same session with the
/// answers, so it keeps what it read before asking.
#[tokio::test]
async fn a_step_in_a_session_group_resumes_its_session_after_the_answers() {
    let h = harness();
    let mut wf = writing_workflow(true, None, "0");
    let write = wf
        .nodes
        .iter_mut()
        .find(|n| n.id == "write")
        .expect("write node");
    write.config.session_group = Some("writing".into());
    let run = start(&h, &wf, "q-session");
    run.await.expect("run");
    assert_eq!(run_status(&h, "q-session"), RunStatus::Paused);
    let asked = asking_row(&h, "q-session");
    h.engine
        .answer_questions("q-session", asked.id, &[answer("tone", &["Formal"], "")])
        .await
        .expect("answer");
    assert_eq!(run_status(&h, "q-session"), RunStatus::Succeeded);
    let sessions: Vec<serde_json::Value> = rows(&h, "q-session")
        .iter()
        .filter(|r| r.node_id == "write" && r.status != ANSWERED)
        .map(|r| serde_json::from_str::<serde_json::Value>(&r.structured_json).expect("json"))
        .map(|v| v["agentSession"].clone())
        .collect();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0]["turn"], 1);
    assert_eq!(sessions[1]["reused"], true);
    assert_eq!(sessions[1]["turn"], 2);
    assert_eq!(sessions[0]["id"], sessions[1]["id"]);
    let argv = std::fs::read_to_string(h.dir.path().join("argv.log")).expect("argv");
    assert!(argv.contains("--resume\n00000000-0000-4000-8000-000000000001"));
}

/// What is certain about a run (`evidence.rs`).
#[tokio::test]
async fn the_evidence_keeps_the_answers_of_the_person() {
    use crate::evidence::{of_run, DecisionKind, OpenKind};
    let h = harness();
    let wf = writing_workflow(true, None, "0");
    start(&h, &wf, "q-proof").await.expect("run");
    let found = of_run(&h.db, "q-proof").unwrap();
    assert!(found.open.iter().any(|one| one.kind == OpenKind::Questions));
    let asked = asking_row(&h, "q-proof");
    let answers = [
        answer("tone", &["Friendly"], ""),
        answer("channels", &[], ""),
    ];
    let answered = h.engine.answer_questions("q-proof", asked.id, &answers);
    answered.await.expect("answer");
    let found = of_run(&h.db, "q-proof").unwrap();
    let [decision] = &found.decisions[..] else {
        panic!("{:#?}", found.decisions);
    };
    assert_eq!(decision.kind, DecisionKind::Answered);
    assert_eq!(decision.step, "Write post");
    let said: Vec<&str> = (decision.answers.iter())
        .map(|one| one.answer.as_str())
        .collect();
    assert_eq!(said, ["Friendly", ""]);
    assert_eq!(found.open, []);
}
