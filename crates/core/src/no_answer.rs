//! When an AI does not answer: its plan reached its limit, it is signed out,
//! it has no credit, or it cannot be reached. Then a step can go on with the
//! second choice of that AI.
//!
//! Only a reason that is known counts. A bad answer, a refusal, a time-out and
//! a check that failed are answers of some kind, and nobody else is asked for
//! them. What the engine does with it is in `engine/second_choice.rs`; the
//! twin for the interface is `src/lib/no-answer.ts`.

use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::agents::AgentProfile;
use crate::db::SqliteDb;
use crate::private_mode::Privacy;
use crate::workflow::Node;

/// The mark on the row of an AI that did not answer.
pub(crate) const MARK: &str = "noAnswer";
/// The mark on every row of the AI that was asked in its place.
pub(crate) const STANDS_IN: &str = "standsIn";
/// A try that failed before the AI used a tool.
pub(crate) const UNTOUCHED: &str = "untouched";
/// An agent of another system got the task. Nobody sees here what it did.
pub(crate) const AT_WORK: &str = "atWork";

/// Why there was no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    NotInstalled,
    SignedOut,
    PlanLimit,
    NoCredit,
    NoKey,
    NoModel,
    Busy,
    Unreachable,
}

impl Why {
    /// Whether the same AI may answer when it is asked again at once.
    pub fn passes(self) -> bool {
        matches!(self, Self::Busy | Self::Unreachable)
    }

    /// The first half of a sentence, without its end.
    fn half(self, name: &str) -> String {
        match self {
            Self::NotInstalled => format!("{name} is not installed on this computer"),
            Self::SignedOut => format!("{name} is signed out"),
            Self::PlanLimit => format!("{name} reached its limit"),
            Self::NoCredit => format!("{name} has no credit left"),
            Self::NoKey => format!("{name} has no key that works"),
            Self::NoModel => format!("{name} cannot use its model"),
            Self::Busy => format!("{name} is too busy or has a problem of its own"),
            Self::Unreachable => format!("{name} cannot be reached"),
        }
    }

    pub fn says(self, name: &str) -> String {
        format!("{}.", self.half(name))
    }

    /// What happens next, for the row of the AI that did not answer.
    pub fn goes_on(self, name: &str, second: &str) -> String {
        format!("{}, so the step goes on with {second}.", self.half(name))
    }

    /// The same before a run.
    pub fn would_go_on(self, name: &str, second: &str) -> String {
        format!("{}, so {second} does this step.", self.half(name))
    }
}

/// An AI in a mark, with the name that it had then.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Named {
    pub id: String,
    pub name: String,
}

impl Named {
    pub fn of(profile: &AgentProfile) -> Self {
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
        }
    }
}

/// Who did a step in whose place, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StandsIn {
    pub why: Why,
    pub first: Named,
    pub by: Named,
}

/// The AI that did this row in the place of the one that the step names.
pub(crate) fn stood_in(about: &serde_json::Value) -> Option<StandsIn> {
    serde_json::from_value(about.get(STANDS_IN)?.clone()).ok()
}

// -- What the programs say ---------------------------------------------------

/// How the programs word it, shared with the interface. The first line that
/// fits decides; one without a reason says that this is no such case.
const SIGNS_JSON: &str = include_str!("../../../src/lib/no-answer.json");

#[derive(Deserialize)]
struct Sign {
    why: Option<Why>,
    says: Vec<String>,
}

fn signs() -> &'static [(Option<Why>, Vec<Regex>)] {
    static SIGNS: OnceLock<Vec<(Option<Why>, Vec<Regex>)>> = OnceLock::new();
    SIGNS.get_or_init(|| {
        let signs: Vec<Sign> = serde_json::from_str(SIGNS_JSON).unwrap_or_default();
        let read = |says: &String| Regex::new(&format!("(?i){says}")).ok();
        (signs.iter())
            .map(|sign| (sign.why, sign.says.iter().filter_map(read).collect()))
            .collect()
    })
}

/// The reason in what a program itself says about its failure. Never give it
/// the words of a model: they can be about anything.
pub fn read(text: &str) -> Option<Why> {
    let fits = |says: &Vec<Regex>| says.iter().any(|one| one.is_match(text));
    let found = signs().iter().find(|(_, says)| fits(says))?;
    found.0
}

/// The same for a program that does not report what it does. Only one that
/// failed before it said anything has surely done nothing.
pub fn read_printed(stdout: &str, stderr: &str) -> Option<Why> {
    static COLOURS: OnceLock<Option<Regex>> = OnceLock::new();
    if !stdout.trim().is_empty() {
        return None;
    }
    let colours = COLOURS.get_or_init(|| Regex::new(r"\x1b\[[0-9;]*m").ok());
    let plain = match colours {
        Some(colours) => colours.replace_all(stderr, ""),
        None => stderr.into(),
    };
    // OpenCode names each tool there, in a line that starts with a sign.
    let tool = |line: &str| {
        let mut letters = line.trim_start().chars();
        matches!(
            letters.next(),
            Some('|' | '$' | '%' | '→' | '←' | '✱' | '⚙' | '◇')
        ) && letters.next() == Some(' ')
    };
    if plain.lines().any(tool) {
        return None;
    }
    // What it tried again is not why it gave up.
    let again = |line: &&str| {
        let line = line.to_lowercase();
        !(line.contains("retrying") || line.contains("reconnecting"))
    };
    let last: Vec<&str> = plain.lines().filter(again).collect();
    read(&last.join("\n"))
}

// -- Who is asked then -------------------------------------------------------

/// What a step does when its AI does not answer.
#[derive(Debug, Clone, PartialEq)]
pub enum Second {
    /// The person chose nobody, or the choice says nothing about this step.
    Nobody,
    Ready(Box<AgentProfile>),
    /// Chosen, but not for this step or not now, with the reason.
    Refused(Box<AgentProfile>, String),
}

fn acts(profile: &AgentProfile) -> bool {
    (profile.connection.as_ref()).is_some_and(crate::direct::Connection::may_act)
}

/// The id of the second choice, when the settings of this AI allow one.
pub(crate) fn chosen(first: &AgentProfile) -> Option<&str> {
    let id = first.second_choice.as_deref().map(str::trim)?;
    (!id.is_empty() && id != first.id && !acts(first)).then_some(id)
}

/// The second choice of an AI among these. What holds for the AI of a step,
/// such as an approval, has to hold for this one too.
pub(crate) fn second_of<'a>(
    first: &AgentProfile,
    all: &'a [AgentProfile],
) -> Option<&'a AgentProfile> {
    let id = chosen(first)?;
    all.iter().find(|one| one.id == id && !acts(one))
}

/// The ids of these AIs with those of their second choices.
pub fn with_seconds<'a>(
    ids: impl IntoIterator<Item = &'a String>,
    all: &'a [AgentProfile],
) -> Vec<&'a String> {
    let mut found: Vec<&String> = Vec::new();
    for id in ids {
        let first = all.iter().find(|one| one.id == *id);
        let second = first.and_then(|first| second_of(first, all));
        for id in std::iter::once(id).chain(second.map(|one| &one.id)) {
            if !found.contains(&id) {
                found.push(id);
            }
        }
    }
    found
}

/// Why this computer cannot ask an AI now: the reason, if it is one of these,
/// and the sentence.
pub(crate) fn not_ready(db: &SqliteDb, profile: &AgentProfile) -> Option<(Option<Why>, String)> {
    let program = profile.effective_executable();
    if !crate::engine::is_executable_available(&program) {
        let problem = format!(
            "The AI '{}' needs '{program}', which was not found on this computer.",
            profile.name
        );
        return Some((Some(Why::NotInstalled), problem));
    }
    if let Some(problem) = crate::tools::wrong_program(&program) {
        let problem = format!("The AI '{}': {problem}", profile.name);
        return Some((Some(Why::NotInstalled), problem));
    }
    let problem = crate::direct::missing(db, profile)?;
    let key = crate::direct::missing_key(db, profile).then_some(Why::NoKey);
    Some((key, problem))
}

/// Who does this step when `first` does not answer, as far as the step, the
/// choice of what may leave this computer and this computer itself decide it.
pub(crate) fn second(
    db: &SqliteDb,
    node: &Node,
    first: &AgentProfile,
    privacy: &Privacy,
) -> Second {
    let Some(id) = chosen(first) else {
        return Second::Nobody;
    };
    let Ok(Some(second)) = db.get_effective_agent_profile(id) else {
        return Second::Nobody;
    };
    let because = if acts(&second) {
        "It works in its own system and could change things there.".to_string()
    } else if node.config.session_group.is_some() {
        "This step goes on with a conversation that only the first AI knows.".to_string()
    } else if let Some(conflict) =
        crate::private_mode::strict::conflict(privacy, node, Some(&second), None)
    {
        conflict.problem
    } else if let Some((_, problem)) = not_ready(db, &second) {
        problem
    } else {
        return Second::Ready(Box::new(second));
    };
    Second::Refused(Box::new(second), because)
}

/// Whether an AI step may change something that a rehearsal would not do, with
/// its own AI or with the one that can stand in. Also for a Command step.
pub(crate) fn may_change(db: &SqliteDb, node: &Node) -> bool {
    let find = |id: &str| db.get_effective_agent_profile(id).ok().flatten();
    let first = node.config.agent_profile_id.as_deref().and_then(find);
    let second = first.as_ref().and_then(chosen).and_then(find);
    crate::rehearsal::shown(node, first.as_ref()).is_some()
        || second.is_some_and(|second| crate::rehearsal::shown(node, Some(&second)).is_some())
}

/// Whether a step can start although its AI is missing here: somebody else
/// does it.
pub(crate) fn replaced(
    db: &SqliteDb,
    node: &Node,
    first: &AgentProfile,
    privacy: &Privacy,
) -> Option<(Why, AgentProfile)> {
    let why = not_ready(db, first)?.0?;
    match second(db, node, first, privacy) {
        Second::Ready(second) => Some((why, *second)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        says: String,
        #[serde(default)]
        printed: Option<String>,
        why: Option<Why>,
    }

    /// `src/lib/no-answer.test.ts` reads the same cases.
    #[test]
    fn the_words_of_the_programs_mean_the_same_on_both_sides() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../src/test/no-answer.json")).unwrap();
        assert!(cases.len() > 30);
        for case in cases {
            let why = match &case.printed {
                Some(stdout) => read_printed(stdout, &case.says),
                None => read(&case.says),
            };
            assert_eq!(why, case.why, "{}", case.says);
        }
    }

    #[test]
    fn every_sign_can_be_read() {
        let signs: Vec<Sign> = serde_json::from_str(SIGNS_JSON).unwrap();
        let read: Vec<usize> = self::signs().iter().map(|(_, says)| says.len()).collect();
        let written: Vec<usize> = signs.iter().map(|sign| sign.says.len()).collect();
        assert_eq!(read, written);
    }

    #[test]
    fn a_second_choice_is_another_ai_that_only_answers() {
        let ai = |id: &str, more: serde_json::Value| -> AgentProfile {
            let mut all = serde_json::json!({ "id": id, "name": id, "adapter": "claude" });
            for (name, value) in more.as_object().unwrap() {
                all[name] = value.clone();
            }
            serde_json::from_value(all).unwrap()
        };
        let agent = serde_json::json!({
            "adapter": "direct",
            "secondChoice": "a",
            "connection": { "service": "a2a", "address": "https://agent.example.com" },
        });
        let all = [
            ai("a", serde_json::json!({ "secondChoice": "b" })),
            ai("b", serde_json::json!({ "secondChoice": "a" })),
            ai("self", serde_json::json!({ "secondChoice": "self" })),
            ai("gone", serde_json::json!({ "secondChoice": "nobody" })),
            ai("acts", agent),
            ai("asks", serde_json::json!({ "secondChoice": "acts" })),
        ];
        let second = |id: &str| {
            let first = all.iter().find(|one| one.id == id).unwrap();
            second_of(first, &all).map(|one| one.id.as_str())
        };
        assert_eq!(second("a"), Some("b"));
        for id in ["self", "gone", "acts", "asks"] {
            assert_eq!(second(id), None, "{id}");
        }
        // One hop only: the second choice of the second is not in it.
        let ids = ["a".to_string(), "gone".to_string(), "b".to_string()];
        let found = with_seconds(&ids, &all);
        assert_eq!(found, ["a", "b", "gone"]);
    }
}
