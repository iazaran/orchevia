//! The wire format deliberately has no command, script, path, prompt, profile,
//! tool or approval payload. Never deserialize an executable workflow here.
use super::Result;
use crate::workflow::{
    ConditionClause, ConditionConfig, ConditionLogic, ConditionOp, Edge, Node, NodeConfig,
    NodeKind, Position, Workflow, WorkflowInput, CURRENT_SCHEMA_VERSION,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Graph {
    pub name: String,
    pub steps: Vec<Step>,
    pub edges: Vec<Link>,
    pub inputs: Vec<Choice>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub id: String,
    pub kind: NodeKind,
    pub label: String,
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Rule>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub input: String,
    pub equals: String,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Link {
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub name: String,
    pub options: Vec<String>,
}

pub fn digest(value: &impl Serialize) -> Result<String> {
    let bytes =
        serde_json::to_vec(&serde_json::to_value(value).map_err(|_| "Cannot encode revision.")?)
            .map_err(|_| "Cannot encode revision.")?;
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(hex, "{byte:02x}").map_err(|_| "Cannot encode revision.")?;
    }
    Ok(hex)
}
fn uses_name(w: &Workflow) -> bool {
    w.nodes
        .iter()
        .any(|n| crate::workspace::uses_workspace(n, w.defaults.as_ref()))
        || serde_json::to_string(&(
            w.nodes.iter().map(|n| &n.config).collect::<Vec<_>>(),
            &w.defaults,
            &w.inputs,
        ))
        .map_or(true, |s| s.contains("workflow.name"))
}

/// Layout and labels do not change a command. A workflow name may be
/// interpolated into a command or used to select its working directory.
pub fn execution_digest(w: &Workflow) -> Result<String> {
    let mut data = w.clone();
    if !uses_name(w) {
        data.name.clear();
    }
    for node in &mut data.nodes {
        node.position = Position::default();
        node.label = None;
    }
    digest(&data)
}
pub fn safe_text(s: &str, max: usize) -> bool {
    // Use Unicode categories instead of a partial list of direction,
    // annotation and tag characters. Match the wire validator and mock.
    static HIDDEN: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();
    let hidden = HIDDEN.get_or_init(|| {
        regex::Regex::new(r"(?i)[\p{Cc}\p{Cf}\x{2028}\x{2029}\x{2065}]|-----begin |(?:^|[^a-z0-9])(?:ghp_|github_pat_|sk-proj-|bearer |(?:gh[ousr]_|sk-)[a-z0-9_-]{15,})").ok()
    });
    !s.trim().is_empty()
        && s.encode_utf16().count() <= max
        && hidden.as_ref().is_some_and(|re| !re.is_match(s))
}
pub fn identifier(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && !matches!(
            value,
            "__proto__"
                | "prototype"
                | "constructor"
                | "toString"
                | "valueOf"
                | "hasOwnProperty"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "__defineGetter__"
                | "__defineSetter__"
                | "__lookupGetter__"
                | "__lookupSetter__"
        )
}
impl Graph {
    /// Replace the positional aliases from from_local without exposing
    /// private node identifiers. The wire edges must change in the same pass.
    pub(super) fn aliases(&mut self, names: Vec<String>) -> Result<()> {
        if names.len() != self.steps.len() {
            return Err("The shared step map changed.".into());
        }
        let aliases: BTreeMap<_, _> = self
            .steps
            .iter_mut()
            .zip(names)
            .map(|(step, name)| (std::mem::replace(&mut step.id, name.clone()), name))
            .collect();
        for edge in &mut self.edges {
            edge.from = aliases
                .get(&edge.from)
                .ok_or("Unknown shared step.")?
                .clone();
            edge.to = aliases.get(&edge.to).ok_or("Unknown shared step.")?.clone();
        }
        self.validate()
    }
    pub fn validate(&self) -> Result<()> {
        // The other side would not know what the step does, and could not
        // show or keep it.
        if self.steps.iter().any(|s| s.kind == NodeKind::Workflow) {
            return Err(
                "A step that runs another workflow can only be edited on this computer.".into(),
            );
        }
        if self.steps.iter().any(|s| {
            matches!(
                s.kind,
                NodeKind::Http
                    | NodeKind::Data
                    | NodeKind::Wait
                    | NodeKind::Message
                    | NodeKind::File
            )
        }) {
            return Err(
                "Steps for web pages, lists, files, waits and messages can only be edited on this computer."
                    .into(),
            );
        }
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        if !safe_text(&self.name, 80)
            || self.steps.len() > 64
            || self.edges.len() > 128
            || self.inputs.len() > 8
            || self.inputs.iter().any(|c| {
                !keys.insert(&c.name)
                    || !identifier(&c.name)
                    || !crate::workflow::is_valid_input_name(&c.name)
                    || !(2..=12).contains(&c.options.len())
                    || c.options.iter().any(|o| !safe_text(o, 48))
                    || c.options.iter().collect::<HashSet<_>>().len() != c.options.len()
            })
            || self.steps.iter().any(|s| {
                !identifier(&s.id)
                    || !ids.insert(&s.id)
                    || !safe_text(&s.label, 80)
                    || !s.x.is_finite()
                    || !s.y.is_finite()
                    || s.x.abs() > 100000.
                    || s.y.abs() > 100000.
                    || s.condition.as_ref().is_some_and(|r| {
                        s.kind != NodeKind::Condition
                            || !identifier(&r.input)
                            || !crate::workflow::is_valid_input_name(&r.input)
                            || !safe_text(&r.equals, 48)
                    })
            })
            || self.edges.iter().any(|l| {
                !ids.contains(&l.from)
                    || !ids.contains(&l.to)
                    || !matches!(l.when.as_deref(), None | Some("true" | "false" | "failure"))
            })
        {
            return Err("Use short, visible labels and supported draft fields.".into());
        }
        Ok(())
    }

    /// Project a local workflow for a human preview. Internal node IDs, free
    /// text fields, defaults, paths and execution policy never cross the boundary.
    pub fn from_local(w: &Workflow) -> Result<Self> {
        if w.nodes.len() > 64 || w.edges.len() > 128 {
            return Err("Use at most 64 steps and 128 connections.".into());
        }
        if let Some(index) = w.nodes.iter().position(|n| {
            n.label
                .as_ref()
                .is_some_and(|l| !l.trim().is_empty() && !safe_text(l, 80))
        }) {
            return Err(format!(
                "Check step {}. Use up to 80 visible characters and remove private credentials.",
                index + 1
            ));
        }
        let inputs: Vec<_> = w
            .inputs
            .iter()
            .filter(|i| i.kind.is_none() && i.options.len() >= 2)
            .map(|i| Choice {
                name: i.name.clone(),
                options: i.options.clone(),
            })
            .collect();
        let alias = |id: &str| {
            w.nodes
                .iter()
                .position(|n| n.id == id)
                .map(|i| format!("s{i}"))
                .ok_or("Unresolved connection.")
        };
        let mut steps = Vec::new();
        for (index, n) in w.nodes.iter().enumerate() {
            let condition = n.config.condition.as_ref().and_then(|c| {
                let [clause] = c.clauses.as_slice() else {
                    return None;
                };
                let input = clause.left.strip_prefix("input.")?;
                (clause.op == ConditionOp::Equals
                    && !clause.variable
                    && inputs
                        .iter()
                        .any(|i| i.name == input && i.options.contains(&clause.right)))
                .then(|| Rule {
                    input: input.to_owned(),
                    equals: clause.right.clone(),
                })
            });
            steps.push(Step {
                id: format!("s{index}"),
                kind: n.kind,
                label: n
                    .label
                    .clone()
                    .filter(|l| !l.trim().is_empty())
                    .unwrap_or_else(|| format!("{:?}", n.kind)),
                x: n.position.x,
                y: n.position.y,
                condition,
            });
        }
        let mut edges = Vec::new();
        for e in &w.edges {
            let when = match crate::workflow::classify_edge_label(e.label.as_deref()) {
                crate::workflow::EdgeKind::TrueBranch => Some("true".into()),
                crate::workflow::EdgeKind::FalseBranch => Some("false".into()),
                crate::workflow::EdgeKind::Success => None,
                crate::workflow::EdgeKind::Failure => Some("failure".into()),
                _ => return Err("Rename custom routes to success, failure, true or false.".into()),
            };
            edges.push(Link {
                from: alias(&e.source)?,
                to: alias(&e.target)?,
                when,
            })
        }
        let g = Self {
            name: w.name.clone(),
            steps,
            edges,
            inputs,
        };
        g.validate()?;
        if serde_json::to_vec(&g)
            .map_err(|_| "Cannot encode draft.")?
            .len()
            > 32768
        {
            return Err("Draft exceeds 32 KiB.".into());
        }
        Ok(g)
    }
    /// Resolve only against the exact local version that produced the shared
    /// aliases. Names and array positions in the incoming draft are not IDs.
    pub(super) fn update_local(
        &self,
        base: &Graph,
        current: &Workflow,
        explicit: bool,
    ) -> Result<Workflow> {
        self.validate()?;
        if base.steps.len() != current.nodes.len()
            || base
                .steps
                .iter()
                .zip(&current.nodes)
                .any(|(s, n)| s.kind != n.kind)
        {
            return Err("The shared steps no longer match this workflow.".into());
        }
        if !explicit && self.name != current.name && uses_name(current) {
            return Err("The name affects local execution. Apply this rename on desktop.".into());
        }
        let mut updated = current.clone();
        updated.name.clone_from(&self.name);
        let display_only = base.edges == self.edges
            && base.inputs == self.inputs
            && self.steps.len() == base.steps.len()
            && self.steps.iter().zip(&base.steps).all(|(next, old)| {
                next.id == old.id && next.kind == old.kind && next.condition == old.condition
            });
        if display_only {
            for ((node, old), next) in updated.nodes.iter_mut().zip(&base.steps).zip(&self.steps) {
                if next.label != old.label {
                    node.label = Some(next.label.clone());
                }
                node.position = Position {
                    x: next.x,
                    y: next.y,
                };
            }
            return Ok(updated);
        }

        // The service can reorder routes or remove an approval. Never let
        // unsigned edits change how an existing local tool is invoked.
        let pure = |g: &Graph| {
            g.steps.iter().all(|s| {
                matches!(
                    s.kind,
                    NodeKind::Start | NodeKind::Condition | NodeKind::End
                )
            })
        };
        if !explicit && !(pure(base) && pure(self)) {
            return Err("Apply changes to tools, inputs or routes on this computer.".into());
        }
        let outline = self.local_copy()?;
        let mut names = BTreeMap::new();
        updated.nodes.clear();
        for (next, mut node) in self.steps.iter().zip(outline.nodes) {
            if let Some(index) = base.steps.iter().position(|s| s.id == next.id) {
                let old = &base.steps[index];
                if old.kind != next.kind {
                    return Err("A shared step changed type. Use a separate local copy.".into());
                }
                let mut source = current.nodes[index].clone();
                if old.label != next.label {
                    source.label = node.label;
                }
                source.position = node.position;
                if old.condition != next.condition {
                    source.config.condition = node.config.condition;
                }
                node = source;
            } else {
                // New steps must never inherit credentials or tool bindings.
                node.id = Uuid::new_v4().to_string();
            }
            names.insert(next.id.as_str(), node.id.clone());
            updated.nodes.push(node);
        }
        updated.edges.clear();
        for e in &self.edges {
            let source = &names[e.from.as_str()];
            let target = &names[e.to.as_str()];
            let existing = base
                .edges
                .iter()
                .position(|old| old == e)
                .and_then(|i| current.edges.get(i))
                .filter(|old| &old.source == source && &old.target == target);
            updated
                .edges
                .push(existing.cloned().unwrap_or_else(|| Edge {
                    id: Uuid::new_v4().to_string(),
                    source: source.clone(),
                    target: target.clone(),
                    label: e.when.clone(),
                }));
        }
        if self.inputs != base.inputs {
            // Check the original choices before filtering. Removing or renaming
            // the whole input can also discard a default kept only on desktop.
            for input in &current.inputs {
                let Some(default) = &input.default else {
                    continue;
                };
                if base.inputs.iter().any(|old| old.name == input.name)
                    && !self
                        .inputs
                        .iter()
                        .any(|next| next.name == input.name && next.options.contains(default))
                {
                    return Err("An online choice would remove a local default. Update the default on desktop first.".into());
                }
            }
            updated
                .inputs
                .retain(|i| !base.inputs.iter().any(|old| old.name == i.name));
            for choice in outline.inputs {
                if updated.inputs.iter().any(|i| i.name == choice.name) {
                    return Err("An input would replace a private desktop input.".into());
                }
                let mut next = current
                    .inputs
                    .iter()
                    .find(|i| i.name == choice.name)
                    .cloned()
                    .unwrap_or_else(|| choice.clone());
                next.options = choice.options;
                updated.inputs.push(next);
            }
        }
        if !explicit
            && crate::workflow::validate_workflow(&updated)
                .iter()
                .any(|i| i.severity == crate::workflow::ValidationSeverity::Error)
        {
            return Err("The new outline needs configuration on desktop.".into());
        }
        Ok(updated)
    }

    /// Make an independent local outline, leaving every local binding unset.
    pub fn local_copy(&self) -> Result<Workflow> {
        self.validate()?;
        let nodes = self
            .steps
            .iter()
            .map(|s| {
                let condition = s.condition.as_ref().map(|r| ConditionConfig {
                    logic: ConditionLogic::And,
                    clauses: vec![ConditionClause {
                        left: format!("input.{}", r.input),
                        op: ConditionOp::Equals,
                        right: r.equals.clone(),
                        variable: false,
                    }],
                });
                Node {
                    id: s.id.clone(),
                    kind: s.kind,
                    label: Some(s.label.clone()),
                    position: Position { x: s.x, y: s.y },
                    config: NodeConfig {
                        condition,
                        ..Default::default()
                    },
                }
            })
            .collect();
        let edges = self
            .edges
            .iter()
            .enumerate()
            .map(|(i, e)| Edge {
                id: format!("edge-{i}"),
                source: e.from.clone(),
                target: e.to.clone(),
                label: e.when.clone(),
            })
            .collect();
        let inputs = self
            .inputs
            .iter()
            .map(|i| WorkflowInput {
                name: i.name.clone(),
                options: i.options.clone(),
                required: true,
                ..Default::default()
            })
            .collect();
        Ok(Workflow {
            id: Uuid::new_v4().to_string(),
            name: {
                let mut name = self.name.clone();
                while name.encode_utf16().count() > 73 {
                    name.pop();
                }
                format!("{} (copy)", name.trim_end())
            },
            schema_version: CURRENT_SCHEMA_VERSION,
            nodes,
            edges,
            inputs,
            limits: None,
            defaults: None,
        })
    }

    /// A check is a bounded decision tree, never dispatched to the workflow
    /// engine. Each branch terminates in an explicitly previewed outcome label.
    fn path(&self, start: &str, choices: &BTreeMap<String, String>) -> Result<String> {
        let mut current = start;
        for _ in 0..self.steps.len() {
            let s = self
                .steps
                .iter()
                .find(|s| s.id == current)
                .ok_or("Invalid step.")?;
            let choice = match s.kind {
                NodeKind::Start => None,
                NodeKind::Condition => {
                    let rule = s.condition.as_ref().ok_or("Missing rule.")?;
                    Some(if choices.get(&rule.input) == Some(&rule.equals) {
                        "true"
                    } else {
                        "false"
                    })
                }
                NodeKind::End => return Ok(s.label.clone()),
                _ => return Err("Desktop action required.".into()),
            };
            current = &self
                .edges
                .iter()
                .find(|e| e.from == s.id && e.when.as_deref() == choice)
                .ok_or("Missing connection.")?
                .to;
        }
        Err("Checks cannot loop.".into())
    }
    pub fn check(&self, inputs: &BTreeMap<String, String>) -> Result<String> {
        self.validate()?;
        if inputs.len() != self.inputs.len()
            || !self.inputs.iter().all(|i| {
                inputs
                    .get(&i.name)
                    .is_some_and(|value| i.options.contains(value))
            })
        {
            return Err("Choose one permitted value for each input.".into());
        }
        let start = self
            .check_start()
            .ok_or("This workflow requires the desktop.")?;
        self.path(start, inputs)
    }
    fn check_start(&self) -> Option<&str> {
        let mut start = None;
        let mut rule = false;
        for s in &self.steps {
            let routes: Vec<_> = self
                .edges
                .iter()
                .filter(|e| e.from == s.id)
                .map(|e| e.when.as_deref())
                .collect();
            match s.kind {
                NodeKind::Start if start.is_none() && routes == [None] => {
                    start = Some(s.id.as_str())
                }
                NodeKind::Condition
                    if routes.len() == 2
                        && routes.contains(&Some("true"))
                        && routes.contains(&Some("false")) =>
                {
                    let cond = s.condition.as_ref()?;
                    if !self
                        .inputs
                        .iter()
                        .any(|i| i.name == cond.input && i.options.contains(&cond.equals))
                    {
                        return None;
                    }
                    rule = true;
                }
                NodeKind::End if routes.is_empty() => (),
                _ => return None,
            }
        }
        start.filter(|_| rule)
    }
    pub fn eligible(&self, w: &Workflow) -> bool {
        self.check_start().is_some()
            && w.defaults.is_none()
            && w.limits.is_none()
            && self.inputs.len() == w.inputs.len()
            && w.nodes.iter().all(|n| {
                n.config
                    == NodeConfig {
                        condition: n.config.condition.clone(),
                        ..Default::default()
                    }
                    && (n.kind == NodeKind::Condition || n.config.condition.is_none())
            })
            && !crate::workflow::validate_workflow(w)
                .iter()
                .any(|i| i.severity == crate::workflow::ValidationSeverity::Error)
    }
}
