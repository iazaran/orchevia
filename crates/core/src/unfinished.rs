//! A step that is not finished (v1.2.0).
//!
//! An import can hold work that Orchevia does not do, or does only with a
//! connection that nobody chose yet. Such a step says in `unfinished` what is
//! missing. A run, a rehearsal and a dry run stop there with these words, also
//! when the step has a way for a failure: nothing went wrong that somebody
//! planned for. The person finishes the step, or puts another one in its place.
//! Mirrors `src/lib/unfinished.ts`.

use crate::workflow::{Node, NodeKind};

/// The longest text that says what is missing, in characters.
pub const MAX_CHARS: usize = 2_000;

/// What is missing in this step. An empty text stops a run too.
pub fn missing(node: &Node) -> Option<&str> {
    node.config.unfinished.as_deref()
}

/// Whether a step of this kind does something that a run could stop before.
pub(crate) fn fits(kind: NodeKind) -> bool {
    !matches!(kind, NodeKind::Start | NodeKind::End | NodeKind::Approval)
}

/// What is wrong with the text itself.
pub(crate) fn problem(node: &Node) -> Option<&'static str> {
    let text = missing(node)?;
    let both = node.kind == NodeKind::Command
        && (node.config.executable.is_some() || node.config.script_file.is_some());
    if text.trim().is_empty() {
        Some("Write what is missing in this step.")
    } else if text.chars().count() > MAX_CHARS {
        Some("What is missing in this step has at most 2000 characters.")
    } else if both {
        // An older Orchevia does not know this setting, so it must not find a
        // command that it could run.
        Some("A step that is not finished cannot have a command yet.")
    } else {
        None
    }
}

/// Why a run stopped at this step.
pub(crate) fn stopped(node: &Node) -> String {
    let text = missing(node).unwrap_or("").trim();
    if text.is_empty() {
        return "This step is not finished, so the run stopped here.".into();
    }
    format!("This step is not finished, so the run stopped here. {text}")
}
