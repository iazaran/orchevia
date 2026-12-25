//! What may leave this computer (v1.2.0): the choice of a person for one
//! workflow or for all, and what follows from it when a step works.
//!
//! - `everything`: a step sends what it needs, as always.
//! - `hide`: an AI outside this computer gets "Person 1" instead of a name.
//!   Its answer gets the name back here ([`veil`]). Rules find the values
//!   (`private_text.rs`), and rules cannot find everything.
//! - `local`: only AIs on this computer work, and a step that would send or
//!   fetch something is refused ([`strict`]).
//!
//! The choice of a workflow is in its `limits`. Every Orchevia before 1.2.0
//! refuses a workflow with a limit it does not know, so none of them runs it
//! with less protection. The words that a person lists stay in the settings of
//! this computer: never in a workflow, an export, or a run.

pub(crate) mod offer;
mod stand_ins;
pub(crate) mod store;
pub(crate) mod strict;
pub(crate) mod veil;

use crate::agents::{AdapterKind, AgentProfile};
use crate::db::{DbResult, SqliteDb};
use crate::private_text::{Kind, KINDS};
use crate::workflow::Workflow;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
pub use store::SentText;
pub(crate) use veil::Veil;

/// The choice for every workflow without its own.
const DEFAULT: &str = "privacy.default";
/// "Always hide these words". Never given to a browser.
const WORDS: &str = "privacy.words";
const MOST_WORDS: usize = 500;
const LONGEST_WORD: usize = 200;

/// Mirrored by `MayLeave` in `src/lib/private-mode.ts`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MayLeave {
    #[default]
    Everything,
    Hide,
    Local,
}

/// Mirrored by `Privacy` in `src/lib/private-mode.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Privacy {
    pub may_leave: MayLeave,
    /// With `hide`: the kinds that an AI may see all the same.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shown: Vec<Kind>,
    /// With `hide`: AI programs that open files by themselves may work too.
    /// Nothing is hidden in those files.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub open_files: bool,
}

impl Privacy {
    pub fn hides(&self) -> bool {
        self.may_leave == MayLeave::Hide
    }

    pub fn is_local(&self) -> bool {
        self.may_leave == MayLeave::Local
    }

    /// What protects as much as both do.
    #[must_use]
    pub fn and(self, other: Self) -> Self {
        if self.may_leave != other.may_leave {
            return if self.may_leave > other.may_leave {
                self
            } else {
                other
            };
        }
        Self {
            may_leave: self.may_leave,
            shown: KINDS
                .into_iter()
                .filter(|kind| self.shown.contains(kind) && other.shown.contains(kind))
                .collect(),
            open_files: self.open_files && other.open_files,
        }
    }

    /// Without what means nothing for this choice, and in one order.
    #[must_use]
    pub fn tidy(mut self) -> Self {
        if !self.hides() {
            self.shown.clear();
            self.open_files = false;
        }
        self.shown = KINDS
            .into_iter()
            .filter(|kind| self.shown.contains(kind))
            .collect();
        self
    }

    /// "Hide personal data first", for a person.
    pub fn name(&self) -> &'static str {
        match self.may_leave {
            MayLeave::Everything => "Everything the step needs",
            MayLeave::Hide => "Hide personal data first",
            MayLeave::Local => "Nothing leaves this computer",
        }
    }
}

/// The choice for all workflows without their own. A choice that cannot be
/// read, for example from a newer Orchevia, counts as the strictest.
pub fn for_all(db: &SqliteDb) -> Privacy {
    match db.get_setting(DEFAULT) {
        Ok(None) => Privacy::default(),
        Ok(Some(text)) => serde_json::from_str(&text).unwrap_or(Privacy {
            may_leave: MayLeave::Local,
            ..Privacy::default()
        }),
        Err(_) => Privacy {
            may_leave: MayLeave::Local,
            ..Privacy::default()
        },
    }
}

pub fn set_for_all(db: &SqliteDb, privacy: Privacy) -> DbResult<()> {
    let text = serde_json::to_string(&privacy.tidy())?;
    db.set_setting(DEFAULT, &text)
}

/// "Always hide these words": the person's own list.
pub fn own_words(db: &SqliteDb) -> Vec<String> {
    let list = db.get_setting(WORDS).ok().flatten().unwrap_or_default();
    serde_json::from_str(&list).unwrap_or_default()
}

/// Save the list, one entry for each different word. Gives it back as saved.
pub fn set_own_words(db: &SqliteDb, words: &[String]) -> Result<Vec<String>, String> {
    let mut list: Vec<String> = Vec::new();
    for word in words {
        let word = word.split_whitespace().collect::<Vec<_>>().join(" ");
        if word.is_empty() {
            continue;
        }
        if word.chars().filter(|c| c.is_alphanumeric()).count() < 2 {
            return Err(format!(
                "“{word}” is too short. One letter would be hidden in every text."
            ));
        }
        if word.chars().count() > LONGEST_WORD {
            return Err(format!(
                "An entry can have up to {LONGEST_WORD} characters. Split the longer one."
            ));
        }
        if !list
            .iter()
            .any(|one| one.to_lowercase() == word.to_lowercase())
        {
            list.push(word);
        }
    }
    if list.len() > MOST_WORDS {
        return Err(format!("The list can have up to {MOST_WORDS} entries."));
    }
    let text = serde_json::to_string(&list).map_err(|e| e.to_string())?;
    db.set_setting(WORDS, &text).map_err(|e| e.to_string())?;
    Ok(list)
}

/// The choice of a workflow itself.
pub fn own(workflow: &Workflow) -> Option<&Privacy> {
    workflow.limits.as_ref()?.privacy.as_ref()
}

/// What counts for a workflow: its own choice, or the one for all.
pub fn of(db: &SqliteDb, workflow: &Workflow) -> Privacy {
    own(workflow).cloned().unwrap_or_else(|| for_all(db))
}

/// What counts in each workflow that the steps of another one run, directly or
/// further down: its own choice together with those of all that lead to it.
pub(crate) fn below(
    db: &SqliteDb,
    top: &Privacy,
    tree: &crate::nested::Tree,
) -> HashMap<String, Privacy> {
    let mut all: HashMap<String, Privacy> = tree
        .iter()
        .map(|(id, workflow)| (id.clone(), of(db, workflow).and(top.clone())))
        .collect();
    loop {
        let mut again = false;
        for (id, above) in tree {
            for (_, inside) in crate::nested::steps(above) {
                let (Some(from), Some(own)) = (all.get(id), all.get(inside)) else {
                    continue;
                };
                let both = own.clone().and(from.clone());
                if both != *own {
                    all.insert(inside.to_string(), both);
                    again = true;
                }
            }
        }
        if !again {
            return all;
        }
    }
}

/// What counts for a run. One of an earlier version has no choice of its own
/// kept, and takes what counts now.
pub fn of_run(db: &SqliteDb, run_id: &str) -> Privacy {
    let run = db.get_run(run_id).ok().flatten();
    if let Some(privacy) = run.and_then(|run| run.execution.privacy) {
        return privacy;
    }
    match db.get_run_workflow(run_id).ok().flatten() {
        Some(workflow) => of(db, &workflow),
        None => for_all(db),
    }
}

/// A file or a draft can only make a workflow stricter. What lets more leave
/// this computer counts when `known`, the workflow as the person has it, says
/// the same.
pub fn keep_choice(workflow: &mut Workflow, known: Option<&Workflow>) {
    let before = known.and_then(own);
    let chosen = own(workflow).cloned();
    let kept = match (chosen, before) {
        (Some(chosen), Some(before)) => Some(chosen.and(before.clone())),
        (Some(chosen), None) if chosen.may_leave == MayLeave::Everything => None,
        (Some(chosen), None) => Some(Privacy {
            may_leave: chosen.may_leave,
            ..Privacy::default()
        }),
        (None, before) => before.cloned(),
    };
    set_own(workflow, kept);
}

/// Set the choice of a workflow. `None`: the one for all counts.
pub fn set_own(workflow: &mut Workflow, privacy: Option<Privacy>) {
    if privacy.is_none() && own(workflow).is_none() {
        return;
    }
    let limits = workflow.limits.get_or_insert_with(Default::default);
    limits.privacy = privacy.map(Privacy::tidy);
    if *limits == crate::run_controls::WorkflowLimits::default() {
        workflow.limits = None;
    }
}

/// One hidden value, for the person at this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hidden {
    pub kind: Kind,
    /// "Person 1"
    pub label: String,
    /// `None` for a password after a restart: those are not saved.
    pub value: Option<String>,
}

impl Hidden {
    fn of(entry: &veil::Entry) -> Self {
        Self {
            kind: entry.kind,
            label: entry.label(),
            value: Some(entry.value.clone()).filter(|value| !value.is_empty()),
        }
    }
}

/// Where the texts of an AI go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    /// "Anthropic", "Claude Code"
    pub name: String,
    /// It works on this computer, so nothing leaves.
    pub here: bool,
    /// A program that opens files by itself. Orchevia does not see what it
    /// reads, so nothing can be hidden there.
    pub opens_files: bool,
}

/// A model that Ollama or a similar program passes on to its service.
fn is_cloud_model(model: &str) -> bool {
    let model = model.trim().to_ascii_lowercase();
    let tag = model.rsplit(':').next().unwrap_or(&model);
    tag == "cloud" || tag.ends_with("-cloud") || model.ends_with("-cloud")
}

/// `ollama run <model>` as Orchevia sets it up, with a model on this computer.
fn is_own_ollama(profile: &AgentProfile, program: &str) -> bool {
    let elsewhere = std::env::var("OLLAMA_HOST").is_ok_and(|host| {
        let host = host.trim();
        let address = match host.contains("://") {
            true => host.to_string(),
            false => format!("http://{host}"),
        };
        !host.is_empty()
            && !reqwest::Url::parse(&address)
                .is_ok_and(|url| crate::web_request::is_this_computer(&url))
    });
    let mut args = profile.extra_args.iter().map(|arg| arg.trim());
    let named = crate::workflow::program_name(program) == "ollama";
    let model = match (args.next(), args.next()) {
        (Some("run"), Some(model)) if !model.starts_with('-') && !model.is_empty() => model,
        _ => return false,
    };
    // A model of its own would come after the text as a second name.
    let other = profile.model.as_deref().map(str::trim).unwrap_or_default();
    named
        && !elsewhere
        && !is_cloud_model(model)
        && other.is_empty()
        && !args.any(|arg| arg.starts_with("--experimental") || arg.starts_with("--insecure"))
}

/// Where the texts of this AI go, as far as Orchevia itself set it.
pub fn provider(profile: &AgentProfile) -> Provider {
    if let Some(connection) = &profile.connection {
        let address = connection
            .base()
            .ok()
            .and_then(|address| reqwest::Url::parse(&address).ok());
        let loopback = address
            .as_ref()
            .is_some_and(crate::web_request::is_this_computer);
        let host = address.as_ref().and_then(|url| url.host_str());
        let cloud = profile.model.as_deref().is_some_and(is_cloud_model);
        let service = crate::direct::service(&connection.service);
        let name = service.map_or("AI service", crate::direct::Service::short_name);
        let named = service.is_some_and(|one| !one.address.is_empty() && !one.local);
        return Provider {
            name: match host {
                // An address of the person has no better name.
                Some(host) if service.is_some_and(|one| one.address.is_empty()) => host.into(),
                Some(host) if !named && !loopback => format!("{name} ({host})"),
                _ => name.to_string(),
            },
            // An agent has a system of its own behind it, wherever it answers.
            here: loopback && !cloud && !connection.is_elsewhere(),
            opens_files: false,
        };
    }
    let program = profile.effective_executable();
    let preset = (profile.adapter == AdapterKind::Custom)
        .then(crate::tools::cli_presets)
        .and_then(|all| all.into_iter().find(|preset| preset.matches(&program)));
    Provider {
        name: match (&preset, profile.adapter) {
            (Some(preset), _) => preset.label().to_string(),
            (None, AdapterKind::Custom) => program.clone(),
            (None, adapter) => adapter.display_name().to_string(),
        },
        here: is_own_ollama(profile, &program),
        opens_files: !preset.is_some_and(|preset| preset.text_only),
    }
}

/// One question to an AI that is no step of a run: a draft, a repair, the
/// summary of a memory. The choice counts for it too.
pub struct Apart {
    pub to: Provider,
    veil: Option<Veil>,
}

impl Apart {
    /// Refused when this AI may not get the question.
    pub fn new(db: &SqliteDb, privacy: &Privacy, profile: &AgentProfile) -> Result<Self, String> {
        let to = provider(profile);
        if !to.here {
            if privacy.is_local() {
                return Err(format!(
                    "The AI '{}' sends its texts to {}, and here nothing may leave this computer. Choose an AI on this computer, such as Ollama or LM Studio.",
                    profile.name, to.name
                ));
            }
            if privacy.hides() && to.opens_files && !privacy.open_files {
                return Err(format!(
                    "{} opens files by itself, and Orchevia cannot hide personal data in them. Choose an AI service or an AI on this computer, or allow it under “What may leave this computer”.",
                    to.name
                ));
            }
        }
        let veil = (privacy.hides() && !to.here).then(|| Veil::alone(db, privacy));
        Ok(Self { to, veil })
    }

    pub(crate) fn veil(&self) -> Option<&Veil> {
        self.veil.as_ref()
    }

    /// The question as the AI gets it.
    pub fn hide(&self, question: &str) -> Result<String, String> {
        self.hide_beside(question, |_| false)
    }

    /// The same for a question with whole lines of Orchevia itself. Their
    /// examples hold nothing private, and the AI needs them as they are.
    pub fn hide_beside(
        &self,
        question: &str,
        is_ours: impl Fn(&str) -> bool,
    ) -> Result<String, String> {
        let Some(veil) = &self.veil else {
            return Ok(question.to_string());
        };
        let mut parts: Vec<(bool, String)> = Vec::new();
        for line in question.split_inclusive('\n') {
            let ours = is_ours(line);
            match parts.last_mut().filter(|(same, _)| *same == ours) {
                Some((_, part)) => part.push_str(line),
                None => parts.push((ours, line.to_string())),
            }
        }
        for (_, part) in parts.iter().filter(|(ours, _)| !ours) {
            veil.learn(part);
        }
        let mut covered = String::with_capacity(question.len());
        for (ours, part) in &parts {
            match ours {
                true => covered.push_str(&veil::clean(part)),
                false => covered.push_str(&veil.cover(part)?),
            }
        }
        // First, because the form of the answer has to be the last word.
        let whole = format!("{}\n\n{covered}", veil.note(&covered));
        Ok(veil.written(whole.trim_start()))
    }

    /// Its answer with the real values in it.
    pub fn restore(&self, answer: String) -> String {
        match &self.veil {
            Some(veil) => veil.restore(&answer),
            None => answer,
        }
    }
}

/// What counts for the notes of a memory: the strictest choice of all runs
/// that wrote in it. An empty memory says nothing.
pub fn of_memory(db: &SqliteDb, memory_id: &str) -> Privacy {
    match db.memory_privacy(memory_id) {
        Ok(privacy) => privacy.unwrap_or_default(),
        Err(_) => Privacy {
            may_leave: MayLeave::Local,
            ..Privacy::default()
        },
    }
}

/// The memory that a new run continues, when its notes may leave less than the
/// workflow says, with what counts for the run then.
pub(crate) fn with_memory(
    db: &SqliteDb,
    workflow: &Workflow,
    requested: Option<&str>,
    inputs: &std::collections::HashMap<String, String>,
    privacy: &Privacy,
) -> Option<(String, Privacy)> {
    let name = crate::run_memory::resolve_run_memory_name(workflow, requested, inputs).ok()??;
    let memory = db.find_memory_by_name(&name).ok()??;
    let both = of_memory(db, &memory.id).and(privacy.clone());
    (both != *privacy).then_some((memory.name, both))
}

/// What a run writes down about an AI step: never a hidden value.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    pub may_leave: MayLeave,
    /// The service or the program.
    pub to: String,
    /// It works on this computer.
    pub here: bool,
    /// How many different values of each kind were hidden.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub hidden: std::collections::BTreeMap<Kind, usize>,
    /// Stand-ins in the answer that nobody can replace for certain.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left_over: Vec<String>,
    /// The program could open files by itself, with everything in them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub opens_files: bool,
}

/// The name of the note in the metadata of a step.
pub const TOLD: &str = "privacy";

#[cfg(test)]
#[path = "private_mode/mode_tests.rs"]
mod tests;
