//! Goes through a workflow without doing anything, to see how long a piece of
//! work would take (`what_if.rs`). Nothing is started, saved or sent. Where the
//! work goes next is decided by the same code as in a real run
//! ([`Engine::apply_completion`]), and steps begin by the same rules: at most
//! four at a time, an approval only when nothing else is at work, and steps
//! that run other workflows one after another.

use super::*;

/// More visits than a run could sensibly have. A piece ends there.
const MOST_VISITS: usize = 5_000;

/// A part of what a step does, one after another.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Part {
    pub ms: f64,
    /// The place where it waits for a person or a limit. The caller numbers
    /// them. Without one the step is at work.
    pub waits: Option<usize>,
}

/// How one visit of a step goes.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Visit {
    pub parts: Vec<Part>,
    pub ok: bool,
    /// Which way a condition goes.
    pub yes: Option<bool>,
}

/// A time in which the work went on, or in which nothing did.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Stretch {
    pub ms: f64,
    pub waits: Option<usize>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Went {
    /// One after another, without a gap.
    pub stretches: Vec<Stretch>,
    pub ok: bool,
    /// The step that ended the work early.
    pub failed_at: Option<String>,
}

impl Went {
    pub fn ms(&self) -> f64 {
        self.stretches.iter().map(|stretch| stretch.ms).sum()
    }

    fn add(&mut self, ms: f64, waits: Option<usize>) {
        if ms <= 0.0 {
            return;
        }
        match self.stretches.last_mut() {
            Some(last) if last.waits == waits => last.ms += ms,
            _ => self.stretches.push(Stretch { ms, waits }),
        }
    }
}

/// A step that has begun.
struct Begun {
    id: String,
    /// The parts that are left, the last one first.
    parts: Vec<Part>,
    /// When the part that it is at ends.
    until: f64,
    waits: Option<usize>,
    ok: bool,
    yes: Option<bool>,
}

impl Begun {
    /// Goes on with the next part. Whether there was one.
    fn next(&mut self, now: f64) -> bool {
        let Some(part) = self.parts.pop() else {
            return false;
        };
        self.until = now + part.ms.max(0.0);
        self.waits = part.waits;
        true
    }
}

/// The ways through one workflow.
pub(crate) struct Ways {
    engine: Engine,
    graph: Graph,
    workflow: Workflow,
    unreachable: Vec<String>,
}

impl Ways {
    pub fn of(db: &Arc<SqliteDb>, workflow: &Workflow) -> Result<Self, String> {
        let graph = Graph::build(workflow).map_err(|e| e.to_string())?;
        let start = workflow.nodes.iter().find(|n| n.kind == NodeKind::Start);
        let reached = start.map(|start| reachable_from_graph(&graph, &start.id));
        let unreachable = (workflow.nodes.iter())
            .filter(|node| reached.as_ref().is_some_and(|ids| !ids.contains(&node.id)))
            .map(|node| node.id.clone())
            .collect();
        Ok(Self {
            engine: Engine::new(Arc::clone(db), CancellationRegistry::default()),
            graph,
            workflow: workflow.clone(),
            unreachable,
        })
    }

    /// One piece of work from start to end. `visit` says how each visit of a
    /// step goes, counted from 1.
    pub fn go(&self, visit: &mut dyn FnMut(&Node, u32) -> Visit) -> Result<Went, String> {
        let (graph, engine) = (&self.graph, &self.engine);
        let mut state = RunState::default();
        for node in &self.workflow.nodes {
            state
                .pending
                .insert(node.id.clone(), graph.join_degree(&node.id));
            state
                .taken
                .insert(node.id.clone(), node.kind == NodeKind::Start);
        }
        for id in &self.unreachable {
            engine
                .mark_skipped(graph, &mut state, "", id, false)
                .map_err(|e| e.to_string())?;
        }
        let mut went = Went::default();
        let mut begun: Vec<Begun> = Vec::new();
        let mut now = 0.0_f64;
        let mut visits = 0;
        loop {
            let ready: Vec<&Node> = (self.workflow.nodes.iter())
                .filter(|node| {
                    let id = &node.id;
                    !state.terminal.contains_key(id)
                        && state.pending.get(id).copied().unwrap_or(0) == 0
                        && state.taken.get(id).copied().unwrap_or(false)
                        && state.visits.get(id).copied().unwrap_or(0) < graph.max_visits(id)
                        && !begun.iter().any(|step| step.id == *id)
                })
                .collect();
            let mut start = |node: &Node, begun: &mut Vec<Begun>, state: &RunState| {
                let number = state.visits.get(&node.id).copied().unwrap_or(0) + 1;
                let mut one = visit(node, number);
                one.parts.reverse();
                let mut step = Begun {
                    id: node.id.clone(),
                    parts: one.parts,
                    until: now,
                    waits: None,
                    ok: one.ok,
                    yes: one.yes,
                };
                step.next(now);
                begun.push(step);
            };
            let at_work = begun.iter().filter(|step| step.waits.is_none()).count();
            let approval = ready.iter().find(|node| node.kind == NodeKind::Approval);
            let decides = begun.iter().any(|step| {
                (graph.nodes.get(&step.id)).is_some_and(|node| node.kind == NodeKind::Approval)
            });
            if let (Some(approval), 0, false) = (approval, at_work, decides) {
                visits += 1;
                start(approval, &mut begun, &state);
            } else if !decides {
                let mut room = MAX_PARALLEL_NODES.saturating_sub(at_work);
                for node in ready {
                    let nested = |id: &str| {
                        (graph.nodes.get(id)).is_some_and(|node| node.kind == NodeKind::Workflow)
                    };
                    let must_wait = node.kind == NodeKind::Approval
                        || (node.kind == NodeKind::Workflow
                            && begun.iter().any(|step| nested(&step.id)));
                    if room == 0 || must_wait {
                        continue;
                    }
                    visits += 1;
                    room -= 1;
                    start(node, &mut begun, &state);
                }
            }
            if visits > MOST_VISITS {
                return Ok(went);
            }
            if begun.is_empty() {
                if all_terminal(graph, &state) {
                    went.ok = true;
                    return Ok(went);
                }
                if engine
                    .release_waiting_exits(graph, &mut state, "", &self.workflow, false)
                    .map_err(|e| e.to_string())?
                {
                    continue;
                }
                return Ok(went);
            }
            // While a person decides an approval, nothing else goes on.
            let decision = begun.iter().position(|step| {
                (graph.nodes.get(&step.id)).is_some_and(|node| node.kind == NodeKind::Approval)
            });
            let next = decision.or_else(|| {
                (0..begun.len()).min_by(|a, b| begun[*a].until.total_cmp(&begun[*b].until))
            });
            let Some(next) = next else {
                return Ok(went);
            };
            let until = begun[next].until.max(now);
            let working = begun.iter().any(|step| step.waits.is_none());
            let waits = if decision.is_some() || !working {
                begun[next].waits
            } else {
                None
            };
            went.add(until - now, waits);
            now = until;
            if begun[next].next(now) {
                continue;
            }
            let step = begun.swap_remove(next);
            let outcome = if step.ok {
                NodeOutcome::Succeeded
            } else {
                NodeOutcome::Failed
            };
            *state.visits.entry(step.id.clone()).or_insert(0) += 1;
            state.terminal.insert(step.id.clone(), outcome);
            let completion = Completion {
                node_id: &step.id,
                outcome,
                branch: step.yes,
                record: false,
            };
            let effect = engine
                .apply_completion(graph, &mut state, "", &completion)
                .map_err(|e| e.to_string())?;
            if effect.run_failed.is_some() {
                // The other steps are stopped at once.
                went.failed_at = Some(step.id);
                return Ok(went);
            }
        }
    }
}
