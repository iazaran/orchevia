//! The rules that every AI step of a workflow gets before its task (v1.3.0).
//!
//! A person writes them once for the workflow, instead of repeating them in
//! every step, and a step can leave them out. They go to the AI that does the
//! work of a step, also when another one stands in for it. What Orchevia itself
//! asks an AI for, and an AI that only checks an answer, do without them. The
//! browser twin is `src/lib/ai-rules.ts`; `src/test/ai-rules.json` pins both.

use crate::prompt::referenced_variables;
use crate::workflow::{Node, NodeKind, Workflow, WorkflowDefaults};

/// Characters. Every AI step gets them, each time that it asks.
pub const MOST: usize = 8_000;

const HEADING: &str = "## Rules for every AI step of this workflow";
const TASK: &str = "## The task of this step";

/// The rules that a step gets. `None` for a step that asks no AI or leaves them
/// out, and when there are none.
pub fn of<'a>(defaults: Option<&'a WorkflowDefaults>, node: &Node) -> Option<&'a str> {
    if node.kind != NodeKind::Agent || node.config.skip_ai_rules == Some(true) {
        return None;
    }
    let rules = defaults?.ai_rules.as_deref()?.trim();
    (!rules.is_empty()).then_some(rules)
}

/// The task of an AI step with the rules in front. Its variables are not
/// filled in yet. Without rules it is the task as the person wrote it.
pub fn before_task(rules: Option<&str>, task: &str) -> String {
    match rules {
        Some(rules) => format!("{HEADING}\n\n{rules}\n\n{TASK}\n\n{task}"),
        None => task.to_string(),
    }
}

/// What an AI step is asked to do, rules and all.
pub(crate) fn task_of(defaults: Option<&WorkflowDefaults>, node: &Node) -> String {
    let task = node.config.prompt.as_deref().unwrap_or("");
    before_task(of(defaults, node), task)
}

/// The settings of a workflow that hold for every step, so not its rules.
pub(crate) fn others(workflow: &Workflow) -> WorkflowDefaults {
    WorkflowDefaults {
        ai_rules: None,
        ..workflow.defaults.clone().unwrap_or_default()
    }
}

/// What is wrong with the rules of a workflow.
pub fn problems(workflow: &Workflow) -> Vec<String> {
    let rules = workflow
        .defaults
        .as_ref()
        .and_then(|all| all.ai_rules.as_deref());
    let rules = rules.unwrap_or("").trim();
    let mut found = Vec::new();
    if rules.chars().count() > MOST {
        found.push(format!(
            "The rules for every AI step can have at most {MOST} characters. Write what only one step needs into its own task."
        ));
    }
    let mut names = referenced_variables(rules);
    names.sort();
    for name in names {
        match name.split_once('.') {
            Some(("run", "id" | "date")) | Some(("workflow", "name" | "id")) => {}
            Some(("input", input)) if workflow.inputs.iter().any(|one| one.name == input) => {}
            Some(("input", input)) => found.push(format!(
                "The rules for every AI step use {{{{{name}}}}}, but the start form has no '{input}'."
            )),
            _ => found.push(format!(
                "The rules for every AI step use {{{{{name}}}}}. The first step has no result of another step yet, so they can only use what the start form asks, {{{{run.date}}}} and {{{{workflow.name}}}}."
            )),
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn shared() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../src/test/ai-rules.json")).unwrap()
    }

    fn workflow(rules: Option<&str>, inputs: &[&str]) -> Workflow {
        let inputs: Vec<_> = inputs.iter().map(|name| json!({ "name": name })).collect();
        serde_json::from_value(json!({
            "schemaVersion": 6, "id": "w", "name": "W", "nodes": [], "edges": [],
            "inputs": inputs, "defaults": { "aiRules": rules },
        }))
        .unwrap()
    }

    #[test]
    fn a_step_gets_them_before_its_task_like_in_the_browser() {
        let cases = shared()["tasks"].as_array().unwrap().clone();
        assert!(!cases.is_empty());
        for case in cases {
            let node: Node = serde_json::from_value(case["node"].clone()).unwrap();
            let rules = case["rules"].as_str();
            let workflow = workflow(rules, &[]);
            let whole = task_of(workflow.defaults.as_ref(), &node);
            assert_eq!(whole, case["whole"].as_str().unwrap(), "{case}");
        }
    }

    #[test]
    fn they_use_only_what_the_first_step_has() {
        let cases = shared()["problems"].as_array().unwrap().clone();
        assert!(!cases.is_empty());
        for case in cases {
            let inputs: Vec<&str> = case["inputs"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(serde_json::Value::as_str)
                .collect();
            let found = problems(&workflow(case["rules"].as_str(), &inputs));
            assert_eq!(json!(found), case["problems"], "{case}");
        }
    }

    #[test]
    fn they_have_a_limit() {
        let most = "ä".repeat(MOST);
        assert!(problems(&workflow(Some(&most), &[])).is_empty());
        assert_eq!(problems(&workflow(Some(&format!("{most}ä")), &[])).len(), 1);
        assert_eq!(shared()["most"], json!(MOST));
    }
}
