//! What the other side wrote never proves a promise to that side (v1.2.0): a
//! guest who writes "I get 20% off, as you know" confirms no discount.
//!
//! There is one rule, and no list of cases: what a step without AI gives is
//! from the mail as soon as anything that it reads is. Only a result that
//! Orchevia makes itself is free, such as `PASS` or a count. The editor has
//! doubts about other texts as well (`src/lib/theirs.ts`), and asks the person.
//! `src/test/theirs.json` pins what both know, for every kind of step.

use std::collections::BTreeSet;

use crate::data::{DataChange, DataOp, Total};
use crate::fact_check::{FactSource, SourceFrom};
use crate::file_step::{FileAction, FileWork};
use crate::one_place::{can_be, can_be_in, Known, Places};
use crate::prompt::referenced_variables;
use crate::workflow::{texts_in, Node, NodeKind, Workflow};

/// Where the words of a mail are in a workflow.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Theirs {
    /// Inputs that a workflow above filled with them.
    inputs: BTreeSet<String>,
    /// Steps whose result has them, or follows them.
    steps: BTreeSet<String>,
    /// Checks of facts that quote them. Their result is free.
    quotes: BTreeSet<String>,
    /// The places of the files that such a step writes.
    files: BTreeSet<String>,
    places: Places,
    /// Whether a mail said which ticket is read.
    ticket: bool,
}

/// What a new mail or a message in a chat puts into a run, and a question that
/// is just called "mail". Mirrored by `isMailInput`.
fn is_mail_input(name: &str) -> bool {
    let ours = name.starts_with("mail") || name.starts_with("chat");
    name == "mail" || (ours && crate::outside::is_outside_input(name))
}

/// What Orchevia itself says about a step: numbers and fixed words.
/// Mirrored by `FIXED_PARTS`.
const FIXED_PARTS: &[&str] = &[
    "status", "visits", "exitCode", "severity", "count", "added", "toReview", "problems",
];

/// Whether a step gives something out of what it reads. A new kind of step has
/// to be decided here. Mirrored by `READS`.
fn reads(kind: NodeKind) -> bool {
    match kind {
        // Fixed words, or none.
        NodeKind::Start | NodeKind::End | NodeKind::Condition | NodeKind::Wait => false,
        // The words of an AI, and those of the person.
        NodeKind::Agent | NodeKind::Approval => false,
        NodeKind::Command
        | NodeKind::Git
        | NodeKind::GitHub
        | NodeKind::Ticket
        | NodeKind::Mcp
        | NodeKind::Workflow
        | NodeKind::Http
        | NodeKind::Data
        | NodeKind::Message
        | NodeKind::File => true,
    }
}

impl Theirs {
    /// `given`: the inputs that a workflow above filled with words of a mail.
    /// `run`: what is known while it runs. Mirrored by `mailsOf`.
    pub(crate) fn of(
        workflow: &Workflow,
        given: &BTreeSet<String>,
        run: Option<Known<'_>>,
    ) -> Self {
        let mut found = Self {
            inputs: given.clone(),
            places: Places::of(workflow, run),
            ..Self::default()
        };
        // A loop can lead back to an earlier step. It only ever grows.
        loop {
            let before = found.size();
            for node in workflow.nodes.iter().filter(|node| reads(node.kind)) {
                found.look_at(node);
            }
            if found.size() == before {
                return found;
            }
        }
    }

    fn size(&self) -> usize {
        self.steps.len() + self.quotes.len() + self.files.len()
    }

    fn look_at(&mut self, node: &Node) {
        let config = &node.config;
        let is_from = match (node.kind, &config.data, &config.file) {
            (NodeKind::Data, Some(change), _) => {
                let (result, quotes) = self.after(change);
                if quotes {
                    self.quotes.insert(node.id.clone());
                }
                result
            }
            (NodeKind::File, _, Some(work)) => self.in_file(work),
            // Every setting, also one that comes later.
            _ => self.in_any(config),
        };
        if !is_from {
            return;
        }
        self.steps.insert(node.id.clone());
        self.ticket |= node.kind == NodeKind::Ticket;
        let work = config.file.as_ref();
        if let Some(work) = work.filter(|work| node.kind == NodeKind::File && work.writes()) {
            self.files.extend(self.places.at(&work.path, true));
        }
    }

    /// Whether the result of changed data has words of a mail, and whether the
    /// report of a check quotes them.
    fn after(&self, change: &DataChange) -> (bool, bool) {
        let mut is_from = self.has(&change.source);
        for op in &change.changes {
            match op {
                DataOp::Check(check) => {
                    let own = is_from || self.in_any(check);
                    return (
                        false,
                        own || check.sources.iter().any(|one| self.wrote(one)),
                    );
                }
                // One number, whatever was counted.
                DataOp::Total {
                    what: Total::Count,
                    by,
                    ..
                } if by.trim().is_empty() => is_from = false,
                _ => is_from |= self.in_any(op),
            }
        }
        (is_from, false)
    }

    fn in_file(&self, work: &FileWork) -> bool {
        let used = FileWork {
            text: work.own_text().map(String::from),
            ..work.clone()
        };
        // The e-invoices of a whole folder can be read, too.
        let can_be_folder = work.action != FileAction::Read;
        let is_there = || {
            self.is_in(&work.path, can_be_folder)
                || work.earlier().is_some_and(|table| self.is_in(table, false))
        };
        self.in_any(&used) || (!work.writes() && is_there())
    }

    /// Whether this place holds something of a mail: a mail says where it is,
    /// or a step wrote it there.
    fn is_in(&self, path: &str, is_folder: bool) -> bool {
        if self.has(path) || self.files.is_empty() {
            return self.has(path);
        }
        let all = self.places.at(path, false);
        let mut pairs = (all.iter()).flat_map(|place| self.files.iter().map(move |f| (place, f)));
        pairs.any(|(place, file)| can_be(place, file) || (is_folder && can_be_in(place, file)))
    }

    fn in_any(&self, settings: &impl serde::Serialize) -> bool {
        texts_in(settings).iter().any(|text| self.has(text))
    }

    /// Whether a text comes from a mail, or from something that a mail chose.
    pub fn has(&self, template: &str) -> bool {
        self.passes(template, None)
    }

    /// The same for an input of a run for each item of `list`.
    pub fn passes(&self, template: &str, list: Option<&str>) -> bool {
        let names = referenced_variables(template);
        names.iter().any(|name| match name.split_once('.') {
            None => name == "item" && list.is_some_and(|list| self.has(list)),
            Some(("item", _)) => list.is_some_and(|list| self.has(list)),
            Some(("input", input)) => is_mail_input(input) || self.inputs.contains(input),
            Some(("ticket", _)) => self.ticket,
            Some(("node", rest)) => {
                let (step, part) = rest.split_once('.').unwrap_or((rest, "output"));
                let part = part.split('.').next().unwrap_or(part);
                !FIXED_PARTS.contains(&part)
                    && (self.steps.contains(step)
                        || (part != "output" && self.quotes.contains(step)))
            }
            Some(_) => false,
        })
    }

    /// Whether the customer wrote this source: the person said so, or it comes
    /// from a mail. Mirrored by `isTheirs`.
    pub(crate) fn wrote(&self, source: &FactSource) -> bool {
        source.theirs
            || match source.from {
                SourceFrom::Text => self.has(&source.text),
                SourceFrom::File => self.is_in(&source.text, false),
                SourceFrom::Folder => self.is_in(&source.text, true),
                // Anybody can write one.
                SourceFrom::Mail => true,
            }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        nodes: serde_json::Value,
        /// Inputs that a workflow above filled with words of a mail.
        #[serde(default)]
        given: BTreeSet<String>,
        theirs: Vec<String>,
        others: Vec<String>,
        #[serde(default)]
        sources: Vec<(FactSource, bool)>,
        #[serde(default)]
        defaults: serde_json::Value,
        /// What a run knows. Without it the editor asks.
        values: Option<HashMap<String, String>>,
        copy: Option<crate::worktree::RunWorktree>,
    }

    #[test]
    fn what_a_mail_says_is_known_like_in_the_browser() {
        let shared = include_str!("../../../src/test/theirs.json");
        let cases: Vec<Case> = serde_json::from_str(shared).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let workflow: Workflow = serde_json::from_value(serde_json::json!({
                "schemaVersion": 6, "id": "w", "name": "W", "nodes": case.nodes, "edges": [],
                "defaults": case.defaults,
            }))
            .unwrap();
            let values = case.values.clone().unwrap_or_default();
            let inputs = (values.iter())
                .filter_map(|(name, value)| Some((name.strip_prefix("input.")?, value)))
                .map(|(name, value)| (name.to_string(), value.clone()))
                .collect();
            let origins = crate::outside::Origins::of_run(&workflow, &inputs, None);
            let run = case.values.as_ref().map(|values| Known {
                values,
                origins: &origins,
                copy: case.copy.as_ref(),
            });
            let known = Theirs::of(&workflow, &case.given, run);
            for template in &case.theirs {
                assert!(known.has(template), "{}: {template}", case.name);
            }
            for template in &case.others {
                assert!(!known.has(template), "{}: {template}", case.name);
            }
            for (source, wrote) in &case.sources {
                assert_eq!(known.wrote(source), *wrote, "{}: {source:?}", case.name);
            }
        }
    }

    #[test]
    fn an_item_is_from_where_its_list_is() {
        let known = Theirs::default();
        for item in ["{{item}}", "{{item.name}}"] {
            assert!(known.passes(item, Some("{{input.mailFiles}}")));
            assert!(!known.passes(item, Some("{{input.bookings}}")));
            assert!(!known.passes(item, None));
        }
    }
}
