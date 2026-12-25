//! The files and folders that the person chose for a run.
//!
//! Claude Code asks before it reads anything outside of the folder it works in,
//! and in a run nobody is there to say yes. Choosing a file for a workflow is
//! that yes, so an AI step may read it. The model of an AI service reads only
//! the working folder, and gets the chosen files on top. Neither may change
//! them, nothing around them is opened, and a file that can hold keys or
//! passwords stays closed. Codex reads the whole disk anyway, and the other
//! programs decide for themselves.

use crate::agents::{AdapterKind, AgentProfile, PermissionLevel};
use crate::db::SqliteDb;
use crate::outside::{Origins, Outside};
use crate::process::CommandSpec;
use crate::workflow::{ValidationIssue, ValidationSeverity, Workflow};
use std::collections::HashMap;
use std::path::Path;

/// Windows takes about 32,000 characters for a whole command, and Linux 128 KB
/// for one part of it.
const MAX_RULES: usize = if cfg!(windows) { 16_000 } else { 100_000 };

const TOO_LONG: &str = "The names and folders of the chosen files are too long to give all of them to this AI at once. Choose fewer files, or use a workflow that asks for their folder.";

const FLAG: &str = "--allowedTools";

/// The places that inputs of the kinds file, files and folder name, when the
/// person chose them, or a watcher found them in a folder of the person.
pub(crate) fn of_run(
    workflow: &Workflow,
    inputs: &HashMap<String, String>,
    origins: &Origins,
) -> Vec<String> {
    (workflow.inputs.iter())
        .filter(|input| {
            let name = format!("input.{}", input.name);
            origins.is_own(&name) && matches!(origins.get(&name), None | Some(Outside::File))
        })
        .filter_map(|input| Some((input, inputs.get(&input.name)?)))
        .flat_map(|(input, value)| input.paths_in(value))
        .collect()
}

/// Whether this AI has to be told that it may read them.
pub(crate) fn asks_first(profile: &AgentProfile) -> bool {
    if profile.adapter == AdapterKind::Direct {
        return true;
    }
    profile.adapter == AdapterKind::Claude
        && matches!(
            profile.permission_level,
            PermissionLevel::CliSettings | PermissionLevel::AllowedTools
        )
        && !profile.has_full_access()
        && !profile.sets_permissions()
}

/// Why this run cannot start: a step would not be able to read all of them.
pub(crate) fn problem(
    db: &SqliteDb,
    workflow: &Workflow,
    inputs: &HashMap<String, String>,
) -> Option<ValidationIssue> {
    let places = of_run(workflow, inputs, &Origins::of_run(workflow, inputs, None));
    if places.is_empty() {
        return None;
    }
    let usual = workflow.defaults.as_ref();
    let usual = usual.and_then(|defaults| defaults.repo_dir.as_deref());
    workflow.nodes.iter().find_map(|node| {
        let id = node.config.agent_profile_id.as_deref();
        let profile = id.and_then(|id| db.get_effective_agent_profile(id).ok().flatten())?;
        if profile.adapter != AdapterKind::Claude || !asks_first(&profile) {
            return None;
        }
        let own = node.config.working_dir.as_deref();
        let folder = own.filter(|own| !own.trim().is_empty()).or(usual);
        let message = rules_of(&places, folder).err()?;
        let code = if message == TOO_LONG {
            "chosen-files-too-long"
        } else {
            "chosen-file-name"
        };
        Some(ValidationIssue {
            code: code.into(),
            message,
            severity: ValidationSeverity::Error,
            node_id: Some(node.id.clone()),
            edge_id: None,
        })
    })
}

/// Why a file with this name never starts the workflow of a folder watcher that
/// hands it over as `value` of the input `name`.
pub(crate) fn never_starts(
    db: &SqliteDb,
    workflow: &Workflow,
    name: &str,
    value: &str,
) -> Option<String> {
    let input = workflow.inputs.iter().find(|input| input.name == name)?;
    let paths = input.paths_in(value);
    let own = (paths.iter()).find_map(|path| crate::workspace::path_name_problem(path));
    own.or_else(|| {
        let inputs = HashMap::from([
            (name.to_string(), value.to_string()),
            ("watcherKind".to_string(), "FolderChanged".to_string()),
        ]);
        problem(db, workflow, &inputs).map(|issue| issue.message)
    })
}

/// The rules for all of them. Never only for some: the AI would work with a
/// part of the files, and nobody would know. What is in the folder where it
/// works can be read without a rule.
fn rules_of(places: &[String], folder: Option<&str>) -> Result<Vec<String>, String> {
    let mut rules: Vec<String> = Vec::new();
    let mut length = 0;
    for place in places.iter().map(Path::new) {
        let own = match rules_for(place) {
            Err(_) if folder.is_some_and(|folder| is_in(place, folder)) => continue,
            own => own?,
        };
        for rule in own {
            if rules.contains(&rule) {
                continue;
            }
            length += rule.len() + 1;
            if length > MAX_RULES {
                return Err(TOO_LONG.into());
            }
            rules.push(rule);
        }
    }
    Ok(rules)
}

/// Whether this place is in the folder, wherever links lead.
fn is_in(place: &Path, folder: &str) -> bool {
    let folder = crate::paths::real(Path::new(&crate::workspace::clean_path_input(folder)));
    match (crate::paths::real(place), folder) {
        (Ok(place), Ok(folder)) => folder.is_absolute() && place.starts_with(folder),
        _ => false,
    }
}

/// Let the AI of this command read the chosen places.
pub(crate) fn allow(spec: &mut CommandSpec, places: &[String]) -> Result<(), String> {
    if places.is_empty() {
        return Ok(());
    }
    if spec.executable == crate::direct::PROGRAM {
        crate::direct::let_read(&mut spec.args, places);
        return Ok(());
    }
    let rules = rules_of(places, spec.working_dir.as_deref())?;
    if rules.is_empty() {
        return Ok(());
    }
    let rules = rules.join(",");
    let known = spec.args.iter().position(|arg| arg == FLAG);
    match known.and_then(|at| spec.args.get_mut(at + 1)) {
        Some(value) if value.is_empty() => *value = rules,
        Some(value) => {
            value.push(',');
            value.push_str(&rules);
        }
        // It takes every value up to the next flag, so it stands before one.
        None => {
            spec.args.splice(0..0, [FLAG.to_string(), rules]);
        }
    }
    Ok(())
}

/// `Read(//full/path)`. A link needs a rule for where it leads, too.
fn rules_for(place: &Path) -> Result<Vec<String>, String> {
    if !place.is_absolute() {
        return Ok(Vec::new());
    }
    let real = crate::paths::real(place).unwrap_or_else(|_| place.to_path_buf());
    let both = [place, real.as_path()];
    if both.iter().any(|path| crate::direct::is_private(path)) {
        return Ok(Vec::new());
    }
    let all = if real.is_dir() { "/**" } else { "" };
    let mut rules = Vec::new();
    for path in both {
        // The top of the disk is not a choice.
        let Some(path) = rooted(path)? else {
            return Ok(Vec::new());
        };
        rules.push(format!("Read(/{path}{all})"));
    }
    rules.dedup();
    Ok(rules)
}

/// The path from the top with `/`, as Claude Code writes it: `/home/me/a.txt`,
/// and `/c/Users/me/a.txt` for Windows. None for the top of the disk, and a
/// sentence for a name that would open more than itself, or that ends the rule.
fn rooted(path: &Path) -> Result<Option<String>, String> {
    let text = path.to_string_lossy();
    let text = if cfg!(windows) {
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
        let Some((drive, rest)) = text.split_once(':') else {
            return Ok(None);
        };
        format!("/{}{}", drive.to_ascii_lowercase(), rest.replace('\\', "/"))
    } else {
        text.into_owned()
    };
    let text = text.trim_end_matches('/');
    if text.matches('/').count() < 2 {
        return Ok(None);
    }
    if let Some(problem) = crate::workspace::path_name_problem(text) {
        return Err(problem);
    }
    if let Some((name, sign)) = rule_sign(text) {
        return Err(format!(
            "The name “{name}” has “{sign}” in it, so this AI cannot be allowed to read it and nothing else. Rename it, then choose it again."
        ));
    }
    Ok(Some(text.to_string()))
}

/// The part of a path that no rule can name, and the sign that is why
/// (`ruleSign` in `picked-names.ts`).
fn rule_sign(path: &str) -> Option<(&str, char)> {
    let mut open: Vec<&str> = Vec::new();
    for name in path.split('/') {
        for sign in name.chars() {
            match sign {
                '*' | '?' | '[' | ']' | '{' | '}' | '\\' | char::REPLACEMENT_CHARACTER => {
                    return Some((name, sign))
                }
                '(' => open.push(name),
                ')' if open.pop().is_none() => return Some((name, sign)),
                _ => {}
            }
        }
    }
    Some((open.pop()?, '('))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::plain_steps_tests::{flow, step, Bench};
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;

    fn spec(args: &[&str]) -> CommandSpec {
        CommandSpec {
            executable: "claude".into(),
            args: args.iter().map(ToString::to_string).collect(),
            working_dir: None,
            stdin: None,
        }
    }

    #[test]
    fn a_chosen_file_can_be_read_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let file = root.join("list, new (1).txt");
        std::fs::write(&file, "a").unwrap();
        let file = file.to_string_lossy().into_owned();
        let mut one = spec(&["-p", "--verbose"]);
        allow(&mut one, &[file.clone(), file.clone()]).unwrap();
        assert_eq!(
            one.args,
            [FLAG, &format!("Read(/{file})"), "-p", "--verbose"]
        );
        // What the person allowed before stays.
        let mut more = spec(&["-p", FLAG, "Edit,WebFetch", "--chrome"]);
        allow(&mut more, &[file.clone(), root.to_string_lossy().into()]).unwrap();
        let both = format!(
            "Edit,WebFetch,Read(/{file}),Read(/{}/**)",
            root.to_string_lossy()
        );
        assert_eq!(more.args, ["-p", FLAG, &both, "--chrome"]);
    }

    #[test]
    fn a_link_opens_only_where_it_leads() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let (file, link) = (root.join("real.txt"), root.join("link.txt"));
        std::fs::write(&file, "a").unwrap();
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert_eq!(
            rules_for(&link).unwrap(),
            [
                format!("Read(/{})", link.to_string_lossy()),
                format!("Read(/{})", file.to_string_lossy())
            ]
        );
        // A link to a key stays closed, whatever its name says.
        let key = root.join("id_rsa");
        std::fs::write(&key, "a").unwrap();
        let innocent = root.join("notes.txt");
        std::os::unix::fs::symlink(&key, &innocent).unwrap();
        assert!(rules_for(&innocent).unwrap().is_empty());
    }

    #[test]
    fn some_names_open_nothing() {
        for name in [
            "relative.txt",
            "/",
            "/home",
            "/home/me/.env",
            "/home/me/.ssh/config",
        ] {
            assert_eq!(rules_for(Path::new(name)), Ok(Vec::new()), "{name}");
        }
        let mut none = spec(&["-p"]);
        allow(&mut none, &["relative.txt".into()]).unwrap();
        assert_eq!(none.args, ["-p"]);
    }

    #[test]
    fn a_name_that_no_rule_can_hold_is_said_and_never_left_out() {
        let shared: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/picked-names.json")).unwrap();
        for case in shared["rules"].as_array().unwrap() {
            let path = case["path"].as_str().unwrap();
            let sign = case["sign"].as_str().and_then(|sign| sign.chars().next());
            let expected = sign.map(|sign| (case["at"].as_str().unwrap(), sign));
            assert_eq!(rule_sign(path), expected, "{path}");
            let rules = rules_for(Path::new(path));
            match expected {
                None => assert_eq!(rules, Ok(vec![format!("Read(/{path})")])),
                Some((at, sign)) => {
                    let error = rules.unwrap_err();
                    let named = format!("The name “{at}” has “{sign}” in it");
                    assert!(error.contains(&named), "{error}");
                }
            }
        }
        for case in shared["keeps"].as_array().unwrap() {
            let path = case["path"].as_str().unwrap();
            let problem = crate::workspace::path_name_problem(path);
            assert_eq!(problem.as_deref(), case["says"].as_str(), "{path}");
            assert_eq!(problem.is_none(), case["ok"].as_bool().unwrap(), "{path}");
        }
        // Not one file less than the person chose.
        let mut some = spec(&["-p"]);
        let chosen = ["/home/me/a.txt".to_string(), "/home/me/[b].txt".to_string()];
        assert!(allow(&mut some, &chosen).unwrap_err().contains("[b].txt"));
        assert_eq!(some.args, ["-p"]);
    }

    #[test]
    fn a_link_to_a_name_that_no_rule_can_hold_is_said_too() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        std::fs::write(root.join("a*.txt"), "a").unwrap();
        std::os::unix::fs::symlink(root.join("a*.txt"), root.join("plain.txt")).unwrap();
        let error = rules_for(&root.join("plain.txt")).unwrap_err();
        assert!(error.contains("The name “a*.txt” has “*” in it"), "{error}");
    }

    #[test]
    fn a_run_does_not_start_with_a_name_that_no_rule_can_hold() {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let mut files = Vec::new();
        for name in ["plain.txt", "page [id].txt"] {
            std::fs::write(root.join(name), "a").unwrap();
            files.push(root.join(name).display().to_string());
        }
        let elsewhere = tempfile::tempdir().unwrap();
        let elsewhere = elsewhere.path().display().to_string();
        let own = root.display().to_string();
        let inputs = HashMap::from([("files".to_string(), files.join("\n"))]);
        for (id, level, folder, starts) in [
            ("no-folder", "cliSettings", None, false),
            ("elsewhere", "cliSettings", Some(elsewhere), false),
            // In the folder where the AI works it needs no rule.
            ("own-folder", "cliSettings", Some(own), true),
            ("full-access", "fullAccess", None, true),
        ] {
            let profile = json!({
                "id": "writer", "name": "Writer", "adapter": "claude",
                "executable": std::env::current_exe().unwrap(), "permissionLevel": level,
            });
            let profile: AgentProfile = serde_json::from_value(profile).unwrap();
            bench.db.upsert_agent_profile(&profile).unwrap();
            let mut workflow = asks_for_files();
            workflow.id = id.into();
            for node in &mut workflow.nodes {
                if node.id == "think" {
                    node.config.working_dir.clone_from(&folder);
                }
            }
            bench.db.upsert_workflow(&workflow).unwrap();
            let engine = bench.engine();
            let started =
                engine.start_run_with_options(&workflow, id, &inputs, &Default::default());
            match started {
                Ok(_) => assert!(starts, "{id}"),
                Err(error) => {
                    assert!(!starts, "{id}: {error}");
                    let error = error.to_string();
                    let said = "The name “page [id].txt” has “[” in it, so this AI cannot be allowed to read it and nothing else. Rename it, then choose it again.";
                    assert!(error.contains(said), "{error}");
                }
            }
        }
    }

    #[test]
    fn every_chosen_file_can_be_read_or_none() {
        // The most that one input takes, each with a long path.
        let place = |index: usize, long: usize| format!("/home/me/{index}-{}", "x".repeat(long));
        let many: Vec<_> = (0..200).map(|index| place(index, 100)).collect();
        let twice = [many.clone(), many.clone()].concat();
        let mut all = spec(&["-p"]);
        allow(&mut all, &twice).unwrap();
        let rules = &all.args[1];
        assert_eq!(rules.split(',').count(), 200);
        assert!(many
            .iter()
            .all(|one| rules.contains(&format!("Read(/{one})"))));
        let longer: Vec<_> = (0..200).map(|index| place(index, 600)).collect();
        let mut none = spec(&["-p"]);
        assert_eq!(allow(&mut none, &longer).unwrap_err(), TOO_LONG);
        assert_eq!(none.args, ["-p"]);
    }

    #[test]
    fn a_run_does_not_start_with_files_that_do_not_all_fit() {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let mut deep = crate::paths::real(dir.path()).unwrap();
        for _ in 0..3 {
            deep = deep.join("y".repeat(200));
        }
        std::fs::create_dir_all(&deep).unwrap();
        let mut files: Vec<String> = Vec::new();
        for index in 0..200 {
            let file = deep.join(format!("{index}.txt"));
            std::fs::write(&file, "a").unwrap();
            files.push(file.display().to_string());
        }
        let workflow = asks_for_files();
        bench.db.upsert_workflow(&workflow).unwrap();
        for (level, starts) in [("cliSettings", false), ("fullAccess", true)] {
            let profile = json!({
                "id": "writer", "name": "Writer", "adapter": "claude",
                "executable": std::env::current_exe().unwrap(), "permissionLevel": level,
            });
            let profile: AgentProfile = serde_json::from_value(profile).unwrap();
            bench.db.upsert_agent_profile(&profile).unwrap();
            let inputs = HashMap::from([("files".to_string(), files.join("\n"))]);
            let started = bench.engine().start_run_with_options(
                &workflow,
                level,
                &inputs,
                &Default::default(),
            );
            match started {
                Ok(_) => assert!(starts, "{level}"),
                Err(error) => {
                    assert!(!starts, "{level}: {error}");
                    assert!(error.to_string().contains("Choose fewer files"), "{error}");
                }
            }
        }
    }

    fn asks_for_files() -> Workflow {
        let think = step(
            "think",
            "agent",
            json!({"agentProfileId": "writer", "prompt": "Read {{input.files}}"}),
        );
        let mut workflow = flow("w", vec![think]);
        workflow.inputs = serde_json::from_value(json!([
            {"name": "files", "kind": "files", "default": ""},
            {"name": "mailText", "kind": "file", "default": ""},
            {"name": "words", "default": ""},
        ]))
        .unwrap();
        workflow
    }

    #[test]
    fn a_text_of_others_chooses_no_file() {
        let workflow = asks_for_files();
        let inputs = HashMap::from([
            (
                "files".to_string(),
                "/home/me/a.txt\n/home/me/b.txt".to_string(),
            ),
            ("mailText".to_string(), "/home/me/diary.txt".to_string()),
            ("words".to_string(), "/home/me/plans.txt".to_string()),
        ]);
        let mut inputs = inputs;
        let chosen = |inputs: &HashMap<String, String>| {
            of_run(&workflow, inputs, &Origins::of_run(&workflow, inputs, None))
        };
        let own = ["/home/me/a.txt", "/home/me/b.txt", "/home/me/diary.txt"];
        assert_eq!(chosen(&inputs), own);
        // What another AI writes when it starts the workflow is not a choice.
        let by_an_ai = Origins::of_ai(&workflow, &["files".to_string()]);
        assert_eq!(of_run(&workflow, &inputs, &by_an_ai), own[2..]);
        // The same words out of a mail are somebody else's.
        inputs.insert("watcherKind".into(), "NewMail".into());
        assert_eq!(chosen(&inputs), own[..2]);
    }

    #[tokio::test]
    async fn a_run_lets_the_ai_read_what_was_chosen_for_it() {
        let bench = Bench::new();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let (cli, log, file) = (root.join("claude"), root.join("calls"), root.join("a.txt"));
        std::fs::write(&file, "a").unwrap();
        let script = format!(
            "#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' \"$@\" > '{}'\n\
             echo '{{\"type\":\"result\",\"is_error\":false,\"result\":\"Done\"}}'\n",
            log.display()
        );
        std::fs::write(&cli, script).unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        let workflow = asks_for_files();
        bench.db.upsert_workflow(&workflow).unwrap();
        let rule = format!("Read(/{})", file.display());
        for (level, told) in [("cliSettings", true), ("fullAccess", false)] {
            let profile = json!({
                "id": "writer", "name": "Writer", "adapter": "claude", "executable": cli,
                "permissionLevel": level,
            });
            let profile: AgentProfile = serde_json::from_value(profile).unwrap();
            bench.db.upsert_agent_profile(&profile).unwrap();
            let inputs = HashMap::from([("files".to_string(), file.display().to_string())]);
            let engine = bench.engine();
            engine
                .start_run_with_options(&workflow, level, &inputs, &Default::default())
                .unwrap();
            engine.execute(workflow.clone(), level.into()).await;
            let row = bench.row(level, "think");
            assert_eq!(row.status, "succeeded", "{row:?}");
            let args = std::fs::read_to_string(&log).unwrap();
            let rules = args.lines().skip_while(|arg| *arg != FLAG).nth(1);
            let found = rules.is_some_and(|rules| rules.split(',').any(|one| one == rule));
            assert_eq!(found, told, "{level}: {args}");
        }
    }
}
