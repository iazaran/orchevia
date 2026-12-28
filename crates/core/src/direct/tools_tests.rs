use super::*;

fn files(access: FileAccess) -> (tempfile::TempDir, Files) {
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap();
    let files = Files {
        folder,
        access,
        protocol: Protocol::Messages,
        stop: Arc::default(),
        media: Arc::default(),
        shade: None,
        chosen: Vec::new(),
    };
    (dir, files)
}

fn ok(answer: Answer) -> String {
    answer.unwrap().text
}

#[test]
fn a_model_gets_only_the_tools_it_may_use() {
    let names = |files, web| {
        let toolbox = Toolbox::new(
            Some(PathBuf::from("/")),
            files,
            web,
            Protocol::Chat,
            &Arc::default(),
        );
        toolbox
            .list
            .iter()
            .map(|tool| tool.name.clone())
            .collect::<Vec<_>>()
    };
    assert!(names(FileAccess::None, None).is_empty());
    assert_eq!(names(FileAccess::Read, None), ["Read", "Glob", "Grep"]);
    assert_eq!(
        names(FileAccess::Write, Some(crate::services::Pages::All)),
        ["Read", "Glob", "Grep", "Write", "Edit", "WebFetch"]
    );
    // Without a folder there are no files.
    let toolbox = Toolbox::new(
        None,
        FileAccess::Write,
        None,
        Protocol::Chat,
        &Arc::default(),
    );
    assert!(toolbox.list.is_empty() && toolbox.folder().is_none());
}

#[test]
fn files_are_read_found_and_changed() {
    let (dir, files) = files(FileAccess::Write);
    let made = files
        .run(
            "Write",
            &json!({"file_path": "notes/a.md", "content": "one\ntwo\nthree\n"}),
        )
        .unwrap();
    assert!(made.created);
    let again = files
        .run("Write", &json!({"file_path": "b.txt", "content": "two"}))
        .unwrap();
    assert!(again.created);
    assert!(
        !files
            .run("Write", &json!({"file_path": "b.txt", "content": "two"}))
            .unwrap()
            .created
    );
    let part = ok(files.run(
        "Read",
        &json!({"file_path": "notes/a.md", "offset": 2, "limit": 1}),
    ));
    assert!(
        part.starts_with("two\n") && part.contains("offset 3"),
        "{part}"
    );
    assert_eq!(
        ok(files.run("Glob", &json!({"pattern": "*.md"}))),
        "notes/a.md"
    );
    assert_eq!(
        ok(files.run("Glob", &json!({"pattern": "**/*.{md,txt}"}))),
        "b.txt\nnotes/a.md"
    );
    assert_eq!(
        ok(files.run("Grep", &json!({"pattern": "^two$"}))),
        "b.txt:1: two\nnotes/a.md:2: two"
    );
    assert_eq!(
        ok(files.run("Grep", &json!({"pattern": "two", "glob": "*.md"}))),
        "notes/a.md:2: two"
    );
    let edit = |old: &str, new: &str| {
        files.run(
            "Edit",
            &json!({"file_path": "notes/a.md", "old_string": old, "new_string": new}),
        )
    };
    edit("two", "2").unwrap();
    assert!(edit("two", "2").unwrap_err().contains("not in the file"));
    assert!(edit("e", "E").unwrap_err().contains("3 times"));
    let text = std::fs::read_to_string(dir.path().join("notes/a.md")).unwrap();
    assert_eq!(text, "one\n2\nthree\n");
}

/// A model never sees `\\r`, so it cannot name it.
#[test]
fn a_file_with_lines_of_windows_keeps_them() {
    let (dir, files) = files(FileAccess::Write);
    let path = dir.path().join("a.txt");
    let edit = |before: &str, old: &str, new: &str| {
        std::fs::write(&path, before).unwrap();
        files
            .run(
                "Edit",
                &json!({"file_path": "a.txt", "old_string": old, "new_string": new}),
            )
            .map(|_| std::fs::read_to_string(&path).unwrap())
    };
    for (before, old, new, after) in [
        ("a\r\nb\r\nc\r\n", "a\nb", "x\ny", "x\r\ny\r\nc\r\n"),
        ("a\r\nb\r\n", "b", "b\nc", "a\r\nb\r\nc\r\n"),
        ("a\r\nb\r\n", "a\r\nb", "a\nb", "a\nb\r\n"),
        ("a\nb\n", "a\nb", "x\ny", "x\ny\n"),
        // Both kinds in one file: the text as it is said comes first.
        ("a\nb\r\nc\r\n", "a\nb", "x\ny", "x\ny\r\nc\r\n"),
        ("a\nb\r\nc\r\n", "b\nc", "x\ny", "a\nx\r\ny\r\n"),
    ] {
        assert_eq!(edit(before, old, new).unwrap(), after, "{before:?}");
    }
    assert!(edit("a\r\nb\r\n", "b\nz", "c")
        .unwrap_err()
        .contains("not in the file"));
    assert!(edit("a\r\na\r\n", "a", "b")
        .unwrap_err()
        .contains("2 times"));
}

#[test]
fn a_file_of_excel_or_windows_keeps_its_letters() {
    let (dir, files) = files(FileAccess::Read);
    std::fs::write(
        dir.path().join("old.csv"),
        b"Kunde;Ort\nM\xfcller;K\xf6ln\n",
    )
    .unwrap();
    let wide = "\u{feff}Kunde\nMüller\n".encode_utf16();
    let wide: Vec<u8> = wide.flat_map(u16::to_le_bytes).collect();
    std::fs::write(dir.path().join("wide.txt"), wide).unwrap();
    std::fs::write(dir.path().join("odd.bin"), b"a\0b\xff").unwrap();
    let read = |name: &str| files.run("Read", &json!({"file_path": name}));
    assert!(ok(read("old.csv")).contains("Müller;Köln"));
    assert!(ok(read("wide.txt")).contains("Müller"));
    assert!(read("odd.bin").unwrap_err().contains("no text"));
    assert_eq!(
        ok(files.run("Grep", &json!({"pattern": "Köln"}))),
        "old.csv:2: Müller;Köln"
    );
}

#[test]
fn reading_only_changes_nothing() {
    let (dir, files) = files(FileAccess::Read);
    std::fs::write(dir.path().join("a.txt"), "x").unwrap();
    let write = files.run("Write", &json!({"file_path": "a.txt", "content": "y"}));
    assert!(write.unwrap_err().contains("may not change"));
    assert_eq!(ok(files.run("Read", &json!({"file_path": "a.txt"}))), "x\n");
}

#[test]
fn nothing_outside_of_the_folder_can_be_reached() {
    let (_dir, files) = files(FileAccess::Write);
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.txt"), "s").unwrap();
    let far = outside.path().join("secret.txt");
    for path in [
        "../x",
        "a/../../x",
        "/etc/hostname",
        far.to_str().unwrap(),
        "",
        ".",
    ] {
        assert!(
            files.run("Read", &json!({"file_path": path})).is_err(),
            "{path}"
        );
        let write = files.run("Write", &json!({"file_path": path, "content": "x"}));
        assert!(write.is_err(), "{path}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.path(), files.folder.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("new"), files.folder.join("gone")).unwrap();
        for path in ["link/secret.txt", "link/made.txt", "gone"] {
            let write = files.run("Write", &json!({"file_path": path, "content": "x"}));
            assert!(write.is_err(), "{path}");
        }
        assert_eq!(
            ok(files.run("Glob", &json!({"pattern": "*"}))),
            "No file has such a name."
        );
        assert!(!outside.path().join("new").exists());
    }
    // An absolute path into the folder is fine.
    let own = files.folder.join("own.txt");
    files
        .run("Write", &json!({"file_path": own, "content": "x"}))
        .unwrap();
}

#[test]
fn files_with_keys_stay_private() {
    let (dir, files) = files(FileAccess::Write);
    for name in [".env", ".env.local", "prod.env", "server.pem", "id_rsa"] {
        std::fs::write(dir.path().join(name), "KEY=1").unwrap();
        assert!(
            files.run("Read", &json!({"file_path": name})).is_err(),
            "{name}"
        );
    }
    std::fs::write(dir.path().join(".env.example"), "KEY=").unwrap();
    assert!(files
        .run("Read", &json!({"file_path": ".env.example"}))
        .is_ok());
    assert_eq!(
        ok(files.run("Grep", &json!({"pattern": "KEY"}))),
        ".env.example:1: KEY="
    );
    assert!(files
        .run(
            "Write",
            &json!({"file_path": ".git/hooks/pre-commit", "content": "x"})
        )
        .is_err());
}

#[cfg(unix)]
#[test]
fn a_file_with_a_second_name_is_left_alone() {
    let (dir, files) = files(FileAccess::Write);
    std::fs::write(dir.path().join(".env"), "KEY=1").unwrap();
    std::fs::hard_link(dir.path().join(".env"), dir.path().join("notes.txt")).unwrap();
    let read = files.run("Read", &json!({"file_path": "notes.txt"}));
    assert!(read.unwrap_err().contains("second name"));
    assert_eq!(
        ok(files.run("Grep", &json!({"pattern": "KEY"}))),
        "Nothing matches."
    );
    let write = files.run("Write", &json!({"file_path": "notes.txt", "content": "x"}));
    assert!(write.is_err());
    let edit = json!({"file_path": "notes.txt", "old_string": "1", "new_string": "2"});
    assert!(files.run("Edit", &edit).is_err());
    let kept = std::fs::read_to_string(dir.path().join(".env")).unwrap();
    assert_eq!(kept, "KEY=1");
}

/// Another program can change the folder between the look and the opening.
#[cfg(unix)]
#[test]
fn what_is_open_is_checked_and_not_only_its_name() {
    let (dir, files) = files(FileAccess::Write);
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("a.txt"), "secret").unwrap();
    std::fs::create_dir(dir.path().join("out")).unwrap();
    std::fs::write(dir.path().join("out/a.txt"), "mine").unwrap();
    let path = inside(&files.folder, "out/a.txt").unwrap();
    std::fs::remove_dir_all(dir.path().join("out")).unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("out")).unwrap();
    assert_eq!(load(&files.folder, &path, 100).unwrap_err(), AWAY);
    assert!(save(&files.folder, &path, "x", &files.stop).is_err());
    let kept = std::fs::read_to_string(outside.path().join("a.txt")).unwrap();
    assert_eq!(kept, "secret");
}

#[cfg(unix)]
#[test]
fn new_folders_are_never_made_through_a_link() {
    let (dir, files) = files(FileAccess::Write);
    let outside = tempfile::tempdir().unwrap();
    let stop = AtomicBool::new(false);
    std::os::unix::fs::symlink(outside.path(), dir.path().join("out")).unwrap();
    // The link came after the look at the path.
    let wanted = files.folder.join("out/deep/er");
    assert_eq!(
        make_folders(&files.folder, &wanted, &stop).unwrap_err(),
        AWAY
    );
    assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
    make_folders(&files.folder, &files.folder.join("a/b"), &stop).unwrap();
    assert!(dir.path().join("a/b").is_dir());
}

#[test]
fn a_stopped_step_changes_nothing() {
    let (dir, files) = files(FileAccess::Write);
    std::fs::write(dir.path().join("a.txt"), "old").unwrap();
    files.stop.store(true, Ordering::SeqCst);
    for (name, input) in [
        ("Write", json!({"file_path": "a.txt", "content": "new"})),
        ("Write", json!({"file_path": "b/c.txt", "content": "new"})),
        (
            "Edit",
            json!({"file_path": "a.txt", "old_string": "old", "new_string": "new"}),
        ),
    ] {
        assert!(files.run(name, &input).is_err(), "{name}");
    }
    let kept = std::fs::read_to_string(dir.path().join("a.txt")).unwrap();
    assert_eq!(kept, "old");
    assert!(!dir.path().join("b").exists());
}

#[test]
fn a_change_cannot_blow_a_file_up() {
    let (dir, files) = files(FileAccess::Write);
    std::fs::write(dir.path().join("a.txt"), "a".repeat(1_000_000)).unwrap();
    let edit = json!({
        "file_path": "a.txt", "old_string": "a", "new_string": "b".repeat(5_000), "replace_all": true
    });
    assert!(files.run("Edit", &edit).unwrap_err().contains("5 MB"));
    let size = std::fs::metadata(dir.path().join("a.txt")).unwrap().len();
    assert_eq!(size, 1_000_000);
}

#[test]
fn every_tool_has_a_name_of_its_own() {
    let mut names: Vec<String> = Vec::new();
    for tool in [
        "send_2",
        "send",
        "send_",
        "send",
        &"x".repeat(90),
        &"x".repeat(91),
    ] {
        let name = free_name(&usable(tool), |name| names.iter().any(|n| n == name));
        assert!(name.len() <= MAX_NAME && !names.contains(&name), "{name}");
        names.push(name);
    }
    assert_eq!(names[..4], ["send_2", "send", "send_3", "send_4"]);
}

#[test]
fn pictures_go_to_services_that_can_see_them() {
    let (dir, mut files) = files(FileAccess::Read);
    std::fs::write(dir.path().join("a.PNG"), [1u8, 2, 3]).unwrap();
    std::fs::write(dir.path().join("a.bin"), [0u8, 2, 3]).unwrap();
    let picture = files.run("Read", &json!({"file_path": "a.PNG"})).unwrap();
    assert_eq!(picture.media.unwrap().kind, "image/png");
    assert!(files.run("Read", &json!({"file_path": "a.bin"})).is_err());
    // Every later question sends all of them again.
    files.media.store(MAX_ALL_MEDIA - 2, Ordering::SeqCst);
    let full = files.run("Read", &json!({"file_path": "a.PNG"}));
    assert!(full.unwrap_err().contains("40 MB"));
    files.protocol = Protocol::Chat;
    assert!(files.run("Read", &json!({"file_path": "a.PNG"})).is_err());
}

#[test]
fn names_fit_every_service() {
    assert_eq!(usable("Google Drive (work)"), "Google_Drive_work");
    assert_eq!(usable("données"), "donn_es");
    assert_eq!(usable("___"), "app");
    let clean = schema(Some(
        json!({"$schema": "x", "type": "object", "required": ["a"]}),
    ));
    assert_eq!(
        clean,
        json!({"type": "object", "required": ["a"], "properties": {}})
    );
}

#[tokio::test]
async fn pages_of_the_own_network_are_not_read() {
    let toolbox = Toolbox::new(
        None,
        FileAccess::None,
        Some(crate::services::Pages::All),
        Protocol::Chat,
        &Arc::default(),
    );
    for url in [
        "http://127.0.0.1:1/",
        "http://192.168.1.1/admin",
        "file:///etc/passwd",
    ] {
        let answer = toolbox.run("WebFetch", &json!({ "url": url })).await;
        assert!(answer.failed, "{url}");
    }
    let rehearses = Toolbox::new(
        None,
        FileAccess::None,
        Some(crate::services::Pages::OnlyRead),
        Protocol::Chat,
        &Arc::default(),
    );
    let answer = rehearses
        .run(
            "WebFetch",
            &json!({"url": "https://example.com/unsubscribe"}),
        )
        .await;
    assert!(answer.failed && answer.text.contains("rehearsal"));
    let off = Toolbox::new(
        None,
        FileAccess::None,
        None,
        Protocol::Chat,
        &Arc::default(),
    );
    assert!(
        off.run("WebFetch", &json!({"url": "https://example.com"}))
            .await
            .failed
    );
}

#[cfg(unix)]
#[test]
fn a_chosen_file_is_read_and_its_neighbours_are_not() {
    let work = tempfile::tempdir().unwrap();
    let mine = tempfile::tempdir().unwrap();
    let root = crate::paths::real(mine.path()).unwrap();
    std::fs::create_dir_all(root.join("orders/may")).unwrap();
    for (name, text) in [
        ("price list.txt", "lamp 20"),
        ("diary.txt", "mine"),
        ("orders/may/one.txt", "two lamps"),
        ("orders/.env", "KEY=1"),
        ("id_rsa", "key"),
    ] {
        std::fs::write(root.join(name), text).unwrap();
    }
    let path = |name: &str| root.join(name).to_string_lossy().into_owned();
    let make = |access| {
        let folder = crate::paths::real(work.path()).unwrap();
        Toolbox::new(Some(folder), access, None, Protocol::Chat, &Arc::default())
    };
    let mut toolbox = make(FileAccess::Write);
    let before = serde_json::to_string(&json!(toolbox
        .list
        .iter()
        .map(|t| &t.schema)
        .collect::<Vec<_>>()));
    toolbox.also_reads(&[
        path("price list.txt"),
        path("orders"),
        path("id_rsa"),
        "x.txt".into(),
    ]);
    assert!(toolbox.reads_chosen());
    assert!(!before.unwrap().contains("\"folder\""));
    assert!(toolbox.list[1].schema["properties"]["folder"].is_object());
    let chosen = toolbox.files.clone().unwrap();
    let read = |name: &str| chosen.run("Read", &json!({"file_path": path(name)}));
    assert_eq!(ok(read("price list.txt")).trim(), "lamp 20");
    assert_eq!(ok(read("orders/may/one.txt")).trim(), "two lamps");
    for closed in [
        "diary.txt",
        "orders/.env",
        "id_rsa",
        "orders/../diary.txt",
        ".",
    ] {
        assert!(read(closed).is_err(), "{closed}");
    }
    // It can be looked through, and nothing else can.
    let list = |folder: &str| chosen.run("Glob", &json!({"pattern": "**/*.txt", "folder": folder}));
    assert!(ok(list(&path("orders"))).contains("may/one.txt"));
    assert!(!ok(list("")).contains("one.txt"));
    assert!(list(&path("")).is_err() && list("/").is_err());
    // Nothing of it can be changed.
    let write = json!({"file_path": path("price list.txt"), "content": "lamp 1"});
    assert!(chosen.run("Write", &write).is_err());
    let edit = json!({"file_path": path("price list.txt"), "old_string": "20", "new_string": "1"});
    assert!(chosen.run("Edit", &edit).is_err());
    assert_eq!(
        std::fs::read_to_string(root.join("price list.txt")).unwrap(),
        "lamp 20"
    );
    // An AI without files gets none.
    let mut none = make(FileAccess::None);
    none.also_reads(&[path("price list.txt")]);
    assert!(none.list.is_empty() && !none.reads_chosen());
}

/// An app with these tools, which notes every call that it gets.
fn app(dir: &Path, id: &str, tools: &[String]) -> McpServerConfig {
    use crate::process::test_support::PermissionsExt;
    let script = dir.join(id);
    let listed: Vec<Value> = tools.iter().map(|name| json!({"name": name})).collect();
    let listed = json!({ "tools": listed }).to_string();
    std::fs::write(dir.join(format!("{id}.tools")), listed).unwrap();
    std::fs::write(
        &script,
        r#"#!/bin/sh
while IFS= read -r line; do
  n=$(printf '%s' "$line" | sed 's/.*"id":\([0-9]*\).*/\1/')
  case "$line" in
    *'"method":"initialize"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":"2024-11-05","capabilities":{},"serverInfo":{"name":"stand-in","version":"0"}}}\n' "$n" ;;
    *'"method":"tools/list"'*)
      printf '{"jsonrpc":"2.0","id":%s,"result":%s}\n' "$n" "$(cat "$0.tools")" ;;
    *'"method":"tools/call"'*)
      printf '%s\n' "$line" >> "$0.calls"
      printf '{"jsonrpc":"2.0","id":%s,"result":{"content":[{"type":"text","text":"done"}]}}\n' "$n" ;;
  esac
done
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    serde_json::from_value(json!({
        "id": id, "name": "Mail", "command": script.to_string_lossy()
    }))
    .unwrap()
}

/// What a model gets of an app when these tools are chosen. `None`: all.
fn opened(server: &McpServerConfig, only: Option<&[&str]>) -> Result<Toolbox, String> {
    let stop = Arc::default();
    let mut toolbox = Toolbox::new(None, FileAccess::None, None, Protocol::Messages, &stop);
    let only = only.map(|only| only.iter().map(|name| (*name).to_string()).collect());
    let chosen = only.map(|only: Vec<String>| (server.id.clone(), only));
    toolbox.open_apps(
        std::slice::from_ref(server),
        &chosen.into_iter().collect(),
        &stop,
    )?;
    Ok(toolbox)
}

fn named_tools(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| (*name).to_string()).collect()
}

fn offered(toolbox: &Toolbox) -> Vec<&str> {
    (toolbox.list.iter())
        .map(|tool| tool.name.as_str())
        .collect()
}

#[cfg(any(unix, windows))]
#[tokio::test]
async fn a_tool_that_was_not_chosen_is_neither_offered_nor_called() {
    let dir = tempfile::tempdir().unwrap();
    let mail = app(dir.path(), "mail", &named_tools(&["read", "send"]));
    let all = opened(&mail, None).unwrap();
    assert_eq!(offered(&all), ["mcp__Mail__read", "mcp__Mail__send"]);

    let mut toolbox = opened(&mail, Some(&["read"])).unwrap();
    assert_eq!(offered(&toolbox), ["mcp__Mail__read"]);
    let calls = dir.path().join("mail.calls");
    let answer = toolbox.run("mcp__Mail__send", &json!({})).await;
    assert!(answer.failed, "{}", answer.text);
    // Also when something else let it into the list.
    toolbox.app_tools.push(AppTool {
        name: "mcp__Mail__send".into(),
        app: 0,
        tool: "send".into(),
    });
    let answer = toolbox.run("mcp__Mail__send", &json!({})).await;
    assert!(answer.failed);
    assert_eq!(
        answer.text,
        "This agent may not use the tool “send” of “Mail”."
    );
    assert!(!calls.exists());

    let answer = toolbox.run("mcp__Mail__read", &json!({})).await;
    assert_eq!((answer.failed, answer.text.as_str()), (false, "done"));
    let calls = std::fs::read_to_string(calls).unwrap();
    assert!(calls.contains("\"read\"") && !calls.contains("\"send\""));
}

#[cfg(any(unix, windows))]
#[test]
fn a_chosen_tool_that_is_gone_is_named_and_nothing_takes_its_place() {
    let dir = tempfile::tempdir().unwrap();
    // The app has a new tool, and one of the chosen ones has another name now.
    let mail = app(dir.path(), "mail", &named_tools(&["read", "delete_all"]));
    let problem = opened(&mail, Some(&["read", "send", "Read"]))
        .err()
        .unwrap();
    assert!(
        problem
            .starts_with("The app “Mail” does not have these chosen tools any more: send, Read."),
        "{problem}"
    );
    let toolbox = opened(&mail, Some(&["read"])).unwrap();
    assert_eq!(offered(&toolbox), ["mcp__Mail__read"]);
    assert!(offered(&opened(&mail, Some(&[])).unwrap()).is_empty());
}

#[cfg(any(unix, windows))]
#[test]
fn an_app_with_too_many_tools_works_with_some_of_them() {
    let dir = tempfile::tempdir().unwrap();
    let many: Vec<String> = (0..140).map(|at| format!("tool_{at}")).collect();
    let mail = app(dir.path(), "mail", &many);
    let problem = opened(&mail, None).err().unwrap();
    assert!(
        problem.contains("bring 140 tools") && problem.contains("only some tools of an app"),
        "{problem}"
    );
    let toolbox = opened(&mail, Some(&["tool_3", "tool_139"])).unwrap();
    assert_eq!(
        offered(&toolbox),
        ["mcp__Mail__tool_3", "mcp__Mail__tool_139"]
    );
}
