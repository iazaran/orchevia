//! Trust and risk categories for automation (Milestone 5).
//!
//! Scheduled or triggered workflows may run while the user is not looking.
//! Every workflow gets a risk set from its node mix; enabling automation over
//! anything above read-only requires an explicit per-schedule `trusted`
//! opt-in. Imported/created schedules start disabled regardless.

use crate::agents::AgentProfile;
use crate::nested::Tree;
use crate::workflow::{NodeKind, Workflow};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RiskCategory {
    ReadOnly,
    LocalWrite,
    RepositoryMutation,
    RemoteWrite,
    ExternalTool,
    /// An Agent node's profile bypasses every CLI permission check (the Full
    /// access level, or extra arguments that do the same). High risk: the
    /// CLI may run any tool, unattended.
    FullAccessAgent,
    /// An Agent node's profile runs Claude Code with Claude in Chrome: it can
    /// act in the browser the user is signed in to.
    BrowserAgent,
    /// Web request steps read from web addresses. One that also sends is a
    /// [`RiskCategory::RemoteWrite`] too.
    WebAccess,
    /// Send a message steps write to the person's chat, phone or email.
    SendMessages,
}

impl RiskCategory {
    pub fn label(self) -> &'static str {
        match self {
            RiskCategory::ReadOnly => "Read repository",
            RiskCategory::LocalWrite => "Modify local files",
            RiskCategory::RepositoryMutation => "Create commits / branches",
            RiskCategory::RemoteWrite => "Publish, push or send data to a service",
            RiskCategory::ExternalTool => "Invoke external tools (AI CLI / MCP)",
            RiskCategory::FullAccessAgent => {
                "Run AI CLI with full access (permission checks bypassed)"
            }
            RiskCategory::BrowserAgent => "Use your browser and its signed-in sites",
            RiskCategory::WebAccess => "Contact web addresses",
            RiskCategory::SendMessages => "Send messages through your services",
        }
    }
}

/// Compute the risk set of a workflow from its nodes. Conservative: unknown
/// or write-capable ops escalate.
pub fn workflow_risks(workflow: &Workflow) -> BTreeSet<RiskCategory> {
    let mut risks = BTreeSet::from([RiskCategory::ReadOnly]);
    for node in &workflow.nodes {
        // A run stops before it does anything.
        if crate::unfinished::missing(node).is_some() {
            continue;
        }
        // Marked by the person, or by the workflow's author.
        if node.kind != NodeKind::Workflow
            && node.config.publishes == Some(true)
            && crate::workflow::publishes(node)
        {
            risks.insert(RiskCategory::RemoteWrite);
        }
        match node.kind {
            // What the other workflow does counts with it: `nested_risks`.
            NodeKind::Start
            | NodeKind::End
            | NodeKind::Condition
            | NodeKind::Approval
            | NodeKind::Workflow
            | NodeKind::Data
            | NodeKind::Wait => {}
            NodeKind::Http => {
                use crate::business::Talk;
                let action = node.config.app_action.as_ref();
                match action.and_then(crate::business::AppAction::talk) {
                    // An answer to a customer is a message like any other.
                    Some(Talk::Sends) => {
                        risks.insert(RiskCategory::SendMessages);
                        continue;
                    }
                    Some(Talk::HandsOver | Talk::Reads) => continue,
                    None => {}
                }
                risks.insert(RiskCategory::WebAccess);
                if let Some(action) = action {
                    if action.changes() {
                        risks.insert(RiskCategory::RemoteWrite);
                    }
                    if action.saves() {
                        risks.insert(RiskCategory::LocalWrite);
                    }
                }
                // Whether feedback is asked before it changes nothing here.
                if (node.config.http.as_ref())
                    .is_some_and(|http| http.method != crate::web_request::Method::Get)
                {
                    risks.insert(RiskCategory::RemoteWrite);
                }
            }
            // It stays in the person's own mailbox at Microsoft.
            NodeKind::Message if node.config.draft.is_some() => {
                risks.insert(RiskCategory::RemoteWrite);
            }
            NodeKind::Message => {
                risks.insert(RiskCategory::SendMessages);
            }
            NodeKind::File => {
                if (node.config.file.as_ref()).is_some_and(crate::file_step::FileWork::writes) {
                    risks.insert(RiskCategory::LocalWrite);
                }
            }
            NodeKind::Command => {
                risks.insert(RiskCategory::LocalWrite);
                let program = node.config.executable.as_deref().unwrap_or("");
                if crate::workflow::command_publishes(program, &node.config.args) {
                    risks.insert(RiskCategory::RemoteWrite);
                }
            }
            NodeKind::Agent => {
                risks.insert(RiskCategory::LocalWrite);
                risks.insert(RiskCategory::ExternalTool);
            }
            NodeKind::Mcp | NodeKind::Ticket => {
                risks.insert(RiskCategory::ExternalTool);
            }
            NodeKind::Git => {
                use crate::workflow::GitOp as Op;
                match node.config.git_op.as_ref() {
                    Some(
                        Op::BranchCreate { .. }
                        | Op::Checkout { .. }
                        | Op::Stage { .. }
                        | Op::Commit { .. }
                        | Op::WorktreeAdd { .. }
                        | Op::WorktreeRemove { .. },
                    ) => {
                        risks.insert(RiskCategory::RepositoryMutation);
                    }
                    _ => {
                        risks.insert(RiskCategory::ReadOnly);
                    }
                }
            }
            NodeKind::GitHub => {
                let op = node.config.github_op.as_ref();
                let changes = op.is_some_and(crate::workflow::GitHubOp::changes);
                risks.insert(if changes {
                    RiskCategory::RemoteWrite
                } else {
                    RiskCategory::ReadOnly
                });
            }
        }
    }
    risks
}

/// [`workflow_risks`] plus what the configured Agent Profiles allow: a node
/// whose profile has full access adds [`RiskCategory::FullAccessAgent`]. A
/// node that names only a role counts every profile with that role.
pub fn workflow_risks_with_profiles(
    workflow: &Workflow,
    profiles: &[AgentProfile],
) -> BTreeSet<RiskCategory> {
    let mut risks = workflow_risks(workflow);
    let any_profile = |test: fn(&AgentProfile) -> bool| {
        workflow
            .nodes
            .iter()
            .filter(|node| node.kind == NodeKind::Agent)
            .any(|node| {
                let id = node
                    .config
                    .agent_profile_id
                    .as_deref()
                    .filter(|id| !id.trim().is_empty());
                profiles
                    .iter()
                    .filter(|profile| match id {
                        Some(id) => profile.id == id,
                        None => {
                            node.config.agent_role.is_some()
                                && profile.role == node.config.agent_role
                        }
                    })
                    // Its second choice can do the step in its place.
                    .flat_map(|first| {
                        let second = crate::no_answer::second_of(first, profiles);
                        std::iter::once(first).chain(second)
                    })
                    .any(test)
            })
    };
    if any_profile(AgentProfile::has_full_access) {
        risks.insert(RiskCategory::FullAccessAgent);
    }
    if any_profile(AgentProfile::uses_browser) {
        risks.insert(RiskCategory::BrowserAgent);
    }
    risks
}

/// What the workflows below one can do, apart from reading (v1.1.0).
pub fn nested_risks(below: &Tree, profiles: &[AgentProfile]) -> BTreeSet<RiskCategory> {
    below
        .values()
        .flat_map(|workflow| workflow_risks_with_profiles(workflow, profiles))
        .filter(|risk| *risk != RiskCategory::ReadOnly)
        .collect()
}

/// A person approves an automation with what its workflow does and what the
/// workflows below it do. Those can change later in their own editor, where
/// nothing shows that an automation uses them: anything they can do now that
/// was not approved then stops the automation until it is reviewed.
pub fn may_run_nested(
    below: &Tree,
    profiles: &[AgentProfile],
    approved: &[RiskCategory],
) -> Result<(), String> {
    let mut added = nested_risks(below, profiles);
    added.retain(|risk| !approved.contains(risk));
    if added.is_empty() {
        return Ok(());
    }
    let labels: Vec<&str> = added.into_iter().map(RiskCategory::label).collect();
    Err(format!(
        "The workflows its steps run can now also do this: {}. Open the automation, review it and save it again.",
        labels.join(", ")
    ))
}

/// Whether a schedule may be enabled: read-only always; anything else needs
/// the explicit trusted opt-in. Profiles decide whether an Agent node runs
/// with full access, which is listed as its own risk. The workflows that its
/// steps run (`below`) count too.
pub fn may_enable_schedule(
    workflow: &Workflow,
    below: &Tree,
    profiles: &[AgentProfile],
    trusted: bool,
) -> Result<(), String> {
    let mut risks = workflow_risks_with_profiles(workflow, profiles);
    risks.extend(nested_risks(below, profiles));
    let write = risks.iter().any(|r| *r != RiskCategory::ReadOnly);
    if write && !trusted {
        let labels: Vec<&str> = risks
            .iter()
            .filter(|r| **r != RiskCategory::ReadOnly)
            .map(|r| r.label())
            .collect();
        return Err(format!(
            "Schedule needs explicit trust for: {}. Review the workflow, then opt in.",
            labels.join(", ")
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::{Node, NodeConfig, Position, CURRENT_SCHEMA_VERSION};

    fn workflow_with(nodes: Vec<Node>) -> Workflow {
        Workflow {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: "w".into(),
            name: "W".into(),
            inputs: Vec::new(),
            defaults: None,
            limits: None,
            nodes,
            edges: Vec::new(),
        }
    }

    fn node(id: &str, kind: NodeKind) -> Node {
        Node {
            id: id.into(),
            kind,
            position: Position::default(),
            config: NodeConfig::default(),
            label: None,
        }
    }

    #[test]
    fn read_only_workflow_needs_no_trust() {
        let wf = workflow_with(vec![node("a", NodeKind::Start), node("b", NodeKind::End)]);
        assert!(may_enable_schedule(&wf, &Tree::new(), &[], false).is_ok());
    }

    #[test]
    fn command_workflow_requires_trust() {
        let wf = workflow_with(vec![node("a", NodeKind::Command)]);
        assert!(may_enable_schedule(&wf, &Tree::new(), &[], false).is_err());
        assert!(may_enable_schedule(&wf, &Tree::new(), &[], true).is_ok());
    }

    #[test]
    fn agent_escalates_to_external_tool() {
        let wf = workflow_with(vec![node("a", NodeKind::Agent)]);
        let risks = workflow_risks(&wf);
        assert!(risks.contains(&RiskCategory::ExternalTool));
        assert!(risks.contains(&RiskCategory::LocalWrite));
    }

    /// The same cases as in `src/lib/scheduler.test.ts`.
    #[test]
    fn every_way_to_publish_is_a_remote_write() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/publishing-commands.json"))
                .unwrap();
        for (list, expected) in [("publishes", true), ("local", false)] {
            for case in cases[list].as_array().unwrap() {
                let mut words = case.as_array().unwrap().iter();
                let mut step = node("c", NodeKind::Command);
                step.config.executable = words.next().unwrap().as_str().map(String::from);
                step.config.args = words.map(|w| w.as_str().unwrap().to_string()).collect();
                let risks = workflow_risks(&workflow_with(vec![step]));
                assert_eq!(
                    risks.contains(&RiskCategory::RemoteWrite),
                    expected,
                    "{case}"
                );
            }
        }
        let mut marked = node("m", NodeKind::Mcp);
        marked.config.publishes = Some(true);
        assert!(workflow_risks(&workflow_with(vec![marked])).contains(&RiskCategory::RemoteWrite));
    }

    #[test]
    fn read_only_git_stays_read_only() {
        use crate::workflow::GitOp;
        let mut n = node("g", NodeKind::Git);
        n.config.git_op = Some(GitOp::Status);
        let wf = workflow_with(vec![n]);
        assert!(may_enable_schedule(&wf, &Tree::new(), &[], false).is_ok());
    }

    #[test]
    fn commit_mutates_and_pr_creation_is_remote() {
        use crate::workflow::{GitHubOp, GitOp};
        let mut g = node("g", NodeKind::Git);
        g.config.git_op = Some(GitOp::Commit {
            message: "x".into(),
        });
        let mut h = node("h", NodeKind::GitHub);
        h.config.github_op = Some(GitHubOp::CreatePr {
            title: "t".into(),
            body: String::new(),
            base: "main".into(),
            head: "b".into(),
            draft: true,
        });
        let wf = workflow_with(vec![g, h]);
        let risks = workflow_risks(&wf);
        assert!(risks.contains(&RiskCategory::RepositoryMutation));
        assert!(risks.contains(&RiskCategory::RemoteWrite));
        assert!(may_enable_schedule(&wf, &Tree::new(), &[], false).is_err());
    }

    fn profile(id: &str, role: &str, level: crate::agents::PermissionLevel) -> AgentProfile {
        let mut profile: AgentProfile = serde_json::from_value(serde_json::json!({
            "id": id, "name": id, "adapter": "claude", "role": role,
            "extraArgs": [], "workingDirMode": "node", "defaultTimeoutSecs": 60
        }))
        .unwrap();
        profile.permission_level = level;
        profile
    }

    #[test]
    fn full_access_profiles_are_a_separate_high_risk() {
        use crate::agents::PermissionLevel;
        let mut agent = node("a", NodeKind::Agent);
        agent.config.agent_profile_id = Some("full".into());
        let wf = workflow_with(vec![agent]);
        let profiles = vec![
            profile("full", "implementation", PermissionLevel::FullAccess),
            profile("tools", "fastReview", PermissionLevel::AllowedTools),
        ];
        let risks = workflow_risks_with_profiles(&wf, &profiles);
        assert!(risks.contains(&RiskCategory::FullAccessAgent));
        let err = may_enable_schedule(&wf, &Tree::new(), &profiles, false).unwrap_err();
        assert!(
            err.contains("Run AI CLI with full access (permission checks bypassed)"),
            "{err}"
        );
        assert!(may_enable_schedule(&wf, &Tree::new(), &profiles, true).is_ok());

        // The same node on a profile that keeps the CLI's own settings or a
        // tool list is the ordinary agent risk.
        let mut narrow = wf.clone();
        narrow.nodes[0].config.agent_profile_id = Some("tools".into());
        let risks = workflow_risks_with_profiles(&narrow, &profiles);
        assert!(!risks.contains(&RiskCategory::FullAccessAgent));
        assert!(risks.contains(&RiskCategory::ExternalTool));
    }

    #[test]
    fn role_only_nodes_count_every_profile_with_that_role() {
        use crate::agents::PermissionLevel;
        let mut agent = node("a", NodeKind::Agent);
        agent.config.agent_role = Some("implementation".into());
        let wf = workflow_with(vec![agent]);
        let mut extra = profile("old", "implementation", PermissionLevel::CliSettings);
        extra.extra_args = vec!["--dangerously-skip-permissions".into()];
        assert!(workflow_risks_with_profiles(&wf, &[extra.clone()])
            .contains(&RiskCategory::FullAccessAgent));
        extra.role = Some("planning".into());
        assert!(
            !workflow_risks_with_profiles(&wf, &[extra]).contains(&RiskCategory::FullAccessAgent)
        );
    }

    #[test]
    fn a_profile_that_uses_the_browser_is_its_own_risk() {
        let mut agent = node("a", NodeKind::Agent);
        agent.config.agent_profile_id = Some("p".into());
        let wf = workflow_with(vec![agent]);
        let profile: AgentProfile = serde_json::from_value(serde_json::json!({
            "id": "p", "name": "P", "adapter": "claude", "extraArgs": [],
            "workingDirMode": "node", "defaultTimeoutSecs": 60, "browser": true
        }))
        .expect("profile");
        let risks = workflow_risks_with_profiles(&wf, std::slice::from_ref(&profile));
        assert!(risks.contains(&RiskCategory::BrowserAgent));
        let err = may_enable_schedule(&wf, &Tree::new(), &[profile], false).unwrap_err();
        assert!(
            err.contains("Use your browser and its signed-in sites"),
            "{err}"
        );
    }
}
