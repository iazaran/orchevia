//! What the person tries out, and the workflow with it. Nothing is saved: the
//! person takes the changed workflow into the editor or leaves it. Mirrored in
//! `src/lib/what-if-change.ts`; `src/test/what-if-changes.json` pins both.

use crate::agents::AgentProfile;
use crate::nested;
use crate::rehearsal::{shown, Reason};
use crate::workflow::{
    classify_edge_label, Edge, EdgeKind, Node, NodeConfig, NodeKind, Position, RetryPolicy,
    Workflow,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// From, to. The same number twice is exactly that.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Between {
    pub low: f64,
    pub high: f64,
}

impl Between {
    pub fn check(self, most: f64) -> Result<(), String> {
        let fine = self.low.is_finite() && self.high.is_finite();
        if !fine || self.low < 0.0 || self.high < self.low || self.high > most {
            return Err("Type a number, or two with the smaller one first.".into());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Change {
    /// More or fewer pieces of work in a week.
    Volume {
        per_week: Between,
    },
    /// Another AI does a step. The person types its time and its cost where
    /// nothing is known.
    Ai {
        step_id: String,
        profile_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        took_ms: Option<Between>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cost_usd: Option<Between>,
    },
    /// A fixed rule does what an AI does now.
    NoAi {
        step_id: String,
    },
    /// A person looks before a step.
    AddApproval {
        before: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        wait_ms: Option<Between>,
    },
    RemoveApproval {
        step_id: String,
    },
    /// The person decides faster or slower. Without a step it is all of them.
    Answer {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step_id: Option<String>,
        wait_ms: Between,
    },
    /// How often a step is tried.
    Retries {
        step_id: String,
        max_attempts: u32,
    },
    /// The second step no longer waits for the first one.
    AtOnce {
        first: String,
        second: String,
    },
}

const GONE: &str = "This step is not in the workflow any more.";

fn find<'a>(workflow: &'a Workflow, id: &str) -> Result<&'a Node, String> {
    let node = workflow.nodes.iter().find(|node| node.id == id);
    node.ok_or_else(|| GONE.to_string())
}

fn name(node: &Node) -> &str {
    let label = node.label.as_deref().map(str::trim);
    label.filter(|label| !label.is_empty()).unwrap_or(&node.id)
}

/// `wanted`, or with a number when something has that id.
fn free(taken: &HashSet<String>, wanted: &str) -> String {
    if !taken.contains(wanted) {
        return wanted.to_string();
    }
    (2..)
        .map(|number| format!("{wanted}-{number}"))
        .find(|id| !taken.contains(id))
        .unwrap_or_default()
}

fn edge_ids(workflow: &Workflow) -> HashSet<String> {
    workflow.edges.iter().map(|edge| edge.id.clone()).collect()
}

fn from<'a>(workflow: &'a Workflow, start: &'a str) -> HashSet<&'a str> {
    let mut seen = HashSet::new();
    let mut next = vec![start];
    while let Some(id) = next.pop() {
        for edge in workflow.edges.iter().filter(|edge| edge.source == id) {
            if seen.insert(edge.target.as_str()) {
                next.push(&edge.target);
            }
        }
    }
    seen
}

/// Whether a step reads the result of another one.
fn reads(node: &Node, other: &str) -> bool {
    let config = &node.config;
    let listed = config.input_refs.iter().chain(&config.context_refs);
    if listed.into_iter().any(|id| id == other) {
        return true;
    }
    let text = serde_json::to_string(config).unwrap_or_default();
    let name = format!("node.{other}");
    text.match_indices(&name).any(|(at, _)| {
        let next = text[at + name.len()..].chars().next();
        !next.is_some_and(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
    })
}

fn add_approval(workflow: &mut Workflow, before: &str) -> Result<(), String> {
    let step = find(workflow, before)?.clone();
    if step.kind == NodeKind::Start {
        return Err("An approval cannot stand before the start.".into());
    }
    let incoming = |edge: &&Edge| edge.target == before;
    if !workflow.edges.iter().any(|edge| incoming(&edge)) {
        return Err("Nothing leads to this step, so an approval changes nothing.".into());
    }
    let loops = crate::workflow::find_loop_edges(workflow);
    let again = (workflow.edges.iter())
        .filter(incoming)
        .any(|edge| loops.contains(&edge.id));
    let first = workflow.edges.iter().find(incoming);
    let above = first
        .and_then(|edge| workflow.nodes.iter().find(|node| node.id == edge.source))
        .map_or(step.position, |node| node.position);
    let taken = workflow.nodes.iter().map(|node| node.id.clone()).collect();
    let id = free(&taken, "approval");
    let taken = edge_ids(workflow);
    for edge in workflow
        .edges
        .iter_mut()
        .filter(|edge| edge.target == before)
    {
        edge.target.clone_from(&id);
    }
    workflow.edges.push(Edge {
        id: free(&taken, &format!("{id}-{before}")),
        source: id.clone(),
        target: before.to_string(),
        label: None,
    });
    let title = format!("Approval before {}", name(&step));
    let place = (workflow.nodes.iter())
        .position(|node| node.id == before)
        .unwrap_or(workflow.nodes.len());
    let approval = Node {
        id,
        kind: NodeKind::Approval,
        position: Position {
            x: (above.x + step.position.x) / 2.0,
            y: (above.y + step.position.y) / 2.0,
        },
        config: NodeConfig {
            message: Some("Please check the work before it goes on.".into()),
            max_visits: again.then_some(step.config.max_visits).flatten(),
            ..NodeConfig::default()
        },
        label: Some(title),
    };
    workflow.nodes.insert(place, approval);
    Ok(())
}

fn remove_approval(workflow: &mut Workflow, id: &str) -> Result<(), String> {
    if find(workflow, id)?.kind != NodeKind::Approval {
        return Err("Only an approval can be taken out here.".into());
    }
    let next: Vec<Edge> = (workflow.edges.iter())
        .filter(|edge| edge.source == id)
        .filter(|edge| classify_edge_label(edge.label.as_deref()) != EdgeKind::Failure)
        .cloned()
        .collect();
    if next.is_empty() {
        return Err("Nothing follows this approval, so it cannot be taken out.".into());
    }
    let mut taken = edge_ids(workflow);
    let mut edges: Vec<Edge> = Vec::new();
    for edge in &workflow.edges {
        if edge.source == id {
            continue;
        }
        if edge.target != id {
            edges.push(edge.clone());
            continue;
        }
        for (index, after) in next.iter().enumerate() {
            let same = |other: &Edge| {
                other.source == edge.source
                    && other.target == after.target
                    && classify_edge_label(other.label.as_deref())
                        == classify_edge_label(edge.label.as_deref())
            };
            if edges.iter().chain(&workflow.edges).any(same) {
                continue;
            }
            let new = if index == 0 {
                edge.id.clone()
            } else {
                free(&taken, &format!("{}-{}", edge.id, after.target))
            };
            taken.insert(new.clone());
            edges.push(Edge {
                id: new,
                source: edge.source.clone(),
                target: after.target.clone(),
                label: edge.label.clone(),
            });
        }
    }
    workflow.edges = edges;
    workflow.nodes.retain(|node| node.id != id);
    Ok(())
}

/// Whether a step can send or change something, as a rehearsal sees it
/// (`rehearsal::shown`). Where nobody knows, it can.
fn can_change(node: &Node, ais: &[AgentProfile]) -> bool {
    // Another workflow can do anything, whatever this step says of itself.
    if node.kind == NodeKind::Workflow || goes_out(node) {
        return true;
    }
    let id = node.config.agent_profile_id.as_deref();
    let ai = ais.iter().find(|ai| Some(ai.id.as_str()) == id);
    (node.kind == NodeKind::Agent && ai.is_none())
        || shown(node, ai).is_some_and(|reason| reason != Reason::Waits)
}

fn at_once(
    workflow: &mut Workflow,
    first: &str,
    second: &str,
    ais: &[AgentProfile],
) -> Result<(), String> {
    let (one, two) = (
        find(workflow, first)?.clone(),
        find(workflow, second)?.clone(),
    );
    let fixed = |node: &Node| {
        matches!(
            node.kind,
            NodeKind::Start | NodeKind::End | NodeKind::Approval | NodeKind::Condition
        )
    };
    if fixed(&one) || fixed(&two) {
        return Err("Only two steps that do some work can go on at the same time.".into());
    }
    if one.kind == NodeKind::Workflow && two.kind == NodeKind::Workflow {
        return Err("Steps that run another workflow take turns.".into());
    }
    let round = |id: &str| from(workflow, id).contains(id);
    if round(first) || round(second) {
        return Err("One of these steps is repeated in a loop, so they stay in this order.".into());
    }
    let arrives: Vec<&Edge> = (workflow.edges.iter())
        .filter(|edge| edge.target == second)
        .collect();
    let follows = arrives.iter().all(|edge| {
        let kind = classify_edge_label(edge.label.as_deref());
        edge.source == first && kind != EdgeKind::Failure
    });
    if arrives.is_empty() || !follows {
        return Err(format!(
            "\"{}\" does not come right after \"{}\".",
            name(&two),
            name(&one)
        ));
    }
    if reads(&two, first) {
        return Err(format!(
            "\"{}\" uses the result of \"{}\", so it has to wait for it.",
            name(&two),
            name(&one)
        ));
    }
    let talk = one.config.session_group.as_ref();
    if talk.is_some() && talk == two.config.session_group.as_ref() {
        return Err("Both steps are parts of one talk with the AI, so they take turns.".into());
    }
    // A step goes on as soon as one way leads to it. So what follows both would
    // go on although one of them failed, when that failure has its own way.
    let caught = |id: &str| {
        (workflow.edges.iter()).any(|edge| {
            edge.source == id && classify_edge_label(edge.label.as_deref()) == EdgeKind::Failure
        })
    };
    if let Some(node) = [&one, &two].into_iter().find(|node| caught(&node.id)) {
        return Err(format!(
            "\"{}\" has its own way for a failure, so these steps stay in this order.",
            name(node)
        ));
    }
    if can_change(&two, ais) {
        return Err(format!(
            "\"{}\" can send or change something, so it waits until \"{}\" went well.",
            name(&two),
            name(&one)
        ));
    }
    let mut taken = edge_ids(workflow);
    let mut new = Vec::new();
    let mut add = |id: String, source: &str, target: &str, label: Option<String>| {
        let id = free(&taken, &id);
        taken.insert(id.clone());
        new.push(Edge {
            id,
            source: source.to_string(),
            target: target.to_string(),
            label,
        });
    };
    for edge in &workflow.edges {
        if edge.target == first {
            let id = format!("{}-{second}", edge.id);
            add(id, &edge.source, second, edge.label.clone());
        }
        let there = (workflow.edges.iter())
            .any(|other| other.source == first && other.target == edge.target);
        if edge.source == second && !there {
            add(format!("{}-{first}", edge.id), first, &edge.target, None);
        }
    }
    (workflow.edges).retain(|edge| !(edge.source == first && edge.target == second));
    workflow.edges.extend(new);
    Ok(())
}

/// Kinds that try again when their settings say so.
pub(crate) fn can_retry(kind: NodeKind) -> bool {
    matches!(kind, NodeKind::Command | NodeKind::Agent | NodeKind::Http)
}

impl Change {
    /// Puts it into the workflow. Some changes are not about the workflow, and
    /// a rule in the place of an AI needs the window for that: both leave it.
    /// `ais`: all AIs of this computer, to know what a step can do.
    pub fn apply(&self, workflow: &mut Workflow, ais: &[AgentProfile]) -> Result<(), String> {
        match self {
            Self::Volume { .. } => Ok(()),
            Self::Answer { step_id, .. } => match step_id {
                Some(id) => find(workflow, id).map(|_| ()),
                None => Ok(()),
            },
            Self::NoAi { step_id } => match find(workflow, step_id)?.kind {
                NodeKind::Agent => Ok(()),
                _ => Err("This step does not use an AI.".into()),
            },
            Self::Ai {
                step_id,
                profile_id,
                ..
            } => {
                find(workflow, step_id)?;
                for node in workflow.nodes.iter_mut().filter(|node| node.id == *step_id) {
                    if node.kind != NodeKind::Agent {
                        return Err("This step does not use an AI.".into());
                    }
                    node.config.agent_profile_id = Some(profile_id.clone());
                }
                Ok(())
            }
            Self::AddApproval { before, .. } => add_approval(workflow, before),
            Self::RemoveApproval { step_id } => remove_approval(workflow, step_id),
            Self::Retries {
                step_id,
                max_attempts,
            } => {
                if !can_retry(find(workflow, step_id)?.kind) {
                    return Err("This step cannot be tried again by itself.".into());
                }
                if !(1..=10).contains(max_attempts) {
                    return Err("A step is tried 1 to 10 times.".into());
                }
                for node in workflow.nodes.iter_mut().filter(|node| node.id == *step_id) {
                    let before = node.config.retry.take();
                    node.config.retry = (*max_attempts > 1).then(|| RetryPolicy {
                        max_attempts: *max_attempts,
                        delay_ms: before.as_ref().map_or(1_000, |retry| retry.delay_ms),
                        backoff: before.is_some_and(|retry| retry.backoff),
                    });
                }
                Ok(())
            }
            Self::AtOnce { first, second } => at_once(workflow, first, second, ais),
        }
    }

    /// Whether it is something that the editor can take over.
    pub fn is_edit(&self) -> bool {
        !matches!(
            self,
            Self::Volume { .. } | Self::Answer { .. } | Self::NoAi { .. }
        )
    }
}

/// The steps that send or change something outside, with whether a person looks
/// before each of them on every way.
pub(crate) fn outside(workflow: &Workflow, below: &nested::Tree) -> Vec<Outside> {
    let mut all = Vec::new();
    collect(workflow, below, false, 0, &mut all);
    all
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Outside {
    pub workflow_id: String,
    pub step_id: String,
    pub looked: bool,
}

/// Whether a step sends or changes something outside this computer.
pub(crate) fn goes_out(node: &Node) -> bool {
    if node.kind == NodeKind::Workflow {
        return false;
    }
    let program = node.config.executable.as_deref().unwrap_or("");
    crate::workflow::publishes(node)
        || (node.kind == NodeKind::Command
            && crate::workflow::command_publishes(program, &node.config.args))
}

fn collect(
    workflow: &Workflow,
    below: &nested::Tree,
    looked: bool,
    depth: usize,
    all: &mut Vec<Outside>,
) {
    let start = workflow.nodes.iter().find(|n| n.kind == NodeKind::Start);
    let Some(start) = start else { return };
    // What can be reached without passing an approval.
    let kind_of = |id: &str| (workflow.nodes.iter().find(|n| n.id == id)).map(|node| node.kind);
    let mut free: HashSet<&str> = HashSet::from([start.id.as_str()]);
    let mut next = vec![start.id.as_str()];
    while let Some(id) = next.pop() {
        if kind_of(id) == Some(NodeKind::Approval) {
            continue;
        }
        for edge in workflow.edges.iter().filter(|edge| edge.source == id) {
            if free.insert(&edge.target) {
                next.push(&edge.target);
            }
        }
    }
    let reached = from(workflow, &start.id);
    for node in (workflow.nodes.iter()).filter(|node| reached.contains(node.id.as_str())) {
        let looked = looked || !free.contains(node.id.as_str());
        if goes_out(node) {
            all.push(Outside {
                workflow_id: workflow.id.clone(),
                step_id: node.id.clone(),
                looked,
            });
        }
        let child = nested::target(node).and_then(|id| below.get(id));
        if let Some(child) = child.filter(|_| depth < nested::MAX_DEPTH) {
            collect(child, below, looked, depth + 1, all);
        }
    }
}
