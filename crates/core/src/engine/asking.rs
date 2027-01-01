//! What an AI step asks: put together in one place, so that a run sends just
//! what the preview shows. Here private values are hidden before a text leaves
//! this computer, and put back when the answer came (`private_mode.rs`).

use super::*;
use crate::answer_language::{Asked, Spoken};
use crate::feedback::RunFeedback;
use crate::language::Language;
use crate::private_mode::{Hidden, MayLeave, Privacy, Provider, Told, Veil};
use crate::private_text::Kind;
use crate::second_opinion::Text;
use std::collections::BTreeMap;
use std::path::Path;

/// Stands in a preview where a run has a value.
const NO_VALUE: &str = "(the value of ";
/// The largest file in which stand-ins are looked for.
const MAX_FILE: u64 = 5_000_000;

/// Where the texts of one AI step go, and what hides values from it.
#[derive(Clone)]
pub(super) struct Addressee {
    pub to: Provider,
    pub veil: Option<Veil>,
    privacy: Privacy,
    /// The language that it was asked for, which the run writes down.
    pub language: Option<Asked>,
}

impl Addressee {
    pub fn of(
        db: &Arc<SqliteDb>,
        run_id: &str,
        privacy: Privacy,
        profile: &AgentProfile,
    ) -> Result<Self, String> {
        let to = crate::private_mode::provider(profile);
        let veil = (privacy.hides() && !to.here)
            .then(|| Veil::of_run(db, run_id, &privacy))
            .transpose()?;
        Ok(Self {
            to,
            veil,
            privacy,
            language: None,
        })
    }

    /// The same for a text that nobody sends.
    fn apart(db: &SqliteDb, privacy: Privacy, profile: &AgentProfile) -> Self {
        let to = crate::private_mode::provider(profile);
        let veil = (privacy.hides() && !to.here).then(|| Veil::alone(db, &privacy));
        Self {
            to,
            veil,
            privacy,
            language: None,
        }
    }

    /// What the run writes down about it. No hidden value is in there.
    fn told(&self) -> Told {
        Told {
            may_leave: self.privacy.may_leave,
            to: self.to.name.clone(),
            here: self.to.here,
            hidden: self.veil.as_ref().map(Veil::counts).unwrap_or_default(),
            left_over: self.veil.as_ref().map(Veil::left_over).unwrap_or_default(),
            opens_files: !self.to.here && self.to.opens_files,
        }
    }

    /// Put the real values back into everything an AI wrote, and note what it
    /// got.
    pub fn settle(
        &self,
        texts: &mut [&mut String],
        metadata: &mut serde_json::Value,
        folder: Option<&str>,
    ) {
        if let Some(veil) = &self.veil {
            self.settle_files(veil, metadata, folder);
            for text in texts.iter_mut() {
                **text = veil.restore(text);
            }
            for name in ["agentActivity", "agentDigest", "permissionDenied"] {
                if let Some(value) = metadata.get_mut(name) {
                    veil.restore_json(value);
                }
            }
        }
        metadata[crate::private_mode::TOLD] = serde_json::json!(self.told());
        if let Some(asked) = &self.language {
            metadata[crate::answer_language::KEY] = serde_json::json!(asked);
        }
    }

    /// A program writes files by itself, with stand-ins in them. In a file that
    /// it made, they are replaced. One that was there before can hold the same
    /// words by itself, so there the person is told.
    fn settle_files(&self, veil: &Veil, metadata: &serde_json::Value, folder: Option<&str>) {
        if !self.to.opens_files {
            return;
        }
        let Some(folder) = folder.and_then(|folder| crate::paths::real(folder).ok()) else {
            return;
        };
        let files = metadata["agentDigest"]["files"].as_array();
        for file in files.into_iter().flatten() {
            let (Some(name), Some(change)) = (file["path"].as_str(), file["change"].as_str())
            else {
                continue;
            };
            let Some(path) = crate::paths::real(folder.join(Path::new(name)))
                .ok()
                .filter(|path| path.starts_with(&folder))
            else {
                continue;
            };
            let small = std::fs::symlink_metadata(&path)
                .is_ok_and(|about| about.is_file() && about.len() <= MAX_FILE);
            let Some(text) = small.then(|| std::fs::read_to_string(&path).ok()).flatten() else {
                continue;
            };
            if !veil.holds_stand_ins(&text) {
                continue;
            }
            let whole = veil.restore_file(name, &text);
            if change != "added" || std::fs::write(&path, whole).is_err() {
                veil.leave(format!("in the file {name}"));
            }
        }
    }
}

/// Notes what an AI gets in one try of a step.
#[derive(Clone)]
pub(super) struct Said {
    pub db: Arc<SqliteDb>,
    pub run_id: String,
    pub result_id: i64,
    pub to: Addressee,
}

impl Said {
    /// The day of the example, in a test on past work.
    pub fn day(&self) -> Option<chrono::NaiveDate> {
        let run = self.db.get_run(&self.run_id).ok().flatten()?;
        run.execution.trial.map(|trial| trial.date())
    }

    /// `part`: `task`, or the tool whose answer it is.
    pub fn note(&self, part: &str, text: &str) {
        let _ = self.db.note_sent(&self.run_id, self.result_id, part, text);
        if self.to.privacy.may_leave == MayLeave::Everything && !self.to.to.here {
            // The Check before running can offer to hide them next time.
            crate::private_mode::offer::note(&self.db, &self.run_id, &self.to.to.name, text);
        }
    }
}

/// What the AI of a step gets, before a run.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub may_leave: MayLeave,
    pub to: Provider,
    /// Empty when the step is refused.
    pub text: String,
    pub hidden: BTreeMap<Kind, usize>,
    /// Some values come from the last run. Otherwise they are examples.
    pub last_run: bool,
    /// The workflow or the step has limits for tools and helpers. A run adds
    /// what is left of them.
    pub adds_limits: bool,
    /// The AI can open files or use tools, and gets those texts as well.
    pub gets_more: bool,
    /// Why the step does not start with the choice of the workflow.
    pub refused: Option<String>,
}

/// Put the question of a step together as a run would, with these values of
/// the form. `past`: other values may come from the last run. Nothing is sent
/// or saved.
pub fn preview(
    db: &SqliteDb,
    workflow: &Workflow,
    node_id: &str,
    inputs: &HashMap<String, String>,
    past: bool,
) -> Result<(Preview, Vec<Hidden>), String> {
    let step = workflow.nodes.iter().find(|node| node.id == node_id);
    let node = step.ok_or("This step is not there any more.")?;
    let id = node.config.agent_profile_id.as_deref().unwrap_or("");
    let profile = db
        .get_effective_agent_profile(id)
        .map_err(|e| e.to_string())?
        .ok_or("Choose an AI for this step first.")?;
    let last = match past {
        true => last_run(db, &workflow.id)?,
        false => None,
    };
    let (run, mut rows) = last.unzip();
    let rows: &mut Vec<StoredNodeResult> = rows.get_or_insert_default();
    rows.retain(|row| row.node_id != node_id);
    let then = run.map(|run| run.inputs).unwrap_or_default();
    let mut from_last = !rows.is_empty();
    let mut values = HashMap::new();
    for input in &workflow.inputs {
        let filled = |value: Option<&String>| value.filter(|one| !one.trim().is_empty()).cloned();
        let value = filled(inputs.get(&input.name)).or_else(|| {
            let old = filled(then.get(&input.name));
            from_last |= old.is_some();
            old.or_else(|| filled(input.default.as_ref()))
        });
        let label = input.shown_name();
        values.insert(
            input.name.clone(),
            value.unwrap_or_else(|| format!("{NO_VALUE}“{label}”)")),
        );
    }
    let name = |id: &str| {
        let node = workflow.nodes.iter().find(|node| node.id == id);
        node.map_or(id.to_string(), sending::step_name)
    };
    for id in &node.config.context_refs {
        if !rows.iter().any(|row| row.node_id == *id) {
            rows.push(StoredNodeResult {
                id: 0,
                run_id: String::new(),
                node_id: id.clone(),
                status: "succeeded".into(),
                exit_code: None,
                stdout: crate::rehearsal::no_answer(&name(id)),
                stderr: String::new(),
                error: None,
                started_at: chrono::Utc::now(),
                finished_at: None,
                attempt: 1,
                duration_ms: 0,
                structured_json: String::new(),
            });
        }
    }
    let names = (&*workflow.id, &*workflow.name, "run");
    let now = Moment::of(chrono::Utc::now());
    let told = crate::answer_language::of_results(workflow.defaults.as_ref(), || Language::of(db));
    let mut vars = vars_of_rows(names, Some(now), &values, rows, told);
    let template = crate::ai_rules::task_of(workflow.defaults.as_ref(), node);
    for used in crate::prompt::referenced_variables(&template) {
        if vars.contains_key(&used) {
            continue;
        }
        let step = used
            .strip_prefix("node.")
            .and_then(|rest| rest.split('.').next());
        let value = match step {
            Some(id) => crate::rehearsal::no_answer(&name(id)),
            None => format!("{NO_VALUE}“{used}”)"),
        };
        vars.insert(used, value);
    }
    let memory = crate::run_memory::peek_for_run(db, workflow, None, &values).unwrap_or_default();
    let mut privacy = crate::private_mode::of(db, workflow);
    if let Some(memory) = &memory {
        privacy = privacy.and(crate::private_mode::of_memory(db, &memory.id));
    }
    let refused = crate::private_mode::strict::conflict(&privacy, node, Some(&profile), None);
    let to = Addressee::apart(db, privacy, &profile);
    let places = places_in(workflow);
    let once = crate::once::is_known(db, &workflow.id).map_err(|e| e.to_string())?;
    let question = question(
        Parts {
            node,
            vars,
            rows,
            origins: &crate::outside::Origins::of_run(workflow, &values, None),
            places: &places,
            correction: None,
            memory: memory.as_ref(),
            final_step: !once && crate::workflow::result_step_ids(workflow).contains(node_id),
            rehearsal: false,
            language: Spoken::of(workflow.defaults.as_ref(), node, Language::of(db)),
            rules: crate::ai_rules::of(workflow.defaults.as_ref(), node),
        },
        &to,
    )?;
    let limits = workflow.limits.clone().unwrap_or_default();
    let gets_more = to.to.opens_files
        || profile.connection.as_ref().is_some_and(|one| {
            one.web
                || one.is_elsewhere()
                || !one.apps.is_empty()
                || one.files != crate::direct::FileAccess::None
        });
    let text = match refused {
        Some(_) => String::new(),
        None => question.text,
    };
    let hidden = match (&to.veil, &refused) {
        (Some(veil), None) => veil.hidden(),
        _ => Vec::new(),
    };
    let mut counts = BTreeMap::new();
    for one in &hidden {
        *counts.entry(one.kind).or_default() += 1;
    }
    let preview = Preview {
        may_leave: to.privacy.may_leave,
        to: to.to,
        text,
        hidden: counts,
        last_run: from_last,
        adds_limits: limits.max_agent_attempts.is_some()
            || limits.max_tool_calls.is_some()
            || limits.max_subagents.is_some()
            || limits.spend_limit_usd.is_some()
            || node.config.max_tool_calls.is_some()
            || node.config.max_subagents.is_some(),
        gets_more,
        refused: refused.map(|conflict| conflict.text()),
    };
    Ok((preview, hidden))
}

/// The newest run that really did something, with its results.
fn last_run(
    db: &SqliteDb,
    workflow_id: &str,
) -> Result<Option<(crate::db::StoredRun, Vec<StoredNodeResult>)>, String> {
    let runs = db
        .list_workflow_runs(workflow_id, 20)
        .map_err(|e| e.to_string())?;
    let Some(run) = runs
        .into_iter()
        .find(|run| !run.execution.options.practice())
    else {
        return Ok(None);
    };
    let rows = db.list_node_results(&run.id).map_err(|e| e.to_string())?;
    Ok(Some((run, run_controls::current_results(&rows))))
}

/// The inputs that name a file or a folder.
pub(super) fn places_in(workflow: &Workflow) -> HashSet<String> {
    let inputs = workflow.inputs.iter();
    inputs
        .filter(|input| input.kind.is_some())
        .map(|input| input.name.clone())
        .collect()
}

/// The feedback that a step is being corrected for in this run.
pub(super) struct Correction {
    /// What its rows carry.
    pub meta: serde_json::Value,
    pub items: Vec<RunFeedback>,
    /// The step's earlier result.
    pub previous: String,
}

/// Everything that the question of an AI step is made of.
pub(super) struct Parts<'a> {
    pub node: &'a Node,
    pub vars: HashMap<String, String>,
    pub rows: &'a [StoredNodeResult],
    pub origins: &'a crate::outside::Origins,
    /// Inputs that name a file or a folder.
    pub places: &'a HashSet<String>,
    pub correction: Option<&'a Correction>,
    pub memory: Option<&'a crate::run_memory::RunMemory>,
    pub final_step: bool,
    pub rehearsal: bool,
    /// `None`: the workflow does not say in which language.
    pub language: Option<Spoken>,
    /// What every AI step of this workflow keeps to.
    pub rules: Option<&'a str>,
}

pub(super) struct Question {
    /// As the AI gets it.
    pub text: String,
    /// The language that it asks for.
    pub language: Option<Asked>,
    /// The round of questions to the person that an answer may start.
    pub round: Option<u32>,
}

/// Whether a value is a text, and not a number or a mark of Orchevia.
fn is_text(name: &str) -> bool {
    !matches!(
        name,
        "workflow.id"
            | "run.id"
            | "run.date"
            | "run.time"
            | "run.weekday"
            | "itemIndex"
            | "input.watcherKind"
    ) && !(name.starts_with("node.")
        && [".status", ".visits", ".exitCode", ".severity"]
            .iter()
            .any(|end| name.ends_with(end)))
}

/// What a step may have to answer: the texts that somebody else wrote, or
/// without one the longer texts of the form, where people paste a message.
fn texts_to_answer<'a>(
    node: &Node,
    vars: &'a HashMap<String, String>,
    rows: &'a [StoredNodeResult],
    origins: &crate::outside::Origins,
    places: &HashSet<String>,
) -> Vec<&'a str> {
    use crate::outside::Outside;
    let is_known = |text: &&str| {
        let nothing = crate::rehearsal::no_answer("");
        let nothing = nothing.split('“').next().unwrap_or("");
        !text.trim().is_empty() && !text.starts_with(NO_VALUE) && !text.starts_with(nothing)
    };
    let used = crate::prompt::referenced_variables(node.config.prompt.as_deref().unwrap_or(""));
    let used = || used.iter().filter(|name| is_text(name));
    let given = used().filter(|name| origins.get(name) == Some(Outside::Text));
    let handed = (node.config.context_refs.iter())
        .filter(|id| origins.get(&format!("node.{id}")) == Some(Outside::Text))
        .filter_map(|id| rows.iter().rev().find(|row| row.node_id == **id))
        .map(|row| row.stdout.as_str());
    let from_outside: Vec<&str> = given
        .filter_map(|name| vars.get(name).map(String::as_str))
        .chain(handed)
        .filter(is_known)
        .collect();
    if !from_outside.is_empty() {
        return from_outside;
    }
    used()
        .filter(|name| {
            name.strip_prefix("input.")
                .is_some_and(|input| !places.contains(input))
        })
        .filter_map(|name| vars.get(name).map(String::as_str))
        .filter(is_known)
        .filter(|text| crate::answer_language::is_long(text))
        .collect()
}

/// Hide the values that a template uses. Everything else is only read, so that
/// a name which one text gives away is hidden in all of them.
fn cover_vars(
    veil: &Veil,
    template: &str,
    vars: &mut HashMap<String, String>,
    keep: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let mut names: Vec<&String> = vars.keys().filter(|name| is_text(name)).collect();
    names.sort();
    for name in names {
        veil.learn(&vars[name]);
    }
    // In the order of the template, so the first person in it is "Person 1".
    let mut used = crate::prompt::referenced_variables(template);
    used.sort_by_key(|name| template.find(name.as_str()));
    for name in used.iter().filter(|name| is_text(name)) {
        if let Some(value) = vars.get_mut(name) {
            *value = match keep(name) {
                true => veil.keep(value),
                false => veil.cover(value)?,
            };
        }
    }
    Ok(())
}

fn cover_items(veil: &Veil, items: &[RunFeedback]) -> Result<Vec<RunFeedback>, String> {
    let mut covered = items.to_vec();
    for item in &mut covered {
        item.text = veil.cover(&item.text)?;
        item.decision = veil.cover(&item.decision)?;
    }
    Ok(covered)
}

/// What an AI step asks for, with the values that it has now: the name of its
/// work in the record. What earlier runs did and what the person was asked
/// meanwhile say nothing about that.
pub(super) fn asked(db: &SqliteDb, task: &TaskInput) -> String {
    let config = &task.node.config;
    let template = task.whole_task();
    let whole = || {
        let (run, id) = (&task.run_id, &task.workflow_id);
        let vars = build_vars(db, id, &task.workflow_name, run, &task.inputs).ok()?;
        let (rendered, missing) = render_prompt(&template, &vars);
        missing.is_empty().then_some(())?;
        let rows = db.list_node_results(run).ok()?;
        let mut text = crate::prompt::compose_agent_context(
            &rendered,
            &config.context_refs,
            config.context_max_chars,
            &rows,
            &task.origins,
        )
        .ok()?;
        if let Some(one) = correction_context(db, run, &task.node.id, &rows) {
            let more = crate::feedback::correction_section(&one.items, &one.previous);
            text.push_str(&more);
        }
        Some(text)
    };
    // Then the step stops with a reason before it asks.
    whole().unwrap_or(template)
}

/// The question of an AI step.
pub(super) fn question(parts: Parts<'_>, to: &Addressee) -> Result<Question, String> {
    let Parts {
        node,
        mut vars,
        rows,
        origins,
        places,
        correction,
        memory,
        final_step,
        rehearsal,
        language,
        rules,
    } = parts;
    let veil = to.veil.as_ref();
    let config = &node.config;
    // From the texts as they are: "Person 1" belongs to no language.
    let language =
        language.map(|spoken| spoken.section(&texts_to_answer(node, &vars, rows, origins, places)));
    // The rules first, with the same variables and the same private words.
    let task = config.prompt.as_deref().unwrap_or("");
    let mut template = crate::ai_rules::before_task(rules, task);
    let mut covered_rows = None;
    if let Some(veil) = veil {
        template = crate::private_mode::veil::clean(&template);
        let context = |id: &String| {
            let mut found = rows.iter().enumerate().rev();
            found.find(|(_, row)| {
                row.node_id == *id
                    && row.status != "checked"
                    && !crate::questions::is_question_row(&row.status)
            })
        };
        for (_, row) in config.context_refs.iter().filter_map(context) {
            veil.learn(&row.stdout);
            veil.learn(&row.stderr);
        }
        if let Some(memory) = memory {
            veil.learn(&memory.text);
        }
        cover_vars(veil, &template, &mut vars, |name| {
            to.to.opens_files
                && (origins.is_place(name)
                    || name
                        .strip_prefix("input.")
                        .is_some_and(|input| places.contains(input)))
        })?;
        let mut all = rows.to_vec();
        for (index, _) in config.context_refs.iter().filter_map(context) {
            all[index].stdout = veil.cover(&all[index].stdout)?;
            all[index].stderr = veil.cover(&all[index].stderr)?;
        }
        covered_rows = Some(all);
    }
    origins.mark(&mut vars);
    let (rendered, missing) = render_prompt(&template, &vars);
    if !missing.is_empty() {
        return Err(format!(
            "Missing prompt variables: {}. Referenced inputs must come from completed upstream nodes.",
            missing.join(", ")
        ));
    }
    let mut text = crate::prompt::compose_agent_context(
        &rendered,
        &config.context_refs,
        config.context_max_chars,
        covered_rows.as_deref().unwrap_or(rows),
        origins,
    )?;
    let hide = |text: String| match veil {
        Some(veil) => veil.cover(&text),
        None => Ok(text),
    };
    // Feedback being corrected on this step travels with its prompt.
    if let Some(correction) = correction {
        let previous = hide(correction.previous.clone())?;
        let items = match veil {
            Some(veil) => cover_items(veil, &correction.items)?,
            None => correction.items.clone(),
        };
        text.push_str(&crate::feedback::correction_section(&items, &previous));
    }
    // What earlier runs did, when this run continues a memory.
    if let Some(memory) = memory.filter(|_| config.include_memory != Some(false)) {
        text.push_str(&hide(crate::run_memory::agent_section(memory))?);
    }
    text.push_str(&crate::outside::outside_note(&text));
    text.push_str(&hide(crate::checks::section(&crate::checks::on(node)))?);
    // The questions this visit asked with the person's answers, then whether
    // the step may ask (more). Last, so the reply format is what it reads last.
    let history = crate::questions::visit_history(rows, &node.id);
    let asked = hide(crate::questions::history_section(&history))?;
    if let Some(veil) = veil {
        // Together two texts can say more than each alone.
        text = veil.cover_whole(&text)?;
        text.push_str(&veil.note(&format!("{text}{asked}")));
    }
    if let Some((section, _)) = &language {
        text.push_str(section);
    }
    // The workflow's last word gets a short, formatted result for the person.
    if final_step {
        text.push_str(crate::prompt::FINAL_RESULT_SECTION);
    }
    text.push_str(&asked);
    let round = if config.ask_questions == Some(true) {
        let allowed = crate::questions::allowed_rounds(config.max_question_rounds);
        let asked = u32::try_from(history.len()).unwrap_or(u32::MAX);
        text.push_str(&crate::questions::protocol_section(asked, allowed));
        (asked < allowed).then_some(asked + 1)
    } else {
        None
    };
    if rehearsal {
        text.push_str(crate::rehearsal::NOTE);
    }
    if let Some(veil) = veil {
        text = veil.written(&text);
    }
    Ok(Question {
        text,
        round,
        language: language.map(|(_, asked)| asked),
    })
}

/// What a check of feedback is made of.
pub(super) struct Check<'a> {
    pub node: &'a Node,
    pub vars: HashMap<String, String>,
    pub origins: &'a crate::outside::Origins,
    pub latest: String,
    /// The later step that the feedback was written on, with its result.
    pub written_on: Option<(String, String)>,
    pub items: &'a [RunFeedback],
    pub rehearsal: bool,
    pub language: Option<Spoken>,
}

/// The question of a feedback check.
pub(super) fn check_question(check: Check<'_>, to: &Addressee) -> Result<String, String> {
    let Check {
        node,
        mut vars,
        origins,
        mut latest,
        mut written_on,
        items,
        rehearsal,
        language,
    } = check;
    let veil = to.veil.as_ref();
    let mut template = node.config.prompt.clone().unwrap_or_default();
    let mut items = items.to_vec();
    if let Some(veil) = veil {
        template = crate::private_mode::veil::clean(&template);
        cover_vars(veil, &template, &mut vars, |_| false)?;
        latest = veil.cover(&latest)?;
        if let Some((_, result)) = &mut written_on {
            *result = veil.cover(result)?;
        }
        items = cover_items(veil, &items)?;
    }
    origins.mark(&mut vars);
    let (mut instructions, _) = render_prompt(&template, &vars);
    instructions.push_str(&crate::outside::outside_note(&instructions));
    if let Some(veil) = veil {
        // Before a long text is shortened.
        instructions = veil.cover_whole(&instructions)?;
    }
    // Display labels may be edited online. Use local IDs in the agent prompt,
    // as the other node references already do.
    let mut text = crate::feedback::check_prompt(&crate::feedback::CheckPrompt {
        step_label: &node.id,
        instructions: &instructions,
        latest_result: &latest,
        written_on: (written_on.as_ref()).map(|(id, result)| (id.as_str(), result.as_str())),
        items: &items,
        language: language.map(Spoken::to_person),
    });
    if rehearsal {
        text.push_str(crate::rehearsal::NOTE);
    }
    match veil {
        Some(veil) => {
            // First, because the form of the reply has to be the last word.
            let note = veil.note(&text);
            let whole = format!("{note}\n\n{text}");
            Ok(veil.written(whole.trim_start()))
        }
        None => Ok(text),
    }
}

/// What an AI step worked from, in the words that another AI gets.
pub(super) struct Worked {
    /// The task, with the number and the name of a text where its value was.
    pub task: String,
    pub texts: Vec<Text>,
}

/// Take the question of a step apart into its task and its texts. `told`: what
/// the person said to it in this run.
pub(super) fn worked_from(
    workflow: &Workflow,
    node: &Node,
    vars: &HashMap<String, String>,
    rows: &[StoredNodeResult],
    memory: Option<&crate::run_memory::RunMemory>,
    told: Vec<Text>,
) -> Worked {
    let config = &node.config;
    let template = config.prompt.as_deref().unwrap_or("");
    let step = |id: &str| {
        let node = workflow.nodes.iter().find(|node| node.id == id);
        node.map_or(id.to_string(), sending::step_name)
    };
    let human = |name: &str| match name.split_once('.') {
        Some(("input", input)) => {
            let known = workflow.inputs.iter().find(|one| one.name == input);
            let label = known.and_then(|one| one.label.as_deref());
            label.unwrap_or(input).to_string()
        }
        Some(("node", rest)) => match rest.split_once('.') {
            None => step(rest),
            Some((id, "output")) => step(id),
            Some((id, part)) => {
                format!("{}: {}", step(id), part.trim_start_matches("output."))
            }
        },
        _ => name.to_string(),
    };
    let mut used = crate::prompt::referenced_variables(template);
    used.sort_by_key(|name| template.find(name.as_str()));
    let mut texts: Vec<Text> = Vec::new();
    let mut values = vars.clone();
    for name in used.iter().filter(|name| is_text(name)) {
        let Some(value) = values.get_mut(name) else {
            continue;
        };
        if value.trim().is_empty() {
            *value = "(empty)".into();
            continue;
        }
        let one = Text {
            name: human(name),
            text: std::mem::take(value),
        };
        let known = texts.iter().position(|other| *other == one);
        let at = known.unwrap_or_else(|| {
            texts.push(one);
            texts.len() - 1
        });
        *value = format!("[Text {}: {}]", at + 1, texts[at].name);
    }
    let refs = config.context_refs.len();
    for (index, id) in config.context_refs.iter().enumerate() {
        let row = rows.iter().rev().find(|row| {
            row.node_id == *id
                && row.status != "checked"
                && !crate::questions::is_question_row(&row.status)
        });
        let Some(row) = row else { continue };
        let one = Text {
            name: step(id),
            // No more than the AI that wrote the answer got.
            text: crate::prompt::context_excerpt(row, index, refs, config.context_max_chars),
        };
        if !one.text.trim().is_empty() && !texts.contains(&one) {
            texts.push(one);
        }
    }
    if let Some(memory) = memory.filter(|_| config.include_memory != Some(false)) {
        texts.push(Text {
            name: "What earlier runs did".into(),
            text: memory.text.clone(),
        });
    }
    texts.extend(told);
    Worked {
        task: render_prompt(template, &values).0,
        texts,
    }
}

/// The question to an AI that checks an answer, or to the one that wrote it.
/// Tells whether it holds everything.
pub(super) fn opinion_question(
    mut parts: crate::second_opinion::Parts,
    veil: Option<&Veil>,
) -> Result<(String, bool), String> {
    use crate::second_opinion::{prompt, Ask, Prompt};
    let Some(veil) = veil else {
        let Prompt { found, does, cut } = prompt(parts);
        return Ok((format!("{found}{does}"), cut));
    };
    parts.task = crate::private_mode::veil::clean(&parts.task);
    veil.learn(&parts.task);
    for one in &parts.texts {
        veil.learn(&one.text);
    }
    veil.learn(&parts.answer);
    let cover = |text: &mut String| -> Result<(), String> {
        *text = veil.cover(text)?;
        Ok(())
    };
    cover(&mut parts.task)?;
    for one in &mut parts.texts {
        cover(&mut one.name)?;
        cover(&mut one.text)?;
    }
    cover(&mut parts.answer)?;
    cover(&mut parts.rules)?;
    if let Ask::Again(points) | Ask::Reply(points) = &mut parts.ask {
        for point in points {
            let again = point.again.as_mut();
            for said in [Some(&mut point.said), again].into_iter().flatten() {
                cover(&mut said.words)?;
                cover(&mut said.why)?;
                cover(&mut said.quote)?;
                cover(&mut said.instead)?;
            }
            if let Some(reply) = &mut point.reply {
                cover(&mut reply.why)?;
                cover(&mut reply.quote)?;
            }
        }
    }
    let Prompt { found, does, cut } = prompt(parts);
    // Together two texts can say more than each alone.
    let found = veil.cover_whole(&found)?;
    let note = veil.note(&format!("{found}{does}"));
    let whole = format!("{note}\n\n{found}{does}");
    Ok((veil.written(whole.trim_start()), cut))
}
