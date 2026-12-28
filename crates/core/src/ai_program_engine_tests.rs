//! What the engine makes of the reports of an AI's own program: a fake CLI
//! prints one file per turn.
use crate::{
    agents::{AdapterKind, AgentProfile},
    db::{RunStatus, StoredNodeResult},
    engine::{CancellationRegistry, Engine},
    run_controls::{reported_spend, RunOptions},
    SqliteDb, Workflow,
};
use serde_json::{json, Value};
use std::sync::Arc;

struct Bench {
    db: Arc<SqliteDb>,
    engine: Engine,
    _dir: tempfile::TempDir,
}

const INIT: &str = r#"{"type":"system","subtype":"init","session_id":"SID"}"#;

/// The lines of each turn, one after the other. `SID` in them becomes the id of
/// the conversation. `WAIT` takes a second, `STAY` leaves the program open, and
/// with `BUSY` it also writes a warning again and again.
fn bench(adapter: AdapterKind, turns: &[&[&str]]) -> Bench {
    use crate::process::test_support::{in_script, PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    for (at, lines) in turns.iter().enumerate() {
        let path = dir.path().join(format!("turn-{}", at + 1));
        std::fs::write(path, format!("{}\n", lines.join("\n"))).unwrap();
    }
    let script = r#"#!/bin/sh
dir=@DIR@
cat > /dev/null
sid=
next=0
for arg in "$@"; do
  if [ "$next" = 1 ]; then sid=$arg; next=0; fi
  case "$arg" in --resume|resume) next=1;; esac
done
turn=$(cat "$dir/count" 2>/dev/null || printf 0)
turn=$((turn+1))
printf '%s' "$turn" > "$dir/count"
[ -n "$sid" ] || sid=$(printf '00000000-0000-4000-8000-%012d' "$turn")
while read -r line; do
  case "$line" in
    STAY) exec sleep 30;;
    WAIT) sleep 1; continue;;
    BUSY) while :; do echo busy >&2; sleep 0.1; done;;
  esac
  printf '%s\n' "$line" | sed "s/SID/$sid/"
done < "$dir/turn-$turn"
"#
    .replace("@DIR@", &in_script(dir.path()));
    let cli = dir.path().join("fake-ai");
    std::fs::write(&cli, script).unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    let profile: AgentProfile = serde_json::from_value(json!({
        "id": "ai", "name": "AI", "adapter": adapter.as_str(),
        "executable": cli, "workingDirMode": "inherit", "defaultTimeoutSecs": 20,
    }))
    .unwrap();
    let db = Arc::new(SqliteDb::open_in_memory().unwrap());
    db.upsert_agent_profile(&profile).unwrap();
    let engine = Engine::new(Arc::clone(&db), CancellationRegistry::default());
    Bench {
        db,
        engine,
        _dir: dir,
    }
}

/// AI steps in one conversation, one after the other.
fn conversation(steps: usize, config: Value) -> Workflow {
    let mut nodes = vec![json!({"id":"start","type":"start"})];
    let mut edges = Vec::new();
    let mut last = "start".to_string();
    for at in 1..=steps {
        let id = format!("turn{at}");
        let mut own = json!({"agentProfileId":"ai","prompt":"Go on.","sessionGroup":"one"});
        for (name, value) in config.as_object().unwrap() {
            own[name] = value.clone();
        }
        edges.push(json!({"id":format!("e{at}"),"source":last,"target":id}));
        nodes.push(json!({"id":id,"type":"agent","config":own}));
        last = id;
    }
    nodes.push(json!({"id":"end","type":"end"}));
    edges.push(json!({"id":"last","source":last,"target":"end"}));
    let workflow = json!({"schemaVersion":6,"id":"talk","name":"Talk","nodes":nodes,"edges":edges});
    Workflow::from_json(&workflow.to_string()).unwrap()
}

async fn run(bench: &Bench, workflow: &Workflow, limit: Option<f64>) -> Vec<StoredNodeResult> {
    bench.db.upsert_workflow(workflow).unwrap();
    let options = RunOptions {
        spend_limit_usd: limit,
        ..RunOptions::default()
    };
    bench
        .engine
        .start_run_with_options(workflow, "r", &Default::default(), &options)
        .unwrap();
    bench.engine.execute(workflow.clone(), "r".into()).await;
    let rows = bench.db.list_node_results("r").unwrap();
    rows.into_iter()
        .filter(|row| row.node_id.starts_with("turn"))
        .collect()
}

fn status(bench: &Bench) -> RunStatus {
    bench.db.get_run("r").unwrap().unwrap().status
}

fn about(row: &StoredNodeResult) -> Value {
    serde_json::from_str(&row.structured_json).unwrap()
}

fn costs(rows: &[StoredNodeResult]) -> Vec<f64> {
    let cost = |row| about(row)["agentUsage"]["reported_cost_usd"].as_f64();
    rows.iter().map(|row| cost(row).unwrap()).collect()
}

fn init(version: &str) -> String {
    INIT.replace('}', &format!(",\"claude_code_version\":\"{version}\"}}"))
}

fn result(total: f64) -> String {
    json!({"type":"result","is_error":false,"session_id":"SID","result":"Done",
           "total_cost_usd":total,"usage":{"input_tokens":3,"output_tokens":2}})
    .to_string()
}

/// Claude Code counts what a conversation cost before into the next turn.
#[tokio::test]
async fn a_conversation_that_goes_on_costs_only_what_each_turn_added() {
    let (init, one, two, three) = (init("2.1.277"), result(2.0), result(5.0), result(5.3));
    let bench = bench(
        AdapterKind::Claude,
        &[&[&init, &one], &[&init, &two], &[&init, &three]],
    );
    let workflow = conversation(3, json!({}));
    let rows = run(&bench, &workflow, Some(6.0)).await;
    assert_eq!(costs(&rows), [2.0, 3.0, 0.3]);
    // Each turn reports its own tokens, so these stay.
    assert!(rows
        .iter()
        .all(|row| about(row)["agentUsage"]["input_tokens"] == 3));
    // The limit, the budget of the month and the page about costs agree.
    assert_eq!(status(&bench), RunStatus::Succeeded);
    let same = |usd: f64| assert!((usd - 5.3).abs() < 1e-9, "{usd}");
    same(reported_spend(&workflow, &rows, false).reported_usd);
    let budget = crate::budget::status(&bench.db, chrono::Utc::now()).unwrap();
    same(budget.spent_usd);
    let usage = crate::usage::usage_summary(&bench.db, &Default::default()).unwrap();
    same(usage.totals.reported_usd);
}

/// When the two numbers may not belong together, the one that the program
/// reported stays.
#[tokio::test]
async fn a_doubtful_total_is_taken_as_it_was_reported() {
    let new = init("2.1.277");
    let old = init("2.1.276");
    let odd = init("next");
    let without = INIT.to_string();
    for (first, second, total) in [
        (&old, &old, 5.0),
        (&old, &new, 5.0),
        (&new, &old, 5.0),
        (&new, &odd, 5.0),
        (&without, &without, 5.0),
        (&new, &new, 1.5),
    ] {
        let (one, two) = (result(2.0), result(total));
        let bench = bench(AdapterKind::Claude, &[&[first, &one], &[second, &two]]);
        let rows = run(&bench, &conversation(2, json!({})), None).await;
        assert_eq!(about(&rows[1])["agentSession"]["reused"], true);
        assert_eq!(costs(&rows), [2.0, total], "{first} {second}");
    }
}

/// A conversation that starts anew has nothing to leave out.
#[tokio::test]
async fn a_fresh_conversation_keeps_its_whole_cost() {
    let (init, one, two) = (init("2.1.300"), result(2.0), result(5.0));
    let bench = bench(AdapterKind::Claude, &[&[&init, &one], &[&init, &two]]);
    let workflow = conversation(2, json!({"sessionMaxTurns":1}));
    let rows = run(&bench, &workflow, None).await;
    assert_eq!(about(&rows[1])["agentSession"]["reused"], false);
    assert_eq!(costs(&rows), [2.0, 5.0]);
}

/// Codex reports the tokens of the whole conversation. Versions that may begin
/// at zero do not count the tokens of its thinking yet.
#[tokio::test]
async fn codex_tokens_count_once_in_a_conversation() {
    let begin = r#"{"type":"thread.started","thread_id":"SID"}"#;
    let said =
        r#"{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"Done"}}"#;
    let turn = |input: u64, output: u64, thinking: Option<u64>| {
        let mut usage =
            json!({"input_tokens":input,"cached_input_tokens":4,"output_tokens":output});
        if let Some(thinking) = thinking {
            usage["reasoning_output_tokens"] = json!(thinking);
        }
        json!({"type":"turn.completed","usage":usage}).to_string()
    };
    for (thinking, expected) in [
        ([Some(1), Some(3)], [15, 0, 5, 2]),
        ([None, None], [25, 4, 7, 0]),
    ] {
        let (one, two) = (turn(10, 2, thinking[0]), turn(25, 7, thinking[1]));
        let bench = bench(
            AdapterKind::Codex,
            &[&[begin, said, &one], &[begin, said, &two]],
        );
        let rows = run(&bench, &conversation(2, json!({})), None).await;
        let usage = &about(&rows[1])["agentUsage"];
        let counts = [
            "input_tokens",
            "cached_input_tokens",
            "output_tokens",
            "reasoning_output_tokens",
        ]
        .map(|name| usage[name].as_u64().unwrap_or(0));
        assert_eq!(counts, expected);
        assert_eq!(about(&rows[0])["agentUsage"]["input_tokens"], 10);
    }
}

/// A program that stays open after its answer, for example for a server that it
/// started, does not make the step fail when its time is up.
#[tokio::test]
async fn an_answer_counts_when_only_the_program_does_not_end() {
    let (init, one, two) = (init("2.1.300"), result(2.0), result(5.0));
    let bench = bench(
        AdapterKind::Claude,
        &[&[&init, &one, "STAY"], &[&init, &two]],
    );
    let began = std::time::Instant::now();
    let rows = run(&bench, &conversation(2, json!({})), None).await;
    assert!(began.elapsed().as_secs() < 15, "{:?}", began.elapsed());
    assert_eq!(status(&bench), RunStatus::Succeeded);
    let states: Vec<&str> = rows.iter().map(|row| row.status.as_str()).collect();
    assert_eq!(states, ["succeeded", "succeeded"]);
    assert_eq!(rows[0].stdout, "Done");
    let (first, second) = (about(&rows[0]), about(&rows[1]));
    let note = first["agentOutputNote"].as_str().unwrap();
    assert!(note.contains("did not end after its answer"), "{note}");
    assert!(second.get("agentOutputNote").is_none_or(Value::is_null));
    // Its conversation goes on. What it cost until now may not have been saved.
    assert_eq!(second["agentSession"]["reused"], true);
    assert!(first["agentSession"].get("totals").is_none());
    assert_eq!(costs(&rows), [2.0, 5.0]);
}

/// Its answer came with the total of the conversation, also when the program
/// did not end after it.
#[tokio::test]
async fn a_later_turn_that_stays_open_costs_only_what_it_added() {
    let (init, one, two, three) = (init("2.1.300"), result(2.0), result(5.0), result(5.5));
    let bench = bench(
        AdapterKind::Claude,
        &[&[&init, &one], &[&init, &two, "STAY"], &[&init, &three]],
    );
    let rows = run(&bench, &conversation(3, json!({})), None).await;
    assert_eq!(status(&bench), RunStatus::Succeeded);
    let second = about(&rows[1]);
    assert_eq!(second["agentSession"]["reused"], true);
    // It may not have saved that total, so the third turn does not build on it.
    assert!(second["agentSession"].get("totals").is_none());
    assert_eq!(costs(&rows), [2.0, 3.0, 5.5]);
}

/// The database has no place for an answer. It was paid for all the same, and
/// nobody asks for it again.
#[tokio::test]
async fn an_answer_that_cannot_be_saved_still_costs_what_it_cost() {
    let (init, one, two) = (init("2.1.300"), result(2.0), result(5.0));
    let bench = bench(AdapterKind::Claude, &[&[&init, &one], &[&init, &two]]);
    let full = "CREATE TRIGGER full BEFORE UPDATE ON node_results WHEN NEW.status = 'succeeded'
                BEGIN SELECT RAISE(ABORT, 'disk full'); END";
    (bench.db.connection().unwrap().execute_batch(full)).unwrap();
    let retry = json!({"retry":{"maxAttempts":3,"delayMs":0,"backoff":false}});
    let rows = run(&bench, &conversation(2, retry), None).await;
    assert_eq!(status(&bench), RunStatus::Failed);
    assert_eq!(rows.len(), 1, "{rows:#?}");
    assert_eq!(
        (rows[0].status.as_str(), rows[0].stdout.as_str()),
        ("failed", "")
    );
    assert_eq!(costs(&rows), [2.0]);
}

/// Not a whole, good and last answer: the time of the step decides, as before.
#[tokio::test]
async fn work_that_goes_on_is_not_ended_early() {
    let init = init("2.1.300");
    let done = result(2.0);
    let at_work = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"id":"b1"}]}"#;
    let more = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"More"}]}}"#;
    let failed = r#"{"type":"result","is_error":true,"session_id":"SID","result":"No"}"#;
    let turns: [&[&str]; 4] = [
        &[&init, at_work, &done, "STAY"],
        &[&init, &done, more, "STAY"],
        &[&init, failed, "STAY"],
        &[&init, more, "STAY"],
    ];
    for lines in turns {
        let bench = bench(AdapterKind::Claude, &[lines]);
        let rows = run(&bench, &conversation(1, json!({"timeoutSecs":3})), None).await;
        assert_eq!(status(&bench), RunStatus::Failed, "{lines:?}");
        assert_eq!(rows.len(), 1);
        assert!(rows[0].stderr.contains("timed out after 3s"), "{lines:?}");
    }
    // Nothing is at work any more: the answer after that counts.
    let ended = r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#;
    let bench = bench(
        AdapterKind::Claude,
        &[&[&init, at_work, &done, ended, &done, "STAY"]],
    );
    run(&bench, &conversation(1, json!({})), None).await;
    assert_eq!(status(&bench), RunStatus::Succeeded);
}

/// The questions of a step reach the person, also when its program stays open.
#[tokio::test]
async fn a_program_that_stays_open_can_have_asked() {
    let ask = "```orchevia-questions\n{\"questions\":[{\"id\":\"tone\",\"header\":\"Tone\",\"question\":\"Which tone?\",\"options\":[{\"label\":\"Warm\"},{\"label\":\"Formal\"}]}]}\n```";
    let ask = json!({"type":"result","is_error":false,"session_id":"SID","result":ask}).to_string();
    let bench = bench(AdapterKind::Claude, &[&[INIT, &ask, "STAY"]]);
    let rows = run(&bench, &conversation(1, json!({"askQuestions":true})), None).await;
    assert_eq!(rows[0].status, crate::questions::ASKING);
    assert_eq!(status(&bench), RunStatus::Paused);
}

/// Start a run and look at it while its program stays open.
async fn while_running(bench: &Bench, look: impl Fn(&StoredNodeResult) -> bool) -> bool {
    let workflow = conversation(1, json!({}));
    bench.db.upsert_workflow(&workflow).unwrap();
    bench
        .engine
        .start_run_with_options(&workflow, "r", &Default::default(), &RunOptions::default())
        .unwrap();
    let watch = async {
        let mut seen = false;
        for _ in 0..200 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            let rows = bench.db.list_node_results("r").unwrap();
            seen = rows.iter().any(|r| r.node_id == "turn1" && look(r));
            if seen {
                break;
            }
        }
        bench.engine.cancel_run("r").unwrap();
        seen
    };
    tokio::join!(bench.engine.execute(workflow.clone(), "r".into()), watch).1
}

/// The text of a long answer has a limit. What the AI does now goes on.
#[tokio::test]
async fn the_live_view_of_a_long_step_still_moves() {
    let long = "x".repeat(210_000);
    let long = json!({"type":"assistant","message":{"content":[{"type":"text","text":long}]}});
    let tool = json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"pnpm test"}}]}});
    let (long, tool) = (long.to_string(), tool.to_string());
    let bench = bench(
        AdapterKind::Claude,
        &[&[INIT, &long, "WAIT", &tool, "STAY"]],
    );
    let moved = while_running(&bench, |row| {
        about(row)["agentDigest"]["doing"] == "Running pnpm test"
    });
    assert!(moved.await);
}

/// While its program still writes something it is not ended, and a step that the
/// person stops then is stopped, not finished with its answer.
#[tokio::test]
async fn a_busy_program_goes_on_until_the_person_stops_it() {
    let done = result(2.0);
    let bench = bench(AdapterKind::Claude, &[&[INIT, &done, "BUSY"]]);
    let busy = while_running(&bench, |row| row.stderr.matches("busy").count() > 20);
    assert!(busy.await);
    assert_eq!(status(&bench), RunStatus::Cancelled);
    let rows = bench.db.list_node_results("r").unwrap();
    let row = rows.iter().find(|row| row.node_id == "turn1").unwrap();
    assert_eq!(row.status, "cancelled");
}
