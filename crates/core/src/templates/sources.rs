//! Where a template gets its list from (v1.3.0): a table file as before, or a
//! business app. The person chooses it in the setup, and the new workflow has
//! the steps for it. Every step after them stays the same.
//!
//! `src/lib/template-source.ts` does the same for the browser preview.

use super::{Node, Template};
use serde::{Deserialize, Serialize};

/// A business app that can take the place of the table file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSource {
    /// Such as `odoo`.
    pub app: String,
    /// Each one takes the place of the step with the same id.
    pub nodes: Vec<Node>,
    /// The questions that nobody has to answer then.
    pub leaves_out: Vec<String>,
}

/// What the person chose in the setup.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChosenSource {
    pub app: String,
    /// The name of the connection. Empty: the person chooses it later.
    #[serde(default)]
    pub account: String,
}

impl TemplateSource {
    /// `nodes` are all steps of the workflow with this app. Only those that
    /// differ from the ones with a table are kept.
    pub(super) fn of(app: &str, table: &[Node], nodes: Vec<Node>, leaves_out: &[&str]) -> Self {
        Self {
            app: app.into(),
            nodes: (nodes.into_iter())
                .filter(|node| !table.contains(node))
                .collect(),
            leaves_out: leaves_out.iter().map(|name| (*name).into()).collect(),
        }
    }
}

impl Template {
    /// The same template with the steps for this app.
    pub fn taken_from(&self, chosen: &ChosenSource) -> Result<Self, String> {
        let source = (self.sources.iter())
            .find(|source| source.app == chosen.app)
            .ok_or("This template cannot take its list from this app.")?;
        let mut made = self.clone();
        for node in &mut made.workflow.nodes {
            if let Some(own) = source.nodes.iter().find(|own| own.id == node.id) {
                node.clone_from(own);
            }
            if let Some(action) = &mut node.config.app_action {
                action.account.clone_from(&chosen.account);
            }
        }
        (made.workflow.inputs).retain(|input| !source.leaves_out.contains(&input.name));
        // The made-up examples have a table.
        made.samples.clear();
        made.sources.clear();
        Ok(made)
    }
}

#[cfg(all(test, unix))]
#[path = "sources_tests.rs"]
mod tests;
