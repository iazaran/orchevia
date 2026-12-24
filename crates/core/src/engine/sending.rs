//! What the steps do outside Orchevia, each with a line in the record
//! (`actions.rs`) around it (v1.2.0).

use super::*;
use crate::actions::{self, Action, Doing, End, Intent, Kind, Look, Proof, Start, State};
use crate::exact::Planned;
use crate::github::GhRunner;
use crate::workflow::GitHubOp;

/// When GitHub is asked again whether something arrived whose answer is lost.
#[cfg(not(test))]
const LOOKS: [Duration; 3] = [
    Duration::ZERO,
    Duration::from_secs(3),
    Duration::from_secs(8),
];
#[cfg(test)]
const LOOKS: [Duration; 2] = [Duration::ZERO, Duration::from_millis(20)];

/// What a step does outside Orchevia. `None`: nothing, or only reading.
pub(crate) fn kind_of(node: &Node) -> Option<Kind> {
    let config = &node.config;
    // What an action of an app does is known, whatever the step says.
    if let (NodeKind::Http, Some(action)) = (node.kind, &config.app_action) {
        return business_step::kind_of(action);
    }
    if config.only_reads == Some(true) {
        return None;
    }
    match node.kind {
        NodeKind::GitHub => match config.github_op {
            Some(GitHubOp::PostComment { .. } | GitHubOp::CommentIssue { .. }) => {
                Some(Kind::Comment)
            }
            Some(GitHubOp::CreatePr { .. }) => Some(Kind::PullRequest),
            Some(GitHubOp::RunWorkflow { .. }) => Some(Kind::Job),
            _ => None,
        },
        NodeKind::Message if config.draft.is_some() => Some(Kind::Draft),
        NodeKind::Message => Some(Kind::Message),
        NodeKind::Http => crate::rehearsal::shown(node, None).map(|_| Kind::Web),
        NodeKind::Mcp => {
            let tool = config.mcp_tool.as_deref().unwrap_or("");
            (config.publishes == Some(true) || !crate::rehearsal::reading_tool(tool))
                .then_some(Kind::App)
        }
        NodeKind::File => (config.file.as_ref())
            .is_some_and(crate::file_step::FileWork::writes)
            .then_some(Kind::File),
        NodeKind::Command | NodeKind::Agent => {
            crate::workflow::publishes(node).then_some(Kind::Program)
        }
        _ => None,
    }
}

/// The approvals that can show the exact words of what happens after them. One
/// behind which an AI still writes the text cannot.
pub(crate) fn mark_exact(workflow: &mut Workflow, only: impl Fn(&Node) -> bool) {
    let shows = |approval: &str| {
        let mut open = vec![approval];
        let mut known = HashSet::from([approval]);
        while let Some(id) = open.pop() {
            for edge in workflow.edges.iter().filter(|edge| edge.source == id) {
                let next = workflow.nodes.iter().find(|node| node.id == edge.target);
                let Some(next) = next.filter(|next| known.insert(&next.id)) else {
                    continue;
                };
                if kind_of(next).is_some_and(|kind| kind != Kind::Program) {
                    return true;
                }
                let writes = matches!(
                    next.kind,
                    NodeKind::Agent | NodeKind::Approval | NodeKind::Workflow
                );
                if !writes {
                    open.push(&next.id);
                }
            }
        }
        false
    };
    let found: Vec<String> = (workflow.nodes.iter())
        .filter(|node| {
            node.kind == NodeKind::Approval
                && node.config.exact.is_none()
                && only(node)
                && shows(&node.id)
        })
        .map(|node| node.id.clone())
        .collect();
    for node in &mut workflow.nodes {
        if found.contains(&node.id) {
            node.config.exact = Some(true);
        }
    }
}

pub(super) fn step_name(node: &Node) -> String {
    let label = node.label.as_deref().unwrap_or("").trim();
    if label.is_empty() {
        node.id.clone()
    } else {
        label.to_string()
    }
}

/// A step that is about to do something outside, for the record.
#[derive(Clone)]
pub(super) struct Sending {
    pub db: Arc<SqliteDb>,
    run_id: String,
    node_id: String,
    step: String,
    /// The answer that the exact text comes from.
    approval_id: Option<i64>,
    revision: String,
}

impl Sending {
    pub fn of(db: &Arc<SqliteDb>, task: &TaskInput) -> Self {
        let approved = task.approved.as_ref();
        Self {
            db: Arc::clone(db),
            run_id: task.run_id.clone(),
            node_id: task.node.id.clone(),
            step: step_name(&task.node),
            approval_id: approved.map(|one| one.row),
            revision: approved.map_or_else(String::new, |one| one.action.revision.clone()),
        }
    }

    pub fn doing(&self, kind: Kind) -> Doing<'_> {
        Doing {
            run_id: &self.run_id,
            node_id: &self.node_id,
            step: &self.step,
            kind,
        }
    }

    pub fn begin(
        &self,
        kind: Kind,
        intent: Intent,
        look: impl Fn(&Action) -> Look,
    ) -> Result<Start, String> {
        let intent = Intent {
            approval_id: self.approval_id,
            revision: if intent.revision.is_empty() {
                self.revision.clone()
            } else {
                intent.revision
            },
            ..intent
        };
        actions::begin(&self.db, self.doing(kind), &intent, look)
    }

    /// The same thing at the same place, sent by another run or step.
    pub fn elsewhere(&self, kind: Kind, intent: &Intent) -> Result<Option<Start>, String> {
        self.elsewhere_before(i64::MAX, kind, intent)
    }

    /// As above, among the lines that are older than this one.
    pub fn elsewhere_before(
        &self,
        id: i64,
        kind: Kind,
        intent: &Intent,
    ) -> Result<Option<Start>, String> {
        let before = self.db.sent_elsewhere(self.doing(kind), intent, id);
        let before = before.map_err(|error| error.to_string())?;
        Ok(before.map(|before| {
            if before.state == State::Confirmed {
                Start::Done(Box::new(before))
            } else {
                Start::Ask(actions::ask(&before))
            }
        }))
    }

    /// A row of a table. The step has just looked, and the table does not have
    /// it.
    pub fn begin_row(&self, intent: Intent) -> Result<Start, String> {
        let intent = Intent {
            approval_id: self.approval_id,
            ..intent
        };
        actions::begin(&self.db, self.doing(Kind::File), &intent, |_| {
            Look::NotThere
        })
    }

    pub fn step(&self) -> &str {
        &self.step
    }

    /// Close a line. That can only fail when the database is gone, and then
    /// the line stays open, which is right.
    pub fn end(&self, id: i64, end: &End) {
        if let Err(error) = self.db.close_action(id, end) {
            eprintln!("[orchevia] could not close the record of an action: {error}");
        }
    }

    /// What the step said when it did this before.
    pub fn said_then(&self, action: &Action) -> String {
        let rows = self.db.list_node_results(&action.run_id);
        rows.unwrap_or_default()
            .into_iter()
            .rev()
            .find(|row| row.node_id == action.node_id && !row.stdout.trim().is_empty())
            .map(|row| row.stdout)
            .unwrap_or_default()
    }
}

/// The name and the address that an answer gives to what it made.
pub(super) fn named(answer: &str) -> (String, String) {
    let value: serde_json::Value = serde_json::from_str(answer.trim()).unwrap_or_default();
    let text = |names: &[&str]| {
        let found = names.iter().find_map(|name| match &value[*name] {
            serde_json::Value::String(text) if !text.trim().is_empty() => Some(text.clone()),
            serde_json::Value::Number(number) => Some(number.to_string()),
            _ => None,
        });
        found
            .unwrap_or_default()
            .chars()
            .take(500)
            .collect::<String>()
    };
    let url = text(&["html_url", "webViewLink", "permalink", "url", "link"]);
    let web = url.starts_with("https://") || url.starts_with("http://");
    (
        text(&["id", "key", "number", "messageId", "InboxItemID"]),
        if web { url } else { String::new() },
    )
}

/// What a step notes when it did not do it again.
pub(super) fn already(action: &Action) -> String {
    let where_ = if action.url.is_empty() {
        &action.target
    } else {
        &action.url
    };
    format!("An earlier try already did this, so it was not done again: {where_}")
}

/// What an operation on GitHub is about, in words. `None` for one that only
/// reads.
pub(super) fn describe(op: &GitHubOp, project: &str) -> Option<Planned> {
    let field = |(name, value): (&String, &String)| crate::exact::Field {
        name: name.clone(),
        value: value.clone(),
    };
    let base = Planned::new(Kind::Comment);
    Some(match op {
        GitHubOp::PostComment { number, body } => Planned {
            does: format!("Comment on pull request {number}"),
            target: format!("Pull request {number} of {project}"),
            place: format!("{project}#{number}"),
            content: body.trim().into(),
            most: Some(65_536),
            limits: vec!["GitHub does not tie a comment to one commit. Orchevia compares the commit right before it posts.".into()],
            ..base
        },
        GitHubOp::CommentIssue { number, body } => Planned {
            does: format!("Comment on issue {number}"),
            target: format!("Issue {number} of {project}"),
            place: format!("{project}#{number}"),
            content: body.trim().into(),
            most: Some(65_536),
            ..base
        },
        GitHubOp::CreatePr {
            title,
            body,
            base: into,
            head,
            draft,
        } => Planned {
            kind: Kind::PullRequest,
            does: format!(
                "Open a {}pull request from {head} into {into}",
                if *draft { "draft " } else { "" }
            ),
            target: format!("{project}, {head} into {into}"),
            place: format!("{project}:{head}:{into}:{draft}"),
            title: Some(title.clone()),
            content: body.clone(),
            most: Some(65_536),
            ..base
        },
        GitHubOp::RunWorkflow {
            workflow,
            git_ref,
            inputs,
            ..
        } => Planned {
            kind: Kind::Job,
            does: format!("Start {workflow} on GitHub"),
            target: format!("{workflow} of {project}"),
            place: format!("{project}:{workflow}:{git_ref}"),
            editable: !inputs.is_empty(),
            fields: inputs.iter().map(field).collect(),
            ..base
        },
        _ => return None,
    })
}

/// Put the words that the person approved in place of what the step made.
pub(super) fn with_words(op: GitHubOp, said: &Planned) -> GitHubOp {
    let title = || said.title.clone();
    match op {
        GitHubOp::PostComment { number, .. } => GitHubOp::PostComment {
            number,
            body: said.content.clone(),
        },
        GitHubOp::CommentIssue { number, .. } => GitHubOp::CommentIssue {
            number,
            body: said.content.clone(),
        },
        GitHubOp::CreatePr {
            title: made,
            base,
            head,
            draft,
            ..
        } => GitHubOp::CreatePr {
            title: title().unwrap_or(made),
            body: said.content.clone(),
            base,
            head,
            draft,
        },
        GitHubOp::RunWorkflow {
            workflow,
            git_ref,
            artifacts_dir,
            ..
        } => GitHubOp::RunWorkflow {
            workflow,
            git_ref,
            inputs: (said.fields.iter())
                .map(|field| (field.name.clone(), field.value.clone()))
                .collect(),
            artifacts_dir,
        },
        other => other,
    }
}

/// One thing on GitHub that can be found again after its answer got lost.
struct Trace<'a> {
    runner: &'a GhRunner,
    root: &'a str,
    op: &'a GitHubOp,
}

impl Trace<'_> {
    /// Its id and address, when it is there. An error: nobody can tell.
    fn find(
        &self,
        text: &str,
        since: &chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<(String, String)>, String> {
        let (runner, root) = (self.runner, self.root);
        match self.op {
            GitHubOp::PostComment { number, .. } => {
                crate::github::find_own_comment(runner, root, false, *number, text, since)
            }
            GitHubOp::CommentIssue { number, .. } => {
                crate::github::find_own_comment(runner, root, true, *number, text, since)
            }
            GitHubOp::CreatePr { head, .. } => {
                crate::github::find_new_pr(runner, root, head, since)
            }
            GitHubOp::RunWorkflow {
                workflow, git_ref, ..
            } => crate::github::find_dispatched_run(runner, root, workflow, git_ref, since)
                .map(|id| id.map(|id| (id.to_string(), String::new()))),
            _ => Err("Nothing to look for.".into()),
        }
    }

    fn look(&self, action: &Action) -> Look {
        match self.find(&action.content, &action.created_at) {
            Ok(Some((id, url))) => Look::There { id, url },
            Ok(None) => Look::NotThere,
            Err(_) => Look::Unknown,
        }
    }
}

/// How a try to do something on GitHub ended.
pub(super) enum OnGitHub<T> {
    /// It was done now.
    Done(T),
    /// It is there, from this try or an earlier one.
    There(Box<Action>),
}

/// Do something on GitHub once. `act` gives what the step says, with the id
/// and the address of what it made.
pub(super) fn on_github<T>(
    sending: &Sending,
    op: &GitHubOp,
    root: &str,
    runner: &GhRunner,
    act: impl FnOnce() -> Result<(T, String, String), String>,
) -> Result<OnGitHub<T>, String> {
    let plan = describe(op, &crate::github::project_name(root))
        .ok_or("This GitHub step does not change anything.")?;
    let trace = Trace { runner, root, op };
    let content = plan.words();
    let intent = Intent {
        target: plan.target,
        title: plan.title.unwrap_or_default(),
        content: content.clone(),
        ..Intent::default()
    };
    let id = match sending.begin(plan.kind, intent, |one| trace.look(one))? {
        Start::Done(action) => return Ok(OnGitHub::There(action)),
        Start::Ask(problem) => return Err(problem),
        Start::Go(id) => id,
    };
    let since = chrono::Utc::now();
    let problem = match act() {
        Ok((said, made, url)) => {
            sending.end(id, &End::answered(made, url));
            return Ok(OnGitHub::Done(said));
        }
        Err(problem) => problem,
    };
    if crate::github::refused(&problem) {
        sending.end(id, &End::refused(&problem));
        return Err(problem);
    }
    // No clear answer came: look whether it is there.
    let mut seen = Err(String::new());
    for wait in LOOKS {
        std::thread::sleep(wait);
        seen = trace.find(&content, &since);
        if let Ok(Some((made, url))) = seen {
            sending.end(
                id,
                &End::Confirmed {
                    proof: Proof::Found,
                    id: made,
                    url,
                },
            );
            let action = sending.db.outside_action(id).ok().flatten();
            return action
                .map(|found| OnGitHub::There(Box::new(found)))
                .ok_or_else(|| "The record of this action is gone.".into());
        }
    }
    let problem = if problem.trim().is_empty() {
        "GitHub did not answer in time.".to_string()
    } else {
        problem
    };
    if seen.is_ok() {
        sending.end(
            id,
            &End::Failed {
                proof: Proof::Found,
                problem: problem.clone(),
            },
        );
        return Err(format!(
            "{problem} Orchevia looked on GitHub, and it is not there."
        ));
    }
    sending.end(id, &End::lost(&problem));
    Err(format!(
        "{problem} It may have arrived all the same. Before this step does it again, Orchevia looks for it."
    ))
}

/// Comment, open a pull request: what the step says, its data, and a note.
pub(super) fn github(
    sending: &Sending,
    op: &GitHubOp,
    root: &str,
    timeout: Duration,
) -> Result<(String, String, String), String> {
    let runner = GhRunner {
        executable: crate::github::default_executable(),
        timeout_secs: timeout.as_secs().max(5),
    };
    let done = on_github(sending, op, root, &runner, || {
        let (text, about) = do_github_op(op, root, timeout)?;
        let url = text
            .split_whitespace()
            .rev()
            .find(|word| word.starts_with("https://") || word.starts_with("http://"))
            .unwrap_or("")
            .to_string();
        let made = match op {
            GitHubOp::CreatePr { .. } => {
                let about: serde_json::Value = serde_json::from_str(&about).unwrap_or_default();
                about["pr"]["number"].to_string()
            }
            _ => crate::github::comment_id(&url).unwrap_or_default(),
        };
        Ok(((text, about), made, url))
    })?;
    match done {
        OnGitHub::Done((text, about)) => Ok((text, about, String::new())),
        OnGitHub::There(action) => {
            let note = already(&action);
            // A later step reads the pull request from here.
            if let (GitHubOp::CreatePr { .. }, Ok(number)) = (op, action.external_id.parse()) {
                let pr = crate::github::pr_details(&runner, root, number)?;
                return Ok((
                    format!("#{} {}\n{}\n", pr.number, pr.title, pr.url),
                    serde_json::json!({ "pr": pr }).to_string(),
                    note,
                ));
            }
            Ok((format!("{}\n", action.url), "{}".into(), note))
        }
    }
}

/// Write down a call of an app. `None`: it only reads.
pub(super) fn app(sending: &Sending, task: &TaskInput) -> Result<Option<Start>, String> {
    let Some(intent) = exact::the_intent(&sending.db, task)? else {
        return Ok(None);
    };
    // Orchevia does not know how to look in every app.
    sending
        .begin(Kind::App, intent, |_| Look::Unknown)
        .map(Some)
}

/// What became of a call of an app. `asked`: the app had it.
pub(super) fn app_end(answer: Result<&crate::mcp::McpCallResult, String>, asked: bool) -> End {
    match answer {
        Ok(result) if result.is_error => End::refused(shortened(&result.text)),
        Ok(result) => {
            let (id, url) = named(&result.text);
            End::answered(id, url)
        }
        Err(problem) if asked => End::lost(problem),
        Err(problem) => End::refused(problem),
    }
}

fn shortened(text: &str) -> String {
    text.chars().take(1_000).collect()
}

/// Write down a program or an AI that publishes. `None`: it does not.
pub(super) fn program(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    does: &str,
    args: &[String],
) -> Result<Option<i64>, String> {
    if task.execution.options.practice() || kind_of(&task.node).is_none() {
        return Ok(None);
    }
    let folder = command_working_dir(task).unwrap_or("");
    let intent = Intent {
        target: if folder.is_empty() {
            "this computer".into()
        } else {
            folder.into()
        },
        content: does.into(),
        revision: crate::git::head_sha(folder).unwrap_or_default(),
        ..Intent::default()
    };
    // Git itself sees that a commit is there already.
    let config = &task.node.config;
    let program = config.executable.as_deref().unwrap_or("");
    let push = task.node.kind == NodeKind::Command
        && config.script_file.is_none()
        && crate::workflow::program_name(program) == "git"
        && args.iter().any(|arg| arg == "push");
    let look = |_: &Action| {
        if push {
            Look::Harmless
        } else {
            Look::Unknown
        }
    };
    match Sending::of(db, task).begin(Kind::Program, intent, look)? {
        Start::Go(id) => Ok(Some(id)),
        Start::Ask(problem) => Err(problem),
        // Never said for a program.
        Start::Done(action) => Err(already(&action)),
    }
}

/// Close the line of a program with what it says itself.
pub(super) fn program_ended(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    line: Option<i64>,
    outcome: &TaskOutcome,
) {
    let Some(id) = line else {
        return;
    };
    let failed = |problem: &str| End::Failed {
        proof: Proof::Program,
        problem: problem.into(),
    };
    let confirmed = || End::Confirmed {
        proof: Proof::Program,
        id: String::new(),
        url: String::new(),
    };
    let end = match outcome {
        TaskOutcome::Succeeded => confirmed(),
        TaskOutcome::Asking => failed("The AI asked you something first."),
        TaskOutcome::UsageExhausted => failed("The run reached one of its limits."),
        TaskOutcome::Failed => {
            let rows = db.list_node_results(&task.run_id).unwrap_or_default();
            let last = rows.iter().rev().find(|row| row.node_id == task.node.id);
            let problem = last.and_then(|row| row.error.clone()).unwrap_or_default();
            let started =
                last.is_some_and(|row| row.started_at != row.finished_at.unwrap_or(row.started_at));
            // A check only stopped the run. The program did its work before.
            let done = last.is_some_and(|row| !checking::broken_in(row).is_empty());
            match last.and_then(|row| row.exit_code) {
                Some(_) if done => confirmed(),
                Some(_) => failed(&problem),
                None if !started => failed(&problem),
                None => End::lost(problem),
            }
        }
        _ => End::lost("It was stopped before it was done."),
    };
    Sending::of(db, task).end(id, &end);
}
