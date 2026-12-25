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
    let message = rules_of(&places).err()?;
    let node = workflow.nodes.iter().find(|node| {
        let id = node.config.agent_profile_id.as_deref();
        let profile = id.and_then(|id| db.get_effective_agent_profile(id).ok().flatten());
        profile.is_some_and(|one| one.adapter == AdapterKind::Claude && asks_first(&one))
    })?;
    Some(ValidationIssue {
        code: "chosen-files-too-long".into(),
        message,
        severity: ValidationSeverity::Error,
        node_id: Some(node.id.clone()),
        edge_id: None,
    })
}

/// The rules for all of them. Never only for some: the AI would work with a
/// part of the files, and nobody would know.
fn rules_of(places: &[String]) -> Result<Vec<String>, String> {
    let mut rules: Vec<String> = Vec::new();
    let mut length = 0;
    for rule in places.iter().flat_map(|place| rules_for(Path::new(place))) {
        if rules.contains(&rule) {
            continue;
        }
        length += rule.len() + 1;
        if length > MAX_RULES {
            return Err(TOO_LONG.into());
        }
        rules.push(rule);
    }
    Ok(rules)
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
    let rules = rules_of(places)?;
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
fn rules_for(place: &Path) -> Vec<String> {
    if !place.is_absolute() {
        return Vec::new();
    }
    let real = crate::paths::real(place).unwrap_or_else(|_| place.to_path_buf());
    let both = [place, real.as_path()];
    if both.iter().any(|path| crate::direct::is_private(path)) {
        return Vec::new();
    }
    let all = if real.is_dir() { "/**" } else { "" };
    let rules: Option<Vec<String>> = both
        .iter()
        .map(|path| Some(format!("Read(/{}{all})", rooted(path)?)))
        .collect();
    let mut rules = rules.unwrap_or_default();
    rules.dedup();
    rules
}

/// The path from the top with `/`, as Claude Code writes it: `/home/me/a.txt`,
/// and `/c/Users/me/a.txt` for Windows. None for a name that would open more
/// than itself, or that ends the rule.
fn rooted(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    let text = if cfg!(windows) {
        let text = text.strip_prefix(r"\\?\").unwrap_or(text);
        let (drive, rest) = text.split_once(':')?;
        format!("/{}{}", drive.to_ascii_lowercase(), rest.replace('\\', "/"))
    } else {
        text.to_string()
    };
    let text = text.trim_end_matches('/');
    // The top of the disk is not a choice.
    if text.matches('/').count() < 2 {
        return None;
    }
    let mut open = 0i32;
    for c in text.chars() {
        match c {
            '*' | '?' | '[' | ']' | '{' | '}' | '\\' => return None,
            c if c.is_control() => return None,
            '(' => open += 1,
            ')' if open == 0 => return None,
            ')' => open -= 1,
            _ => {}
        }
    }
    (open == 0).then(|| text.to_string())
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
            rules_for(&link),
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
        assert!(rules_for(&innocent).is_empty());
    }

    #[test]
    fn some_names_open_nothing() {
        for name in [
            "relative.txt",
            "/",
            "/home",
            "/home/me/*.txt",
            "/home/me/a?.txt",
            "/home/me/[a].txt",
            "/home/me/{a,b}.txt",
            "/home/me/smile :).txt",
            "/home/me/open (.txt",
            "/home/me/two\nlines.txt",
            "/home/me/.env",
            "/home/me/.ssh/config",
        ] {
            assert!(rules_for(Path::new(name)).is_empty(), "{name}");
        }
        let mut none = spec(&["-p"]);
        allow(&mut none, &["relative.txt".into()]).unwrap();
        assert_eq!(none.args, ["-p"]);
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
