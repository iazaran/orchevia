use super::*;

fn files(access: FileAccess) -> (tempfile::TempDir, Files) {
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap();
    let files = Files {
        folder,
        access,
        protocol: Protocol::Messages,
    };
    (dir, files)
}

fn ok(answer: Answer) -> String {
    answer.unwrap().text
}

#[test]
fn a_model_gets_only_the_tools_it_may_use() {
    let names = |files, web| {
        let toolbox = Toolbox::new(Some(PathBuf::from("/")), files, web, Protocol::Chat);
        toolbox
            .list
            .iter()
            .map(|tool| tool.name.clone())
            .collect::<Vec<_>>()
    };
    assert!(names(FileAccess::None, false).is_empty());
    assert_eq!(names(FileAccess::Read, false), ["Read", "Glob", "Grep"]);
    assert_eq!(
        names(FileAccess::Write, true),
        ["Read", "Glob", "Grep", "Write", "Edit", "WebFetch"]
    );
    // Without a folder there are no files.
    let toolbox = Toolbox::new(None, FileAccess::Write, false, Protocol::Chat);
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
    let (dir, files) = files(FileAccess::Write);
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
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("new"), dir.path().join("gone")).unwrap();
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

#[test]
fn pictures_go_to_services_that_can_see_them() {
    let (dir, mut files) = files(FileAccess::Read);
    std::fs::write(dir.path().join("a.PNG"), [1u8, 2, 3]).unwrap();
    std::fs::write(dir.path().join("a.bin"), [0u8, 2, 3]).unwrap();
    let picture = files.run("Read", &json!({"file_path": "a.PNG"})).unwrap();
    assert_eq!(picture.media.unwrap().kind, "image/png");
    assert!(files.run("Read", &json!({"file_path": "a.bin"})).is_err());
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
    let toolbox = Toolbox::new(None, FileAccess::None, true, Protocol::Chat);
    for url in [
        "http://127.0.0.1:1/",
        "http://192.168.1.1/admin",
        "file:///etc/passwd",
    ] {
        let answer = toolbox.run("WebFetch", &json!({ "url": url })).await;
        assert!(answer.failed, "{url}");
    }
    let off = Toolbox::new(None, FileAccess::None, false, Protocol::Chat);
    assert!(
        off.run("WebFetch", &json!({"url": "https://example.com"}))
            .await
            .failed
    );
}
