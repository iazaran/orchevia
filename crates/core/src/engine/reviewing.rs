//! The steps around the review of a pull request (v1.3.0): ask for one, wait
//! for it, and answer its conversations.
//!
//! How a wait knows that a reviewer is done: they sent a review of the newest
//! commit. A bot that finds nothing often sends none. So a check or a status
//! of the bot on this commit counts too, once it ended well. While one of them
//! still runs, the bot is not done, even with a review. One that ended in
//! another way, such as a bot that had too much to do, means that no review
//! comes. A bot that leaves nothing is waited for until the time is over.

use super::sending::{already, OnGitHub, Sending, Trace};
use super::*;
use crate::actions::{Action, Intent, Kind, Look, State};
use crate::exact::{Field, Planned};
use crate::file_step::REVIEW_VALUES;
use crate::github::{CommitCheck, GhRunner, PullRequest};
use crate::reviews::{self, Answer, Conversation, Review};
use crate::workflow::{GitHubOp, GitOp};

/// Number 0 is the open pull request of the current branch.
pub(super) fn with_number(
    mut op: GitHubOp,
    root: &str,
    runner: &GhRunner,
) -> Result<GitHubOp, String> {
    if let GitHubOp::AskReview { number, .. }
    | GitHubOp::WaitReview { number, .. }
    | GitHubOp::AnswerConversations { number, .. } = &mut op
    {
        if *number == 0 {
            let owner = push_step::owner_of(root);
            *number = crate::github::own_pr(runner, root, owner.as_deref())??.number;
        }
    }
    Ok(op)
}

/// Whether an approval cannot show this step yet, because a step between them
/// makes what it works on: the commit that is pushed, or the pull request.
pub(super) fn needs_a_step_first(node: &Node, task: &TaskInput, between: &[&Node]) -> bool {
    match node.config.github_op {
        Some(GitHubOp::PushBranch { .. }) => between.iter().any(|one| match one.kind {
            NodeKind::Command | NodeKind::Agent | NodeKind::Workflow => true,
            NodeKind::Git => matches!(
                one.config.git_op,
                Some(GitOp::BranchCreate { .. } | GitOp::Checkout { .. } | GitOp::Commit { .. })
            ),
            NodeKind::File => crate::rehearsal::shown(one, None).is_some(),
            _ => false,
        }),
        Some(
            GitHubOp::AskReview { number: 0, .. } | GitHubOp::AnswerConversations { number: 0, .. },
        ) => {
            let given = task.inputs.get("prNumber");
            let opens = |one: &&Node| {
                let op = &one.config.github_op;
                one.kind == NodeKind::Command || matches!(op, Some(GitHubOp::CreatePr { .. }))
            };
            given.is_none_or(|number| number.trim().is_empty()) && between.iter().any(opens)
        }
        _ => false,
    }
}

// -- Asking ------------------------------------------------------------------

/// Who is asked, and who is not with the reason.
struct Asked {
    ask: Vec<String>,
    left: Vec<(String, &'static str)>,
}

fn who_to_ask(
    (runner, root): (&GhRunner, &str),
    pr: &PullRequest,
    names: &[String],
    again: bool,
) -> Result<Asked, String> {
    let all = reviews::reviews(runner, root, pr.number)?;
    let open = reviews::open_requests(runner, root, pr.number)?;
    let mut asked = Asked {
        ask: Vec::new(),
        left: Vec::new(),
    };
    for name in names {
        let why = if reviews::same_person(name, &pr.author) {
            Some("This person opened the pull request.")
        } else if reviews::is_asked(name, &open) {
            Some("The request from before is still open.")
        } else {
            let own = |one: &&Review| reviews::same_person(&one.who, name);
            already_reviewed(all.iter().filter(own), &pr.head_sha, again)
        };
        match why {
            Some(why) => asked.left.push((name.clone(), why)),
            None => asked.ask.push(name.clone()),
        }
    }
    Ok(asked)
}

/// Why somebody with these reviews is not asked.
fn already_reviewed<'a>(
    own: impl Iterator<Item = &'a Review>,
    head: &str,
    again: bool,
) -> Option<&'static str> {
    let own: Vec<&Review> = own.filter(|one| one.is_of(&one.commit)).collect();
    let mut here = own.iter().filter(|one| one.commit == head).peekable();
    if here.peek().is_some() {
        return Some(match here.any(|one| one.state == "APPROVED") {
            true => "The newest commit is approved already.",
            false => "There is a review of the newest commit already.",
        });
    }
    (!own.is_empty() && !again).then_some("There is a review of an older commit already.")
}

/// The names as the record keeps them.
pub(super) fn ask_intent(planned: &Planned) -> Intent {
    Intent {
        // A new commit can be asked about again.
        part: planned.revision.clone(),
        revision: planned.revision.clone(),
        ..exact::in_words(planned)
    }
}

/// Whether the people of an earlier try were asked, or answered since.
pub(super) fn look_asked(
    (runner, root): (&GhRunner, &str),
    (number, again): (u64, bool),
    names: &str,
    since: &chrono::DateTime<chrono::Utc>,
) -> Look {
    let missing = || {
        let pr = crate::github::pr_details(runner, root, number)?;
        let names = reviews::names_in(names)?;
        let mut missing = who_to_ask((runner, root), &pr, &names, again)?.ask;
        if !missing.is_empty() {
            let after = |one: &Review| {
                chrono::DateTime::parse_from_rfc3339(&one.at).is_ok_and(|at| at > *since)
            };
            let all = reviews::reviews(runner, root, number)?;
            let since: Vec<&Review> = all.iter().filter(|one| after(one)).collect();
            missing.retain(|name| !since.iter().any(|one| reviews::same_person(&one.who, name)));
        }
        Ok::<_, String>((missing.is_empty(), pr.url))
    };
    match missing() {
        Ok((true, url)) => Look::There {
            id: String::new(),
            url,
        },
        Ok((false, _)) => Look::NotThere,
        Err(_) => Look::unsure("GitHub did not answer."),
    }
}

/// Ask for a review: what the step says, its data, and a note.
pub(super) fn ask(
    sending: &Sending,
    op: &GitHubOp,
    root: &str,
    runner: &GhRunner,
) -> Result<(String, String, String), String> {
    let GitHubOp::AskReview {
        number,
        reviewers,
        again,
    } = op
    else {
        return Err("This step does not ask for a review.".into());
    };
    let names = reviews::names_in(reviewers)?;
    let pr = crate::github::pr_details(runner, root, *number)?;
    still_open(&pr)?;
    let asked = who_to_ask((runner, root), &pr, &names, *again)?;
    let plan = sending::describe(op, &crate::github::project_name(root))
        .ok_or("This GitHub step does not change anything.")?;
    let me = crate::github::auth_status(runner).user.unwrap_or_default();
    let intent = ask_intent(&Planned {
        revision: pr.head_sha.clone(),
        account: me.clone(),
        ..plan
    });
    let mut lines = Vec::new();
    let mut note = String::new();
    // An earlier try without an answer is looked at, also when nobody is left.
    if !asked.ask.is_empty() || sending.has_line(&intent.part)? {
        reviews::check_names(runner, root, &asked.ask)?;
        let trace = Trace::new(sending, (runner, root, op), &intent.target, &me);
        let done = sending::once(sending, &trace, (Kind::PullRequest, intent.clone()), || {
            if asked.ask.is_empty() {
                return Ok(((), String::new(), pr.url.clone()));
            }
            crate::github::request_reviewers(runner, root, *number, &asked.ask).map_err(
                |problem| {
                    let outside = match problem.contains("422") {
                        true => reviews::outsiders(runner, root, &asked.ask),
                        false => Vec::new(),
                    };
                    if outside.is_empty() {
                        return problem;
                    }
                    format!(
                        "{} may not review here, because GitHub only lets people with access to the project do that. Nobody was asked. {problem}",
                        outside.join(", ")
                    )
                },
            )?;
            Ok(((), String::new(), pr.url.clone()))
        })?;
        match done {
            OnGitHub::There(action) => note = already(&action),
            OnGitHub::Done(..) if asked.ask.is_empty() => {}
            OnGitHub::Done(..) => {
                lines.push(format!("Asked for a review: {}.", asked.ask.join(", ")));
            }
        }
    }
    if lines.is_empty() {
        lines.push("Nobody was asked now.".into());
    }
    let left = asked.left.iter();
    lines.extend(left.map(|(name, why)| format!("Not asked: {name}. {why}")));
    lines.push(pr.url.clone());
    let left: Vec<_> = (asked.left.iter())
        .map(|(name, why)| serde_json::json!({ "name": name, "why": why }))
        .collect();
    let about = serde_json::json!({
        "op": "askReview", "number": number, "asked": asked.ask, "notAsked": left,
    });
    Ok((format!("{}\n", lines.join("\n")), about.to_string(), note))
}

fn still_open(pr: &PullRequest) -> Result<(), String> {
    if pr.state.eq_ignore_ascii_case("open") {
        return Ok(());
    }
    if pr.state.eq_ignore_ascii_case("merged") {
        return Err(format!(
            "Pull request {} is merged already, so nobody reviews it any more.",
            pr.number
        ));
    }
    Err(format!(
        "Pull request {} is closed, so nobody reviews it any more.",
        pr.number
    ))
}

// -- Waiting -----------------------------------------------------------------

/// Which review a step waits for.
pub(super) struct Awaited<'a> {
    pub number: u64,
    /// Empty: anybody.
    pub who: &'a str,
    /// The end of the time is a result, and no failure.
    pub go_on: bool,
    /// A rehearsal looks once and does not wait.
    pub once: bool,
}

/// What one look at the reviews found.
enum Seen {
    /// The reviewer is done. `sure`: a review says so, and not only a check.
    Done {
        decision: &'static str,
        says: String,
        sure: bool,
    },
    /// The reviewer gave up, so no review comes.
    Never(String),
    /// What is missing.
    NotYet(String),
    /// Waiting longer leads to nothing.
    Stop(String),
}

/// What the reviewers want. The last word of each person counts.
fn decision_of(here: &[&Review]) -> &'static str {
    let mut last: Vec<&Review> = Vec::new();
    for one in here.iter().filter(|one| one.state != "COMMENTED") {
        last.retain(|other| !reviews::same_person(&other.who, &one.who));
        last.push(one);
    }
    let any = |state: &str| last.iter().any(|one| one.state == state);
    if any("CHANGES_REQUESTED") {
        "changesAsked"
    } else if any("APPROVED") {
        "approved"
    } else {
        "commented"
    }
}

/// What the checks of a bot say about its work on a commit. `None`: it has none.
fn by_checks(name: &str, own: &[CommitCheck]) -> Option<Seen> {
    let about = |one: &CommitCheck| {
        let parts = [one.check.name.as_str(), &one.ended, &one.says];
        let parts = parts.into_iter().filter(|part| !part.trim().is_empty());
        parts.collect::<Vec<_>>().join(", ")
    };
    if own.is_empty() {
        return None;
    }
    let running = own.iter().find(|one| one.check.bucket == "pending");
    if let Some(one) = running {
        return Some(Seen::NotYet(format!(
            "The check “{}” of {name} is not finished.",
            one.check.name
        )));
    }
    let all: Vec<String> = own.iter().map(about).collect();
    Some(if own.iter().all(|one| one.ended == "success") {
        Seen::Done {
            decision: "none",
            says: format!("{name} is done and wrote no review ({}).", all.join("; ")),
            sure: false,
        }
    } else {
        Seen::Never(format!(
            "{name} ended without a review ({}).",
            all.join("; ")
        ))
    })
}

fn look_at_reviews(
    (runner, root): (&GhRunner, &str),
    awaited: &Awaited<'_>,
    checkout: Option<&Checkout>,
    past_grace: bool,
) -> Result<(PullRequest, Seen), String> {
    let (number, who) = (awaited.number, reviews::plain_name(awaited.who));
    let pr = crate::github::pr_details(runner, root, number)?;
    if let Err(problem) = still_open(&pr) {
        return Ok((pr, Seen::Stop(problem)));
    }
    if !who.is_empty() && reviews::same_person(who, &pr.author) {
        let why = format!("{who} opened pull request {number}, and nobody can review their own.");
        return Ok((pr, Seen::Stop(why)));
    }
    match not_shown_yet(runner, root, (number, "review"), &pr, checkout, past_grace)? {
        Some(Behind::Wait(what)) => return Ok((pr, Seen::NotYet(what))),
        Some(Behind::Stop(why)) => return Ok((pr, Seen::Stop(why))),
        None => {}
    }
    let all = reviews::reviews(runner, root, number)?;
    let counts = |one: &&Review| {
        one.is_of(&pr.head_sha)
            && match who {
                "" => !reviews::same_person(&one.who, &pr.author),
                who => reviews::same_person(&one.who, who),
            }
    };
    let here: Vec<&Review> = all.iter().filter(counts).collect();
    let mut own = Vec::new();
    if !who.is_empty() {
        own = crate::github::commit_checks(runner, root, &pr.head_sha)?;
        // Some run as a job of GitHub Actions that has their name.
        own.retain(|one| {
            reviews::same_person(&one.by, who) || reviews::same_person(&one.check.name, who)
        });
    }
    let checked = by_checks(who, &own);
    if let Some(running @ Seen::NotYet(_)) = checked {
        return Ok((pr, running));
    }
    if !here.is_empty() {
        let decision = decision_of(&here);
        let mut names: Vec<&str> = here.iter().map(|one| one.who.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        let says = format!(
            "{} reviewed commit {}: {}.",
            names.join(", "),
            short_sha(&pr.head_sha),
            in_words(decision)
        );
        let sure = true;
        return Ok((
            pr,
            Seen::Done {
                decision,
                says,
                sure,
            },
        ));
    }
    let seen = checked.unwrap_or_else(|| Seen::NotYet(no_review_of(&pr.head_sha)));
    Ok((pr, seen))
}

fn no_review_of(commit: &str) -> String {
    format!("There is no review of commit {}.", short_sha(commit))
}

/// Mirrored by `DECISION_WORDS` in `src/lib/review-step.ts`.
fn in_words(decision: &str) -> &'static str {
    match decision {
        "approved" => "approved",
        "changesAsked" => "changes are asked for",
        "commented" => "only comments",
        "none" => "nothing found",
        _ => "no review yet",
    }
}

/// The result of the step: the decision and the open conversations.
fn reviewed(
    (runner, root): (&GhRunner, &str),
    pr: &PullRequest,
    decision: &str,
    says: &str,
) -> Result<CiOutcome, String> {
    let open = reviews::open_ones(reviews::conversations(runner, root, pr.number)?);
    let mut report = format!(
        "Pull request #{} {}\n{says}\n{}\n",
        pr.number,
        pr.title,
        match open.len() {
            0 => "No open conversations.".to_string(),
            1 => "1 open conversation.".into(),
            many => format!("{many} open conversations."),
        }
    );
    for one in &open {
        report.push_str(&format!(
            "\n{} ({}):\n{}\n{}\nid: {}\n",
            one.place(),
            one.who,
            one.text,
            one.link,
            one.id
        ));
    }
    let sources: Vec<_> = exact::pull_request(root, pr.number, &pr.head_sha)
        .into_iter()
        .collect();
    let structured = serde_json::json!({
        "op": WAITED,
        "review": { "decision": decision, "open": open.len(), "conversations": open },
        "pr": pr,
        "sources": sources,
        "folder": root,
    });
    Ok(CiOutcome::Passed {
        report,
        structured: structured.to_string(),
    })
}

/// The person stopped the wait.
pub(super) fn stopped(report: String) -> CiOutcome {
    CiOutcome::Cancelled {
        report,
        error: "Cancelled while waiting for a review.",
    }
}

/// Wait until the reviewer is done with the newest commit.
pub(super) fn wait(
    runner: &GhRunner,
    root: &str,
    awaited: &Awaited<'_>,
    deadline: Instant,
    flag: &AtomicBool,
) -> Result<CiOutcome, String> {
    let (number, name) = (awaited.number, reviews::plain_name(awaited.who));
    // A rehearsal only showed the push, so its commit is no news.
    let checkout = if awaited.once {
        None
    } else {
        Checkout::read(root)
    };
    let started = Instant::now();
    let mut failed = FailedLooks::default();
    // What a check said at the last look, and about which commit.
    let mut settled: Option<(String, String)> = None;
    // One more look after the end of the time, when the last one left a doubt.
    let mut late = false;
    let mut is_known = name.is_empty();
    loop {
        if flag.load(Ordering::SeqCst) {
            return Ok(stopped(format!(
                "Stopped waiting for the review of pull request #{number}.\n"
            )));
        }
        let mut look = || {
            // Nobody waits for a name with a mistake in it.
            if !is_known && !reviews::is_known(runner, root, awaited.who)? {
                return Ok(Err(format!(
                    "GitHub knows nobody with the name “{name}”. Correct it in the step."
                )));
            }
            is_known = true;
            let past_grace = started.elapsed() >= CI_START_GRACE;
            let (pr, seen) =
                look_at_reviews((runner, root), awaited, checkout.as_ref(), past_grace)?;
            let is_over = awaited.once || Instant::now() >= deadline;
            let mut once_more =
                || !awaited.once && (!is_over || !std::mem::replace(&mut late, true));
            let seen = match seen {
                // A review can come a moment after the check of its bot. So the
                // next look has to find the same for the same commit.
                Seen::Done {
                    sure: false, says, ..
                }
                | Seen::Never(says)
                    if !awaited.once
                        && !settled.as_ref().is_some_and(|(commit, said)| {
                            *commit == pr.head_sha && *said == says
                        }) =>
                {
                    settled = Some((pr.head_sha.clone(), says.clone()));
                    if once_more() {
                        return Ok(Ok(None));
                    }
                    Seen::NotYet(says)
                }
                seen => seen,
            };
            let seen = match seen {
                Seen::Done { decision, says, .. } => {
                    let done = reviewed((runner, root), &pr, decision, &says)?;
                    // The reviews and the conversations are read one after the
                    // other, and a commit can come between them.
                    let now = match awaited.once {
                        true => pr.head_sha.clone(),
                        false => crate::github::pr_details(runner, root, number)?.head_sha,
                    };
                    if now == pr.head_sha {
                        return Ok(Ok(Some(done)));
                    }
                    settled = None;
                    if once_more() {
                        return Ok(Ok(None));
                    }
                    Seen::NotYet(no_review_of(&now))
                }
                seen => seen,
            };
            match seen {
                Seen::Stop(why) => Ok(Err(why)),
                Seen::NotYet(_) if !is_over => {
                    settled = None;
                    Ok(Ok(None))
                }
                Seen::Done { says: why, .. } | Seen::NotYet(why) | Seen::Never(why) => {
                    let says = if awaited.once {
                        format!("{why} A rehearsal looks once and does not wait.")
                    } else if is_over {
                        format!("{why} The time for the review is over.")
                    } else {
                        why
                    };
                    let done = reviewed((runner, root), &pr, "notYet", &says)?;
                    Ok(Ok(Some(match done {
                        CiOutcome::Passed { report, structured }
                            if !awaited.go_on && !awaited.once =>
                        {
                            CiOutcome::Failed {
                                report,
                                error: says,
                                structured,
                            }
                        }
                        done => done,
                    })))
                }
            }
        };
        let looked: Result<Result<Option<CiOutcome>, String>, String> = look();
        match looked {
            Ok(Err(stop)) => return Err(stop),
            Ok(Ok(Some(done))) => return Ok(done),
            Ok(Ok(None)) => failed = FailedLooks::default(),
            // A break of the network is no answer.
            Err(problem) => {
                if failed.is_enough(&problem) || awaited.once || Instant::now() >= deadline {
                    return Err(format!(
                        "Could not read the review of pull request #{number}: {problem}"
                    ));
                }
            }
        }
        sleep_unless_cancelled(flag, CI_POLL);
    }
}

/// Stands in the data of a step that waited for a review.
const WAITED: &str = "waitReview";

/// `node.X.decision`, `node.X.open` and `node.X.conversations`.
pub(super) fn values_of(structured_json: &str) -> Vec<(&'static str, String)> {
    if !structured_json.contains(WAITED) {
        return Vec::new();
    }
    let about: serde_json::Value = serde_json::from_str(structured_json).unwrap_or_default();
    if about["op"] != WAITED {
        return Vec::new();
    }
    let value = |name: &&'static str| match about["review"].get(*name)? {
        serde_json::Value::String(text) => Some((*name, text.clone())),
        value => Some((*name, value.to_string())),
    };
    REVIEW_VALUES.iter().filter_map(value).collect()
}

/// The values of a sample in a dry run: JSON with their names, or a list of
/// conversations.
pub(super) fn note_sample(node: &Node, stdout: &str, about: &mut serde_json::Value) {
    if !crate::file_step::waits_for_review(node) {
        return;
    }
    let sample: serde_json::Value = serde_json::from_str(stdout.trim()).unwrap_or_default();
    let list = match &sample {
        serde_json::Value::Array(list) => list.clone(),
        other => other["conversations"]
            .as_array()
            .cloned()
            .unwrap_or_default(),
    };
    let decision = sample["decision"].as_str();
    let open = sample["open"].as_u64().unwrap_or(list.len() as u64);
    about["op"] = serde_json::json!(WAITED);
    about["review"] = serde_json::json!({
        "decision": decision.unwrap_or(if open > 0 { "commented" } else { "none" }),
        "open": open,
        "conversations": list,
    });
}

// -- Answering ---------------------------------------------------------------

const SOLVED: &str = "solved:";

fn to_write(answers: &str) -> Vec<Answer> {
    let mut all = reviews::answers_in(answers).unwrap_or_default();
    all.retain(|one| !one.answer.is_empty());
    all
}

/// The answers as the fields of an approval, by the id of the conversation.
pub(super) fn fields(answers: &str) -> Vec<Field> {
    let field = |one: Answer| Field {
        name: one.id,
        value: one.answer,
    };
    to_write(answers).into_iter().map(field).collect()
}

/// Show the place of each conversation instead of its id, and whether it is
/// marked as solved.
pub(super) fn with_places(
    planned: &mut Planned,
    (answers, mark_solved): (&str, bool),
    all: &[Conversation],
) -> Result<(), String> {
    let given = reviews::answers_in(answers)?;
    unknown_ones(&given, all)?;
    for field in &mut planned.fields {
        let about = all.iter().find(|one| one.id == field.name);
        let solved = given.iter().any(|one| one.id == field.name && one.solved);
        if let Some(about) = about {
            let end = if mark_solved && solved {
                ", then marked as solved"
            } else {
                ""
            };
            field.name = format!("{} ({}){end}", about.place(), about.who);
        }
    }
    Ok(())
}

/// The words of the person instead of those of the step.
pub(super) fn with_values(answers: String, values: &[Field]) -> String {
    let Ok(mut all) = reviews::answers_in(&answers) else {
        return answers;
    };
    let written = all.iter_mut().filter(|one| !one.answer.is_empty());
    for (one, field) in written.zip(values) {
        one.answer.clone_from(&field.value);
    }
    let all = all
        .iter()
        .map(|one| serde_json::json!({ "id": one.id, "answer": one.answer, "solved": one.solved }));
    serde_json::Value::Array(all.collect()).to_string()
}

/// One line of the record for each answer, and one for each conversation that
/// is marked as solved.
pub(super) fn answer_intents(
    planned: &Planned,
    (answers, mark_solved): (&str, bool),
) -> Vec<Intent> {
    let one = Intent {
        target: planned.target.clone(),
        account: planned.account.clone(),
        revision: planned.revision.clone(),
        ..Intent::default()
    };
    let mut all = Vec::new();
    for given in to_write(answers) {
        if mark_solved && given.solved {
            all.push(Intent {
                part: format!("{SOLVED}{}", given.id),
                content: "Marked as solved.".into(),
                ..one.clone()
            });
        }
        all.push(Intent {
            part: given.id,
            content: given.answer,
            ..one.clone()
        });
    }
    all
}

/// Whether an answer is there, or the mark.
pub(super) fn look_answered(runner: &GhRunner, root: &str, part: &str, words: &str) -> Look {
    let seen = match part.strip_prefix(SOLVED) {
        Some(id) => reviews::is_solved(runner, root, id).map(|yes| yes.then(String::new)),
        None => reviews::own_answer(runner, root, part, words),
    };
    match seen {
        Ok(Some(url)) => Look::There {
            id: String::new(),
            url,
        },
        Ok(None) => Look::NotThere,
        Err(_) => Look::unsure("GitHub did not answer."),
    }
}

fn unknown_ones(given: &[Answer], all: &[Conversation]) -> Result<(), String> {
    let odd = given
        .iter()
        .find(|one| !all.iter().any(|there| there.id == one.id));
    odd.map_or(Ok(()), |odd| {
        Err(format!(
            "The pull request has no conversation with the id {}, so nothing was written. Use the ids that the step before gave.",
            odd.id
        ))
    })
}

/// Answer the conversations: what the step says, its data, and a note.
pub(super) fn answer(
    sending: &Sending,
    op: &GitHubOp,
    root: &str,
    runner: &GhRunner,
) -> Result<(String, String, String), String> {
    let GitHubOp::AnswerConversations {
        number,
        answers,
        mark_solved,
    } = op
    else {
        return Err("This step does not answer conversations.".into());
    };
    let given = reviews::answers_in(answers)?;
    let all = reviews::conversations(runner, root, *number)?;
    unknown_ones(&given, &all)?;
    let is_unsent = |one: &Review| one.state == "PENDING";
    if !given.is_empty()
        && reviews::reviews(runner, root, *number)?
            .iter()
            .any(is_unsent)
    {
        return Err(format!(
            "You began a review of pull request {number} on GitHub and did not send it yet. An answer would wait there with it, and nobody would see it. Send or discard that review first. Nothing was written."
        ));
    }
    let me = crate::github::auth_status(runner).user.unwrap_or_default();
    let plan = sending::describe(op, &crate::github::project_name(root))
        .ok_or("This GitHub step does not change anything.")?;
    let plan = Planned {
        account: me.clone(),
        ..plan
    };
    let trace = Trace::new(sending, (runner, root, op), &plan.target, &me);
    let mut intents = answer_intents(&plan, (answers, *mark_solved));
    let mut take = |part: &str| {
        let at = intents.iter().position(|one| one.part == part);
        at.map(|at| intents.remove(at))
    };
    let mut lines: Vec<String> = Vec::new();
    let (mut answered, mut solved) = (0usize, 0usize);
    let mut notes: Vec<String> = Vec::new();
    for one in &given {
        let Some(about) = all.iter().find(|there| there.id == one.id) else {
            continue;
        };
        let place = about.place();
        let (written, mark) = (take(&one.id), take(&format!("{SOLVED}{}", one.id)));
        let Some(written) = written else {
            lines.push(format!("{place}: no answer was given, so it stays open."));
            continue;
        };
        // A line of an earlier try is looked at, also when both are done.
        let marked = match &mark {
            Some(mark) => sending.has_line(&mark.part)?,
            None => false,
        };
        if about.solved && !marked && !sending.has_line(&one.id)? {
            lines.push(format!("{place}: solved already, so nothing was written."));
            continue;
        }
        let stopped = |problem: String| match answered {
            0 => problem,
            many => format!("{problem} Answers written before that: {many}."),
        };
        // The same answer from another run is there for good.
        let there = if sending.has_line(&one.id)? {
            None
        } else {
            reviews::own_answer(runner, root, &one.id, &one.answer).map_err(stopped)?
        };
        let is_new = there.is_none();
        let url = match there {
            Some(url) => url,
            None => {
                let done = sending::once(sending, &trace, (Kind::Comment, written), || {
                    if about.solved {
                        return Err(format!(
                            "{place} was solved since then, so nothing was written."
                        ));
                    }
                    let url = reviews::answer(runner, root, &one.id, &one.answer)?;
                    Ok((url.clone(), String::new(), url))
                });
                match done.map_err(stopped)? {
                    OnGitHub::Done(url, _) => url,
                    OnGitHub::There(action) => {
                        notes.push(already(&action));
                        action.url
                    }
                }
            }
        };
        answered += usize::from(is_new);
        let mut says = match is_new {
            true => "answered",
            false => "this answer was there already",
        };
        if let Some(mark) = mark.filter(|_| marked || !about.solved) {
            let done = sending::once(sending, &trace, (Kind::Comment, mark), || {
                reviews::solve(runner, root, &one.id)?;
                Ok(((), String::new(), about.link.clone()))
            });
            done.map_err(|problem| {
                format!(
                    "The answer to {place} is written, but it is not marked as solved. {problem}"
                )
            })?;
            solved += 1;
            says = match is_new {
                true => "answered and marked as solved",
                false => "this answer was there already, now it is marked as solved",
            };
        }
        lines.push(format!("{place}: {says}. {url}"));
    }
    if !mark_solved && given.iter().any(|one| one.solved && !one.answer.is_empty()) {
        lines.push("The step does not mark conversations as solved, so they stay open.".into());
    }
    let text = format!(
        "Conversations of pull request #{number}: {answered} answered, {solved} marked as solved.\n{}\n",
        lines.join("\n")
    );
    let about = serde_json::json!({
        "op": "answerConversations",
        "number": number,
        "answered": answered,
        "solved": solved,
    });
    Ok((text, about.to_string(), notes.join("\n")))
}

impl Sending {
    /// Whether an earlier try has a line for this part, at this time of the step.
    pub(super) fn has_line(&self, part: &str) -> Result<bool, String> {
        let lines: Vec<Action> = self.lines()?;
        let counts = |one: &Action| one.part == part && one.state != State::Failed;
        Ok(lines.iter().any(counts))
    }
}
