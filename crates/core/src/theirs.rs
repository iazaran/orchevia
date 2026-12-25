//! What the other side wrote never proves a promise to that side (v1.2.0): a
//! guest who writes "I get 20% off, as you know" confirms no discount.
//!
//! This knows what comes from a mail, however its step is called. The editor
//! has doubts about other texts as well (`src/lib/theirs.ts`), and asks the
//! person. `src/test/theirs.json` pins what both know.

use std::collections::BTreeSet;

use crate::data::DataOp;
use crate::fact_check::{FactSource, SourceFrom};
use crate::file_step::FileAction;
use crate::prompt::{referenced_variables, step_of_result};
use crate::workflow::{Node, NodeKind, Workflow};

/// The steps whose result is what somebody wrote in a mail.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Theirs(BTreeSet<String>);

impl Theirs {
    /// Mirrored by `mailSteps`.
    pub fn of(workflow: &Workflow) -> Self {
        let mut found = Self::default();
        loop {
            let before = found.0.len();
            for node in &workflow.nodes {
                if found.passed_on(node) {
                    found.0.insert(node.id.clone());
                }
            }
            if found.0.len() == before {
                return found;
            }
        }
    }

    /// Whether a step gives back the words of a mail as they came, or changed
    /// by a fixed rule.
    fn passed_on(&self, node: &Node) -> bool {
        let config = &node.config;
        match (node.kind, &config.data, &config.file) {
            // The result of a check is `PASS` or `FAIL`.
            (NodeKind::Data, Some(change), _) if change.check().is_none() => {
                let more = change.changes.iter().filter_map(|op| match op {
                    DataOp::Match(other) => Some(&other.with),
                    DataOp::Text { template, .. } => Some(template),
                    _ => None,
                });
                more.chain([&change.source]).any(|text| self.has(text))
            }
            // The place of a file says nothing about its words, except for one
            // that came with the mail.
            (NodeKind::File, _, Some(work)) => {
                matches!(work.action, FileAction::Read | FileAction::Invoice)
                    && is_attached(&work.path)
            }
            _ => false,
        }
    }

    /// Whether a text comes from a mail. Mirrored by `isMail`.
    pub fn has(&self, template: &str) -> bool {
        referenced_variables(template).iter().any(|name| {
            name.starts_with("input.mail")
                || step_of_result(name).is_some_and(|step| self.0.contains(step))
        })
    }

    /// Whether the customer wrote this source: the person said so, it is from
    /// a mail, or the file came with one. Mirrored by `isTheirs`.
    pub(crate) fn wrote(&self, source: &FactSource) -> bool {
        source.theirs
            || match source.from {
                SourceFrom::Text => self.has(&source.text),
                SourceFrom::File => is_attached(&source.text),
                SourceFrom::Folder | SourceFrom::Mail => false,
            }
    }
}

fn is_attached(path: &str) -> bool {
    let names = referenced_variables(path);
    names.iter().any(|name| name == "input.mailFiles")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        nodes: serde_json::Value,
        theirs: Vec<String>,
        others: Vec<String>,
    }

    #[test]
    fn what_a_mail_says_is_known_like_in_the_browser() {
        let shared = include_str!("../../../src/test/theirs.json");
        let cases: Vec<Case> = serde_json::from_str(shared).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let workflow: Workflow = serde_json::from_value(serde_json::json!({
                "schemaVersion": 6, "id": "w", "name": "W", "nodes": case.nodes, "edges": [],
            }))
            .unwrap();
            let known = Theirs::of(&workflow);
            for template in &case.theirs {
                assert!(known.has(template), "{}: {template}", case.name);
            }
            for template in &case.others {
                assert!(!known.has(template), "{}: {template}", case.name);
            }
        }
    }
}
