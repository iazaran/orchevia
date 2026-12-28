//! What the question for a draft asks for, in the words of a draft and in real
//! runs, with programs that stand in for the AIs.

use crate::answer_language_engine_tests::Ai;
use crate::db::RunStatus;
use crate::generation::{
    build_assistance_context, build_generator_prompt, compile_assistance_proposal,
    compile_proposal, compile_proposal_with_profiles, parse_proposal, AssistanceMode,
    CompiledPreview,
};
use crate::plain_steps_tests::Bench;
use crate::workflow::{Workflow, WorkflowDefaults};
use serde_json::{json, Value};
use std::collections::HashMap;

const FOUND: &str = "```finding\nseverity: P1\ntitle: The price is wrong\n```";
const REPORT: &str = "Sent: {{node.send.status}}. Open: {{node.review.severity}}.";

/// Write, review and correct in at most two rounds, then send if the person
/// wants that. Each way ends in the same report.
fn letter(send: &str) -> Value {
    json!({
        "name": "Write a letter",
        "aiRules": "Write short sentences.",
        "inputs": [
            {"name": "list", "required": false},
            {"name": "howFar", "options": ["Only prepare it", "Send it"], "default": "Only prepare it"},
        ],
        "nodes": [
            {"key": "start", "type": "start"},
            {"key": "write", "type": "agent", "config":
                {"role": "writer", "profileName": "writer", "prompt": "Write to them. Notes: {{input.list}}"}},
            {"key": "review", "type": "agent", "config":
                {"role": "fastReview", "profileName": "reviewer", "prompt": "Look at {{node.write.output}}",
                 "skipAiRules": true, "maxVisits": 3}},
            {"key": "found", "type": "condition", "config": {"maxVisits": 3, "condition": {"logic": "or", "clauses": [
                {"left": "node.review.severity", "op": "contains", "right": "P0"},
                {"left": "node.review.severity", "op": "contains", "right": "P1"}]}}},
            {"key": "rounds", "type": "condition", "config": {"maxVisits": 3, "condition": {"logic": "and", "clauses": [
                {"left": "node.review.visits", "op": "less", "right": "2"}]}}},
            {"key": "fix", "type": "agent", "config":
                {"role": "writer", "profileName": "writer", "prompt": "Correct {{node.review.output}}", "maxVisits": 3}},
            {"key": "wanted", "type": "condition", "config": {"condition": {"logic": "and", "clauses": [
                {"left": "input.howFar", "op": "equals", "right": "Send it"}]}}},
            {"key": "send", "type": "command", "config":
                {"executable": "sh", "args": ["-c", send], "publishes": true}},
            {"key": "report", "type": "command", "config":
                {"executable": "sh", "args": ["-c", "printf %s \"$1\"", "orchevia", REPORT]}},
            {"key": "end", "type": "end"},
        ],
        "edges": [
            {"from": "start", "to": "write"},
            {"from": "write", "to": "review"},
            {"from": "review", "to": "found"},
            {"from": "found", "to": "rounds", "label": "true"},
            {"from": "found", "to": "wanted", "label": "false"},
            {"from": "rounds", "to": "fix", "label": "true"},
            {"from": "rounds", "to": "report", "label": "false"},
            {"from": "fix", "to": "review"},
            {"from": "wanted", "to": "send", "label": "true"},
            {"from": "wanted", "to": "report", "label": "false"},
            {"from": "send", "to": "report"},
            {"from": "send", "to": "report", "label": "failure"},
            {"from": "report", "to": "end"},
        ],
    })
}

/// The report of a run of such a draft, and what the AI that reviews was asked.
async fn reported(send: &str, reviews: &[&str], how_far: Option<&str>) -> (String, Vec<String>) {
    let bench = Bench::new();
    let _writer = Ai::new(
        &bench,
        "writer",
        &["Dear all.", "Dear all, better."],
        json!({}),
    );
    let reviewer = Ai::new(&bench, "reviewer", reviews, json!({}));
    let proposal = parse_proposal(&letter(send).to_string()).unwrap();
    let profiles = bench.db.list_agent_profiles().unwrap();
    let draft =
        compile_proposal_with_profiles(&proposal, &HashMap::new(), "w", None, &profiles).unwrap();
    assert_eq!(draft.blocking_errors(), Vec::<String>::new());
    let mut workflow = draft.workflow;
    if let Some(answer) = how_far {
        workflow.inputs[1].default = Some(answer.into());
    }
    let ended = bench.run(&workflow, "r1", "", json!({})).await;
    assert_eq!(ended, RunStatus::Succeeded);
    (bench.row("r1", "report").stdout, reviewer.asked())
}

#[tokio::test]
async fn each_way_of_such_a_draft_ends_in_its_report() {
    let clean = "There is nothing to report.";
    let (report, asked) = reported("exit 0", &[FOUND, clean], Some("Send it")).await;
    assert_eq!(report, "Sent: succeeded. Open: .");
    assert!(asked[1].contains("Dear all.") && !asked[1].contains("short sentences"));
    // The person did not ask to send it.
    let (report, asked) = reported("exit 0", &[clean], None).await;
    assert_eq!(report, "Sent: skipped. Open: .");
    assert_eq!(asked.len(), 1);
    // The rounds are used up, so nothing is sent.
    let (report, asked) = reported("exit 0", &[FOUND, FOUND], Some("Send it")).await;
    assert_eq!(report, "Sent: skipped. Open: P1.");
    assert_eq!(asked.len(), 2);
    // Sending fails.
    let (report, _) = reported("exit 3", &[clean], Some("Send it")).await;
    assert_eq!(report, "Sent: failed. Open: .");
}

// -- What holds for all steps ----------------------------------------------------------------------------------

fn code(more: Value) -> Value {
    let mut draft = json!({
        "name": "Add a button",
        "nodes": [
            {"key": "start", "type": "start"},
            {"key": "branch", "type": "git", "config": {"gitOp": {"op": "branchCreate", "name": "feature/button"}}},
            {"key": "build", "type": "agent", "config": {"role": "implementation", "prompt": "Add it."}},
            {"key": "end", "type": "end"},
        ],
        "edges": [
            {"from": "start", "to": "branch"}, {"from": "branch", "to": "build"}, {"from": "build", "to": "end"},
        ],
    });
    for (name, value) in more.as_object().unwrap() {
        draft[name] = value.clone();
    }
    draft
}

fn project() -> WorkflowDefaults {
    serde_json::from_value(json!({"repoDir": "/work/shop"})).unwrap()
}

fn drafted(draft: &Value) -> CompiledPreview {
    let proposal = parse_proposal(&draft.to_string()).unwrap();
    compile_proposal(&proposal, &HashMap::new(), "w", Some(project())).unwrap()
}

/// (its rules, whether each run gets a copy of the project)
fn settings(workflow: &Workflow) -> (Option<&str>, bool) {
    let all = workflow.defaults.as_ref().unwrap();
    (all.ai_rules.as_deref(), all.worktree)
}

#[test]
fn a_draft_can_have_rules_for_its_ai_steps_and_a_copy_of_the_project_for_each_run() {
    let preview = drafted(&code(
        json!({"aiRules": " Change little. ", "worktree": true}),
    ));
    assert_eq!(settings(&preview.workflow), (Some("Change little."), true));
    assert_eq!(preview.repairs, Vec::<String>::new());
    // The project that the person chose stays.
    let defaults = preview.workflow.defaults.unwrap();
    assert_eq!(defaults.repo_dir.as_deref(), Some("/work/shop"));

    for nothing in [json!({}), json!({"aiRules": " ", "worktree": false})] {
        let preview = drafted(&code(nothing));
        assert_eq!(settings(&preview.workflow), (None, false));
        assert_eq!(preview.repairs, Vec::<String>::new());
    }
    let other = drafted(&code(json!({"rules": "Change little."})));
    assert!(other.repairs[0].contains("left them out: rules."));
}

#[test]
fn rules_that_no_first_step_could_use_go_back_to_the_ai() {
    let preview = drafted(&code(
        json!({"aiRules": "Go on with {{node.build.output}}."}),
    ));
    let problems = preview.draft_errors();
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(problems[0].contains("rules for every AI step"));
}

#[test]
fn a_draft_that_copies_the_project_itself_gets_no_second_copy() {
    let mut draft = code(json!({"worktree": true}));
    draft["nodes"][1]["config"]["gitOp"] =
        json!({"op": "worktreeAdd", "path": "/tmp/button", "branch": "feature/button"});
    let preview = drafted(&draft);
    assert_eq!(settings(&preview.workflow), (None, false));
    assert!(preview.repairs[0].contains("in its own steps"));
    assert!(!preview
        .issues
        .iter()
        .any(|one| one.code == "git-worktree-managed"));
}

#[test]
fn a_changed_workflow_keeps_what_its_draft_does_not_name() {
    let mut first = code(json!({"aiRules": "Change little.", "worktree": true}));
    first["nodes"][2]["config"]["skipAiRules"] = json!(true);
    let base = drafted(&first).workflow;
    let again = |more: Value, mode| {
        let proposal = parse_proposal(&code(more).to_string()).unwrap();
        compile_assistance_proposal(&proposal, &base, mode, &HashMap::new(), &[]).unwrap()
    };
    let kept = again(json!({}), AssistanceMode::Optimize);
    assert_eq!(settings(&kept.workflow), (Some("Change little."), true));
    assert_eq!(kept.workflow.nodes[2].config.skip_ai_rules, Some(true));

    let new = json!({"aiRules": "Explain more.", "worktree": false});
    let changed = again(new.clone(), AssistanceMode::Optimize);
    assert_eq!(settings(&changed.workflow), (Some("Explain more."), true));
    assert!((changed.repairs.iter()).any(|one| one.contains("still works in its own copy")));
    let moved = again(new, AssistanceMode::Arrange);
    assert_eq!(settings(&moved.workflow), (Some("Change little."), true));

    // The AI sees both under the names that its answer has.
    let shown = build_assistance_context(&base, AssistanceMode::Optimize, &[], "").unwrap();
    assert!(shown.contains(r#""aiRules":"Change little.""#));
    assert!(shown.contains(r#""worktree":true"#), "{shown}");
}

#[test]
fn what_a_person_may_leave_empty_is_empty_in_every_run() {
    let inputs = json!([
        {"name": "notes"}, {"name": "ticket", "required": true}, {"name": "tone", "options": ["Kind", "Short"]},
    ]);
    let preview = drafted(&code(json!({"inputs": inputs})));
    let usual: Vec<_> = (preview.workflow.inputs.iter())
        .map(|input| input.default.as_deref())
        .collect();
    assert_eq!(usual, [Some(""), None, None]);
}

#[test]
fn the_question_for_a_draft_asks_for_what_these_tests_do() {
    let question = build_generator_prompt("Write a letter", &[], &["agent"], None, "", "");
    for rule in [
        r#""aiRules" (top level"#,
        r#""skipAiRules":true"#,
        r#""worktree":true (top level)"#,
        r#"["Only prepare it","Send it"]"#,
        r#""multiline":true,"default":"""#,
        "Nothing to do is a good end",
        "```finding block with the lines severity: (P0 to P3)",
        r#"node.<review>.visits "less" the most rounds"#,
        "From {{node.<key>.status}} and the outputs the report says what was sent",
        "never reported as passed",
        "only after the tests and CI are green",
        "work/{{run.id}}/",
        "Never write that another AI takes over",
    ] {
        assert!(question.contains(rule), "{rule}");
    }
}
