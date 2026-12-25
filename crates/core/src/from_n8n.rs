//! What n8n did with the same values, to compare a workflow that came from
//! there (v1.2.0). An example holds it (`examples.rs`), the app reads it from a
//! file of n8n (`src/lib/n8n-sample.ts`), and a test puts it beside what
//! Orchevia does. `src/lib/from-n8n.ts` mirrors this, and
//! `src/test/from-n8n.json` pins both.
//!
//! All of it is text from outside. It is compared and shown, never followed.

use crate::examples::{text_changes, Change, Outcome, Part, Untested, Verdict};
use serde::{Deserialize, Serialize};

/// The longest text that a comparison keeps of one step, in characters.
const MAX_SHOWN: usize = 20_000;

pub(crate) const ANSWER_USED: &str =
    "The answer of n8n was used. Nobody asked the service or the AI.";
pub(crate) const UNFINISHED_USED: &str =
    "This step is not finished. The answer of n8n was used, so that the rest could be tested.";
pub(crate) const NO_ANSWER: &str = "The file of n8n does not say what came out of this step.";
pub(crate) const ONLY_SHOWN: &str =
    "It sends or changes something. The test only looked at what it would do.";
const STOPPED: &str = "The test stopped before this step.";
const GONE: &str = "This step is not in the workflow any more.";
const BEYOND: &str = "The run of n8n has nothing to compare this step with.";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FromN8n {
    /// In the order of the workflow.
    pub steps: Vec<Gave>,
    /// What the run of n8n ended with, when its file says it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
}

/// One step of n8n, and the step here that stands for it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Gave {
    pub node_id: String,
    /// Its name in n8n.
    pub name: String,
    /// Whether n8n got to it.
    pub ran: bool,
    /// What came out, written as the step here would write it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gave: Option<String>,
    /// Why nobody can say what came out, in words.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub why: String,
}

impl FromN8n {
    pub(crate) fn step(&self, node_id: &str) -> Option<&Gave> {
        self.steps.iter().find(|step| step.node_id == node_id)
    }

    /// Only the names, for a list.
    pub(crate) fn short(&mut self) {
        for step in &mut self.steps {
            step.gave = None;
        }
        self.end = None;
    }
}

/// What a step did in the test.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Did {
    /// The step is not in the workflow.
    Gone,
    /// The run went another way.
    Nothing,
    /// The test ended before.
    Stopped,
    /// This came out.
    Gave(String),
    /// It could not be tried, in words.
    Untested(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Compared {
    Same,
    Different,
    Untested,
}

/// One line of the comparison.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub node_id: String,
    /// Its name in n8n.
    pub name: String,
    pub result: Compared,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub then: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub why: String,
}

/// A whole test beside what n8n did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Beside {
    pub steps: Vec<Line>,
    /// What the run ended with.
    pub end: Line,
}

fn shorten(text: &str) -> String {
    if text.chars().count() <= MAX_SHOWN {
        return text.to_string();
    }
    let mut short: String = text.chars().take(MAX_SHOWN - 1).collect();
    short.push('…');
    short
}

/// Whether two results are the same to a person.
pub(crate) fn same(then: &str, now: &str) -> bool {
    text_changes(Part::Result, "", then, now).is_empty()
}

/// One step of both.
pub(crate) fn line(step: &Gave, did: &Did) -> Line {
    let made = |result, then: Option<&str>, now: Option<&str>, why: &str| Line {
        node_id: step.node_id.clone(),
        name: step.name.clone(),
        result,
        then: then.map(shorten),
        now: now.map(shorten),
        why: why.into(),
    };
    let gave = step.gave.as_deref();
    let untested = |why: &str| made(Compared::Untested, gave, None, why);
    match did {
        Did::Gone => untested(GONE),
        Did::Stopped => untested(STOPPED),
        Did::Untested(why) => untested(why),
        // Nobody knows whether n8n got to it.
        _ if !step.ran && !step.why.is_empty() => untested(&step.why),
        Did::Nothing if step.ran => made(
            Compared::Different,
            Some("n8n did this step."),
            Some("Orchevia did not do this step."),
            "",
        ),
        Did::Nothing => made(Compared::Same, None, None, "Neither of them did this step."),
        Did::Gave(now) if !step.ran => made(
            Compared::Different,
            Some("n8n did not do this step."),
            Some(now),
            "",
        ),
        Did::Gave(now) => match gave {
            None if step.why.is_empty() => untested(NO_ANSWER),
            None => untested(&step.why),
            Some(then) if same(then, now) => made(Compared::Same, Some(then), Some(now), ""),
            Some(then) => made(Compared::Different, Some(then), Some(now), ""),
        },
    }
}

/// Both beside each other. `did` says what each step did, and `last` is the
/// step whose result the run ended with.
pub(crate) fn beside(from: &FromN8n, did: impl Fn(&str) -> Did, last: Option<&str>) -> Beside {
    let steps: Vec<Line> = (from.steps.iter())
        .map(|step| line(step, &did(&step.node_id)))
        .collect();
    let own = last.and_then(|id| steps.iter().find(|line| line.node_id == id));
    let nobody_knows = |why: &str| Line {
        node_id: last.unwrap_or("").into(),
        name: String::new(),
        result: Compared::Untested,
        then: None,
        now: None,
        why: why.into(),
    };
    let end = match (last, &from.end) {
        (None, _) => nobody_knows("The test did not come to a result."),
        // Both can end with another step, so the results count.
        (Some(id), Some(end)) => {
            let ended = Gave {
                node_id: id.into(),
                name: own.map(|line| line.name.clone()).unwrap_or_default(),
                ran: true,
                gave: Some(end.clone()),
                why: String::new(),
            };
            line(&ended, &did(id))
        }
        (Some(_), None) => match own {
            Some(own) => own.clone(),
            None => nobody_knows("The step at the end is not one of n8n."),
        },
    };
    Beside { steps, end }
}

/// What the whole comparison says. One difference counts more than a part that
/// nobody could test, and only a test of everything is the same.
pub(crate) fn verdict(beside: &Beside, outcome: &Outcome) -> Verdict {
    let any = |result| {
        let mut all = beside.steps.iter().chain([&beside.end]);
        all.any(|line| line.result == result)
    };
    if !outcome.problem.is_empty() {
        Verdict::Broken
    } else if any(Compared::Different) {
        Verdict::Different
    } else if any(Compared::Untested) || beside.steps.is_empty() || !outcome.untested.is_empty() {
        Verdict::Untested
    } else {
        Verdict::Same
    }
}

/// The differences, step by step, and the one of the end when no step has it.
pub(crate) fn changes(beside: &Beside) -> Vec<Change> {
    let different = |line: &&Line| line.result == Compared::Different;
    let steps: Vec<&Line> = beside.steps.iter().filter(different).collect();
    let end = Some(&beside.end).filter(different);
    let end = end.filter(|end| steps.iter().all(|line| line.node_id != end.node_id));
    let steps = steps.iter().map(|line| (line.name.as_str(), *line));
    steps
        .chain(end.map(|line| ("", line)))
        .flat_map(|(name, line)| {
            let text = |side: &Option<String>| side.clone().unwrap_or_default();
            text_changes(Part::Result, name, &text(&line.then), &text(&line.now))
        })
        .collect()
}

/// What nobody could test and the outcome of the run does not say yet: steps of
/// n8n, and what the workflow does outside beyond them.
pub(crate) fn untested(beside: &Beside, outcome: &Outcome) -> Vec<Untested> {
    let steps = beside.steps.iter();
    let open = steps
        .filter(|line| line.result == Compared::Untested)
        .map(|line| (&line.node_id, &line.name, line.why.as_str()));
    let of_n8n = |id: &String| beside.steps.iter().any(|line| line.node_id == *id);
    let more = (outcome.actions.iter())
        .filter(|act| !of_n8n(&act.node_id))
        .map(|act| (&act.node_id, &act.step, BEYOND));
    let mut found: Vec<Untested> = Vec::new();
    for (node_id, step, why) in open.chain(more) {
        let mut known = outcome.untested.iter().chain(&found);
        if known.all(|one| one.node_id != *node_id) {
            found.push(Untested {
                node_id: node_id.clone(),
                step: step.clone(),
                why: why.into(),
            });
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pair {
        name: String,
        step: Gave,
        did: Did,
        line: Line,
    }

    #[test]
    fn a_step_of_both_is_the_same_different_or_not_tested_like_in_the_app() {
        let pairs: Vec<Pair> =
            serde_json::from_str(include_str!("../../../src/test/from-n8n.json")).unwrap();
        for pair in &pairs {
            assert_eq!(line(&pair.step, &pair.did), pair.line, "{}", pair.name);
        }
        for result in [Compared::Same, Compared::Different, Compared::Untested] {
            assert!(pairs.iter().any(|pair| pair.line.result == result));
        }
    }

    #[test]
    fn only_a_test_of_everything_is_the_same() {
        let step = |id: &str, gave: Option<&str>| Gave {
            node_id: id.into(),
            name: id.to_uppercase(),
            ran: true,
            gave: gave.map(String::from),
            why: String::new(),
        };
        let from = FromN8n {
            steps: vec![step("a", Some("1")), step("b", Some("2")), step("c", None)],
            end: None,
        };
        let all = |id: &str| Did::Gave(if id == "a" { "1" } else { "2" }.into());
        let seen = beside(&from, all, Some("b"));
        assert_eq!(verdict(&seen, &Outcome::default()), Verdict::Untested);
        assert_eq!(seen.end.result, Compared::Same);
        assert_eq!(untested(&seen, &Outcome::default())[0].why, NO_ANSWER);

        let two = FromN8n {
            steps: from.steps[..2].to_vec(),
            end: None,
        };
        let seen = beside(&two, all, Some("b"));
        assert_eq!(verdict(&seen, &Outcome::default()), Verdict::Same);
        let broken = Outcome {
            problem: "It failed.".into(),
            ..Outcome::default()
        };
        assert_eq!(verdict(&seen, &broken), Verdict::Broken);

        let other = |_: &str| Did::Gave("1".into());
        let seen = beside(&from, other, Some("b"));
        assert_eq!(verdict(&seen, &Outcome::default()), Verdict::Different);
        assert_eq!(changes(&seen).len(), 1);
        assert_eq!(changes(&seen)[0].name, "B");

        let nothing = beside(&FromN8n::default(), all, None);
        assert_eq!(nothing.end.result, Compared::Untested);
        assert_eq!(verdict(&nothing, &Outcome::default()), Verdict::Untested);
    }

    #[test]
    fn what_the_run_ended_with_counts_like_every_step() {
        let step = |id: &str, gave: &str| Gave {
            node_id: id.into(),
            name: id.to_uppercase(),
            ran: true,
            gave: Some(gave.into()),
            why: String::new(),
        };
        let from = FromN8n {
            steps: vec![step("a", "1"), step("b", "2")],
            end: Some("2".into()),
        };
        let did = |id: &str| {
            let gave = match id {
                "a" => "1",
                "b" | "copy" => "2",
                _ => "3",
            };
            Did::Gave(gave.into())
        };
        let none = Outcome::default();
        // The person put a step of their own behind those of n8n.
        let seen = beside(&from, did, Some("own"));
        assert_eq!(verdict(&seen, &none), Verdict::Different);
        let told = changes(&seen);
        assert_eq!(told.len(), 1);
        assert_eq!(
            (told[0].then.as_deref(), told[0].now.as_deref()),
            (Some("2"), Some("3"))
        );
        // It ends with the same, or with another step of n8n.
        assert_eq!(
            verdict(&beside(&from, did, Some("copy")), &none),
            Verdict::Same
        );
        let early = beside(&from, did, Some("a"));
        assert_eq!(verdict(&early, &none), Verdict::Different);
        // A difference is told once.
        let other = |_: &str| Did::Gave("1".into());
        assert_eq!(changes(&beside(&from, other, Some("b"))).len(), 1);
        // The file does not say what n8n ended with.
        let silent = FromN8n { end: None, ..from };
        let seen = beside(&silent, did, Some("own"));
        assert_eq!(verdict(&seen, &none), Verdict::Untested);
        assert_eq!(changes(&seen), []);

        // A message that n8n did not send is nothing that both do.
        let act = |id: &str| crate::examples::Act {
            node_id: id.into(),
            step: "Tell".into(),
            ..Default::default()
        };
        let outcome = Outcome {
            actions: vec![act("b"), act("tell")],
            ..Outcome::default()
        };
        let more = untested(&beside(&silent, did, Some("b")), &outcome);
        assert_eq!(more.len(), 1);
        assert_eq!((more[0].node_id.as_str(), &*more[0].why), ("tell", BEYOND));
    }
}
