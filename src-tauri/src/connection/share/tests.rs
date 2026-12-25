use super::super::{
    tests::relay::{connected, sample, Relay},
    Action,
};
use super::*;
use orchevia_core::db::NewNodeResult;

/// `src/test/shared-report.json` pins the format for the page that opens it,
/// which is part of the website.
#[derive(Deserialize)]
struct Fixture {
    id: String,
    key: String,
    iv: String,
    report: Content,
    data: String,
}
fn open(id: &str, key: &str, data: &str) -> Option<Value> {
    let key = UnboundKey::new(&AES_256_GCM, &B64.decode(key).unwrap()).unwrap();
    let mut bytes = B64.decode(data).unwrap();
    let (iv, content) = bytes.split_at_mut(12);
    let opened = LessSafeKey::new(key).open_in_place(
        Nonce::try_assume_unique_for_key(iv).unwrap(),
        Aad::from(format!("orchevia-share-v1.{id}")),
        content,
    );
    opened
        .ok()
        .map(|text| serde_json::from_slice(text).unwrap())
}
/// A finished run of a workflow with one step. Returns the result's id.
fn finished_run(db: &SqliteDb, run: &str, stdout: &str) -> i64 {
    let workflow = sample(db);
    db.create_run(run, &workflow.id, &Default::default())
        .unwrap();
    let step = &workflow.nodes[0].id;
    db.record_node_result(NewNodeResult {
        stdout,
        ..NewNodeResult::simple(run, step, "succeeded", Some(0), None)
    })
    .unwrap();
    db.finish_run(run, RunStatus::Succeeded).unwrap();
    db.list_node_results(run).unwrap()[0].id
}

#[test]
fn the_website_opens_what_this_computer_encrypts() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("../../../../src/test/shared-report.json")).unwrap();
    let key: [u8; 32] = B64.decode(&fixture.key).unwrap().try_into().unwrap();
    let iv: [u8; 12] = B64.decode(&fixture.iv).unwrap().try_into().unwrap();
    let data = fixture.report.seal(&key, iv, &fixture.id).unwrap();
    assert_eq!(data, fixture.data);
    let report = open(&fixture.id, &fixture.key, &data).unwrap();
    assert_eq!(report["title"], fixture.report.title);
    // The address and the report belong together.
    assert_eq!(open("another", &fixture.key, &data), None);
}

#[tokio::test]
async fn a_link_opens_exactly_the_report_and_can_be_deleted() {
    let (relay, db) = (Relay::start().await, SqliteDb::open_in_memory().unwrap());
    let connector = connected(&db).await;
    let text = "# Weekly\n\nPrivate numbers\n";
    let result = finished_run(&db, "run", text);
    let link = connector
        .share_report(&db, "run".into(), result, 7)
        .await
        .unwrap();
    let base = origin().unwrap();
    let (address, key) = link.url.split_once('#').unwrap();
    assert_eq!(address, format!("{base}/r/{}", link.id));
    assert_eq!((link.id.len(), key.len()), (22, 43));
    assert_eq!((link.expires_at - link.created_at) / 86_400_000, 7);
    // Neither the text nor the name of the workflow leaves unencrypted.
    let sent = &relay.reports()[&link.id];
    let opened = open(&link.id, key, sent).unwrap();
    assert_eq!(opened["text"], text);
    assert_eq!(opened["title"], link.title);
    assert!(opened["finishedAt"].as_str().unwrap().ends_with('Z'));

    // Every link has its own id and key.
    let other = connector
        .share_report(&db, "run".into(), result, 1)
        .await
        .unwrap();
    assert_ne!(other.id, link.id);
    assert_ne!(other.url.split_once('#').unwrap().1, key);
    let list = connector.shared_reports(&db).await.unwrap();
    assert_eq!((list.links.len(), list.issue), (2, None));

    connector
        .delete_shared_report(&db, link.id.clone())
        .await
        .unwrap();
    assert!(!relay.reports().contains_key(&link.id));
    let list = connector.shared_reports(&db).await.unwrap().links;
    assert_eq!(list[0].id, other.id);
    // An unreachable service keeps the link in the list, to try again.
    relay.refuse(DELETE, 503);
    assert!(connector.delete_shared_report(&db, other.id).await.is_err());
    assert_eq!(connector.shared_reports(&db).await.unwrap().links.len(), 1);
}

#[test]
fn a_run_that_stays_here_gets_no_link() {
    let db = SqliteDb::open_in_memory().unwrap();
    let mut workflow = sample(&db);
    workflow.limits = serde_json::from_value(json!({"privacy": {"mayLeave": "local"}})).unwrap();
    db.create_run_with_workflow("own", &workflow, &Default::default())
        .unwrap();
    let step = &workflow.nodes[0].id;
    db.record_node_result(NewNodeResult {
        stdout: "Private.",
        ..NewNodeResult::simple("own", step, "succeeded", Some(0), None)
    })
    .unwrap();
    db.finish_run("own", RunStatus::Succeeded).unwrap();
    let result = db.list_node_results("own").unwrap()[0].id;
    assert_eq!(Content::read(&db, "own", result).err(), Some(LOCAL.into()));
}

#[test]
fn a_shared_dry_run_says_that_it_is_one() {
    let db = SqliteDb::open_in_memory().unwrap();
    let workflow = sample(&db);
    let mut execution = orchevia_core::run_controls::RunExecution::default();
    execution.options.dry_run = true;
    db.create_run_with_execution("dry", &workflow, &Default::default(), &execution)
        .unwrap();
    let step = &workflow.nodes[0].id;
    db.record_node_result(NewNodeResult {
        stdout: "Published.",
        ..NewNodeResult::simple("dry", step, "succeeded", Some(0), None)
    })
    .unwrap();
    db.finish_run("dry", RunStatus::Succeeded).unwrap();
    let result = db.list_node_results("dry").unwrap()[0].id;
    let content = Content::read(&db, "dry", result).unwrap();
    assert!(content.text.starts_with("**Dry run."), "{}", content.text);
    assert!(content.text.ends_with("\n\nPublished."));
}

#[tokio::test]
async fn shares_only_a_finished_report_of_a_connected_computer() {
    let (relay, db) = (Relay::start().await, SqliteDb::open_in_memory().unwrap());
    let result = finished_run(&db, "run", "Done.");
    let share = |connector: Arc<Connector>, run: &'static str, result: i64, days: u32| {
        let db = &db;
        async move {
            let made = connector.share_report(db, run.into(), result, days).await;
            made.unwrap_err()
        }
    };
    let alone = Arc::new(Connector::default());
    assert_eq!(share(alone.clone(), "run", result, 7).await, CONNECT);
    let list = alone.shared_reports(&db).await.unwrap();
    assert_eq!(list.issue.as_deref(), Some(CONNECT));

    let connector = Arc::new(connected(&db).await);
    let days = share(connector.clone(), "run", result, 90).await;
    assert_eq!(days, "Choose 1, 7 or 30 days.");
    let missing = share(connector.clone(), "run", result + 1, 7).await;
    assert_eq!(missing, "This run has no report.");
    let blank = finished_run(&db, "blank", " \n");
    let empty = share(connector.clone(), "blank", blank, 7).await;
    assert_eq!(empty, "This run has no report.");
    let long = finished_run(&db, "long", &"x".repeat(150_000));
    assert_eq!(share(connector.clone(), "long", long, 7).await, TOO_LONG);
    let open = finished_run(&db, "open", "So far");
    db.finish_run("open", RunStatus::Paused).unwrap();
    let running = share(connector.clone(), "open", open, 7).await;
    assert_eq!(running, "Wait until the run has finished.");
    assert!(relay.take().is_empty());

    connector.act(&db, Action::Pause).await.unwrap();
    relay.take();
    assert_eq!(share(connector, "run", result, 7).await, OFFLINE);
    assert!(relay.take().is_empty());
}

#[tokio::test]
async fn says_why_the_service_made_no_link() {
    let (relay, db) = (Relay::start().await, SqliteDb::open_in_memory().unwrap());
    let connector = connected(&db).await;
    let result = finished_run(&db, "run", "Done.");
    // An older service knows neither the route nor requests of this size.
    for (status, reason) in [(404, NEWER), (413, NEWER), (409, FULL), (429, LIMITED)] {
        relay.refuse(CREATE, status);
        let made = connector.share_report(&db, "run".into(), result, 7).await;
        assert_eq!(made.unwrap_err(), reason);
        assert_eq!(relay.take(), [CREATE]);
    }
    // Without a clear answer the service may have the report. Take it back.
    relay.refuse(CREATE, 500);
    let made = connector.share_report(&db, "run".into(), result, 7).await;
    assert!(made.is_err());
    assert_eq!(relay.take(), [CREATE, DELETE]);
    assert!(connector
        .shared_reports(&db)
        .await
        .unwrap()
        .links
        .is_empty());
    // A full list needs no request.
    relay.recover();
    for _ in 0..MAX_SHARED_REPORTS {
        let made = connector.share_report(&db, "run".into(), result, 7).await;
        made.unwrap();
    }
    relay.take();
    let made = connector.share_report(&db, "run".into(), result, 7).await;
    assert_eq!(made.unwrap_err(), FULL);
    assert!(relay.take().is_empty());
}

#[tokio::test]
async fn disconnecting_forgets_the_links() {
    let (_relay, db) = (Relay::start().await, SqliteDb::open_in_memory().unwrap());
    let connector = connected(&db).await;
    let result = finished_run(&db, "run", "Done.");
    let made = connector.share_report(&db, "run".into(), result, 30).await;
    made.unwrap();
    connector.act(&db, Action::Disconnect).await.unwrap();
    let list = connector.shared_reports(&db).await.unwrap();
    assert!(list.links.is_empty());
    assert_eq!(list.issue.as_deref(), Some(CONNECT));
}
