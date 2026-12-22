use super::*;
use serde_json::json;

const SIMPLE: &str = r#"{
  "version": 1,
  "name": "Weekly notes",
  "nodes": [
    { "key": "start", "type": "start", "config": {} },
    { "key": "write", "type": "agent", "label": "Write", "role": "implementation",
      "profileName": "Their helper", "config": { "prompt": "Write notes" } },
    { "key": "check", "type": "command", "config": { "executable": "make", "args": ["check"], "workingDir": "./docs" } },
    { "key": "end", "type": "end", "config": {} }
  ],
  "edges": [
    { "from": "start", "to": "write" },
    { "from": "write", "to": "check" },
    { "from": "check", "to": "end" }
  ],
  "defaults": { "repoDir": "." }
}"#;

struct Setup {
    _dir: tempfile::TempDir,
    folder: String,
    db: SqliteDb,
}

fn setup() -> Setup {
    let dir = tempfile::tempdir().expect("folder");
    let real = crate::paths::real(dir.path()).expect("path");
    std::fs::create_dir_all(real.join(".orchevia/workflows")).expect("folders");
    let db = SqliteDb::open_in_memory().expect("database");
    let mine: AgentProfile = serde_json::from_value(json!({
        "id": "p1", "name": "My helper", "adapter": "claude", "role": "implementation"
    }))
    .expect("profile");
    db.upsert_agent_profile(&mine).expect("save");
    Setup {
        folder: real.display().to_string(),
        _dir: dir,
        db,
    }
}

impl Setup {
    fn path(&self, file: &str) -> PathBuf {
        path_of(Path::new(&self.folder), file)
    }
    fn write(&self, file: &str, text: &str) {
        std::fs::write(self.path(file), text).expect("write");
    }
    fn only(&self) -> ProjectFile {
        let mut files = list(&self.db, &self.folder).expect("list").files;
        assert_eq!(files.len(), 1, "{files:?}");
        files.remove(0)
    }
    /// What the app does with a reviewed file.
    fn import(&self, file: &str) -> Workflow {
        let content = read(&self.db, &self.folder, file).expect("read");
        let helpers = Helpers::of(&self.db).expect("helpers");
        let workflow = import_document(
            &content.text,
            None,
            &HashMap::new(),
            &helpers.profiles,
            &helpers.roles,
            "wf-1",
        )
        .expect("decode");
        self.db.upsert_workflow(&workflow).expect("save");
        link(&self.db, "wf-1", &self.folder, file, &content.stamp).expect("link");
        workflow
    }
    /// Read the preview, then save.
    fn save(&self, file: &str) -> Result<(), String> {
        let shown = preview_save(&self.db, "wf-1", &self.folder, file)?;
        save(&self.db, "wf-1", &self.folder, file, &shown.stamp)
    }
    fn rename(&self, name: &str) {
        let mut workflow = self.db.get_workflow("wf-1").unwrap().unwrap().definition;
        workflow.name = name.into();
        self.db.upsert_workflow(&workflow).expect("save");
    }
}

#[test]
fn a_file_goes_through_every_state() {
    let setup = setup();
    assert!(list(&setup.db, &setup.folder).unwrap().files.is_empty());
    setup.write("notes.json", SIMPLE);
    let file = setup.only();
    assert_eq!((file.state, file.workflow_id), (FileState::New, None));
    assert_eq!((file.name.as_str(), file.steps), ("Weekly notes", 2));
    assert!(file.risks.contains(&RiskCategory::ExternalTool));

    let workflow = setup.import("notes.json");
    let docs = Path::new(&setup.folder).join("docs");
    let docs = docs.to_string_lossy().into_owned();
    assert_eq!(
        workflow.defaults.unwrap().repo_dir.as_deref(),
        Some(setup.folder.as_str())
    );
    assert_eq!(workflow.nodes[2].config.working_dir, Some(docs));
    assert_eq!(
        workflow.nodes[1].config.agent_profile_id.as_deref(),
        Some("p1")
    );
    let file = setup.only();
    assert_eq!(file.state, FileState::Same);
    assert_eq!(file.workflow_id.as_deref(), Some("wf-1"));
    // The list names the content that it compared.
    assert_eq!(file.stamp, Some(hash(SIMPLE)));

    // Another layout is not a change, moving steps on the canvas neither.
    let compact = serde_json::from_str::<Value>(SIMPLE).unwrap().to_string();
    setup.write("notes.json", &compact);
    let mut moved = setup.db.get_workflow("wf-1").unwrap().unwrap().definition;
    moved.nodes[1].position.x = 900.0;
    setup.db.upsert_workflow(&moved).unwrap();
    assert_eq!(setup.only().state, FileState::Same);

    let newer = SIMPLE.replace("Weekly notes", "Team notes");
    setup.write("notes.json", &newer);
    assert_eq!(setup.only().state, FileState::FileChanged);
    setup.rename("My notes");
    assert_eq!(setup.only().state, FileState::BothChanged);
    // The same change on both sides. From here they are the same again.
    setup.rename("Team notes");
    assert_eq!(setup.only().state, FileState::Same);
    setup.rename("My notes");
    assert_eq!(setup.only().state, FileState::HereChanged);
    setup.save("notes.json").unwrap();
    assert_eq!(setup.only().state, FileState::Same);
}

#[test]
fn a_save_changes_only_what_changed() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.import("notes.json");
    // The first save brings the file in the fixed layout, and no more.
    setup.save("notes.json").unwrap();
    let first = std::fs::read_to_string(setup.path("notes.json")).unwrap();
    assert!(first.contains("Their helper") && !first.contains("My helper"));
    assert!(first.contains(r#""repoDir": ".""#) && first.contains(r#""workingDir": "./docs""#));
    assert!(!first.contains(&setup.folder) && first.ends_with("}\n"));
    setup.rename("Team notes");
    assert_eq!(setup.only().state, FileState::HereChanged);
    setup.save("notes.json").unwrap();
    let second = std::fs::read_to_string(setup.path("notes.json")).unwrap();
    assert_eq!(second, first.replace("Weekly notes", "Team notes"));
    assert_eq!(setup.only().state, FileState::Same);
    // Nothing is left behind.
    let names = std::fs::read_dir(setup.path("x").parent().unwrap()).unwrap();
    assert_eq!(names.count(), 1);
}

#[test]
fn a_save_never_replaces_what_somebody_else_wrote() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.import("notes.json");
    setup.rename("Mine");
    let theirs = SIMPLE.replace("Weekly notes", "Theirs");
    setup.write("notes.json", &theirs);
    let refused = setup.save("notes.json");
    assert_eq!(refused.unwrap_err(), CHANGED_IN_FOLDER);
    setup.write("other.json", &theirs);
    let refused = setup.save("other.json").unwrap_err();
    assert!(refused.contains("already in this folder"), "{refused}");
    for file in ["notes.json", "other.json"] {
        assert_eq!(
            std::fs::read_to_string(setup.path(file)).unwrap(),
            theirs,
            "{file}"
        );
    }
    // A new name moves the link.
    setup.save("mine.json").unwrap();
    let link = linked(&setup.db, "wf-1").unwrap().unwrap();
    assert_eq!(
        (link.folder, link.file),
        (setup.folder.clone(), "mine.json".into())
    );
    // A stamp names one content only.
    let old = read(&setup.db, &setup.folder, "mine.json").unwrap().stamp;
    setup.write("mine.json", &theirs);
    assert!(super::link(&setup.db, "wf-1", &setup.folder, "mine.json", &old).is_err());
}

#[test]
fn a_save_writes_only_what_the_preview_showed() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.import("notes.json");
    setup.rename("Mine");
    let shown = preview_save(&setup.db, "wf-1", &setup.folder, "notes.json").unwrap();
    // A connected browser saves something else before the click.
    setup.rename("Changed elsewhere");
    let refused = save(&setup.db, "wf-1", &setup.folder, "notes.json", &shown.stamp);
    assert!(refused.unwrap_err().contains("Read the new preview"));
    let text = || std::fs::read_to_string(setup.path("notes.json")).unwrap();
    assert_eq!(text(), SIMPLE);
    setup.save("notes.json").unwrap();
    assert!(text().contains("Changed elsewhere"));
}

#[test]
fn a_write_replaces_only_the_content_it_was_compared_with() {
    let setup = setup();
    let project = Path::new(&setup.folder);
    let write = |before| write_file(project, "a.json", "mine", before);
    let text = || std::fs::read_to_string(setup.path("a.json")).unwrap();
    // Somebody creates or changes the file in the last moment.
    setup.write("a.json", "theirs");
    assert_eq!(write(None).unwrap_err(), FILE_CHANGED);
    assert_eq!(write(Some("older")).unwrap_err(), FILE_CHANGED);
    assert_eq!(text(), "theirs");
    write(Some("theirs")).unwrap();
    assert_eq!(text(), "mine");
    std::fs::remove_file(setup.path("a.json")).unwrap();
    assert_eq!(write(Some("mine")).unwrap_err(), FILE_CHANGED);
    write(None).unwrap();
    let left = std::fs::read_dir(setup.path("a.json").parent().unwrap()).unwrap();
    assert_eq!((text().as_str(), left.count()), ("mine", 1));
}

#[test]
fn the_newer_version_is_taken_completely_or_not_at_all() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.import("notes.json");
    setup.rename("Mine");
    let mine = setup.db.get_workflow("wf-1").unwrap().unwrap();
    setup.write("notes.json", &SIMPLE.replace("Weekly notes", "Theirs"));
    let seen = read(&setup.db, &setup.folder, "notes.json").unwrap().stamp;
    let named = |id: &str, name: &str| Workflow {
        id: id.into(),
        name: name.into(),
        ..mine.definition.clone()
    };
    let (theirs, copy) = (named("wf-1", "Theirs"), named("wf-2", "Mine (copy)"));
    let folder = setup.folder.as_str();
    let take = |at, stamp: &str| {
        super::take(
            &setup.db,
            &theirs,
            at,
            Some(&copy),
            folder,
            "notes.json",
            stamp,
        )
    };
    let names = || {
        let mut names: Vec<_> = setup.db.list_workflows().unwrap();
        names.sort_by(|a, b| a.id.cmp(&b.id));
        names.into_iter().map(|w| w.name).collect::<Vec<_>>()
    };

    // The file changed again after the review.
    setup.write("notes.json", &SIMPLE.replace("Weekly notes", "Other"));
    assert_eq!(take(mine.updated_at, &seen).unwrap_err(), FILE_CHANGED);
    assert_eq!(names(), ["Mine"]);
    // The workflow changed: the copy that was saved first goes away again.
    let seen = read(&setup.db, &setup.folder, "notes.json").unwrap().stamp;
    let refused = take(mine.created_at - chrono::Duration::days(1), &seen);
    assert!(refused.unwrap_err().contains("A newer workflow was saved"));
    assert_eq!(names(), ["Mine"]);
    assert_eq!(setup.only().state, FileState::BothChanged);

    let taken = take(mine.updated_at, &seen).unwrap();
    assert_eq!(taken.stored.name, "Theirs");
    assert_eq!(taken.copy.unwrap().id, "wf-2");
    assert_eq!(names(), ["Theirs", "Mine (copy)"]);
    assert_eq!(setup.only().state, FileState::Same);
    // The version here stays in the history, also right after another edit.
    let kept = setup.db.list_workflow_versions("wf-1").unwrap();
    let last = setup.db.get_workflow_version("wf-1", kept[0].id).unwrap();
    assert_eq!(last.unwrap().definition.name, "Mine");
}

#[test]
fn a_first_save_creates_the_folder_and_warns_about_private_things() {
    let setup = setup();
    std::fs::remove_dir_all(Path::new(&setup.folder).join(".orchevia")).unwrap();
    let mut workflow = crate::workflow::sample_workflow();
    workflow.id = "wf-1".into();
    setup.db.upsert_workflow(&workflow).unwrap();
    let plain = preview_save(&setup.db, "wf-1", &setup.folder, "a.json").unwrap();
    assert!(plain.notes.is_empty(), "{:?}", plain.notes);
    assert!(!Path::new(&setup.folder).join(".orchevia").exists());
    let command = workflow
        .nodes
        .iter_mut()
        .find(|node| node.kind == NodeKind::Command)
        .unwrap();
    command.config.args = vec![
        format!("{}/data", setup.folder),
        format!("ghp_{}", "a1B2".repeat(9)),
    ];
    setup.db.upsert_workflow(&workflow).unwrap();
    let notes = preview_save(&setup.db, "wf-1", &setup.folder, "a.json")
        .unwrap()
        .notes;
    assert_eq!(notes.len(), 2, "{notes:?}");
    setup.save("a.json").unwrap();
    assert_eq!(setup.only().state, FileState::Same);
}

#[test]
fn nothing_outside_the_folder_is_read_or_written() {
    use crate::process::test_support::symlink;
    let setup = setup();
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("secret.json");
    std::fs::write(&secret, SIMPLE).unwrap();
    symlink(&secret, setup.path("linked.json")).unwrap();
    let file = setup.only();
    assert!(file.problem.unwrap().contains("not a regular file"));
    setup.write("notes.json", SIMPLE);
    setup.import("notes.json");
    assert!(setup.save("linked.json").is_err());
    for name in [
        "../x.json",
        "/tmp/x.json",
        "a/b.json",
        ".hidden.json",
        ".json",
        "notes.txt",
        "a\\b.json",
        "",
    ] {
        assert!(read(&setup.db, &setup.folder, name).is_err(), "{name}");
        assert!(setup.save(name).is_err(), "{name}");
    }
    // The folder itself may not lead away either.
    let other = tempfile::tempdir().unwrap();
    symlink(outside.path(), other.path().join(".orchevia")).unwrap();
    let other = other.path().to_str().unwrap();
    assert!(list(&setup.db, other).is_err());
    assert!(preview_save(&setup.db, "wf-1", other, "a.json").is_err());
    assert!(save(&setup.db, "wf-1", other, "a.json", "").is_err());
    assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 1);
    assert!(list(&setup.db, "relative").is_err());
}

#[test]
fn a_folder_that_leaves_the_project_stays_as_it_is() {
    let project = Path::new("/work/app");
    let folder = |path: &str, change: fn(&mut Value, &Path)| {
        let mut document = json!({"defaults": {"repoDir": path}, "nodes": []});
        change(&mut document, project);
        document["defaults"]["repoDir"]
            .as_str()
            .unwrap()
            .to_string()
    };
    for (file, here) in [(".", "/work/app"), ("./a/b", "/work/app/a/b")] {
        let found = folder(file, to_this_computer);
        assert_eq!(found, here.replace('/', std::path::MAIN_SEPARATOR_STR));
        assert_eq!(folder(here, to_any_computer), file);
    }
    for path in [
        "./../other",
        "../other",
        "~/x",
        "/etc",
        "/work/app/../x",
        "src",
    ] {
        assert_eq!(folder(path, to_this_computer), path);
        assert_eq!(folder(path, to_any_computer), path);
    }
}

#[test]
fn files_that_are_no_workflows_say_so() {
    let setup = setup();
    setup.write("a.json", "{");
    setup.write("b.json", "[]");
    setup.write("c.json", r#"{"nodes":[],"connections":{}}"#);
    setup.write("readme.md", "not listed");
    let files = list(&setup.db, &setup.folder).unwrap().files;
    assert_eq!(files.len(), 3);
    assert!(files[0].problem.as_ref().unwrap().contains("valid JSON"));
    assert!(files[1]
        .problem
        .as_ref()
        .unwrap()
        .contains("not an Orchevia"));
    assert!(files[2].problem.is_some());
}

#[test]
fn an_approval_is_for_one_content_of_one_file() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    let helpers = Helpers::of(&setup.db).unwrap();
    let open = |file: &str| {
        let (path, text) = open_to_run(&setup.path(file)).unwrap();
        FileRun::new(path, text, &helpers).unwrap()
    };
    let run = open("notes.json");
    // `.` is the project, not `.orchevia/workflows`.
    assert_eq!(
        run.workflow.defaults.as_ref().unwrap().repo_dir.as_deref(),
        Some(setup.folder.as_str())
    );
    assert!(!run.is_approved(&setup.db).unwrap());
    run.approve(&setup.db).unwrap();
    assert!(open("notes.json").is_approved(&setup.db).unwrap());
    setup.write("copy.json", SIMPLE);
    assert!(!open("copy.json").is_approved(&setup.db).unwrap());
    setup.write("notes.json", &SIMPLE.replace("make", "make2"));
    assert!(!open("notes.json").is_approved(&setup.db).unwrap());
    // Importing in the app is a review too.
    setup.import("notes.json");
    assert!(open("notes.json").is_approved(&setup.db).unwrap());
}

#[test]
fn a_file_that_is_only_run_is_not_one_of_the_workflows() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    let helpers = Helpers::of(&setup.db).unwrap();
    let (path, text) = open_to_run(&setup.path("notes.json")).unwrap();
    let run = FileRun::new(path, text, &helpers).unwrap();
    run.register(&setup.db).unwrap();
    run.register(&setup.db).unwrap();
    let id = run.workflow.id.clone();
    assert!(setup.db.list_workflows().unwrap().is_empty());
    assert!(setup.db.get_workflow(&id).unwrap().is_none());
    setup
        .db
        .create_run_with_workflow("r", &run.workflow, &HashMap::new())
        .unwrap();
    let known = setup.db.get_run_workflow("r").unwrap().unwrap();
    assert_eq!(known.name, "Weekly notes");
    setup
        .db
        .finish_run("r", crate::db::RunStatus::Succeeded)
        .unwrap();
    assert!(setup.db.workflow_file_path(&id).unwrap().is_some());
    setup.db.delete_run("r").unwrap();
    // Another command may just have read this file and start it now.
    assert!(setup.db.workflow_file_path(&id).unwrap().is_some());
    let long_ago = "UPDATE workflows SET updated_at = '2026-01-01T00:00:00+00:00'";
    let conn = setup.db.connection().unwrap();
    conn.execute(long_ago, []).unwrap();
    drop(conn);
    setup.db.clear_finished_runs().unwrap();
    assert!(setup.db.workflow_file_path(&id).unwrap().is_none());
}

fn runs(name: &str, file: &str) -> String {
    json!({"version": 1, "name": name,
        "nodes": [
            {"key": "start", "type": "start", "config": {}},
            {"key": "below", "type": "workflow", "label": "Look closer", "config": {"workflowId": file}},
            {"key": "end", "type": "end", "config": {}}
        ],
        "edges": [{"from": "start", "to": "below"}, {"from": "below", "to": "end"}]
    })
    .to_string()
}

impl Setup {
    fn import_as(&self, file: &str, id: &str) {
        let content = read(&self.db, &self.folder, file).expect("read");
        let helpers = Helpers::of(&self.db).expect("helpers");
        let mut workflow = import_document(
            &content.text,
            None,
            &HashMap::new(),
            &helpers.profiles,
            &helpers.roles,
            id,
        )
        .expect("decode");
        workflow.id = id.into();
        self.db.upsert_workflow(&workflow).expect("save");
        link(&self.db, id, &self.folder, file, &content.stamp).expect("link");
    }
    fn target(&self, id: &str) -> String {
        let workflow = self.db.get_workflow(id).unwrap().unwrap().definition;
        let target = crate::nested::steps(&workflow)
            .next()
            .unwrap()
            .1
            .to_string();
        target
    }
    fn states(&self) -> Vec<FileState> {
        let files = list(&self.db, &self.folder).unwrap().files;
        files.iter().map(|file| file.state).collect()
    }
}

#[test]
fn files_name_each_other_and_find_each_other_in_any_order() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.write("all.json", &runs("All", "./notes.json"));
    setup.import_as("all.json", "all");
    // The other one is not here yet: the step says which file to open.
    assert_eq!(setup.target("all"), "./notes.json");
    let all = setup.db.get_workflow("all").unwrap().unwrap().definition;
    let (_, issues) = crate::nested::check_saved(&setup.db, &all);
    assert_eq!(issues[0].code, "nested-workflow-missing");
    assert!(issues[0].message.contains("notes.json"), "{issues:?}");
    assert_eq!(setup.states(), [FileState::Same, FileState::New]);
    setup.import_as("notes.json", "notes");
    assert_eq!(setup.target("all"), "notes");
    assert_eq!(setup.states(), [FileState::Same, FileState::Same]);
    // Another computer opens them the other way round.
    let other = Setup {
        db: SqliteDb::open_in_memory().unwrap(),
        folder: setup.folder.clone(),
        _dir: tempfile::tempdir().unwrap(),
    };
    other.import_as("notes.json", "n2");
    other.import_as("all.json", "a2");
    assert_eq!(other.target("a2"), "n2");
    assert_eq!(other.states(), [FileState::Same, FileState::Same]);
}

#[test]
fn a_file_shows_what_the_workflows_it_runs_can_do() {
    let setup = setup();
    let push = json!({"version": 1, "name": "Publish",
        "nodes": [{"key": "push", "type": "command", "config": {"executable": "git", "args": ["push"]}}],
        "edges": []
    })
    .to_string();
    let of = |file: &str| {
        let files = list(&setup.db, &setup.folder).unwrap().files;
        let found = files.into_iter().find(|f| f.file == file).unwrap();
        (found.risks, found.missing_workflow)
    };
    let reads = vec![RiskCategory::ReadOnly];
    let publishes = vec![
        RiskCategory::ReadOnly,
        RiskCategory::LocalWrite,
        RiskCategory::RemoteWrite,
    ];
    setup.write("all.json", &runs("All", "./middle.json"));
    // Nobody can tell what a workflow that is not there does.
    assert_eq!(of("all.json"), (reads.clone(), true));
    setup.write("middle.json", &runs("Middle", "./publish.json"));
    assert_eq!(of("all.json"), (reads.clone(), true));
    setup.write("publish.json", "{");
    assert_eq!(of("all.json"), (reads.clone(), true));
    // Files beside it count, also through another one.
    setup.write("publish.json", &push);
    assert_eq!(of("all.json"), (publishes.clone(), false));
    // So do the workflows here that the files became.
    setup.import_as("publish.json", "publish");
    setup.import_as("middle.json", "middle");
    assert_eq!(of("all.json"), (publishes, false));
    // An id of another computer says nothing here, and a file may name itself.
    setup.write("other.json", &runs("Other", "wf-elsewhere"));
    assert_eq!(of("other.json"), (reads.clone(), true));
    setup.write("self.json", &runs("Self", "./self.json"));
    assert_eq!(of("self.json"), (reads, false));
}

#[test]
fn a_save_says_when_the_other_workflow_has_no_file() {
    let setup = setup();
    setup.write("notes.json", SIMPLE);
    setup.import_as("notes.json", "notes");
    std::fs::remove_file(setup.path("notes.json")).unwrap();
    setup
        .db
        .connection()
        .unwrap()
        .execute_batch("DELETE FROM workflow_files")
        .unwrap();
    let text = runs("All", "notes");
    let mut all =
        import_document(&text, None, &HashMap::new(), &[], &HashMap::new(), "all").unwrap();
    all.id = "all".into();
    setup.db.upsert_workflow(&all).unwrap();
    let shown = preview_save(&setup.db, "all", &setup.folder, "all.json").unwrap();
    let note = "“Look closer” runs “Weekly notes”, which is not in this folder";
    assert!(
        shown.notes.iter().any(|n| n.contains(note)),
        "{:?}",
        shown.notes
    );
    save(&setup.db, "all", &setup.folder, "all.json", &shown.stamp).unwrap();
    // Once that one has a file, the first file is out of date.
    let notes = preview_save(&setup.db, "notes", &setup.folder, "notes.json").unwrap();
    save(
        &setup.db,
        "notes",
        &setup.folder,
        "notes.json",
        &notes.stamp,
    )
    .unwrap();
    assert_eq!(setup.states(), [FileState::HereChanged, FileState::Same]);
    let shown = preview_save(&setup.db, "all", &setup.folder, "all.json").unwrap();
    assert!(shown.notes.is_empty() && shown.text.contains("\"./notes.json\""));
    save(&setup.db, "all", &setup.folder, "all.json", &shown.stamp).unwrap();
    assert_eq!(setup.states(), [FileState::Same, FileState::Same]);
}

#[test]
fn a_file_brings_those_that_it_runs_and_trust_is_for_all() {
    let setup = setup();
    let open = || {
        let helpers = Helpers::of(&setup.db).unwrap();
        let (path, text) = open_to_run(&setup.path("all.json")).unwrap();
        FileRun::new(path, text, &helpers)
    };
    setup.write("all.json", &runs("All", "./more.json"));
    let missing = open().unwrap_err();
    assert!(missing.contains("“Look closer” runs a file"), "{missing}");
    setup.write("more.json", &runs("More", "./notes.json"));
    setup.write("notes.json", SIMPLE);
    let run = open().unwrap();
    let names: Vec<_> = run.all().map(|r| r.workflow.name.as_str()).collect();
    assert_eq!(names, ["All", "More", "Weekly notes"]);
    run.approve(&setup.db).unwrap();
    run.register(&setup.db).unwrap();
    assert!(open().unwrap().is_approved(&setup.db).unwrap());
    let (tree, issues) = crate::nested::check_saved(&setup.db, &run.workflow);
    assert_eq!((tree.len(), issues.len()), (2, 0), "{issues:?}");
    // They are of no use to a workflow of the person.
    let mut mine = run.workflow.clone();
    mine.id = "mine".into();
    assert_eq!(crate::nested::check_saved(&setup.db, &mine).0.len(), 0);
    // A change of any of them asks again, with another code.
    setup.write("notes.json", &SIMPLE.replace("make", "make2"));
    let changed = open().unwrap();
    assert!(!changed.is_approved(&setup.db).unwrap());
    assert_ne!(changed.code(), run.code());
    // A loop ends, and the check before the run names it.
    setup.write("notes.json", &runs("Round", "./all.json"));
    let round = open().unwrap();
    assert_eq!(round.below.len(), 2);
    round.register(&setup.db).unwrap();
    let (_, issues) = crate::nested::check_saved(&setup.db, &round.workflow);
    assert_eq!(issues[0].code, "nested-workflow-loop");
    // Never a workflow of this computer: its content is not in the review.
    setup.write("notes.json", &runs("Local", "my-saved-one"));
    let local = open().unwrap_err();
    assert!(
        local.contains("“Look closer” runs a workflow that is not in a file beside"),
        "{local}"
    );
    // Only a plain name beside the file, never a path.
    for name in [
        "./../notes.json",
        "./.orchevia/x.json",
        "/etc/passwd",
        "../x.json",
    ] {
        assert_eq!(file_beside(name), None, "{name}");
    }
}
