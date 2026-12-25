//! A website export as a step of a real run, with a stand-in for the window.

use super::*;
use crate::db::RunStatus;
use crate::plain_steps_tests::{flow, step, Bench};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Once;

const ID: &str = "3f2504e0-4f89-11d3-9a0c-0305e82c33";
static OPENED: AtomicU32 = AtomicU32::new(0);

/// Answers by the name of the export.
struct Window;

struct Closes;

static CLOSED: AtomicU32 = AtomicU32::new(0);

impl Drop for Closes {
    fn drop(&mut self) {
        CLOSED.fetch_add(1, Ordering::SeqCst);
    }
}

impl Reader for Window {
    fn read(&self, export: WebsiteExport) -> Answer<'_> {
        Box::pin(async move {
            let reading = Reading {
                columns: vec!["Order".into(), "Note".into()],
                rows: vec![vec!["1".into(), "=1+1".into()]],
                pages: 1,
                notes: vec!["The list has new columns.".into()],
            };
            match export.name.as_str() {
                "Orders" => Ok(reading),
                "Signed out" => Err(Stop::new(
                    Why::SignIn,
                    "The website asks you to sign in again.",
                )),
                "Slow" => {
                    let _window = Closes;
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    Ok(reading)
                }
                "Shaky" if OPENED.fetch_add(1, Ordering::SeqCst) == 0 => {
                    Err(Stop::new(Why::Failed, "No network."))
                }
                "Shaky" => Ok(reading),
                "Long" => Ok(Reading {
                    rows: vec![vec!["x".repeat(1_000), String::new()]; 300],
                    ..reading
                }),
                other => panic!("nobody expects {other}"),
            }
        })
    }
}

fn bench(end: &str, name: &str) -> (Bench, Value) {
    static SET: Once = Once::new();
    SET.call_once(|| set_reader(Arc::new(Window)));
    let bench = Bench::new();
    let export = WebsiteExport {
        id: format!("{ID}{end}"),
        name: name.into(),
        ..super::tests::export()
    };
    bench.db.save_website_export(&export).unwrap();
    (bench, json!({"exportId": export.id, "name": name}))
}

fn last(bench: &Bench) -> Option<LastRead> {
    bench.db.website_exports().unwrap().remove(0).last
}

#[tokio::test]
async fn the_table_goes_to_the_next_step() {
    let (bench, website) = bench("01", "Orders");
    let wf = flow(
        "export",
        vec![
            step("get", "http", json!({ "website": website })),
            step(
                "pick",
                "data",
                json!({"data": {"source": "{{node.get.output}}", "read": "csv", "changes": [
                    {"op": "text", "template": "{{item.Order}}: {{item.Note}}"}
                ]}}),
            ),
        ],
    );
    assert_eq!(
        bench.run(&wf, "r", "", json!({})).await,
        RunStatus::Succeeded
    );
    let row = bench.row("r", "get");
    assert_eq!(row.stdout, "Order,Note\n1,=1+1");
    assert!(row.stderr.contains("new columns"));
    let about: Value = serde_json::from_str(&row.structured_json).unwrap();
    assert_eq!(about["website"]["rows"], 1);
    assert_eq!(bench.row("r", "pick").stdout, "1: =1+1");
    assert_eq!(last(&bench).map(|last| last.rows), Some(1));

    // It only reads: a rehearsal really does it, a dry run does not.
    let options = json!({"rehearsal": true});
    assert_eq!(
        bench.run(&wf, "practice", "", options).await,
        RunStatus::Succeeded
    );
    assert!(bench.row("practice", "get").stdout.starts_with("Order"));
    bench.run(&wf, "dry", "", json!({"dryRun": true})).await;
    assert!(!bench.row("dry", "get").stdout.starts_with("Order"));
}

#[tokio::test]
async fn what_was_read_comes_from_others() {
    let (_, website) = bench("02", "Orders");
    let wf = flow(
        "export",
        vec![step("get", "http", json!({ "website": website }))],
    );
    assert!(crate::trust::workflow_risks(&wf).contains(&crate::trust::RiskCategory::WebAccess));
    assert!(!crate::workflow::publishes(&wf.nodes[1]));
}

#[tokio::test]
async fn a_sign_in_says_where_to_go() {
    let (bench, website) = bench("03", "Signed out");
    let wf = flow(
        "export",
        vec![step("get", "http", json!({ "website": website }))],
    );
    assert_eq!(bench.run(&wf, "r", "", json!({})).await, RunStatus::Failed);
    let problem = bench.row("r", "get").error.unwrap();
    assert!(
        problem.contains("“Sign in again” for “Signed out”"),
        "{problem}"
    );
    let stopped = last(&bench).and_then(|last| last.stopped).unwrap();
    assert_eq!(stopped.why, Why::SignIn);
}

#[tokio::test]
async fn a_time_limit_and_cancel_close_the_window() {
    let (bench, website) = bench("04", "Slow");
    let config = json!({ "website": website, "timeoutSecs": 1 });
    let wf = flow("export", vec![step("get", "http", config)]);
    assert_eq!(bench.run(&wf, "r", "", json!({})).await, RunStatus::Failed);
    let problem = bench.row("r", "get").error.unwrap();
    assert!(problem.contains("not read within 1 second"), "{problem}");
    assert_eq!(CLOSED.load(Ordering::SeqCst), 1);

    let wf = flow(
        "export",
        vec![step("get", "http", json!({ "website": website }))],
    );
    let cancel = bench.cancel.clone();
    let stop = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        cancel.cancel("c");
    });
    assert_eq!(
        bench.run(&wf, "c", "", json!({})).await,
        RunStatus::Cancelled
    );
    stop.await.unwrap();
    assert_eq!(CLOSED.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn it_tries_again_when_the_step_says_so() {
    let (bench, website) = bench("05", "Shaky");
    let config = json!({ "website": website, "retry": {"maxAttempts": 2, "delayMs": 1} });
    let wf = flow("export", vec![step("get", "http", config)]);
    assert_eq!(
        bench.run(&wf, "r", "", json!({})).await,
        RunStatus::Succeeded
    );
}

#[tokio::test]
async fn a_table_that_is_too_long_is_never_cut() {
    let (bench, website) = bench("06", "Long");
    let wf = flow(
        "export",
        vec![step("get", "http", json!({ "website": website }))],
    );
    assert_eq!(bench.run(&wf, "r", "", json!({})).await, RunStatus::Failed);
    let row = bench.row("r", "get");
    assert!(row.error.unwrap().contains("too long for one step"));
    assert!(row.stdout.is_empty());
}

#[test]
fn an_export_of_another_computer_stops_the_run_before_it_starts() {
    let bench = Bench::new();
    let website = json!({"exportId": format!("{ID}07"), "name": "Orders"});
    let wf = flow(
        "export",
        vec![step("get", "http", json!({ "website": website }))],
    );
    bench.db.upsert_workflow(&wf).unwrap();
    let error = bench
        .engine()
        .start_run(&wf, "r", &std::collections::HashMap::new())
        .unwrap_err();
    assert!(error
        .to_string()
        .contains("“Orders” is not saved on this computer"));
}

#[test]
fn without_the_app_there_is_no_window() {
    let stop = or_no_window(None).err().unwrap();
    assert!(stop.message.contains("needs the open Orchevia app"));
}
