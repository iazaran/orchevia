use super::*;
use crate::db::{RunStatus, SqliteDb};
use crate::plain_steps_tests::{flow, step, Bench};
use crate::workflow::Workflow;
use serde_json::{json, Value as Json};
use std::sync::Arc;

fn nobody(_: &Path) {}

/// Nothing was written before.
fn now(_: Text<'_>) -> Result<Go, String> {
    Ok(Go::Now)
}

fn typed(path: &Path) -> Place {
    Place {
        path: path.to_path_buf(),
        within: None,
        copy: None,
    }
}

fn text(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

/// A workflow with one File step, and what its folder is.
fn one(config: Json, folder: &Path, before: Vec<Json>) -> Workflow {
    let mut steps = before;
    steps.push(step(
        "file",
        "file",
        json!({"file": config, "workingDir": folder}),
    ));
    flow("w", steps)
}

#[test]
fn a_saved_file_never_takes_the_place_of_another_one() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("notes/week.md");
    for (name, words) in [
        ("week.md", "One"),
        ("week (2).md", "Two"),
        ("week (3).md", "Three"),
    ] {
        let done = save(&typed(&file), words, false, false, now, nobody).unwrap();
        let wrote = dir.path().join("notes").join(name);
        assert_eq!(done.wrote.as_deref(), Some(wrote.as_path()));
        assert_eq!(text(&wrote), format!("{words}\n"));
    }
    save(&typed(&file), "Four\n\n", true, false, now, nobody).unwrap();
    assert_eq!(text(&file), "Four\n");
    // Nothing half written stays behind.
    assert_eq!(
        std::fs::read_dir(dir.path().join("notes")).unwrap().count(),
        3
    );
    let folder = save(&typed(dir.path()), "x", true, false, now, nobody).unwrap_err();
    assert!(folder.contains("is a folder"), "{folder}");
}

#[test]
fn a_file_is_found_under_every_number_that_it_can_have() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report.txt");
    let third = dir.path().join("report (3).txt");
    std::fs::write(&third, "Of today\n").unwrap();
    let digest = crate::actions::digest_bytes(b"Of today\n");
    let new = Way::New(None);
    assert_eq!(
        is_there(&path, new, "Of today", false),
        Some(Some(third.clone()))
    );
    assert_eq!(has_bytes(&path, None, &digest), Some(Some(third.clone())));
    assert_eq!(is_there(&path, new, "Other", false), Some(None));
    // What goes over the file before can only be there.
    assert_eq!(is_there(&path, Way::Over, "Of today", false), Some(None));
    // The place that the record names comes first, also with the same words
    // in another file.
    std::fs::write(&path, "Of today\n").unwrap();
    assert_eq!(
        is_there(&path, Way::New(Some(&third)), "Of today", false),
        Some(Some(third.clone()))
    );
    assert_eq!(
        is_there(&path, Way::Over, "Of today", false),
        Some(Some(path.clone()))
    );
    assert_eq!(
        has_bytes(&path, Some(&third), &digest),
        Some(Some(third.clone()))
    );
    // A folder with such a name is no file.
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert_eq!(has_bytes(&path, None, &digest), Some(Some(third.clone())));
}

#[test]
fn a_line_that_only_ends_like_the_added_one_is_not_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("list.txt");
    std::fs::write(&path, "first\nunpaid\n").unwrap();
    let end = Way::AtEnd(6);
    assert_eq!(is_there(&path, end, "paid", false), Some(None));
    std::fs::write(&path, "first\nunpaid\npaid\n").unwrap();
    assert_eq!(
        is_there(&path, end, "paid", false),
        Some(Some(path.clone()))
    );
}

/// A file that nobody can read may be the one.
#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_read_is_a_doubt() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report.txt");
    std::fs::write(&path, "Of today\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&path).is_ok() {
        // This account may read everything.
        return;
    }
    let digest = crate::actions::digest_bytes(b"Of today\n");
    assert_eq!(is_there(&path, Way::New(None), "Of today", false), None);
    assert_eq!(is_there(&path, Way::Over, "Of today", false), None);
    assert_eq!(has_bytes(&path, None, &digest), None);
}

#[test]
fn rows_go_under_the_columns_that_a_table_has() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("invoices.csv");
    let first = r#"[{"Date":"2026-12-01","Shop":"Café, Paris","Total":12.5}]"#;
    let done = add(&typed(&file), first, true, now, nobody).unwrap();
    assert_eq!(done.rows, Some(1));
    // Excel reads the accents with the sign in front.
    assert_eq!(
        text(&file),
        "\u{feff}Date,Shop,Total\n2026-12-01,\"Café, Paris\",12.5\n"
    );
    let next = "```json\n{\"total\": -3, \"shop\": \"=HYPERLINK(1)\", \"tax\": 1}\n```";
    let done = add(&typed(&file), next, true, now, nobody).unwrap();
    assert!(done.note.contains("tax"), "{}", done.note);
    assert!(text(&file).ends_with("\n,'=HYPERLINK(1),-3\n"));
    let other = add(&typed(&file), r#"{"a":1}"#, true, now, nobody).unwrap_err();
    assert!(other.contains("Date, Shop, Total"), "{other}");
    // The person's own formula stays one.
    add(&typed(&file), "x,y,=1+1", false, now, nobody).unwrap();
    assert!(text(&file).ends_with("\nx,y,=1+1\n"));
}

#[test]
fn a_table_keeps_its_own_signs_and_its_last_line() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.csv");
    std::fs::write(&file, "Name;Price\r\nTea;1,20").unwrap();
    let again = "Name;Price\nMilk;0,90\nBread;2,10";
    assert_eq!(
        add(&typed(&file), again, true, now, nobody).unwrap().rows,
        Some(2)
    );
    assert_eq!(
        text(&file),
        "Name;Price\r\nTea;1,20\nMilk;0,90\nBread;2,10\n"
    );
    let plain = dir.path().join("log.txt");
    for line in ["one", "two\n"] {
        add(&typed(&plain), line, true, now, nobody).unwrap();
    }
    assert_eq!(text(&plain), "one\ntwo\n");
    std::fs::write(dir.path().join("b.csv"), [0xffu8, 0xfe, 65, 0]).unwrap();
    assert!(add(&typed(&dir.path().join("b.csv")), "x", true, now, nobody).is_err());
}

#[test]
fn a_file_with_old_letters_keeps_them() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("prices.csv");
    let add = |file: &Path, text: &str| add(&typed(file), text, true, now, nobody);
    let bytes = |file: &Path| std::fs::read(file).unwrap();
    // As Excel for Windows saves a plain “CSV”: Größe;Preis;Kunde
    let head = b"Gr\xf6\xdfe;Preis;Kunde\r\n".to_vec();
    std::fs::write(&file, &head).unwrap();
    let row = r#"{"Größe":"XL","Preis":3,"Kunde":"Müller €"}"#;
    let done = add(&file, row).unwrap();
    assert_eq!((done.rows, done.note.as_str()), (Some(1), ""));
    let with_row = [&head[..], b"XL;3;M\xfcller \x80\n"].concat();
    assert_eq!(bytes(&file), with_row);
    // A later try finds its own row.
    let before = Way::AtEnd(head.len() as u64);
    assert_eq!(is_there(&file, before, row, true), Some(Some(file.clone())));
    // A letter that has no place there would come out as something else.
    let problem = add(&file, r#"{"Größe":"L","Kunde":"Łukasz"}"#).unwrap_err();
    assert!(
        problem.contains("prices.csv") && problem.contains("Łukasz"),
        "{problem}"
    );
    assert_eq!(bytes(&file), with_row);

    // The first such letter can be far behind the head.
    let long = dir.path().join("long.csv");
    let many = [
        &b"Name;Ort\n"[..],
        &b"Tee;Ulm\n".repeat(40_000),
        b"K\xe4se;Ulm\n",
    ]
    .concat();
    std::fs::write(&long, &many).unwrap();
    add(&long, r#"{"Name":"Brötchen"}"#).unwrap();
    assert!(bytes(&long).ends_with(b"\nBr\xf6tchen;\n"));

    // A letter of UTF-8 that is cut in two at the end of the head is none.
    let new = dir.path().join("new.csv");
    let cut = "Name;Ort\n".to_string() + &"a".repeat(MAX_HEAD as usize - 10) + "é;x\n";
    std::fs::write(&new, &cut).unwrap();
    add(&new, r#"{"Name":"Brötchen"}"#).unwrap();
    assert_eq!(text(&new), cut + "Brötchen;\n");

    // The same at the end of the part that is looked at.
    let large = dir.path().join("large.csv");
    let cut = "Name;Ort\n".to_string() + &"a".repeat(MAX_ADDED as usize - 10) + "é;x\n";
    std::fs::write(&large, &cut).unwrap();
    add(&large, r#"{"Name":"Brötchen"}"#).unwrap();
    assert!(bytes(&large).ends_with("é;x\nBrötchen;\n".as_bytes()));

    let log = dir.path().join("log.txt");
    std::fs::write(&log, b"Caf\xe9").unwrap();
    add(&log, "Thé").unwrap();
    assert_eq!(bytes(&log), b"Caf\xe9\nTh\xe9\n");
}

#[test]
fn a_list_becomes_a_table_when_its_file_is_one() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("people.csv");
    let people = r#"[{"name":"Ana","phone":"+32 470 12 34"},{"name":"@SUM(1)"}]"#;
    save(&typed(&file), people, false, true, now, nobody).unwrap();
    assert_eq!(
        text(&file),
        "\u{feff}name,phone\nAna,+32 470 12 34\n'@SUM(1),\n"
    );
    save(&typed(&file), "a,b\n1,=2+3", true, true, now, nobody).unwrap();
    assert_eq!(text(&file), "\u{feff}a,b\n1,'=2+3\n");
}

#[test]
fn texts_of_other_programs_are_read_and_the_rest_is_told() {
    let dir = tempfile::tempdir().unwrap();
    let file = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        read(&typed(&path))
    };
    let of = |done: Result<Done, String>| done.unwrap().text;
    assert_eq!(of(file("a.txt", "\u{feff}é".as_bytes())), "é");
    assert_eq!(of(file("b.txt", &[0xff, 0xfe, 0xe9, 0, 10, 0])), "é\n");
    assert_eq!(of(file("c.csv", b"caf\xe9;1")), "café;1");
    for (name, bytes) in [
        ("d.pdf", &b"%PDF-1.7 text"[..]),
        ("e.png", &[137, 80, 78, 71, 0, 1][..]),
        ("f.bin", &[200, 1, 2, 3][..]),
    ] {
        let problem = file(name, bytes).unwrap_err();
        assert!(problem.contains("Let an AI step read it"), "{problem}");
    }
    assert!(read(&typed(&dir.path().join("no.txt")))
        .unwrap_err()
        .contains("There is no 'no.txt'"));
    assert!(read(&typed(dir.path()))
        .unwrap_err()
        .contains("is a folder"));
}

#[test]
fn a_folder_is_listed_with_the_newest_first() {
    let dir = tempfile::tempdir().unwrap();
    let now = std::time::SystemTime::now();
    for (name, age) in [
        ("old.pdf", 300),
        ("new.pdf", 10),
        (".hidden", 1),
        ("a$b.txt", 5),
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, "x").unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(now - std::time::Duration::from_secs(age))
            .unwrap();
    }
    std::fs::create_dir(dir.path().join("folder")).unwrap();
    let done = list(dir.path()).unwrap();
    let files: Vec<Json> = serde_json::from_str(&done.text).unwrap();
    let names: Vec<_> = files.iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["new.pdf", "old.pdf"]);
    assert_eq!(files[0]["size"], 1);
    assert!(files[0]["path"].as_str().unwrap().ends_with("/new.pdf"));
    assert!(done.note.contains("Left out 1 file"), "{}", done.note);
    assert!(list(&dir.path().join("old.pdf"))
        .unwrap_err()
        .contains("is a file"));
}

#[test]
fn a_name_is_one_plain_name() {
    for (value, name) in [
        ("Weekly news: 24/12\nmore", "Weekly news- 24-12"),
        ("../../etc/passwd", "etc-passwd"),
        ("..\\..\\x", "x"),
        ("  .bashrc ", "bashrc"),
        ("a?b*c|\"d\"", "a-b-c-’d’"),
        ("..", ""),
        ("Übung über Käse", "Übung über Käse"),
    ] {
        assert_eq!(as_name(value), name, "{value}");
    }
    assert!(as_name(&"é".repeat(500)).chars().count() <= MAX_NAME);
}

#[test]
fn only_the_person_chooses_the_folder() {
    let folder = if cfg!(windows) { "C:/work" } else { "/work" };
    let here = |config: Json, watcher: &str, vars: &[(&str, &str)]| {
        let before = vec![
            step(
                "ai",
                "agent",
                json!({"agentProfileId": "p", "prompt": "{{input.mailText}}"}),
            ),
            step(
                "own",
                "agent",
                json!({"agentProfileId": "p", "prompt": "Pick a file"}),
            ),
            step(
                "kept",
                "file",
                json!({"file": {"action": "save", "path": "a.md", "text": "x"}}),
            ),
        ];
        let wf = one(config, Path::new(folder), before);
        let mut inputs: HashMap<String, String> = vars
            .iter()
            .filter_map(|(name, value)| {
                Some((name.strip_prefix("input.")?.into(), (*value).into()))
            })
            .collect();
        inputs.insert("watcherKind".into(), watcher.into());
        let origins = Origins::of_run(&wf, &inputs, None);
        let vars = vars
            .iter()
            .map(|(n, v)| ((*n).to_string(), (*v).to_string()))
            .collect();
        let node = wf.nodes.iter().find(|n| n.id == "file").unwrap();
        place(node, &origins, &vars, Some(folder)).map(|place| {
            let path = crate::paths::with_slashes(&place.path);
            (
                path.strip_prefix(folder).unwrap_or(&path).to_string(),
                place.within.is_some(),
            )
        })
    };
    let save = |path: &str| json!({"action": "save", "path": path, "text": "x"});
    let read = |path: &str| json!({"action": "read", "path": path});
    // What a mail says is a name, also after an AI step worked on it.
    let mail = [
        ("input.mailSubject", "../../x"),
        ("input.mailText", "Hello"),
    ];
    assert_eq!(
        here(save("mails/{{input.mailSubject}}.md"), "NewMail", &mail),
        Ok(("/mails/x.md".into(), true))
    );
    let told = [
        ("input.mailText", "Hello"),
        ("node.ai.output", "/etc/passwd"),
    ];
    for config in [save("{{node.ai.output}}"), read("{{node.ai.output}}")] {
        assert_eq!(
            here(config, "NewMail", &told),
            Ok(("/etc-passwd".into(), true))
        );
    }
    // Nor do its words give the person's own part another meaning.
    let home = [("input.mailSubject", "~"), ("input.mailText", "x")];
    assert_eq!(
        here(read("{{input.mailSubject}}/a.md"), "NewMail", &home)
            .unwrap_err()
            .split(':')
            .next(),
        Some("The file has no name")
    );
    let coded = [("input.mailSubject", "..%2F..%2Fx"), ("input.mailText", "")];
    let there = format!(
        "file://{}{folder}/a%20b/{{{{input.mailSubject}}}}.md",
        if cfg!(windows) { "/" } else { "" }
    );
    assert_eq!(
        here(read(&there), "NewMail", &coded),
        Ok(("/a b/%2F..%2Fx.md".into(), true))
    );
    // An AI that read nothing of others may say which file to read, and not
    // which one to write.
    let own = [("node.own.output", "docs/a.md")];
    assert_eq!(
        here(read("{{node.own.output}}"), "", &own),
        Ok(("/docs/a.md".into(), false))
    );
    assert_eq!(
        here(save("{{node.own.output}}"), "", &own),
        Ok(("/docs-a.md".into(), true))
    );
    // The person's own words lead anywhere, and so does the place of a file.
    let kept = format!("{folder}/other/a (2).md");
    assert_eq!(
        here(
            save("{{input.where}}/b.md"),
            "",
            &[("input.where", "docs/x")]
        ),
        Ok(("/docs/x/b.md".into(), false))
    );
    assert_eq!(
        here(
            read("{{node.kept.output}}"),
            "",
            &[("node.kept.output", &kept)]
        ),
        Ok(("/other/a (2).md".into(), false))
    );
    let names = [("input.filePath", kept.as_str())];
    assert_eq!(
        here(read("{{input.filePath}}"), "FolderChanged", &names),
        Ok(("/other/a (2).md".into(), false))
    );
    for (path, vars) in [
        ("{{node.own.output}}.md", vec![("node.own.output", " .. ")]),
        (
            "in/{{node.own.output}}/../../b.md",
            vec![("node.own.output", "x")],
        ),
        ("a\nb.md", vec![]),
        ("report.PDF", vec![]),
        ("{{input.where}}", vec![("input.where", "x.docx")]),
        // The folder alone would become the file.
        ("docs/", vec![]),
        ("docs/{{input.name}}", vec![("input.name", "")]),
        ("docs/{{input.name}}", vec![("input.name", "..")]),
    ] {
        assert!(here(save(path), "", &vars).is_err(), "{path}");
    }
}

#[cfg(unix)]
#[test]
fn a_list_of_files_is_only_taken_from_where_files_are_known() {
    let folder = if cfg!(windows) { "C:/work" } else { "/work" };
    let whole = format!("{folder}/in/b.pdf");
    let places = |path: &str, watcher: &str, vars: &[(&str, &str)]| {
        let ai = json!({"agentProfileId": "p", "prompt": "{{input.mailText}}"});
        let work = json!({"action": "invoice", "path": path});
        let wf = one(work, Path::new(folder), vec![step("ai", "agent", ai)]);
        let mut inputs = HashMap::from([("watcherKind".to_string(), watcher.to_string())]);
        inputs.extend(vars.iter().filter_map(|(name, value)| {
            Some((name.strip_prefix("input.")?.into(), (*value).into()))
        }));
        let origins = Origins::of_run(&wf, &inputs, None);
        let vars = (vars.iter())
            .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
            .collect();
        let node = wf.nodes.iter().find(|n| n.id == "file").unwrap();
        let work = node.config.file.clone().unwrap();
        listed_places(&work, &origins, &vars, Some(folder)).map(|found| {
            found.map(|places| {
                (places.iter())
                    .map(|place| crate::paths::with_slashes(&place.path))
                    .collect::<Vec<_>>()
            })
        })
    };
    let list = json!(["a.xml", whole]).to_string();
    let both = Ok(Some(vec![format!("{folder}/a.xml"), whole.clone()]));
    for (name, watcher) in [
        ("input.mailFiles", "NewMail"),
        ("input.filePaths", "FolderChanged"),
        ("input.files", ""),
    ] {
        let path = format!("{{{{ {name} }}}}");
        assert_eq!(places(&path, watcher, &[(name, &list)]), both, "{name}");
    }
    // One path, or a list as a part of a path, is no list of files.
    assert_eq!(places("{{input.a}}", "", &[("input.a", "a.xml")]), Ok(None));
    let part = places("in/{{input.a}}", "", &[("input.a", &list)]);
    assert_eq!(part, Ok(None));
    // An AI that read a mail does not say which files are opened.
    let vars = [("input.mailText", "x"), ("node.ai.output", list.as_str())];
    let error = places("{{node.ai.output}}", "NewMail", &vars).unwrap_err();
    assert!(error.contains("somebody else wrote"), "{error}");
    let error = places("{{input.a}}", "", &[("input.a", "[\"\"]")]).unwrap_err();
    assert!(error.contains("not the path of a file"), "{error}");
}

#[cfg(unix)]
#[test]
fn a_link_is_followed_only_when_the_person_named_it() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real.txt");
    std::fs::write(&real, "one\n").unwrap();
    let link = dir.path().join("link.txt");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    add(&typed(&link), "two", false, now, nobody).unwrap();
    assert_eq!(text(&real), "one\ntwo\n");
    save(&typed(&link), "three", true, false, now, nobody).unwrap();
    assert_eq!(text(&real), "three\n");
    assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
    // The file behind the link is the one that is written.
    let report = dir.path().join("report.pdf");
    std::fs::write(&report, "%PDF\n").unwrap();
    let other = dir.path().join("report.txt");
    std::os::unix::fs::symlink(&report, &other).unwrap();
    add(&typed(&other), "two", false, now, nobody).unwrap_err();
    save(&typed(&other), "three", true, false, now, nobody).unwrap_err();
    assert_eq!(text(&report), "%PDF\n");
    // Somebody else chose the name, so no link on the way counts.
    let folder = dir.path().join("folder");
    std::os::unix::fs::symlink("/", &folder).unwrap();
    let follows = |path: &Path, action: &str, replace: bool| {
        let work =
            serde_json::from_value(json!({"action": action, "path": "", "replace": replace}));
        let place = Place {
            path: path.to_path_buf(),
            within: Some(dir.path().to_path_buf()),
            copy: None,
        };
        place.no_links(&work.unwrap())
    };
    for action in ["read", "list", "add"] {
        for path in [&link, &folder, &folder.join("etc/passwd")] {
            let problem = follows(path, action, false).unwrap_err();
            assert!(problem.contains("is a link"), "{problem}");
        }
        assert_eq!(follows(&real, action, false), Ok(()));
    }
    // Not even one that came after the look at the folders.
    let named = Place {
        path: link.clone(),
        within: Some(dir.path().to_path_buf()),
        copy: None,
    };
    assert!(read(&named).is_err());
    assert!(add(&named, "x", false, now, nobody).is_err());
    save(&named, "own", true, false, now, nobody).unwrap();
    assert!(!std::fs::symlink_metadata(&link).unwrap().is_symlink());
    assert_eq!(text(&real), "three\n");
    std::fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(&real, &link).unwrap();
    assert!(follows(&link, "save", true).is_err());
    assert!(follows(&folder.join("new.txt"), "save", false).is_err());
    // A new file beside the link is fine.
    assert_eq!(follows(&link, "save", false), Ok(()));
    assert!(save(&typed(&link), "x", false, false, now, nobody)
        .unwrap()
        .text
        .ends_with("link (2).txt"));
}

#[test]
fn a_step_up_never_waits_for_a_folder_that_is_made_later() {
    let dir = tempfile::tempdir().unwrap();
    let root = crate::paths::real(dir.path()).unwrap();
    assert_eq!(
        straight(&root.join("new/../a/./b.md")),
        Ok(root.join("a/b.md"))
    );
    #[cfg(unix)]
    {
        std::fs::create_dir_all(root.join("far/deep")).unwrap();
        std::os::unix::fs::symlink(root.join("far/deep"), root.join("near")).unwrap();
        // `..` after a link is not the folder that it reads like.
        let near = root.join("near/../b.md");
        assert_eq!(straight(&near), Err(root.join("near")));
        let work = |action| FileWork {
            action,
            ..FileWork::default()
        };
        assert_eq!(settled(&near, &work(FileAction::Read)), Ok(near.clone()));
        let refused = settled(&near, &work(FileAction::Save)).unwrap_err();
        assert!(refused.contains("is a link to another folder"), "{refused}");
        // Nothing is above the folder of all folders.
        std::os::unix::fs::symlink("/", root.join("top")).unwrap();
        assert_eq!(straight(&root.join("top/../b.md")), Err(root.join("top")));
        assert_eq!(straight(Path::new("/../b.md")), Ok("/b.md".into()));
        // A link on the way that changes nothing is fine.
        std::os::unix::fs::symlink(root.join("far"), root.join("also")).unwrap();
        assert_eq!(
            straight(&root.join("also/deep/../b.md")),
            Ok(root.join("also/b.md"))
        );
    }
}

#[test]
fn what_a_write_left_behind_is_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("a.csv");
    let left = |now: &str, before: u64, block: &str| {
        std::fs::write(&file, now).unwrap();
        (take_back(&file, before, block.as_bytes()), text(&file))
    };
    assert_eq!(left("a\n1\n2,", 4, "2,3\n"), (true, "a\n1\n".into()));
    assert_eq!(left("a\n1\n", 4, "2,3\n"), (true, "a\n1\n".into()));
    // Another program added something as well, which stays.
    let both = "a\n1\n2,theirs\n";
    assert_eq!(left(both, 4, "2,3\n"), (false, both.into()));
    std::fs::remove_file(&file).unwrap();
    assert!(take_back(&file, 0, b"x"));
    assert!(!take_back(&file, 4, b"x"));
}

#[test]
fn a_text_that_does_not_fit_is_told_and_never_cut() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("long.txt");
    std::fs::write(&file, "é".repeat(MAX_TEXT)).unwrap();
    assert_eq!(read(&typed(&file)).unwrap().text.chars().count(), MAX_TEXT);
    std::fs::write(&file, "é".repeat(MAX_TEXT + 1)).unwrap();
    let problem = read(&typed(&file)).unwrap_err();
    assert!(problem.contains("is longer than"), "{problem}");
    // A list of files with long names stays a whole list.
    std::fs::remove_file(&file).unwrap();
    for number in 0..900 {
        let name = format!("{number:03} {}.txt", "long name ".repeat(12));
        std::fs::write(dir.path().join(name), "").unwrap();
    }
    let done = list(dir.path()).unwrap();
    assert!(done.text.chars().count() <= MAX_TEXT);
    let files: Vec<Json> = serde_json::from_str(&done.text).unwrap();
    assert!(files.len() > 100 && files.len() < 900);
    let more = format!("has {} more files", 900 - files.len());
    assert!(done.note.contains(&more), "{}", done.note);
}

#[tokio::test]
async fn a_run_reads_lists_and_writes_files() {
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap();
    std::fs::write(folder.join("in.txt"), "Two\nOne").unwrap();
    let bench = Bench::new();
    let wf = one(
        json!({"action": "add", "path": "log.txt", "text": "{{run.date}} {{node.save.output}}"}),
        &folder,
        vec![
            step(
                "read",
                "file",
                json!({"workingDir": folder, "file": {"path": "in.txt"}}),
            ),
            step(
                "list",
                "file",
                json!({"workingDir": folder, "file": {"action": "list", "path": "."}}),
            ),
            step(
                "sort",
                "data",
                json!({"data": {"source": "{{node.read.output}}", "changes": [{"op": "sort"}]}}),
            ),
            step(
                "save",
                "file",
                json!({"workingDir": folder, "file": {"action": "save", "path": "out/{{input.list}} {{run.date}}.txt", "text": "{{node.sort.output}}"}}),
            ),
        ],
    );
    let issues = crate::workflow::validate_workflow(&wf);
    assert!(issues.is_empty(), "{issues:?}");
    assert_eq!(
        bench.run(&wf, "r1", "Shop", json!({})).await,
        RunStatus::Succeeded
    );
    let day = chrono::Local::now().format("%Y-%m-%d");
    let saved = folder.join(format!("out/Shop {day}.txt"));
    assert_eq!(text(&saved), "One\nTwo\n");
    assert_eq!(
        bench.row("r1", "save").stdout,
        crate::paths::with_slashes(&saved)
    );
    assert_eq!(
        text(&folder.join("log.txt")),
        format!("{day} {}\n", crate::paths::with_slashes(&saved))
    );
    assert!(bench.row("r1", "list").stdout.contains("\"in.txt\""));
    let files = crate::outputs::list_run_files(&bench.db, "r1").unwrap();
    let mut names: Vec<_> = files
        .files
        .iter()
        .map(|file| crate::paths::with_slashes(Path::new(&file.path)))
        .collect();
    names.sort();
    assert_eq!(
        names,
        [&folder.join("log.txt"), &saved].map(|path| crate::paths::with_slashes(path))
    );
}

#[tokio::test]
async fn a_run_reads_all_the_files_that_the_person_picked() {
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap();
    std::fs::write(folder.join("a, b.txt"), "One\n").unwrap();
    std::fs::write(folder.join("c.txt"), "Two").unwrap();
    std::fs::write(folder.join("d.pdf"), "%PDF-1.7").unwrap();
    let bench = Bench::new();
    let mut wf = one(
        json!({"action": "read", "path": " {{ input.list }} "}),
        &folder,
        Vec::new(),
    );
    wf.inputs =
        vec![
            serde_json::from_value(json!({"name": "list", "kind": "files", "required": true}))
                .unwrap(),
        ];
    let issues = crate::workflow::validate_workflow(&wf);
    assert!(issues.is_empty(), "{issues:?}");
    let whole = |name: &str| crate::paths::with_slashes(&folder.join(name));
    // One in each line, as people type them, and one of them twice.
    let typed = format!(
        "{}\n\"{}\"\r\n{}\n",
        whole("a, b.txt"),
        whole("c.txt"),
        whole("a, b.txt")
    );
    assert_eq!(
        bench.run(&wf, "r1", &typed, json!({})).await,
        RunStatus::Succeeded
    );
    let row = bench.row("r1", "file");
    assert_eq!(
        row.stdout,
        "=== a, b.txt ===\n\nOne\n\n=== c.txt ===\n\nTwo"
    );
    assert_eq!(row.stderr, "Read 2 files.");
    let about: Json = serde_json::from_str(&row.structured_json).unwrap();
    assert_eq!(about["sources"].as_array().unwrap().len(), 2);
    let run = bench.db.get_run("r1").unwrap().unwrap();
    assert_eq!(
        run.inputs["list"],
        json!([whole("a, b.txt"), whole("c.txt")]).to_string()
    );
    // What went in is no result of the run.
    let files = crate::outputs::list_run_files(&bench.db, "r1").unwrap();
    assert!(files.files.is_empty(), "{:?}", files.files);
    // A file that holds no text stops the step and is named.
    let list = json!([whole("c.txt"), whole("d.pdf")]).to_string();
    assert_eq!(
        bench.run(&wf, "r2", &list, json!({})).await,
        RunStatus::Failed
    );
    let error = bench.row("r2", "file").error.unwrap();
    assert!(error.contains("'d.pdf' is not a text"), "{error}");
    // Nothing starts with a file that is gone, a folder or far too many.
    let refused = |value: String| {
        let inputs = HashMap::from([("list".to_string(), value)]);
        let start = bench.engine().start_run(&wf, "r3", &inputs);
        start.unwrap_err().to_string()
    };
    let gone = refused(format!("{}\n{}", whole("c.txt"), whole("gone.txt")));
    let words = format!(
        "“list” names a file that is not there: {}",
        whole("gone.txt")
    );
    assert!(gone.contains(&words), "{gone}");
    let at = refused(whole(""));
    assert!(at.contains("“list” asks for files, but"), "{at}");
    let many: Vec<_> = (0..=crate::workflow::MAX_INPUT_FILES)
        .map(|n| whole(&format!("{n}.txt")))
        .collect();
    let many = refused(many.join("\n"));
    assert!(
        many.contains("names 201 files, and 200 is the most"),
        "{many}"
    );
    let none = refused(" \n".into());
    assert!(none.contains("“list” needs an answer."), "{none}");
}

#[tokio::test]
async fn a_rehearsal_writes_nothing_and_says_where() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("in.txt"), "Hello").unwrap();
    let bench = Bench::new();
    let before = step(
        "read",
        "file",
        json!({"workingDir": dir.path(), "file": {"path": "in.txt"}}),
    );
    let config = json!({"action": "save", "path": "out.txt", "text": "{{node.read.output}}!"});
    let wf = one(config, dir.path(), vec![before]);
    let status = bench.run(&wf, "r1", "x", json!({"rehearsal": true})).await;
    assert_eq!(status, RunStatus::Succeeded);
    assert_eq!(bench.row("r1", "read").stdout, "Hello");
    let about: Json = serde_json::from_str(&bench.row("r1", "file").structured_json).unwrap();
    let what = about["rehearsed"]["what"].as_str().unwrap();
    assert!(
        what.starts_with("Save the file ") && what.ends_with("/out.txt"),
        "{what}"
    );
    assert_eq!(about["rehearsed"]["text"], "Hello!");
    assert!(!dir.path().join("out.txt").exists());
}

#[tokio::test]
async fn a_written_file_can_be_put_back_and_its_neighbours_are_not_touched() {
    let store = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let folder = crate::paths::real(dir.path()).unwrap();
    let table = folder.join("table.csv");
    std::fs::write(&table, "a\n1\n").unwrap();
    std::fs::write(folder.join("other.txt"), "mine").unwrap();
    let bench = Bench {
        db: Arc::new(SqliteDb::open(&store.path().join("orchevia.db")).unwrap()),
        cancel: crate::engine::CancellationRegistry::default(),
    };
    let before = step(
        "new",
        "file",
        json!({"workingDir": folder, "file": {"action": "save", "path": "new.txt", "text": "x"}}),
    );
    let wf = one(
        json!({"action": "add", "path": "table.csv", "text": "2"}),
        &folder,
        vec![before],
    );
    assert_eq!(
        bench.run(&wf, "r1", "x", json!({})).await,
        RunStatus::Succeeded
    );
    let changes = crate::undo::changes(&bench.db, "r1").unwrap();
    let mut names: Vec<_> = changes.files.iter().map(|f| f.rel_path.as_str()).collect();
    names.sort_unstable();
    assert_eq!(names, ["new.txt", "table.csv"]);
    let chosen: Vec<crate::undo::ChosenFile> = changes
        .files
        .iter()
        .map(|f| crate::undo::ChosenFile {
            path: f.path.clone(),
            seen: f.seen.clone(),
        })
        .collect();
    crate::undo::put_back(&bench.db, "r1", &chosen, false).unwrap();
    assert_eq!(text(&table), "a\n1\n");
    assert!(!folder.join("new.txt").exists());
    assert_eq!(text(&folder.join("other.txt")), "mine");
}

#[test]
fn what_a_step_misses_is_said_before_it_runs() {
    let codes = |config: Json| -> Vec<String> {
        let wf = one(config, Path::new("/work"), Vec::new());
        crate::workflow::validate_workflow(&wf)
            .into_iter()
            .map(|i| i.message)
            .collect()
    };
    assert_eq!(codes(json!({"path": "a.txt"})), Vec::<String>::new());
    assert_eq!(
        codes(json!({"action": "list", "path": " "})),
        ["Choose the folder to list."]
    );
    assert_eq!(
        codes(json!({"action": "save", "path": ""})),
        ["Choose the file.", "Write what goes into the file."]
    );
    assert!(codes(json!({"action": "add", "path": "a.xlsx", "text": "x"}))[0].contains(".xlsx"));
    assert!(codes(json!({"path": "{{input.nothing}}"}))[0].contains("nothing"));
    // A text that is not used asks for nothing.
    assert!(codes(json!({"path": "a", "text": "{{input.nothing}}"})).is_empty());
}

/// `src/lib/file-step.test.ts` reads the same file.
#[test]
fn the_interface_shows_the_same_names_and_rows() {
    let shared: Json =
        serde_json::from_str(include_str!("../../../src/test/file-step.json")).unwrap();
    for pair in shared["names"].as_array().unwrap() {
        assert_eq!(as_name(pair[0].as_str().unwrap()), pair[1], "{pair}");
    }
    for pair in shared["paths"].as_array().unwrap() {
        let path = pair[0].as_str().unwrap();
        let work = json!({"action": "save", "path": path, "text": "x"});
        let found = problems(&serde_json::from_value(work).unwrap());
        let says = pair[1].as_str().map(|wrong| match wrong {
            "name" => "Write the name",
            _ => "saves texts",
        });
        assert_eq!(found.len(), usize::from(says.is_some()), "{path}");
        assert!(
            found.iter().all(|one| one.contains(says.unwrap_or(""))),
            "{path}: {found:?}"
        );
    }
    for pair in shared["recordProblems"].as_array().unwrap() {
        let mut work = json!({"action": "record",
            "records": {"fields": [{"name": "Number", "type": "text", "key": true}]}});
        for (name, value) in pair[0].as_object().unwrap() {
            work[name] = value.clone();
        }
        let found = problems(&serde_json::from_value(work).unwrap());
        assert_eq!(json!(found), pair[1], "{pair}");
    }
    let ai = vec![step(
        "ai",
        "agent",
        json!({"agentProfileId": "p", "prompt": "Hi"}),
    )];
    let vars = HashMap::from([("node.ai.output".to_string(), "x".to_string())]);
    let here = if cfg!(windows) { "C:/work" } else { "/work" };
    for pair in shared["climbs"].as_array().unwrap() {
        // These name a place without a drive.
        if cfg!(windows) && pair[0].as_str().unwrap().starts_with("file:") {
            continue;
        }
        let work = json!({"action": "save", "path": pair[0], "text": "x"});
        let wf = one(work, Path::new(here), ai.clone());
        let origins = Origins::of_run(&wf, &HashMap::new(), None);
        let node = wf.nodes.iter().find(|n| n.id == "file").unwrap();
        let climbs = place(node, &origins, &vars, Some(here))
            .is_err_and(|problem| problem.contains("cannot stand after"));
        assert_eq!(json!(climbs), pair[1], "{pair}");
    }
    for case in shared["rows"].as_array().unwrap() {
        let of = |name: &str| case[name].as_str().unwrap_or_default();
        let sign = of("sign").chars().next().unwrap_or(',');
        match crate::data::rows_for(of("head"), of("text"), sign, true) {
            Ok(new) => {
                assert_eq!(new.lines, of("lines"), "{}", of("about"));
                assert_eq!(json!(new.count), case["count"], "{}", of("about"));
                let left = case.get("leftOut").cloned().unwrap_or(json!([]));
                assert_eq!(json!(new.left_out), left, "{}", of("about"));
            }
            Err(problem) => assert_eq!(problem, of("error"), "{}", of("about")),
        }
    }
    for pair in shared["tables"].as_array().unwrap() {
        let sign = pair[2].as_str().map_or(',', |_| '\t');
        let made = crate::data::table_file(pair[0].as_str().unwrap(), sign, true).unwrap();
        assert_eq!(made, pair[1], "{pair}");
    }
}
