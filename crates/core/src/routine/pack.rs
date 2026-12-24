//! Makes the file of a routine from a workflow of this computer.
//!
//! What belongs to one person or one computer is left out: which AI, app,
//! service, mailbox or export it is, saved approvals, memory, earlier runs and
//! schedules. What is left is searched (`private.rs`). There is only a file
//! when nothing is left to decide, and it is tested as somebody else would get
//! it (`proof.rs`).

use super::private::{self, Decision, Find, Known};
use super::proof::{self, Places, Proof};
use super::{fit, Count, Fits, Opened, Routine, Sample, SampleAnswer, Tests};
use crate::db::SqliteDb;
use crate::engine::Engine;
use crate::examples::{self, Example, Outcome};
use crate::reach;
use crate::workflow::{Node, NodeKind, Workflow};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// What the person chose. Mirrors `RoutineWish` in `src/lib/routine.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Wish {
    /// The ids of the made-up examples that go along.
    pub examples: Vec<String>,
    pub description: String,
    pub author: String,
    pub license: String,
    pub decisions: Vec<Decision>,
}

/// Mirrors `MadeRoutine` in `src/lib/routine.ts`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Made {
    /// What the rules found in the file, with the place of each.
    pub finds: Vec<Find>,
    /// How many of them still need a decision or stop the file.
    pub open: usize,
    /// What stays here, in words.
    pub left_out: Vec<String>,
    /// How the examples ended, as somebody else would see it.
    pub proof: Option<Proof>,
    /// The file as it will be read. Without it, something is left to decide.
    pub opened: Option<Opened>,
    pub file: Option<String>,
    pub file_name: String,
}

/// What the kinds of services are called (`src/lib/alerts.ts`).
fn service_kind(db: &SqliteDb, id: &str) -> String {
    let kind =
        crate::notify::service(db, id).and_then(|one| Some(one["kind"].as_str()?.to_string()));
    match kind.as_deref() {
        Some("ntfy") => "Phone (ntfy app)",
        Some("slack") => "Slack",
        Some("discord") => "Discord",
        Some("teams") => "Microsoft Teams",
        Some("email") => "Email",
        Some("webhook") => "Other webhook",
        Some("browser") => "A browser",
        _ => "A service",
    }
    .into()
}

/// The workflow without what belongs to this computer, and what that was.
fn plain_workflow(db: &SqliteDb, workflow: &Workflow) -> (Workflow, Vec<String>) {
    let mut out = workflow.clone();
    let mut left: Vec<String> = Vec::new();
    let mut leave = |text: &str| {
        if !left.iter().any(|known| known == text) {
            left.push(text.into());
        }
    };
    out.id = super::FILE_ID.into();
    // Which words of the person stay hidden is nobody else's business.
    crate::private_mode::keep_choice(&mut out, None);
    out.schema_version = crate::workflow::CURRENT_SCHEMA_VERSION;
    if let Some(defaults) = &mut out.defaults {
        if defaults.memory.take().is_some() {
            leave("What it remembers of earlier runs, and the name of that memory");
        }
    }
    for input in &mut out.inputs {
        let path = input.path_kind().is_some();
        if path
            && input
                .default
                .take_if(|path| !path.trim().is_empty())
                .is_some()
        {
            leave("The file or folder that a question at the start already had");
        }
    }
    for node in &mut out.nodes {
        let config = &mut node.config;
        if node.kind == NodeKind::Agent {
            let id = config.agent_profile_id.take().unwrap_or_default();
            let profile = db.get_agent_profile(&id).ok().flatten();
            let role = profile.and_then(|profile| profile.role);
            let own = config.agent_role.take().filter(|role| !role.is_empty());
            config.agent_role = Some(own.or(role).unwrap_or_else(|| "generalPurpose".to_string()));
            leave("Which AI you use, and what you allow it to do");
            if config.second_opinion.take().is_some() {
                leave("The other AIs that check an answer");
            }
        } else {
            config.agent_profile_id = None;
            config.agent_role = None;
        }
        if let Some(id) = config.mcp_server_id.as_mut().filter(|id| !id.is_empty()) {
            if let Some(server) = db.get_mcp_server(id).ok().flatten() {
                *id = server.name;
            }
            leave("Your sign-in to apps");
        }
        if let Some(to) = config.send_to.as_mut() {
            if !matches!(to.trim(), "" | "inbox") {
                *to = service_kind(db, to.trim());
                leave("Your services that get messages, with their names and addresses");
            }
        }
        if let Some(draft) = config.draft.as_mut() {
            if !draft.account.contains("{{") && !draft.account.trim().is_empty() {
                draft.account = "mailbox".into();
                leave("Your mailbox");
            }
        }
        if let Some(action) = config.app_action.as_mut() {
            action.account.clear();
            leave("Your sign-in to apps");
        }
        if let Some(website) = config.website.as_mut() {
            website.export_id = "website".into();
            leave("The website that you showed, and your sign-in there");
        }
        if let Some(http) = config.http.as_mut() {
            if let Some(from) = http.from.as_mut() {
                from.unfinished.clear();
            }
            if http.auth.is_some() {
                leave("Your keys. The file has only their names");
            }
        }
    }
    leave("Earlier runs, schedules and approvals that go on by themselves");
    (out, left)
}

/// The place in an action of `node`, called like the file calls it.
fn neutral_act(node: Option<&Node>, what: &str) -> String {
    let Some(node) = node else {
        return what.into();
    };
    let config = &node.config;
    let after = |mark: &str, place: &str| {
        let (start, _) = what.rsplit_once(mark)?;
        Some(format!("{start}{mark}{place}"))
    };
    let changed = match node.kind {
        NodeKind::Message if config.draft.is_some() => {
            after(" into ", "a mailbox that is not connected. Nothing is sent")
        }
        NodeKind::Message => match config.send_to.as_deref().unwrap_or("").trim() {
            "" | "inbox" => None,
            place => after("” to ", place),
        },
        NodeKind::Mcp => after("” of ", config.mcp_server_id.as_deref().unwrap_or("")),
        NodeKind::Http if config.app_action.is_some() => {
            let start = what.rsplit_once(crate::engine::WITH_CONNECTION);
            start.map(|(start, _)| start.to_string())
        }
        _ => None,
    };
    changed.unwrap_or_else(|| what.into())
}

/// What the example expects, with the names of the file.
pub(super) fn neutral_outcome(workflow: &Workflow, places: &Places, outcome: &Outcome) -> Outcome {
    let mut outcome = outcome.clone();
    // Whether it worked is found out again.
    outcome.untested.clear();
    for act in &mut outcome.actions {
        let node = workflow.nodes.iter().find(|node| node.id == act.node_id);
        act.what = neutral_act(node, &act.what);
    }
    places.outcome(outcome)
}

/// An example with the answers that still belong to its questions.
pub(crate) async fn sample(
    engine: &Engine,
    real: &Workflow,
    plain: &Workflow,
    example: &Example,
) -> Result<Sample, String> {
    let gone = engine
        .go_free(real, example, false)
        .await
        .map_err(crate::engine::plainly)?;
    let places = Places::here(gone.folder.as_deref());
    let texts = |mut value: Value| {
        private::each_text(&mut value, &|text| places.plain(text));
        value
    };
    let answers = gone.answers.into_iter().map(|one| SampleAnswer {
        step: one.node_id,
        text: places.plain(&one.result.stdout),
        failed: one.result.status == "failed",
        exit_code: one.result.exit_code,
        fresh: one.fresh,
        more: match one.result.structured {
            Value::Object(all) if all.is_empty() => Value::Null,
            mut more => {
                // Whose account it was, and of which company.
                if let Some(app) = more.get_mut("app").and_then(Value::as_object_mut) {
                    app.remove("account");
                    app.remove("company");
                }
                texts(more)
            }
        },
    });
    // Only values that the workflow still asks for.
    let asked = |name: &str| real.inputs.iter().any(|input| input.name == name);
    Ok(Sample {
        name: example.name.trim().into(),
        day: examples::day_in(example.at, example.zone),
        language: example.language.clone(),
        inputs: (example.inputs.iter())
            .filter(|(name, _)| asked(name))
            .map(|(name, value)| (name.clone(), places.plain(value)))
            .collect(),
        answers: answers.collect(),
        expected: neutral_outcome(plain, &places, &example.expected),
    })
}

/// The examples that the person chose. Only made-up ones may go.
fn chosen(db: &SqliteDb, workflow: &Workflow, wish: &Wish) -> Result<Vec<Example>, String> {
    let all = db.examples_of(&workflow.id).map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for id in &wish.examples {
        let Some(example) = all.iter().find(|one| one.id == *id) else {
            return Err("An example that you chose is gone. Choose again.".into());
        };
        if !example.invented {
            return Err(format!(
                "The example “{}” is not marked as made up, so it stays on this computer.",
                example.name
            ));
        }
        if example.from_n8n.is_some() {
            return Err(format!(
                "The example “{}” compares with n8n. Accept a result of this workflow for it first.",
                example.name
            ));
        }
        found.push(example.clone());
    }
    if found.len() > examples::MAX_CASES {
        return Err(format!(
            "One file has at most {} examples.",
            examples::MAX_CASES
        ));
    }
    Ok(found)
}

/// A name for the file that every system can have.
fn file_name(name: &str) -> String {
    let mapped: String = name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else {
                ' '
            }
        })
        .collect();
    let words: Vec<&str> = mapped.split_whitespace().collect();
    // A file system counts bytes, and some letters have four.
    let short: String = words.join(" ").chars().take(50).collect();
    let short = short.trim();
    let short = if short.is_empty() { "Routine" } else { short };
    format!("{short}.orchevia.json")
}

/// Make the file, as far as nothing is left to decide. It is tested each time.
pub async fn make(engine: &Engine, workflow: &Workflow, wish: &Wish) -> Result<Made, String> {
    make_with(engine, workflow, wish, &private::known_here()).await
}

pub(crate) async fn make_with(
    engine: &Engine,
    workflow: &Workflow,
    wish: &Wish,
    known: &Known,
) -> Result<Made, String> {
    let db = engine.db();
    if let Some(problem) = super::cannot_travel(workflow) {
        return Err(problem);
    }
    let (plain, left_out) = plain_workflow(db, workflow);
    let mut examples = Vec::new();
    for example in chosen(db, workflow, wish)? {
        examples.push(sample(engine, workflow, &plain, &example).await?);
    }
    let places = Places::here(None);
    let mut value = serde_json::to_value(&plain).map_err(|e| e.to_string())?;
    private::each_text(&mut value, &|text| places.plain(text));
    let plain: Workflow = serde_json::from_value(value).map_err(|e| e.to_string())?;
    let text = |text: &str| text.trim().replace("\r\n", "\n");
    let routine = Routine {
        version: super::VERSION,
        description: text(&wish.description),
        author: text(&wish.author),
        license: text(&wish.license),
        reach: reach::Reach::default(),
        needs: Vec::new(),
        fits: Fits::default(),
        examples,
        tests: None,
    };
    let mut finds = private::search(&plain, &routine, known);
    let (plain, mut routine) = private::replaced(&plain, &routine, &finds, &wish.decisions)?;
    // Another word can uncover something, so the file itself is searched too.
    for one in private::search(&plain, &routine, known) {
        let seen = finds.iter().any(|known| known.value == one.value);
        let ours = finds.iter().any(|known| known.word == one.value);
        if !seen && !ours {
            finds.push(one);
        }
    }
    let open = private::undecided(&finds, &wish.decisions).count();
    let mut made = Made {
        finds,
        open,
        left_out,
        proof: None,
        opened: None,
        file: None,
        file_name: file_name(&plain.name),
    };
    if open > 0 {
        return Ok(made);
    }
    routine.reach = reach::of(&plain, &fit::names(&plain));
    routine.needs = fit::needs(&plain);
    routine.fits = Fits {
        app: super::FIRST_APP.into(),
        systems: fit::systems(&plain),
        steps: fit::kinds(&plain),
    };
    let proof = proof::go(&plain, &routine).await?;
    if proof.count != Count::default() {
        routine.tests = Some(Tests {
            day: chrono::Local::now().format("%Y-%m-%d").to_string(),
            app: env!("CARGO_PKG_VERSION").into(),
            system: fit::System::here(),
            count: proof.count,
            steps: proof.steps.clone(),
        });
    }
    let file = written(&plain, &routine)?;
    // The person sees the file as the other one will.
    made.opened = Some(super::open(&file)?);
    made.proof = Some(proof);
    made.file = Some(file);
    Ok(made)
}

/// The workflow with its part `routine`, in a form that a person can read.
pub(crate) fn written(workflow: &Workflow, routine: &Routine) -> Result<String, String> {
    let broken = |error: serde_json::Error| format!("The file could not be written: {error}");
    let mut value = serde_json::to_value(workflow).map_err(broken)?;
    value["routine"] = serde_json::to_value(routine).map_err(broken)?;
    let mut text = serde_json::to_string_pretty(&value).map_err(broken)?;
    text.push('\n');
    if text.len() > super::MAX_BYTES {
        return Err("The file would have more than 5 MB. Choose fewer examples.".into());
    }
    Ok(text)
}
