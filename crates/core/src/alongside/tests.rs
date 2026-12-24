//! Working alongside a person, with an AI, folders, a mail server and a
//! made-up Microsoft on this computer. Nothing here uses the network.

use super::*;
use crate::agents::AgentProfile;
use crate::db::RunStatus;
use crate::engine::EngineError;
use crate::examples::Allowed;
use crate::plain_steps_tests::{flow, step, Bench};
use crate::run_controls::{RunExecution, RunOptions};
use crate::workflow::Workflow;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Says `Dear <first line>`, and writes down each question.
struct Desk {
    bench: Bench,
    dir: tempfile::TempDir,
}

const ANSWER: &str = r#"printf '{"type":"result","is_error":false,"total_cost_usd":0.5,"result":"Dear %s"}\n' "$line""#;

impl Desk {
    fn new() -> Self {
        Self::with(Bench::new())
    }

    /// With a database in a file, as the app has it.
    fn on_disk() -> Self {
        let mut bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        bench.db = Arc::new(SqliteDb::open(&dir.path().join("orchevia.db")).unwrap());
        let root = dir.path().join("work").to_string_lossy().into_owned();
        let setting = crate::workspace::WORKSPACE_ROOT_SETTING;
        bench.db.set_setting(setting, &root).unwrap();
        let desk = Self { bench, dir };
        desk.furnish();
        desk
    }

    fn with(bench: Bench) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let desk = Self { bench, dir };
        desk.furnish();
        desk
    }

    fn furnish(&self) {
        for name in ["stand-in", "in", "out", "real"] {
            std::fs::create_dir_all(self.path(name)).unwrap();
        }
        self.teach(ANSWER);
        let profile: AgentProfile = serde_json::from_value(json!({
            "id": "writer", "name": "Writer", "adapter": "claude",
            "executable": self.path("stand-in/claude"), "permissionLevel": "cliSettings",
        }))
        .unwrap();
        self.db().upsert_agent_profile(&profile).unwrap();
    }

    fn teach(&self, answer: &str) {
        let cli = self.path("stand-in/claude");
        let (log, question) = (self.text("calls"), self.text("question"));
        // Rules come first, then a line and the question of the step. Texts from
        // outside have marks, which no answer repeats.
        let script = format!(
            "#!/bin/sh\ncat > '{question}'\nline=$(sed '1,/^---$/d' '{question}' | sed 's/<[^>]*>//g' | grep -m1 .)\necho \"$line\" >> '{log}'\n{answer}\n"
        );
        std::fs::write(&cli, script).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn calls(&self) -> usize {
        let calls = std::fs::read_to_string(self.path("calls"));
        calls.unwrap_or_default().lines().count()
    }

    fn db(&self) -> &Arc<SqliteDb> {
        &self.bench.db
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn text(&self, name: &str) -> String {
        self.path(name).to_string_lossy().into_owned()
    }

    fn put(&self, name: &str, text: &str) {
        std::fs::write(self.path(name), text).unwrap();
    }

    fn files(&self, name: &str) -> Vec<String> {
        let all = std::fs::read_dir(self.path(name)).unwrap().flatten();
        let mut all: Vec<String> = all
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        all.sort();
        all
    }

    fn save(&self, steps: Vec<Value>, asks: &[&str]) -> Workflow {
        let mut workflow = flow("w", steps);
        let given = asks.iter().map(|name| json!({"name": name}));
        workflow.inputs = given
            .map(|one| serde_json::from_value(one).unwrap())
            .collect();
        self.db().upsert_workflow(&workflow).unwrap();
        workflow
    }

    /// Reads each new file, asks the AI and saves a letter in `real`.
    fn letters(&self) -> Workflow {
        let place = format!("{}/{{{{input.fileNames}}}}.txt", self.text("real"));
        self.save(
            vec![
                think("{{input.fileNames}}"),
                step(
                    "save",
                    "file",
                    json!({"file": {"action": "save", "path": place, "text": "{{node.think.output}}"}}),
                ),
                tell("There is a letter"),
            ],
            &["fileNames"],
        )
    }

    fn folder_plan(&self, compare: Value) -> Plan {
        plan(
            json!({
                "id": "alongside", "name": "Letters", "workflowId": "w", "kind": "folderChanged",
                "repoDir": self.text("in"), "checkIntervalSecs": 30, "inputs": {},
            }),
            compare,
        )
    }

    async fn start(&self, plan: Plan) -> String {
        let engine = self.bench.engine();
        let terms = engine.alongside_terms(plan).unwrap();
        assert_eq!(terms.problems, [""; 0]);
        let begun = engine.start_alongside(terms.plan, &terms.fingerprint, false);
        begun.await.unwrap().observation.id
    }

    /// Look now and again after `minutes`, twice, because a new file has to be
    /// seen quiet once.
    async fn look(&self, id: &str, minutes: i64) {
        for more in 0..2 {
            let now = Utc::now() + Duration::minutes(minutes + 6 * more);
            look::look(self.db(), id, now).await.unwrap();
        }
    }

    async fn work(&self) {
        while self.bench.engine().suggest_next().await.unwrap() {}
    }

    /// As it stands at that time.
    fn at(&self, id: &str, hours: i64) -> View {
        let now = Utc::now() + Duration::hours(hours);
        let seen = self.db().observation(id).unwrap().unwrap();
        let items = self.db().alongside_items(id).unwrap();
        let glance = self.db().glance(seen, &items, now).unwrap();
        let views = items.into_iter().rev();
        View {
            items: views
                .map(|item| view_of(item, &glance.observation, now))
                .collect(),
            glance,
        }
    }

    /// Nothing went out, nothing changed, and no run is left.
    fn assert_untouched(&self) {
        assert_eq!(self.files("real"), [""; 0]);
        let conn = self.db().connection().unwrap();
        let count = |sql: &str| conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM outside_actions"), 0);
        assert_eq!(count("SELECT count(*) FROM runs"), 0);
        assert_eq!(count("SELECT count(*) FROM node_results"), 0);
        assert_eq!(count("SELECT count(*) FROM notifications"), 0);
    }
}

fn plan(watcher: Value, compare: Value) -> Plan {
    serde_json::from_value(json!({
        "workflowId": "w", "watcher": watcher, "compare": compare,
        "days": 7, "waitHours": 48, "maxAttempts": 50,
    }))
    .unwrap()
}

fn think(prompt: &str) -> Value {
    step(
        "think",
        "agent",
        json!({"agentProfileId": "writer", "prompt": prompt}),
    )
}

fn tell(message: &str) -> Value {
    step(
        "tell",
        "message",
        json!({"subject": "News", "message": message, "sendTo": "inbox"}),
    )
}

fn verdicts(view: &View) -> Vec<(&str, Verdict)> {
    let mut all: Vec<_> = (view.items.iter())
        .map(|one| (one.item.name.as_str(), one.judged.verdict))
        .collect();
    all.sort_by_key(|one| one.0);
    all
}

fn said(result: Result<impl std::fmt::Debug, EngineError>) -> String {
    match result.unwrap_err() {
        EngineError::Validation(text) => text,
        other => other.to_string(),
    }
}

// -- The yes ---------------------------------------------------------------------------

#[tokio::test]
async fn nothing_begins_without_a_yes_to_exactly_these_terms() {
    let desk = Desk::new();
    desk.letters();
    let engine = desk.bench.engine();
    let terms = engine
        .alongside_terms(desk.folder_plan(json!({"folder": desk.text("out")})))
        .unwrap();
    assert_eq!(terms.problems, [""; 0]);
    assert_eq!(terms.reads.len(), 2);
    assert!(terms.reads[0].contains(&desk.text("in")), "{terms:?}");
    assert!(terms.reads[1].contains(&desk.text("out")), "{terms:?}");
    let asked = &terms.asks[0];
    assert_eq!((&*asked.step, &*asked.profile), ("think", "Writer"));
    assert_eq!(
        (&*asked.service, &*asked.place),
        ("Claude Code", "Anthropic")
    );
    assert!(!asked.here);
    assert_eq!(terms.held, ["save", "tell"]);
    assert!(desk.db().observations().unwrap().is_empty());

    // Another limit is another yes.
    let other = Plan {
        max_attempts: 5_000,
        ..terms.plan.clone()
    };
    let refused = engine
        .start_alongside(other, &terms.fingerprint, false)
        .await;
    assert!(said(refused).contains("changed meanwhile"));
    // So is another workflow, also when only its AI is another one.
    let mut profile = desk.db().get_agent_profile("writer").unwrap().unwrap();
    profile.model = Some("another".into());
    desk.db().upsert_agent_profile(&profile).unwrap();
    let refused = engine
        .start_alongside(terms.plan, &terms.fingerprint, false)
        .await;
    assert!(said(refused).contains("changed meanwhile"));
    assert!(desk.db().observations().unwrap().is_empty());
}

#[tokio::test]
async fn it_refuses_what_it_cannot_do_safely() {
    let desk = Desk::new();
    let workflow = desk.letters();
    let engine = desk.bench.engine();
    let problems = |plan: Plan| engine.alongside_terms(plan).unwrap().problems.join("\n");

    let inside = desk.path("in/results");
    std::fs::create_dir_all(&inside).unwrap();
    let same = problems(desk.folder_plan(json!({"folder": inside})));
    assert!(same.contains("have to be apart"), "{same}");
    let table = problems(desk.folder_plan(json!({"table": desk.text("in/orders.csv")})));
    assert!(table.contains("in the folder with new files"), "{table}");
    let excel = problems(desk.folder_plan(json!({"table": desk.text("out/orders.xlsx")})));
    assert!(excel.contains(".csv or .tsv"), "{excel}");
    let sent = problems(desk.folder_plan(json!({"sent": {"folder": "Sent"}})));
    assert!(sent.contains("mails of the same mailbox"), "{sent}");
    let nothing = problems(Plan {
        watcher: None,
        ..desk.folder_plan(json!({}))
    });
    assert!(
        nothing.contains("Choose where new things come from"),
        "{nothing}"
    );
    let mut chain = desk.folder_plan(json!({}));
    chain.watcher.as_mut().unwrap().kind = WatcherKind::WorkflowFinished;
    assert!(problems(chain).contains("Choose one of them"));

    // A program that nobody can hold to reading.
    let mut profile = desk.db().get_agent_profile("writer").unwrap().unwrap();
    profile.executable = Some("/usr/local/bin/claude".into());
    desk.db().upsert_agent_profile(&profile).unwrap();
    let program = problems(desk.folder_plan(json!({})));
    assert!(
        program.contains("cannot hold that program to reading"),
        "{program}"
    );
    profile.executable = Some(desk.text("stand-in/claude"));
    desk.db().upsert_agent_profile(&profile).unwrap();

    // The same workflow already works for real.
    let mut watcher = desk.folder_plan(json!({})).watcher.unwrap();
    watcher.id = "real".into();
    watcher.enabled = true;
    desk.db().upsert_watcher(&watcher).unwrap();
    let real = problems(desk.folder_plan(json!({})));
    assert!(
        real.contains("already starts by itself with “Letters”"),
        "{real}"
    );
    assert_eq!(workflow.id, "w");
}

// -- Folders ---------------------------------------------------------------------------

#[tokio::test]
async fn it_drafts_quietly_and_compares_with_what_the_person_saved() {
    let desk = Desk::new();
    desk.letters();
    desk.put("in/old.pdf", "before the yes");
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    for name in ["anna", "ben", "cleo", "dora"] {
        desk.put(&format!("in/{name}.pdf"), name);
    }
    desk.look(&id, 1).await;
    desk.work().await;
    // What was there before the yes is not looked at.
    assert_eq!(desk.calls(), 4);
    desk.assert_untouched();
    let view = desk.at(&id, 0);
    assert_eq!(view.glance.counts.waiting, 4);
    let anna = view
        .items
        .iter()
        .find(|one| one.item.name == "anna.pdf")
        .unwrap();
    let suggestion = anna.item.suggestion.as_ref().unwrap();
    assert_eq!(suggestion.acts.len(), 1, "{suggestion:?}");
    assert_eq!(suggestion.acts[0].text, "Dear anna.pdf");
    assert_eq!(suggestion.told[0].text, "There is a letter");

    desk.put("out/anna.pdf.txt", "Dear anna.pdf\n");
    desk.put("out/ben.pdf.txt", "Dear Ben, thank you");
    desk.put("out/letter to cleo.txt", "Dear cleo.pdf");
    desk.look(&id, 20).await;
    let view = desk.at(&id, 0);
    let found = verdicts(&view);
    assert_eq!(
        found,
        [
            ("anna.pdf", Verdict::Same),
            ("ben.pdf", Verdict::Different),
            // The same words under another name are another thing.
            ("cleo.pdf", Verdict::Different),
            ("dora.pdf", Verdict::Waiting),
        ]
    );
    // Nothing for the last one until the time is over, and a look after it.
    assert_eq!(verdicts(&desk.at(&id, 60))[3].1, Verdict::Waiting);
    desk.look(&id, 60 * 60).await;
    assert_eq!(verdicts(&desk.at(&id, 60))[3].1, Verdict::FalseAlarm);
    desk.assert_untouched();
}

#[tokio::test]
async fn an_omission_is_seen_and_something_unknown_is_asked() {
    let desk = Desk::new();
    // Only files with an order in their name get a letter.
    let place = format!("{}/{{{{input.fileNames}}}}.txt", desk.text("real"));
    let mut workflow = flow(
        "w",
        vec![
            step(
                "order",
                "condition",
                json!({"condition": {"logic": "and", "clauses": [
                {"left": "input.fileNames", "op": "contains", "right": "order"}]}}),
            ),
            step(
                "save",
                "file",
                json!({"file": {"action": "save", "path": place, "text": "Thanks"}}),
            ),
        ],
    );
    workflow.inputs = vec![serde_json::from_value(json!({"name": "fileNames"})).unwrap()];
    for edge in &mut workflow.edges {
        if edge.source == "order" {
            edge.label = Some("true".into());
        }
    }
    let to_end = json!({"id": "no", "source": "order", "target": "end", "label": "false"});
    workflow.edges.push(serde_json::from_value(to_end).unwrap());
    desk.db().upsert_workflow(&workflow).unwrap();
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    for name in ["order-1.txt", "note-anna.txt", "note-ben.txt"] {
        desk.put(&format!("in/{name}"), name);
    }
    desk.look(&id, 1).await;
    desk.work().await;
    desk.put("out/note-anna answer.txt", "Hello Anna");
    desk.look(&id, 20).await;
    let view = desk.at(&id, 0);
    assert_eq!(
        verdicts(&view),
        [
            ("note-anna.txt", Verdict::Omission),
            ("note-ben.txt", Verdict::Waiting),
            ("order-1.txt", Verdict::Waiting),
        ]
    );
    // Nothing says to which item this one belongs.
    desk.put("out/something.txt", "Hello");
    desk.look(&id, 60 * 60).await;
    let view = desk.at(&id, 60);
    let order = view
        .items
        .iter()
        .find(|one| one.item.name == "order-1.txt")
        .unwrap();
    assert_eq!(order.judged.verdict, Verdict::Asks);
    let deed = view.glance.observation.loose[0].id.clone();
    let say = Say::This { deed };
    let answered = desk
        .db()
        .answer_alongside(&id, &order.item.id, &say)
        .unwrap();
    assert_eq!(answered.judged.verdict, Verdict::Different);
    let view = desk.at(&id, 60);
    assert_eq!(verdicts(&view)[1].1, Verdict::Same, "nothing on both sides");
    assert!(view.glance.observation.loose.is_empty());
    desk.assert_untouched();
}

#[tokio::test]
async fn two_items_that_fit_are_a_question_and_not_a_guess() {
    let desk = Desk::new();
    desk.letters();
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    desk.put("in/invoice.pdf", "one");
    desk.put("in/invoice.xml", "two");
    desk.look(&id, 1).await;
    desk.work().await;
    desk.put("out/invoice done.txt", "Dear all");
    desk.look(&id, 20).await;
    let view = desk.at(&id, 0);
    assert_eq!(
        verdicts(&view),
        [
            ("invoice.pdf", Verdict::Asks),
            ("invoice.xml", Verdict::Asks)
        ]
    );
    let first = (view.items.iter()).find(|one| one.item.name == "invoice.pdf");
    let first = &first.unwrap().item;
    let deed = first.may[0].id.clone();
    let say = Say::This { deed };
    desk.db().answer_alongside(&id, &first.id, &say).unwrap();
    let view = desk.at(&id, 0);
    assert_eq!(view.glance.counts.asks, 0);
    assert_eq!(view.glance.counts.different, 1);
    // It can be taken back.
    let back = desk.db().answer_alongside(&id, &first.id, &Say::Undo);
    assert_eq!(back.unwrap().judged.verdict, Verdict::Asks);
    // It was not for the first one after all, so it was for the other one.
    desk.db().answer_alongside(&id, &first.id, &say).unwrap();
    let wrong = desk
        .db()
        .answer_alongside(&id, &first.id, &Say::NoneOfThese);
    assert!(wrong.unwrap().item.did.is_none());
    let view = desk.at(&id, 0);
    assert_eq!(
        verdicts(&view),
        [
            ("invoice.pdf", Verdict::Waiting),
            ("invoice.xml", Verdict::Different)
        ]
    );
}

// -- Nothing goes out ------------------------------------------------------------------

/// Everything that a workflow can do outside, with a server that nobody may
/// ask.
fn busy_steps(desk: &Desk, server: &str) -> Vec<Value> {
    vec![
        think("{{input.fileNames}}"),
        step(
            "post",
            "http",
            json!({"http": {"method": "post", "url": server,
            "body": {"type": "text", "text": "{{node.think.output}}"}}}),
        ),
        step(
            "run",
            "command",
            json!({"executable": "touch", "args": [desk.text("real/made")]}),
        ),
        step(
            "save",
            "file",
            json!({"file": {"action": "save",
            "path": desk.text("real/letter.txt"), "text": "{{node.think.output}}"}}),
        ),
        step(
            "tell",
            "message",
            json!({"subject": "A", "message": "{{node.think.output}}"}),
        ),
    ]
}

#[tokio::test]
async fn no_way_leads_from_a_suggestion_to_an_outside_action() {
    let desk = Desk::new();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let server = format!("http://{}", listener.local_addr().unwrap());
    let workflow = desk.save(busy_steps(&desk, &server), &["fileNames"]);
    let id = desk.start(desk.folder_plan(json!({}))).await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    let engine = desk.bench.engine();
    let mark = AlongsideRun {
        observation_id: id.clone(),
        item_id: desk.at(&id, 0).items[0].item.id.clone(),
    };

    // A run with the mark that is no rehearsal cannot even be written down.
    let real = RunExecution {
        alongside: Some(mark.clone()),
        ..RunExecution::default()
    };
    let inputs = HashMap::from([("fileNames".to_string(), "a.txt".to_string())]);
    let create = |run: &str, execution: &RunExecution| {
        desk.db()
            .create_run_with_nested(run, &workflow, &inputs, execution, &Default::default())
    };
    assert!(create("real", &real)
        .unwrap_err()
        .to_string()
        .contains("only prepares"));

    // Somebody changes the database by hand: the steps refuse.
    let practice = RunExecution {
        options: RunOptions {
            rehearsal: true,
            ..RunOptions::default()
        },
        ..real.clone()
    };
    create("forged", &practice).unwrap();
    let conn = |sql: &str| desk.db().connection().unwrap().execute(sql, []).unwrap();
    conn("UPDATE runs SET execution_json = json_remove(execution_json, '$.options.rehearsal') WHERE id = 'forged'");
    engine.execute(workflow.clone(), "forged".into()).await;
    let run = desk.db().get_run("forged").unwrap().unwrap();
    assert_eq!(run.status, RunStatus::Failed);
    let rows = desk.db().list_node_results("forged").unwrap();
    assert!(rows
        .iter()
        .any(|row| row.error.as_deref() == Some(ONLY_DRAFTS)));
    assert_eq!(desk.calls(), 0);

    // It cannot be recovered, and it is no permission for a real run.
    assert!(said(engine.preview_recovery("forged")).contains("only prepares"));
    let replay = |row: &crate::db::StoredNodeResult| {
        (
            row.node_id.clone(),
            crate::run_controls::RecoveryChoice::Replay,
        )
    };
    let choices = rows.iter().map(replay).collect();
    let recovered = engine.recover_run("forged", "again", &choices, "", "request");
    assert!(said(recovered).contains("only prepares"));
    let options = RunOptions::default();
    let rehearsed = engine.start_rehearsed(&workflow, "after", &inputs, &options, "forged");
    assert!(said(rehearsed).contains("only prepares"));

    // The place where every outside action begins looks for itself, also for a
    // run that such a run started.
    create("child", &RunExecution::default()).unwrap();
    assert!(!desk.db().only_prepares("child").unwrap());
    conn("UPDATE runs SET parent_run_id = 'forged' WHERE id = 'child'");
    assert!(desk.db().only_prepares("child").unwrap());
    assert!(desk.db().only_prepares("forged").unwrap());
    assert!(!desk.db().only_prepares("nobody").unwrap());
    let doing = |run_id| crate::actions::Doing {
        run_id,
        node_id: "save",
        step: "save",
        kind: crate::actions::Kind::File,
    };
    for run in ["forged", "child"] {
        let intent = crate::actions::Intent::default();
        let begun = crate::actions::begin(desk.db(), doing(run), &intent, |_| {
            panic!("nothing is looked up")
        });
        assert_eq!(begun.err().unwrap(), ONLY_DRAFTS);
    }
    conn("DELETE FROM runs WHERE id = 'child'");
    conn("DELETE FROM node_results WHERE run_id = 'forged'");
    conn("DELETE FROM runs WHERE id = 'forged'");
    // The one that was changed by hand said that it failed.
    conn("DELETE FROM notifications");

    // The ordinary way: everything is shown and nothing is done.
    desk.work().await;
    let view = desk.at(&id, 0);
    let suggestion = view.items[0].item.suggestion.as_ref().unwrap();
    let kinds: Vec<ActKind> = suggestion.acts.iter().map(|act| act.kind).collect();
    assert_eq!(kinds, [ActKind::Other, ActKind::Other, ActKind::File]);
    assert_eq!(suggestion.acts[0].text, "Dear a.txt");
    desk.assert_untouched();
    let asked = listener.accept().map(|_| ()).unwrap_err().kind();
    assert_eq!(asked, std::io::ErrorKind::WouldBlock);
}

#[tokio::test]
async fn a_workflow_below_is_held_back_too() {
    let desk = Desk::new();
    let below = flow(
        "below",
        vec![step(
            "save",
            "file",
            json!({"file": {"action": "save",
        "path": desk.text("real/letter.txt"), "text": "{{input.list}}"}}),
        )],
    );
    desk.db().upsert_workflow(&below).unwrap();
    desk.save(
        vec![
            think("{{input.fileNames}}"),
            step(
                "each",
                "workflow",
                json!({"workflowId": "below",
                "workflowInputs": {"list": "{{node.think.output}}"}}),
            ),
        ],
        &["fileNames"],
    );
    let id = desk.start(desk.folder_plan(json!({}))).await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    desk.assert_untouched();
    let view = desk.at(&id, 0);
    let suggestion = view.items[0].item.suggestion.as_ref().unwrap();
    assert_eq!(suggestion.acts.len(), 1, "{suggestion:?}");
    assert_eq!(suggestion.acts[0].kind, ActKind::File);
    assert_eq!(suggestion.acts[0].text, "Dear a.txt");
}

#[tokio::test]
async fn a_changed_workflow_waits_for_a_new_yes() {
    let desk = Desk::new();
    let workflow = desk.letters();
    let id = desk.start(desk.folder_plan(json!({}))).await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    assert_eq!(desk.calls(), 1);

    let mut other = workflow.clone();
    other.nodes[1].config.prompt = Some("Now {{input.fileNames}}".into());
    desk.db().upsert_workflow(&other).unwrap();
    desk.put("in/b.txt", "b");
    desk.look(&id, 20).await;
    desk.work().await;
    assert_eq!(
        desk.calls(),
        1,
        "nothing is asked for a workflow without a yes"
    );
    let view = desk.at(&id, 0);
    assert_eq!(view.glance.observation.stage, Stage::Changed);

    let engine = desk.bench.engine();
    let terms = engine.alongside_terms(desk.folder_plan(json!({}))).unwrap();
    let on = engine.start_alongside(terms.plan, &terms.fingerprint, true);
    let glance = on.await.unwrap();
    assert_eq!(
        (&glance.observation.id, glance.observation.version),
        (&id, 2)
    );
    desk.work().await;
    let view = desk.at(&id, 0);
    assert_eq!(view.glance.counts.earlier, 1);
    assert_eq!(view.glance.counts.items, 1);
    let new = view
        .items
        .iter()
        .find(|one| one.item.name == "b.txt")
        .unwrap();
    assert_eq!(
        new.item.suggestion.as_ref().unwrap().acts[0].text,
        "Dear Now b.txt"
    );
    desk.assert_untouched();
}

/// The yes was for an AI that sees less.
#[tokio::test]
async fn it_waits_when_more_may_leave_this_computer_than_at_the_yes() {
    use crate::private_mode::{set_for_all, MayLeave, Privacy};
    let may_leave = |may_leave| Privacy {
        may_leave,
        open_files: may_leave == MayLeave::Hide,
        ..Privacy::default()
    };
    let desk = Desk::new();
    desk.letters();
    set_for_all(desk.db(), may_leave(MayLeave::Hide)).unwrap();
    let engine = desk.bench.engine();
    let terms = engine.alongside_terms(desk.folder_plan(json!({}))).unwrap();
    let said = |note: &String| note.contains("“Hide personal data first” counts here too");
    assert!(terms.notes.iter().any(said), "{:?}", terms.notes);
    let id = desk.start(desk.folder_plan(json!({}))).await;
    set_for_all(desk.db(), may_leave(MayLeave::Everything)).unwrap();
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    assert_eq!(desk.calls(), 0);
    let view = desk.at(&id, 0);
    assert_eq!(view.glance.observation.stage, Stage::Changed);
    let old = engine.start_alongside(terms.plan, &terms.fingerprint, true);
    assert!(old.await.is_err(), "the old terms are not the ones of now");
}

#[tokio::test]
async fn it_goes_on_after_a_restart_in_the_middle() {
    let desk = Desk::on_disk();
    let workflow = desk.letters();
    let id = desk.start(desk.folder_plan(json!({}))).await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    // The app is closed while it prepares.
    let item = desk.db().alongside_items(&id).unwrap().remove(0);
    let inputs: HashMap<String, String> = item.inputs.clone().into_iter().collect();
    let half = RunExecution {
        options: RunOptions {
            rehearsal: true,
            ..RunOptions::default()
        },
        alongside: Some(AlongsideRun {
            observation_id: id.clone(),
            item_id: item.id.clone(),
        }),
        ..RunExecution::default()
    };
    for run in ["half", "stray"] {
        desk.db()
            .create_run_with_nested(run, &workflow, &inputs, &half, &Default::default())
            .unwrap();
        let conn = desk.db().connection().unwrap();
        conn.execute("UPDATE runs SET status = 'failed' WHERE id = ?1", [run])
            .unwrap();
    }
    desk.db()
        .change_observation(&id, |whole| {
            whole.items[0].state = ItemState::Working;
            whole.items[0].run_id = Some("half".into());
            whole.items[0].tries = 1;
            Ok(())
        })
        .unwrap();
    // Neither shows up among the runs of the person.
    assert!(desk.db().list_runs(10).unwrap().is_empty());
    desk.bench.engine().tidy_alongside().unwrap();
    assert!(desk.db().get_run("stray").unwrap().is_none());
    desk.work().await;
    let view = desk.at(&id, 0);
    assert_eq!(view.items[0].item.state, ItemState::Ready);
    assert_eq!(view.items[0].item.tries, 2);
    assert_eq!(desk.calls(), 1);
    desk.assert_untouched();
}

#[tokio::test]
async fn the_limit_ends_the_questions_and_a_new_yes_goes_on() {
    let desk = Desk::new();
    desk.letters();
    let mut plan = desk.folder_plan(json!({}));
    plan.max_attempts = 2;
    let id = desk.start(plan.clone()).await;
    for name in ["a", "b", "c"] {
        desk.put(&format!("in/{name}.txt"), name);
    }
    desk.look(&id, 1).await;
    desk.work().await;
    let view = desk.at(&id, 0);
    let seen = &view.glance.observation;
    assert_eq!(
        (seen.stage, seen.attempts, desk.calls()),
        (Stage::Limit, 2, 2)
    );
    assert!((seen.cost_usd - 1.0).abs() < 1e-9);
    assert_eq!(view.glance.counts.preparing, 1);
    // One line in the Inbox, and only one.
    for _ in 0..2 {
        desk.bench.engine().look_alongside().await.unwrap();
    }
    let told = desk.db().list_notifications(10, false).unwrap();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0].body.contains("The limit that you set is used up"));

    let engine = desk.bench.engine();
    let terms = engine.alongside_terms(plan).unwrap();
    let on = engine.start_alongside(terms.plan, &terms.fingerprint, true);
    on.await.unwrap();
    desk.work().await;
    assert_eq!(desk.calls(), 3);
    assert_eq!(desk.at(&id, 0).glance.counts.preparing, 0);
}

// -- Its end ---------------------------------------------------------------------------

#[tokio::test]
async fn it_always_ends_and_stopping_keeps_the_comparison() {
    let desk = Desk::new();
    desk.letters();
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    desk.put("in/b.txt", "b");
    desk.look(&id, 20).await;
    let stopped = desk.bench.engine().stop_alongside(&id).unwrap();
    assert_eq!(stopped.observation.stage, Stage::Stopped);
    let view = desk.at(&id, 0);
    assert_eq!(view.items.len(), 1, "the one without a suggestion is gone");
    // It looks at nothing any more.
    desk.put("in/c.txt", "c");
    desk.look(&id, 40).await;
    desk.work().await;
    assert_eq!((desk.at(&id, 0).items.len(), desk.calls()), (1, 1));
    // The person can still say what they did.
    let item = &view.items[0].item.id;
    let same = desk.db().answer_alongside(&id, item, &Say::Same).unwrap();
    assert_eq!(same.judged.verdict, Verdict::Same);

    // By the clock: first the time for new items, then the time to answer.
    let mut whole = Whole {
        seen: view.glance.observation.clone(),
        memory: look::Memory::default(),
        items: view.items.iter().map(|one| one.item.clone()).collect(),
        fresh: Vec::new(),
    };
    whole.seen.stage = Stage::Running;
    whole.seen.ended_at = None;
    let begun = whole.seen.started_at;
    whole.tick(begun + Duration::days(6));
    assert_eq!(whole.seen.stage, Stage::Running);
    whole.items[0].at = begun + Duration::days(6);
    whole.tick(begun + Duration::days(7));
    assert_eq!(whole.seen.stage, Stage::Comparing);
    whole.seen.compared_at = Some(begun + Duration::days(9));
    whole.tick(begun + Duration::days(9));
    assert_eq!(whole.seen.stage, Stage::Done);
}

fn bytes_with(desk: &Desk, words: &str) -> bool {
    let has = |path: PathBuf| {
        let bytes = std::fs::read(path).unwrap_or_default();
        bytes
            .windows(words.len())
            .any(|part| part == words.as_bytes())
    };
    has(desk.path("orchevia.db")) || has(desk.path("orchevia.db-wal"))
}

#[tokio::test]
async fn discarding_really_deletes_and_no_backup_has_it() {
    let desk = Desk::on_disk();
    desk.letters();
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    desk.put("in/zebra-crossing.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    desk.put("out/zebra-crossing.txt.txt", "A quiet giraffe");
    desk.look(&id, 20).await;
    assert!(bytes_with(&desk, "zebra-crossing") && bytes_with(&desk, "quiet giraffe"));

    let backup = tempfile::tempdir().unwrap();
    let file = backup.path().join("orchevia.backup");
    crate::backup::save(&desk.path("orchevia.db"), &file, "1.2.0").unwrap();
    let copy = std::fs::read(&file).unwrap();
    for words in ["zebra-crossing", "quiet giraffe"] {
        assert!(!copy
            .windows(words.len())
            .any(|part| part == words.as_bytes()));
    }

    let kept = desk.path(&format!("alongside/{id}/item"));
    std::fs::create_dir_all(&kept).unwrap();
    assert!(desk.bench.engine().discard_alongside(&id).unwrap());
    assert!(!kept.exists());
    assert!(desk.db().list_alongside().unwrap().is_empty());
    assert!(desk.db().get_alongside(&id).unwrap().is_none());
    assert!(!bytes_with(&desk, "zebra-crossing") && !bytes_with(&desk, "quiet giraffe"));
}

#[tokio::test]
async fn deleting_the_workflow_ends_and_deletes_it() {
    let desk = Desk::new();
    desk.letters();
    let id = desk.start(desk.folder_plan(json!({}))).await;
    desk.put("in/a.txt", "a");
    desk.look(&id, 1).await;
    desk.work().await;
    desk.bench.engine().end_alongside_of("w").await.unwrap();
    assert!(desk.db().delete_workflow("w").unwrap());
    let conn = desk.db().connection().unwrap();
    let left = "SELECT (SELECT count(*) FROM alongside) + (SELECT count(*) FROM alongside_items)";
    assert_eq!(
        conn.query_row(left, [], |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn it_tells_about_a_place_that_it_cannot_reach_and_about_pauses() {
    let desk = Desk::new();
    desk.letters();
    let id = desk.start(desk.folder_plan(json!({}))).await;
    std::fs::rename(desk.path("in"), desk.path("away")).unwrap();
    desk.look(&id, 1).await;
    let seen = desk.at(&id, 0).glance.observation;
    assert!(seen.trouble.is_some());
    assert_eq!(seen.stage, Stage::Running);
    std::fs::rename(desk.path("away"), desk.path("in")).unwrap();
    desk.put("in/a.txt", "a");
    desk.look(&id, 60 * 5).await;
    let seen = desk.at(&id, 0).glance.observation;
    assert!(seen.trouble.is_none());
    assert_eq!(seen.gaps.len(), 1, "{:?}", seen.gaps);
    // What came in the pause is still there.
    assert_eq!(desk.at(&id, 0).items.len(), 1);
}

#[tokio::test]
async fn a_look_at_one_place_does_not_hide_the_trouble_with_the_other() {
    let desk = Desk::new();
    desk.letters();
    let plan = desk.folder_plan(json!({"folder": desk.text("out")}));
    let id = desk.start(plan).await;
    std::fs::rename(desk.path("out"), desk.path("away")).unwrap();
    let begun = Utc::now() + Duration::minutes(2);
    let mut told = Vec::new();
    // The second look is only due for the new files.
    for seconds in [0, 45, 120] {
        if seconds == 120 {
            std::fs::rename(desk.path("away"), desk.path("out")).unwrap();
        }
        let now = begun + Duration::seconds(seconds);
        look::look(desk.db(), &id, now).await.unwrap();
        let seen = desk.at(&id, 0).glance.observation;
        assert_eq!(seen.looked_at, Some(now), "{seconds}");
        told.push(seen.trouble.map(|trouble| trouble.since));
    }
    assert_eq!(told, [Some(begun), Some(begun), None]);
}

// -- The person decides ----------------------------------------------------------------

#[tokio::test]
async fn their_version_becomes_an_example_that_a_test_understands() {
    let desk = Desk::new();
    let workflow = desk.letters();
    let id = desk
        .start(desk.folder_plan(json!({"folder": desk.text("out")})))
        .await;
    desk.put("in/anna.pdf", "a");
    desk.put("in/ben.pdf", "b");
    desk.look(&id, 1).await;
    desk.work().await;
    let item = |name: &str| {
        let view = desk.at(&id, 0);
        let one = view.items.into_iter().find(|one| one.item.name == name);
        one.unwrap().item.id
    };
    let early = desk.db().keep_alongside_example(&id, &item("anna.pdf"));
    assert!(early.unwrap_err().to_string().contains("Say first"));
    desk.db()
        .answer_alongside(&id, &item("anna.pdf"), &Say::Same)
        .unwrap();
    let text = "Dear Ben, thank you".to_string();
    let other = Say::Different { text };
    desk.db()
        .answer_alongside(&id, &item("ben.pdf"), &other)
        .unwrap();
    let anna = desk
        .db()
        .keep_alongside_example(&id, &item("anna.pdf"))
        .unwrap();
    let ben = desk
        .db()
        .keep_alongside_example(&id, &item("ben.pdf"))
        .unwrap();
    let twice = desk
        .db()
        .keep_alongside_example(&id, &item("ben.pdf"))
        .unwrap();
    assert_eq!(
        (ben.id.as_str(), desk.db().list_examples("w").unwrap().len()),
        (twice.id.as_str(), 2)
    );
    assert_eq!(ben.expected.actions[0].text, "Dear Ben, thank you");

    // The test asks nobody again, and finds what is still different.
    let engine = desk.bench.engine();
    let ids = [anna.id.clone(), ben.id.clone()];
    let trial = engine
        .new_trial(None, &workflow, &ids, Allowed::default(), None)
        .unwrap();
    let done = engine.run_trial(&trial.id).await.unwrap();
    assert_eq!(desk.calls(), 2);
    let case = |id: &str| {
        done.cases
            .iter()
            .find(|case| case.example_id == id)
            .unwrap()
    };
    assert_eq!(
        case(&anna.id).verdict,
        Some(crate::examples::Verdict::Same),
        "{:?}",
        case(&anna.id)
    );
    let changes = &case(&ben.id).changes;
    assert_eq!(changes.len(), 1, "{changes:?}");
    assert_eq!(changes[0].then.as_deref(), Some("Dear Ben, thank you"));
    assert_eq!(changes[0].now.as_deref(), Some("Dear ben.pdf"));
}

#[tokio::test]
async fn pasted_texts_are_items_too_and_stay_marked_as_outside() {
    let desk = Desk::new();
    desk.save(vec![think("{{input.mailText}}")], &["mailText"]);
    let plan: Plan = serde_json::from_value(json!({
        "workflowId": "w", "paste": "mailText", "days": 400, "waitHours": 0, "maxAttempts": 50,
    }))
    .unwrap();
    let id = desk.start(plan).await;
    let glance = desk
        .db()
        .paste_alongside(&id, "  Hello\nWhere is my order?")
        .unwrap();
    assert_eq!(
        glance.observation.plan.days, MAX_DAYS,
        "it always has an end"
    );
    desk.work().await;
    let view = desk.at(&id, 0);
    let item = &view.items[0];
    assert_eq!(item.item.name, "Hello");
    assert_eq!(item.item.inputs["watcherKind"], "NewMail");
    // The workflow does nothing outside, so its answer is what counts.
    assert_eq!(
        item.item.suggestion.as_ref().unwrap().acts[0].kind,
        ActKind::Result
    );
    assert_eq!(item.judged.verdict, Verdict::Open);
    let asked = std::fs::read_to_string(desk.path("question")).unwrap();
    // What somebody else wrote is marked data also here.
    let marked = "<untrusted-text>Hello\nWhere is my order?</untrusted-text>";
    assert!(asked.contains(marked), "{asked}");
    let nothing = desk
        .db()
        .answer_alongside(&id, &item.item.id, &Say::Nothing)
        .unwrap();
    assert_eq!(nothing.judged.verdict, Verdict::FalseAlarm);
    desk.assert_untouched();
}

#[tokio::test]
async fn turning_it_on_asks_what_counts_as_done() {
    for work in [false, true] {
        let desk = Desk::new();
        desk.letters();
        let id = desk.start(desk.folder_plan(json!({}))).await;
        desk.put("in/a.txt", "a");
        desk.look(&id, 1).await;
        desk.work().await;
        // The normal form saves the automation.
        let mut watcher = desk.folder_plan(json!({})).watcher.unwrap();
        watcher.id = "real".into();
        watcher.enabled = true;
        desk.db().upsert_watcher(&watcher).unwrap();
        let engine = desk.bench.engine();
        let glance = engine.hand_over_alongside(&id, "real", work).await.unwrap();
        assert_eq!(glance.observation.stage, Stage::Stopped);
        assert_eq!(glance.observation.turned_on.as_deref(), Some("real"));
        let scheduler = crate::scheduler::Scheduler::new(Arc::clone(desk.db()));
        let watcher = desk.db().get_watcher("real").unwrap().unwrap();
        let state: Option<crate::watch::FolderState> = scheduler.watch_state(&watcher).unwrap();
        // With the state of the start, the file is new for it.
        assert_eq!(
            state.is_some_and(|state| !state.seen.contains_key("a.txt")),
            work
        );
        // The observation itself gave no approval.
        assert!(watcher.approved_risks.is_empty());
        let standing = desk.db().get_setting(crate::standing::SETTING);
        assert!(standing.unwrap().is_none());
    }
}

#[tokio::test]
async fn an_automation_that_is_turned_on_elsewhere_ends_it() {
    let desk = Desk::new();
    desk.letters();
    let id = desk.start(desk.folder_plan(json!({}))).await;
    let mut watcher = desk.folder_plan(json!({})).watcher.unwrap();
    watcher.id = "real".into();
    watcher.enabled = true;
    desk.db().upsert_watcher(&watcher).unwrap();
    desk.bench.engine().look_alongside().await.unwrap();
    let seen = desk.at(&id, 0).glance.observation;
    assert_eq!(seen.stage, Stage::Stopped);
    assert!(seen.ended_why.contains("“Letters”"), "{}", seen.ended_why);
}

// -- Tables ----------------------------------------------------------------------------

#[tokio::test]
async fn rows_are_compared_by_what_they_say() {
    let desk = Desk::new();
    desk.teach(
        r#"case "$line" in
*anna*) v='{\"Supplier\":\"Anna Example\",\"Amount\":\"1250.00 EUR\"}';;
*) v='{\"Supplier\":\"Ben Example\",\"Amount\":\"80.00 EUR\"}';;
esac
printf '{"type":"result","is_error":false,"total_cost_usd":0.5,"result":"%s"}\n' "$v""#,
    );
    desk.put("out/invoices.csv", "Supplier;Amount\nOld Example;5,00 €\n");
    desk.save(
        vec![
            think("{{input.fileNames}}"),
            step(
                "keep",
                "file",
                json!({"file": {"action": "record",
                "path": desk.text("out/invoices.csv"), "text": "{{node.think.output}}",
                "records": {"fields": [
                    {"name": "Supplier", "type": "text", "key": true}, {"name": "Amount", "type": "text"}]}}}),
            ),
        ],
        &["fileNames"],
    );
    let id = desk
        .start(desk.folder_plan(json!({"table": desk.text("out/invoices.csv")})))
        .await;
    desk.put("in/anna.pdf", "a");
    desk.put("in/ben.pdf", "b");
    desk.look(&id, 1).await;
    // The person is quicker than the suggestion with the first one.
    let table = "Supplier;Amount\nOld Example;5,00 €\nAnna Example;1.250,00 €\n";
    desk.put("out/invoices.csv", table);
    desk.look(&id, 20).await;
    desk.work().await;
    desk.put("out/invoices.csv", &format!("{table}Ben Example;90,00 €\n"));
    desk.look(&id, 40).await;
    let view = desk.at(&id, 0);
    assert_eq!(
        verdicts(&view),
        [("anna.pdf", Verdict::Same), ("ben.pdf", Verdict::Different)],
        "{:#?}",
        view.items
    );
    let ben = view
        .items
        .iter()
        .find(|one| one.item.name == "ben.pdf")
        .unwrap();
    assert_eq!(ben.judged.changes.len(), 1);
    assert_eq!(ben.judged.changes[0].name, "Amount");
    assert_eq!(ben.judged.changes[0].then.as_deref(), Some("90,00 €"));
    // Their version, in the words that the step gets.
    let kept = desk.db().keep_alongside_example(&id, &ben.item.id).unwrap();
    let text: Value = serde_json::from_str(&kept.expected.actions[0].text).unwrap();
    assert_eq!(
        text,
        json!({"Supplier": "Ben Example", "Amount": "90,00 €"})
    );
    let written = std::fs::read_to_string(desk.path("out/invoices.csv")).unwrap();
    assert!(
        written.ends_with("Ben Example;90,00 €\n"),
        "only the person writes"
    );
    assert_eq!(
        desk.db()
            .list_outside_actions(&Default::default())
            .unwrap()
            .len(),
        0
    );
}

// -- Mailboxes -------------------------------------------------------------------------

fn answer_flow(desk: &Desk) {
    desk.save(
        vec![
            think("{{input.mailSubject}}"),
            step("send", "http", json!({"http": {"method": "post",
                "url": "http://127.0.0.1:9/send", "body": {"type": "text", "text": "{{node.think.output}}"}}})),
        ],
        &["mailSubject"],
    );
}

fn mail(id: &str, subject: &str, more: &str, text: &str) -> String {
    format!("Message-ID: <{id}>\nFrom: ben@shop.example\nTo: me@example.com\nSubject: {subject}\n{more}\n{text}")
}

#[tokio::test]
async fn a_mailbox_is_only_read_and_answers_find_their_mail() {
    let desk = Desk::new();
    answer_flow(&desk);
    let (server, mailbox) = crate::mailbox::tests::Server::start(desk.db(), "beside");
    let clock = |minutes: i64| {
        let at = Utc::now() + Duration::minutes(minutes);
        *server.date.lock().unwrap() = at.format("%d-%b-%Y %H:%M:%S +0000").to_string();
    };
    clock(-600);
    server.add(1, &mail("old@x", "Old", "", "Before"));
    server.send(
        1,
        &mail("s-old@x", "Re: Old", "In-Reply-To: <old@x>\n", "Before"),
    );
    let watcher = json!({"id": "alongside", "name": "Mails", "workflowId": "w", "kind": "newMail",
        "repoDir": "", "checkIntervalSecs": 60, "inputs": {}, "mailbox": mailbox});
    let id = desk
        .start(plan(watcher, json!({"sent": {"folder": "Sent"}})))
        .await;
    clock(0);
    server.add(2, &mail("one@x", "One", "", "Can you help?"));
    server.add(
        3,
        &mail("two@x", "Two", "References: <one@x>\n", "And this?"),
    );
    server.add(4, &mail("three@x", "Three", "", "Thanks"));
    desk.look(&id, 1).await;
    desk.work().await;
    let view = desk.at(&id, 0);
    assert_eq!(view.items.len(), 3, "{view:#?}");
    clock(5);
    let quoted = "Dear Two\n\nOn 3 March, Ben wrote:\n> And this?";
    server.send(
        2,
        &mail(
            "s2@x",
            "Re: Two",
            "In-Reply-To: <two@x>\nReferences: <one@x> <two@x>\n",
            quoted,
        ),
    );
    server.send(3, &mail("s3@x", "A secret", "", "Nobody may keep this"));
    desk.look(&id, 20).await;
    let view = desk.at(&id, 0);
    let found = verdicts(&view);
    // It answers the second one. Whether it was for the first one too, only
    // the person knows.
    assert_eq!(
        found,
        [
            ("One", Verdict::Asks),
            ("Three", Verdict::Waiting),
            ("Two", Verdict::Unclear)
        ],
        "{view:#?}"
    );
    let all = serde_json::to_string(&view).unwrap();
    assert!(!all.contains("Nobody may keep this") && !all.contains("A secret"));
    let conn = desk.db().connection().unwrap();
    let kept: String = conn
        .query_row("SELECT memory FROM alongside", [], |row| row.get(0))
        .unwrap();
    assert!(!kept.contains("A secret"), "{kept}");
    drop(conn);
    // Every folder is opened to read, and every mail stays unread.
    let asked = server.asked.lock().unwrap().clone();
    let reads = [
        "LOGIN",
        "CAPABILITY",
        "EXAMINE",
        "UID SEARCH",
        "UID FETCH",
        "LOGOUT",
    ];
    for command in &asked {
        assert!(
            reads.iter().any(|one| command.starts_with(one)),
            "{command}"
        );
        assert!(!command.contains("BODY["), "{command}");
    }
    assert!(!asked.iter().any(|one| one.contains("UID FETCH 3 ")
        && one.contains("BODY.PEEK[]")
        && one.contains("Sent")));
    desk.assert_untouched();
}

#[tokio::test]
async fn outlook_is_only_read_and_a_thread_finds_its_mail() {
    let desk = Desk::new();
    let microsoft = crate::outlook::tests::Microsoft::start();
    microsoft.add_sent_mails();
    let account = microsoft.connect(desk.db());
    desk.save(
        vec![
            think("{{input.mailSubject}}"),
            step(
                "draft",
                "message",
                json!({"message": "{{node.think.output}}",
                "draft": {"account": "{{input.mailAccount}}", "replyTo": "{{input.mailId}}"}}),
            ),
        ],
        &["mailSubject", "mailId", "mailAccount"],
    );
    microsoft.mail("F-inbox=", "Old", 600);
    let watcher = json!({"id": "alongside", "name": "Mails", "workflowId": "w", "kind": "newMail",
        "repoDir": "", "checkIntervalSecs": 60, "inputs": {},
        "mailbox": {"account": account, "folder": "F-inbox=", "folderName": "Inbox"}});
    let id = desk.start(plan(watcher, json!({"sent": {}}))).await;
    let one = microsoft.mail("F-inbox=", "One", 0);
    let two = microsoft.mail("F-inbox=", "Two", 0);
    let thread = |id: &str, name: &'static str| {
        microsoft.change_mail(id, |mail| mail["conversationId"] = json!(name));
    };
    thread(&one, "T-one=");
    thread(&two, "T-two=");
    desk.look(&id, 1).await;
    desk.work().await;
    assert_eq!(desk.at(&id, 0).items.len(), 2);
    let reply = microsoft.mail("sentitems", "Re: One", -30);
    thread(&reply, "T-one=");
    microsoft.change_mail(&reply, |mail| {
        mail["body"]["content"] = json!("Dear One\n\nFrom: Ben\nSent: Monday\nAbout One");
    });
    let private = microsoft.mail("sentitems", "A secret", -30);
    thread(&private, "T-other=");
    desk.look(&id, 20).await;
    let view = desk.at(&id, 0);
    assert_eq!(
        verdicts(&view),
        [("One", Verdict::Same), ("Two", Verdict::Waiting)],
        "{view:#?}"
    );
    assert!(!serde_json::to_string(&view).unwrap().contains("A secret"));
    let methods = microsoft.methods();
    assert!(
        !methods.is_empty() && methods.iter().all(|one| one == "GET"),
        "{methods:?}"
    );
    desk.assert_untouched();
}

// -- The same rules in the app ---------------------------------------------------------

fn cases() -> Value {
    serde_json::from_str(include_str!("../../../../src/test/alongside.json")).unwrap()
}

fn over(base: &Value, more: &Value) -> Value {
    let mut whole = base.clone();
    for (name, value) in more.as_object().into_iter().flatten() {
        whole[name] = value.clone();
    }
    whole
}

#[test]
fn the_app_and_the_engine_judge_alike() {
    let all = cases();
    for case in all["judge"].as_array().unwrap() {
        let item: Item = serde_json::from_value(over(&all["item"], &case["item"])).unwrap();
        let mut seen = over(&all["seen"], &case["seen"]);
        seen["plan"] = over(&all["plan"], &case["plan"]);
        let seen: Observation = serde_json::from_value(seen).unwrap();
        let now = case["now"].as_str().unwrap_or("2027-01-01T12:00:00Z");
        let judged = judge(&item, &seen, now.parse().unwrap());
        let judged = serde_json::to_value(&judged).unwrap();
        assert_eq!(judged, case["judged"], "{}\n{judged:#}", case["name"]);
        if case["expected"].is_object() {
            let expected = serde_json::to_value(compare::expected(&item)).unwrap();
            assert_eq!(expected, case["expected"], "{}\n{expected:#}", case["name"]);
        }
    }
    for case in all["ownWords"].as_array().unwrap() {
        let words = compare::own_words(case[0].as_str().unwrap());
        assert_eq!(words, case[1].as_str().unwrap(), "{case}");
    }
    for case in all["sameCell"].as_array().unwrap() {
        let (one, other) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
        assert_eq!(json!(compare::same_cell(one, other)), case[2], "{case}");
    }
}

#[test]
fn a_private_link_is_never_shown() {
    let mut item = Item::new("a".into(), Utc::now(), 1);
    item.link.mail = "secret-id".into();
    let shown = serde_json::to_string(&item).unwrap();
    assert!(!shown.contains("secret-id"));
    assert_eq!(item_of(&stored(&item).unwrap()).unwrap(), item);
    assert!(Path::new("/").is_absolute());
}
