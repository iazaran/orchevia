//! What the steps do outside Orchevia, each with a line in the record
//! (`actions.rs`) around it (v1.2.0).

use super::pushing::{all_refused, Sends};
use super::*;
use crate::actions::{self, Action, Doing, End, Intent, Kind, Look, Proof, Start, State};
use crate::exact::Planned;
use crate::github::{GhRunner, OwnComment};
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
            Some(
                GitHubOp::PostComment { .. }
                | GitHubOp::CommentIssue { .. }
                | GitHubOp::AnswerConversations { .. },
            ) => Some(Kind::Comment),
            // An older Orchevia cannot read a record with a kind of its own for
            // the last two.
            Some(
                GitHubOp::CreatePr { .. }
                | GitHubOp::PushBranch { .. }
                | GitHubOp::AskReview { .. },
            ) => Some(Kind::PullRequest),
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
    place: String,
    /// The approval said that this is done already, so nobody said yes to
    /// doing it now.
    done: bool,
    /// What the person saw of earlier tries when they said yes to one more.
    second: Vec<i64>,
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
            place: approved.map_or_else(String::new, |one| one.action.place.clone()),
            done: approved.is_some_and(|one| one.action.done),
            second: approved.map_or_else(Vec::new, |one| one.action.second.clone()),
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
            second: self.second.clone(),
            ..intent
        };
        let doing = self.doing(kind);
        if self.done {
            let done = self.db.all_done(doing, std::slice::from_ref(&intent));
            if !done.map_err(|error| error.to_string())? {
                return Err("The approval said that an earlier try already did this, and that is not so any more. Nothing was sent. Go on with the run to look at it again.".into());
            }
        }
        actions::begin(&self.db, doing, &intent, look)
    }

    /// What this step did before, at this time of its run and in every run of
    /// the family.
    pub fn lines(&self) -> Result<Vec<Action>, String> {
        let lines = self.db.sent_before(&self.run_id, &self.node_id);
        lines.map_err(|error| error.to_string())
    }

    /// Whether this is still the version and the place that a person said yes to.
    /// Without an approval, everything is.
    pub fn agrees(&self, now: &Planned) -> bool {
        self.approval_id.is_none()
            || self.done
            || (self.revision == now.revision && self.place == now.place)
    }

    /// Whether the approval showed this as done, so that nobody else may get it.
    pub fn is_done(&self) -> bool {
        self.done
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
            second: self.second.clone(),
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

    /// What the step said when it did this very thing. `None`: that is not known
    /// here. In a loop the same step says something else each time. What it said
    /// when it failed is about the failure, also when the person knows that it
    /// happened all the same.
    pub fn said_then(&self, action: &Action) -> Option<String> {
        let rows = self.db.list_node_results(&action.run_id).ok()?;
        let own = |row: &StoredNodeResult| {
            let about: serde_json::Value =
                serde_json::from_str(&row.structured_json).unwrap_or_default();
            let names = |name: &str| about[name].as_i64() == Some(action.id);
            row.node_id == action.node_id && (names(SENT) || names(DONE_BEFORE))
        };
        let row = rows.into_iter().rev().find(own)?;
        (row.status == "succeeded").then_some(row.stdout)
    }
}

/// The line in the record that a row of a step is about, and the one that an
/// earlier try already closed.
pub(super) const SENT: &str = "sent";
pub(super) const DONE_BEFORE: &str = "doneBefore";

/// Why a step cannot go on without the answer of an earlier try: a later one
/// uses it.
pub(super) fn needs_answer(db: &SqliteDb, task: &TaskInput) -> Option<String> {
    let workflow = db.get_run_workflow(&task.run_id).ok().flatten()?;
    let unknown = HashSet::from([task.node.id.clone()]);
    let uses = |node: &&Node| {
        // An AI that is asked about it would only guess.
        let kind = match node.kind {
            NodeKind::Agent => NodeKind::Command,
            kind => kind,
        };
        let node = Node {
            kind,
            ..(*node).clone()
        };
        crate::rehearsal::depends(&node, &unknown)
    };
    let later = workflow.nodes.iter().find(uses)?;
    Some(format!(
        "An earlier try already did this, so it was not done again, and its result is not known here. “{}” needs that result. Start the workflow again for the rest, or go on with this run and skip this step.",
        step_name(later)
    ))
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
            target: match git_ref.trim() {
                "" => format!("{workflow} of {project}"),
                git_ref => format!("{workflow} of {project} on {git_ref}"),
            },
            place: format!("{project}:{workflow}:{git_ref}"),
            editable: !inputs.is_empty(),
            fields: inputs.iter().map(field).collect(),
            ..base
        },
        GitHubOp::AskReview {
            number, reviewers, ..
        } => Planned {
            kind: Kind::PullRequest,
            does: format!("Ask for a review of pull request {number}"),
            target: format!("Pull request {number} of {project}"),
            place: format!("{project}#{number}"),
            content: crate::reviews::names_in(reviewers)
                .map_or_else(|_| reviewers.trim().to_string(), |names| names.join(", ")),
            limits: vec!["GitHub tells these people at once. A request can be removed later, but not the message.".into()],
            ..base
        },
        GitHubOp::AnswerConversations {
            number, answers, ..
        } => Planned {
            does: format!("Answer conversations of pull request {number}"),
            target: format!("Pull request {number} of {project}"),
            place: format!("{project}#{number}"),
            fields: reviewing::fields(answers),
            most: Some(65_536),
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
        GitHubOp::AskReview { number, again, .. } => GitHubOp::AskReview {
            number,
            reviewers: said.content.clone(),
            again,
        },
        GitHubOp::AnswerConversations {
            number,
            answers,
            mark_solved,
        } => GitHubOp::AnswerConversations {
            number,
            answers: reviewing::with_values(answers, &said.fields),
            mark_solved,
        },
        other => other,
    }
}

/// One thing on GitHub that can be found again after its answer got lost.
pub(super) struct Trace<'a> {
    runner: &'a GhRunner,
    root: &'a str,
    op: &'a GitHubOp,
    /// Where it goes, in the words of the record.
    target: &'a str,
    /// The name of the person on GitHub now. Empty when it is not known.
    me: &'a str,
    db: &'a SqliteDb,
}

impl<'a> Trace<'a> {
    pub fn new(
        sending: &'a Sending,
        (runner, root, op): (&'a GhRunner, &'a str, &'a GitHubOp),
        target: &'a str,
        me: &'a str,
    ) -> Self {
        Self {
            runner,
            root,
            op,
            target,
            me,
            db: &sending.db,
        }
    }

    /// What GitHub shows of it since then. `part`: which one of several.
    fn find(
        &self,
        part: &str,
        (title, text): (&str, &str),
        since: &chrono::DateTime<chrono::Utc>,
    ) -> Look {
        let (runner, root, me) = (self.runner, self.root, self.me);
        match self.op {
            GitHubOp::PushBranch { .. } => return push_step::look(root, part),
            GitHubOp::AskReview { number, again, .. } => {
                return reviewing::look_asked((runner, root), (*number, *again), text, since)
            }
            GitHubOp::AnswerConversations { .. } => {
                return reviewing::look_answered(runner, root, part, text)
            }
            _ => {}
        }
        let Ok(known) = self.db.known_ids(Kind::Comment) else {
            return Look::Unknown;
        };
        let comment = |issue, number: &u64| {
            let wanted = crate::github::NewComment {
                issue,
                number: *number,
                body: text,
                known: &known,
                me,
            };
            match crate::github::find_own_comment(runner, root, &wanted, since) {
                Ok(OwnComment::Here(id, url)) => Look::There { id, url },
                Ok(OwnComment::Nowhere) => Look::NotThere,
                Ok(OwnComment::Others(all)) => changed_comment(&all),
                Err(problem) => cannot_say(&problem),
            }
        };
        let found = match self.op {
            GitHubOp::PostComment { number, .. } => return comment(false, number),
            GitHubOp::CommentIssue { number, .. } => return comment(true, number),
            GitHubOp::CreatePr { head, base, .. } => {
                let wanted = crate::github::NewPr {
                    head,
                    base,
                    title,
                    body: text,
                    me,
                };
                crate::github::find_new_pr(runner, root, &wanted, since)
            }
            GitHubOp::RunWorkflow {
                workflow, git_ref, ..
            } => return self.find_job((workflow, git_ref), since),
            _ => return Look::Unknown,
        };
        match found {
            Ok(Some((id, url))) => Look::There { id, url },
            Ok(None) => Look::NotThere,
            Err(problem) => cannot_say(&problem),
        }
    }

    /// GitHub does not say what a run belongs to, and the person can have
    /// started the same job by hand. So one that is there may be it, and is
    /// never a proof.
    fn find_job(&self, job: (&str, &str), since: &chrono::DateTime<chrono::Utc>) -> Look {
        if self.me.is_empty() {
            return Look::unsure("GitHub does not say who you are there.");
        }
        let runs =
            crate::github::dispatched_runs(self.runner, self.root, job, Some(self.me), since);
        let mut runs = match runs {
            Ok(runs) => runs,
            Err(problem) => return cannot_say(&problem),
        };
        let Ok(known) = self.db.known_ids(Kind::Job) else {
            return Look::Unknown;
        };
        runs.retain(|run| !known.contains(&run.id.to_string()));
        match runs.as_slice() {
            [] => Look::NotThere,
            [run] => Look::Unsure {
                why: format!(
                    "You have one run of this job on GitHub since then, and nobody can tell whether it is the one of this step: {}",
                    run.url
                ),
                id: run.id.to_string(),
                url: run.url.clone(),
            },
            all => Look::unsure(format!(
                "You have {} runs of this job on GitHub since then, and nobody can tell which one is the one of this step.",
                all.len()
            )),
        }
    }

    fn look(&self, action: &Action) -> Look {
        // It went somewhere else, where this step does not look.
        if action.target != self.target || !action.whole() {
            return Look::Unknown;
        }
        // Whoever pushed it, the server says whether it has the commit.
        let is_push = matches!(self.op, GitHubOp::PushBranch { .. });
        if let Some(why) = not_as_then(action, self.me, "GitHub").filter(|_| !is_push) {
            return Look::unsure(why);
        }
        self.find(
            &action.part,
            (&action.title, &action.content),
            &action.created_at,
        )
    }
}

/// The person has these newer comments with other words, and can have corrected
/// the one of the step there.
fn changed_comment(all: &[(String, String)]) -> Look {
    match all {
        [(id, url)] => Look::Unsure {
            why: format!(
                "There is a newer comment of yours with other words, and nobody can tell whether it is the one of this step: {url}"
            ),
            id: id.clone(),
            url: url.clone(),
        },
        all => Look::unsure(format!(
            "There are {} newer comments of yours with other words, and nobody can tell whether one of them is the one of this step.",
            all.len()
        )),
    }
}

/// Why GitHub cannot say it. Only whole sentences are for people.
fn cannot_say(problem: &str) -> Look {
    let problem = problem.trim();
    if problem.ends_with('.') && !problem.contains('\n') {
        Look::unsure(problem)
    } else {
        Look::unsure("GitHub did not answer.")
    }
}

/// Why a look says nothing about an earlier try: it only finds what the account
/// did that is there now.
pub(super) fn not_as_then(action: &Action, now: &str, service: &str) -> Option<String> {
    let (then, now) = (action.account.trim(), now.trim());
    if then.is_empty() {
        Some(format!(
            "Nobody knows with which account of {service} that was."
        ))
    } else if now.is_empty() {
        Some(format!(
            "That was done as {then}, and {service} does not say who you are there now."
        ))
    } else if then.eq_ignore_ascii_case(now) {
        None
    } else {
        Some(format!(
            "That was done as {then} on {service}, and now you are {now} there."
        ))
    }
}

/// What GitHub says about earlier tries, for the approval in front of a step.
pub(super) fn look_on_github(
    db: &SqliteDb,
    task: &TaskInput,
    planned: &Planned,
    lines: &[Action],
) -> Result<HashMap<i64, Look>, String> {
    let (id, name) = (&task.workflow_id, &task.workflow_name);
    let vars = build_vars(db, id, name, &task.run_id, &task.inputs);
    let vars = vars.map_err(|error| error.to_string())?;
    let (runner, root) = (exact::runner(), resolve_repo_root(task)?);
    let op = reviewing::with_number(exact::github_op(task, &vars)?, &root, &runner)?;
    let trace = Trace {
        runner: &runner,
        root: &root,
        op: &op,
        target: &planned.target,
        me: &planned.account,
        db,
    };
    let looks = lines.iter().map(|line| (line.id, trace.look(line)));
    Ok(looks.collect())
}

/// How a try to do something on GitHub ended.
pub(super) enum OnGitHub<T> {
    /// It was done now, and this is its line in the record.
    Done(T, i64),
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
    let me = crate::github::auth_status(runner).user.unwrap_or_default();
    let trace = Trace::new(sending, (runner, root, op), &plan.target, &me);
    let intent = Intent {
        account: me.clone(),
        ..exact::in_words(&plan)
    };
    once(sending, &trace, (plan.kind, intent), act)
}

/// The same for an action that the step describes itself.
pub(super) fn once<T>(
    sending: &Sending,
    trace: &Trace<'_>,
    (kind, intent): (Kind, Intent),
    act: impl FnOnce() -> Result<(T, String, String), String>,
) -> Result<OnGitHub<T>, String> {
    let (part, title, content) = (
        intent.part.clone(),
        intent.title.clone(),
        intent.content.clone(),
    );
    let id = match sending.begin(kind, intent, |one| trace.look(one))? {
        Start::Done(action) => return Ok(OnGitHub::There(action)),
        Start::Ask(problem) => return Err(problem),
        Start::Go(id) => id,
    };
    let since = chrono::Utc::now();
    let problem = match act() {
        Ok((said, made, url)) => {
            sending.end(id, &End::answered(made, url));
            return Ok(OnGitHub::Done(said, id));
        }
        Err(problem) => problem,
    };
    if crate::github::refused(&problem) || all_refused(&problem) {
        sending.end(id, &End::refused(&problem));
        return Err(problem);
    }
    let problem = if problem.trim().is_empty() {
        "GitHub did not answer in time.".to_string()
    } else {
        problem
    };
    // No clear answer came: look whether it is there.
    let mut seen = Look::Unknown;
    for wait in LOOKS {
        std::thread::sleep(wait);
        seen = trace.find(&part, (&title, &content), &since);
        if matches!(seen, Look::There { .. }) {
            sending.end(id, &End::after(&problem, seen));
            let action = sending.db.outside_action(id).ok().flatten();
            return action
                .map(|found| OnGitHub::There(Box::new(found)))
                .ok_or_else(|| "The record of this action is gone.".into());
        }
    }
    // A job can take a while to come to the list, so the next look decides.
    if kind == Kind::Job && seen == Look::NotThere {
        seen = Look::Unknown;
    }
    let said = match &seen {
        Look::NotThere => format!("{problem} Orchevia looked on GitHub, and it is not there."),
        Look::Unsure { why, .. } => format!(
            "{problem} It may have arrived all the same. {why} Look there first. Then say under Sent and changed whether it is there, and go on with the run."
        ),
        _ => format!(
            "{problem} It may have arrived all the same. Before this step does it again, Orchevia looks for it."
        ),
    };
    sending.end(id, &End::after(&problem, seen));
    Err(said)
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
    let op = &reviewing::with_number(op.clone(), root, &runner)?;
    match op {
        GitHubOp::PushBranch { .. } => return push_step::run(sending, op, root, &runner),
        GitHubOp::AskReview { .. } => return reviewing::ask(sending, op, root, &runner),
        GitHubOp::AnswerConversations { .. } => {
            return reviewing::answer(sending, op, root, &runner)
        }
        _ => {}
    }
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
        OnGitHub::Done((text, about), _) => Ok((text, about, String::new())),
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

/// A program or an AI that is about to start.
pub(super) enum Program {
    /// It publishes nothing.
    Free,
    Publishes {
        line: i64,
        /// For a push that can be done again: what it sends.
        push: Option<Sends>,
        /// The newest row of the run before this start.
        after: i64,
    },
    /// The person saw what an earlier try did.
    Done(Box<Action>),
}

impl Program {
    /// Whether it can start again by itself, or why not. After it was at work,
    /// only a push can that sends the same as before. The branch can move on at
    /// any time, so this is asked right before each new try.
    pub fn may_start_again(
        &self,
        task: &TaskInput,
        args: &[String],
        did_nothing: bool,
    ) -> Result<(), &'static str> {
        let Self::Publishes { push, .. } = self else {
            return Ok(());
        };
        match push {
            Some(Sends::Known(name)) => {
                let now = push_of(task, args);
                let same = now.is_some_and(|now| now.is(name));
                same.then_some(()).ok_or("It was not tried again, because the push would not send the same commits to the same place any more.")
            }
            Some(Sends::TooMany) => Err("It was not tried again, because this project has too many branches and tags to compare. Nobody can tell whether the same push once more would send something new."),
            None if did_nothing => Ok(()),
            None => Err(MAY_BE_OUT),
        }
    }
}

/// Why a program or an AI that was at work does not start again by itself.
pub(super) const MAY_BE_OUT: &str =
    "It was not tried again, because it may have published something already.";

fn push_of(task: &TaskInput, args: &[String]) -> Option<Sends> {
    let config = &task.node.config;
    let program = config.executable.as_deref().unwrap_or("");
    let is_git = task.node.kind == NodeKind::Command
        && config.script_file.is_none()
        && crate::workflow::program_name(program) == "git";
    let folder = command_working_dir(task).filter(|_| is_git)?;
    pushing::sends(folder, args)
}

/// What the same step once more would do after an earlier try that this line is
/// about. `same`: that one was asked to do the same.
pub(super) fn push_again(push: Option<&Sends>, line: &Action, same: bool) -> Look {
    match push.filter(|_| same) {
        Some(push) if push.is(&line.kept) => Look::Harmless,
        Some(Sends::TooMany) => Look::unsure(pushing::TOO_MANY),
        _ => Look::Unknown,
    }
}

/// The same for a step that did not start yet.
pub(super) fn push_now(db: &SqliteDb, task: &TaskInput) -> Option<Sends> {
    let (id, name) = (&task.workflow_id, &task.workflow_name);
    let mut vars = build_vars(db, id, name, &task.run_id, &task.inputs).ok()?;
    task.origins.tame(&mut vars);
    let (_, args) = command_invocation(task, &vars, true).ok()?;
    push_of(task, &args)
}

/// Whether the AI asked the person something in this try, and they answered. The
/// page said that their answer starts it again.
fn was_answered(db: &SqliteDb, run_id: &str, line: &Action) -> bool {
    let rows = match db.list_node_results(run_id) {
        Ok(rows) if line.run_id == run_id => rows,
        _ => return false,
    };
    let says = |row: &StoredNodeResult, name: &str| {
        let about: serde_json::Value =
            serde_json::from_str(&row.structured_json).unwrap_or_default();
        about[name].as_i64()
    };
    let asked = rows.iter().find(|row| {
        row.status == crate::questions::ASKING
            && row.node_id == line.node_id
            && says(row, SENT) == Some(line.id)
    });
    asked.is_some_and(|asked| {
        rows.iter().any(|row| {
            row.status == crate::questions::ANSWERED
                && says(row, "questionsResultId") == Some(asked.id)
        })
    })
}

/// Write down a program or an AI that publishes. `does` says what it is asked
/// for, with the values of this run.
pub(super) fn program(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    does: &str,
    args: &[String],
) -> Result<Program, String> {
    if task.execution.options.practice() || kind_of(&task.node).is_none() {
        return Ok(Program::Free);
    }
    let folder = command_working_dir(task).unwrap_or("");
    let push = push_of(task, args);
    let intent = Intent {
        target: if folder.is_empty() {
            "this computer".into()
        } else {
            folder.into()
        },
        content: does.into(),
        revision: crate::git::head_sha(folder).unwrap_or_default(),
        kept: (push.as_ref()).map_or_else(String::new, |push| push.name().to_string()),
        ..Intent::default()
    };
    let look = |one: &Action| {
        let same = one.says(Kind::Program, &intent);
        match push_again(push.as_ref(), one, same) {
            Look::Harmless => Look::Harmless,
            _ if was_answered(db, &task.run_id, one) => Look::Chosen,
            other => other,
        }
    };
    let rows = db.list_node_results(&task.run_id);
    let rows = rows.map_err(|error| error.to_string())?;
    let after = rows.last().map_or(0, |row| row.id);
    match Sending::of(db, task).begin(Kind::Program, intent.clone(), look)? {
        Start::Go(line) => Ok(Program::Publishes { line, push, after }),
        Start::Ask(problem) => Err(problem),
        Start::Done(action) => Ok(Program::Done(action)),
    }
}

/// The step of a program that is not started again. What it printed can have
/// broken off, so no later step may build on that.
pub(super) fn program_was_done(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    action: &Action,
) -> TaskOutcome {
    let live = steps::Live::start(db, task);
    if let Some(problem) = needs_answer(db, task) {
        return live.fail(&problem);
    }
    let said = Sending::of(db, task).said_then(action);
    live.repeat(action, said.as_deref(), serde_json::json!({}))
}

/// Close the line of a program with what it says itself.
pub(super) fn program_ended(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    program: &Program,
    outcome: &TaskOutcome,
) {
    let Program::Publishes { line, push, after } = program else {
        return;
    };
    let mut rows = db.list_node_results(&task.run_id).unwrap_or_default();
    // Its older rows are about another start.
    rows.retain(|row| row.id > *after && row.node_id == task.node.id);
    let last = rows.last();
    if let Some(row) = last {
        let _ = db.merge_result_metadata(row.id, SENT, &serde_json::json!(line));
    }
    let failed = |problem: &str| End::Failed {
        proof: Proof::Program,
        problem: problem.into(),
    };
    let confirmed = || End::Confirmed {
        proof: Proof::Program,
        id: String::new(),
        url: String::new(),
    };
    let problem = last.and_then(|row| row.error.clone()).unwrap_or_default();
    // Every try by itself, as one before the last can have done something.
    let idle = rows.iter().all(second_choice::did_nothing);
    let end = match outcome {
        TaskOutcome::Succeeded | TaskOutcome::Unsaved { done: true } => confirmed(),
        // Nothing starts any more once a limit is reached.
        TaskOutcome::UsageExhausted if idle => failed("The run reached one of its limits."),
        _ if idle && last.is_some() => match outcome {
            TaskOutcome::Asking => failed("The AI asked you something first."),
            _ => failed(&problem),
        },
        TaskOutcome::Asking => End::lost(
            "The AI asked you something, and it may have done a part of its work before that.",
        ),
        TaskOutcome::Failed | TaskOutcome::UsageExhausted => {
            // A check only stopped the run. The program did its work before.
            let done = last
                .is_some_and(|row| row.exit_code.is_some() && !checking::broken_in(row).is_empty());
            let refused = |row: &StoredNodeResult| {
                second_choice::did_nothing(row)
                    || (row.exit_code.is_some()
                        && row.stderr.chars().count() < MAX_STREAM_CHARS
                        && pushing::all_refused(&row.stderr))
            };
            if done {
                confirmed()
            } else if push.is_some() && last.is_some() && rows.iter().all(refused) {
                failed(&problem)
            } else {
                // It can say no at its end and have done a part before that.
                End::lost(problem)
            }
        }
        _ => End::lost("It was stopped before it was done."),
    };
    Sending::of(db, task).end(*line, &end);
}
