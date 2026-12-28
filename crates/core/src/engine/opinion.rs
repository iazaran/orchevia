//! Other AIs check the answer of an AI step (`second_opinion.rs`).
//!
//! The first answer closes as `checked`, not as the result of the step. So do
//! the opinions and what the first AI says to them. In the end one new row is
//! the result, with everything about the check in its mark. Whatever stops the
//! run in the middle, what was said until then is in its rows and is not asked
//! again: the same question has the same name.
//!
//! All these AIs only answer. They have no files, no web, no apps and no
//! commands, and they work in an empty folder.

use super::*;
use crate::second_opinion::{
    self as second, Ask, Checker, Chosen, Decided, Does, Opinions, Point, State, Text, WhenOpen,
    ANSWER, ASKS, KEY, OPINION, REPLY, RESULT,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

/// The texts of the person that the first AI got in this visit.
const TOLD: &str = "told";

fn about(row: &StoredNodeResult) -> Value {
    serde_json::from_str(&row.structured_json).unwrap_or_default()
}

/// The mark of an answer that other AIs check before it counts.
pub(super) fn draft_mark(
    db: &SqliteDb,
    task: &TaskInput,
    vars: &HashMap<String, String>,
    rows: &[StoredNodeResult],
    writer: &str,
    correction: Option<&asking::Correction>,
) -> Option<Value> {
    second::on(&task.node)?;
    let history = crate::questions::visit_history(rows, &task.node.id);
    let answers = crate::questions::history_section(&history);
    let feedback = correction.map(|correction| {
        let items = correction.items.iter().map(|item| item.text.trim());
        items.collect::<Vec<_>>().join("\n\n")
    });
    let told: Vec<Text> = [
        ("Your answers", answers),
        ("Your feedback", feedback.unwrap_or_default()),
    ]
    .into_iter()
    .filter(|(_, text)| !text.trim().is_empty())
    .map(|(name, text)| Text {
        name: name.into(),
        text: text.trim().into(),
    })
    .collect();
    let mut mark =
        json!({ "part": ANSWER, "key": trial::first_question(db, task, vars, rows, writer) });
    if !told.is_empty() {
        mark[TOLD] = json!(told);
    }
    Some(mark)
}

/// The rows of a step since its last result.
pub(super) fn visit_of(rows: Vec<StoredNodeResult>, node_id: &str) -> Vec<StoredNodeResult> {
    let mut visit = Vec::new();
    for row in rows.into_iter().filter(|row| row.node_id == node_id) {
        // Stopping a run does not end what its step has done so far.
        if is_terminal_status(&row.status) && row.status != "cancelled" {
            visit.clear();
        } else {
            visit.push(row);
        }
    }
    visit
}

fn part<'a>(rows: &'a [StoredNodeResult], part: &str) -> Option<&'a StoredNodeResult> {
    let mut rows = rows.iter().rev();
    rows.find(|row| second::part_of(&about(row)) == Some(part))
}

/// The steps for which the person has decided: no AI is asked for them any
/// more, so no limit holds them back.
pub(super) fn decided_steps(rows: &[StoredNodeResult], ready: &[String]) -> HashSet<String> {
    let decided = |id: &&String| {
        let mut own = rows.iter().rev().filter(|row| row.node_id == **id);
        let mut own = own.by_ref().filter(|row| row.status != "checked");
        own.next()
            .is_some_and(|row| row.status == crate::questions::ANSWERED)
            && own.next().is_some_and(|row| {
                row.status == crate::questions::ASKING && second::part_of(&about(row)) == Some(ASKS)
            })
    };
    ready.iter().filter(decided).cloned().collect()
}

/// The first AI has answered: let the others check it. `None` when nobody
/// checks this step.
pub(super) async fn after_ai(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> Option<TaskOutcome> {
    second::on(&task.node)?;
    let rows = db.list_node_results(&task.run_id).ok()?;
    part(&visit_of(rows, &task.node.id), ANSWER)?;
    Some(check(db, task, flag).await)
}

/// Go on where the check of an answer stopped, in this run or in the one that
/// this run goes on with. `None`: the first AI has to be asked.
pub(super) async fn go_on(
    db: &Arc<SqliteDb>,
    task: &TaskInput,
    flag: &Arc<AtomicBool>,
) -> Option<TaskOutcome> {
    second::on(&task.node)?;
    let rows = db.list_node_results(&task.run_id).ok()?;
    if part(&visit_of(rows.clone(), &task.node.id), ANSWER).is_none() {
        if task.corrected {
            return None;
        }
        let vars = rehearse::vars_of(db, task).ok()?;
        let before = earlier(db, task);
        let draft = part(&before, ANSWER)?;
        let mark = about(draft);
        let writer = writer_now(db, &task.node, &mark)?;
        let key = trial::first_question(db, task, &vars, &rows, &writer);
        if mark[KEY]["key"] != key {
            return None;
        }
        copy(db, task, draft).ok()?;
    }
    Some(check(db, task, flag).await)
}

/// The AI that wrote an earlier answer, when it would still do this step.
fn writer_now(db: &SqliteDb, node: &Node, answer: &Value) -> Option<String> {
    let own = node.config.agent_profile_id.clone()?;
    let Some(mark) = crate::no_answer::stood_in(answer) else {
        return Some(own);
    };
    let first = db.get_effective_agent_profile(&own).ok().flatten()?;
    let chosen = crate::no_answer::chosen(&first) == Some(mark.by.id.as_str());
    chosen.then_some(mark.by.id)
}

/// The open visit of this step in the run that this one goes on with.
fn earlier(db: &SqliteDb, task: &TaskInput) -> Vec<StoredNodeResult> {
    let source = task.execution.recovered_from.as_deref();
    let rows = source.and_then(|run| db.list_node_results(run).ok());
    visit_of(rows.unwrap_or_default(), &task.node.id)
}

/// Take over what an AI said in an earlier run.
fn copy(db: &SqliteDb, task: &TaskInput, row: &StoredNodeResult) -> crate::db::DbResult<()> {
    let mut mark = about(row);
    if let Some(all) = mark.as_object_mut() {
        for name in ["agentSession", "agentUsage", "agentActivity"] {
            all.remove(name);
        }
    }
    mark["reusedFrom"] = json!({ "runId": row.run_id, "resultId": row.id });
    db.record_node_result(NewNodeResult {
        stdout: &row.stdout,
        stderr: &row.stderr,
        structured_json: &mark.to_string(),
        ..NewNodeResult::simple(
            &task.run_id,
            &task.node.id,
            "checked",
            row.exit_code,
            row.error.as_deref(),
        )
    })?;
    Ok(())
}

/// A sample answer of a dry run: nobody is asked, and its result says so.
pub(super) fn of_sample(db: &SqliteDb, task: &TaskInput, metadata: &mut Value) {
    if let Some(setting) = second::on(&task.node) {
        let (writer, by) = who(db, &task.node, setting, None);
        let opinions = Opinions {
            writer: writer.map(|one| one.name).unwrap_or_default(),
            by,
            ..Opinions::default()
        };
        metadata[KEY] = marked(&opinions, RESULT);
    }
}

fn marked(opinions: &Opinions, part: &str) -> Value {
    let mut mark = json!(opinions);
    mark["part"] = json!(part);
    mark
}

/// The AI that wrote the answer of a step, and those that check it. Another
/// one than the step names can have done it (`second_choice.rs`).
fn who(
    db: &SqliteDb,
    node: &Node,
    setting: &second::SecondOpinion,
    draft: Option<&StoredNodeResult>,
) -> (Option<AgentProfile>, Vec<Checker>) {
    let find = |id: &str| db.get_effective_agent_profile(id).ok().flatten();
    let stood_in = draft.and_then(|draft| crate::no_answer::stood_in(&about(draft)));
    let writer = match &stood_in {
        Some(mark) => find(&mark.by.id),
        None => node.config.agent_profile_id.as_deref().and_then(find),
    };
    let by = second::checkers(setting, writer.as_ref(), find);
    (writer, by)
}

/// Why the check does not go on now.
enum Stop {
    /// A limit is reached. The run waits, and goes on here.
    Limit,
    Cancelled,
    /// The database does not take what an AI said.
    Unsaved,
    /// A test may not ask this AI, and this says why.
    Untested(&'static str),
    Failed(String),
}

impl From<crate::db::DbError> for Stop {
    fn from(error: crate::db::DbError) -> Self {
        Self::Failed(error.to_string())
    }
}

async fn check(db: &Arc<SqliteDb>, task: &TaskInput, flag: &Arc<AtomicBool>) -> TaskOutcome {
    let checked = async { Look::at(db, task, flag)?.through().await };
    match checked.await {
        Ok(outcome) => outcome,
        // The scheduler sees the same limit and lets the run wait.
        Err(Stop::Limit) => TaskOutcome::UsageExhausted,
        Err(Stop::Cancelled) => {
            db.note_node_result(NewNodeResult {
                structured_json: r#"{"notDispatched":true}"#,
                ..NewNodeResult::simple(
                    &task.run_id,
                    &task.node.id,
                    "cancelled",
                    None,
                    Some("Cancelled by user."),
                )
            });
            TaskOutcome::Cancelled
        }
        Err(Stop::Unsaved) => TaskOutcome::Unsaved { done: false },
        Err(Stop::Untested(why)) => rehearse::untested(db, task, why),
        Err(Stop::Failed(problem)) => agent_failure(db, task, &task.node.id, &problem),
    }
}

/// What an AI gets asked.
struct Question {
    /// `None`: it is not there any more.
    ai: Option<AgentProfile>,
    ask: Ask,
    answer: String,
    round: u32,
}

/// What came back.
struct Heard {
    /// Its words, or why there are none.
    said: Result<String, String>,
    /// It saw only a part of the texts.
    cut: bool,
}

/// An answer on its way through the check.
struct Look<'a> {
    db: &'a Arc<SqliteDb>,
    task: &'a TaskInput,
    flag: &'a Arc<AtomicBool>,
    setting: &'a second::SecondOpinion,
    workflow: Workflow,
    visit: Vec<StoredNodeResult>,
    draft: StoredNodeResult,
    writer: Option<AgentProfile>,
    judge: Option<checking::Judge>,
    task_text: String,
    /// The rules of the workflow that came before the task.
    rules: String,
    texts: Vec<Text>,
    /// The first AI could look at more than these texts.
    saw_more: bool,
}

impl<'a> Look<'a> {
    fn at(
        db: &'a Arc<SqliteDb>,
        task: &'a TaskInput,
        flag: &'a Arc<AtomicBool>,
    ) -> Result<Self, Stop> {
        let gone = || Stop::Failed("The answer to check is not there any more.".into());
        let setting = second::on(&task.node).ok_or_else(gone)?;
        let workflow = db.get_run_workflow(&task.run_id)?.ok_or_else(gone)?;
        let rows = db.list_node_results(&task.run_id)?;
        let visit = visit_of(rows.clone(), &task.node.id);
        let draft = part(&visit, ANSWER).cloned().ok_or_else(gone)?;
        let vars = rehearse::vars_of(db, task).map_err(Stop::Failed)?;
        let mark = about(&draft);
        let told: Vec<Text> = serde_json::from_value(mark[KEY][TOLD].clone()).unwrap_or_default();
        let worked = asking::worked_from(
            &workflow,
            &task.node,
            &vars,
            &rows,
            task.execution.memory.as_ref(),
            told,
        );
        let rules = task.origins.rules_of(&task.node).map(|rules| {
            let mut vars = vars.clone();
            task.origins.mark(&mut vars);
            render_prompt(rules, &vars).0
        });
        let writer = who(db, &task.node, setting, Some(&draft)).0;
        let tools = writer.as_ref().is_some_and(|writer| {
            crate::private_mode::provider(writer).opens_files
                || writer.connection.as_ref().is_some_and(|one| {
                    one.web
                        || one.is_elsewhere()
                        || !one.apps.is_empty()
                        || !one.servers.is_empty()
                        || one.files != crate::direct::FileAccess::None
                })
        });
        Ok(Self {
            db,
            task,
            flag,
            setting,
            workflow,
            visit,
            judge: checking::Judge::of(&task.node, vars, &task.origins),
            saw_more: tools || mark["agentSession"]["reused"] == true,
            draft,
            writer,
            task_text: worked.task,
            rules: rules.unwrap_or_default(),
            texts: worked.texts,
        })
    }

    /// Where a quote may come from.
    fn quotable(&self) -> Vec<Text> {
        let task = Text {
            name: second::TASK.into(),
            text: self.task_text.clone(),
        };
        let rules = Text {
            name: second::RULES.into(),
            text: self.rules.clone(),
        };
        let own = [task, rules].into_iter();
        let own = own.filter(|text| !text.text.is_empty());
        self.texts.iter().cloned().chain(own).collect()
    }

    async fn through(&self) -> Result<TaskOutcome, Stop> {
        if let Some(outcome) = self.after_the_person()? {
            return Ok(outcome);
        }
        let (writer, by) = who(self.db, &self.task.node, self.setting, Some(&self.draft));
        let own = writer.as_ref().map(|one| one.id.clone());
        let mut opinions = Opinions {
            writer: writer.map(|one| one.name).unwrap_or_default(),
            by,
            files: self.changed_files().await,
            ..Opinions::default()
        };
        let mut answer = self.draft.stdout.clone();
        let texts = self.quotable();
        // Each for itself: nobody hears what another one said.
        // The second choice of the first AI can be one of them.
        for one in &mut opinions.by {
            if own.as_ref() == Some(&one.id) {
                one.state = State::NoAnswer;
                one.problem = "It wrote this answer itself, so it does not check it.".into();
            }
        }
        let mut others: Vec<_> = (opinions.by.iter_mut())
            .filter(|one| own.as_ref() != Some(&one.id))
            .collect();
        let first = (others.iter())
            .map(|one| Question {
                ai: self.ai(&one.id),
                ask: Ask::First,
                answer: answer.clone(),
                round: 0,
            })
            .collect();
        for (one, heard) in others.iter_mut().zip(self.ask(first).await?) {
            match heard
                .said
                .as_deref()
                .map(|said| second::read_opinion(said, false))
            {
                Err(problem) => {
                    one.state = State::NoAnswer;
                    one.problem = problem.to_string();
                }
                Ok(None) => one.state = State::WrongForm,
                Ok(Some(raw)) => {
                    let points = second::test(&one.id, raw, &answer, &texts);
                    one.state = second::state_of(&points, heard.cut);
                    opinions.points.extend(points);
                }
            }
        }
        for round in 1..=self.setting.rounds() {
            let open: Vec<usize> = (0..opinions.points.len())
                .filter(|at| opinions.points[*at].is_open())
                .collect();
            if open.is_empty() || !self.may_reply(&mut opinions) {
                break;
            }
            if !self
                .investigate(round, &open, &mut opinions, &mut answer, &texts)
                .await?
            {
                break;
            }
        }
        self.close(opinions, &answer)
    }

    fn ai(&self, id: &str) -> Option<AgentProfile> {
        self.db.get_effective_agent_profile(id).ok().flatten()
    }

    /// Whether the first AI can be asked about a disagreement. A step that
    /// sends or changes something would do it again, and new words for files
    /// that stay as they are would not be true.
    fn may_reply(&self, opinions: &mut Opinions) -> bool {
        let why = if sending::kind_of(&self.task.node).is_some() {
            "This step sends or changes something by itself, so its AI was not asked again."
        } else if opinions.files {
            "This step changed files, so its AI was not asked for another answer."
        } else if (self.writer.clone())
            .and_then(crate::rehearsal::answering_profile)
            .is_none()
        {
            "Orchevia cannot hold the AI of this step to only answering, so it was not asked again."
        } else {
            return true;
        };
        opinions.not_used = why.into();
        false
    }

    /// Whether the step changed files, by its own report or by what the disk
    /// says.
    async fn changed_files(&self) -> bool {
        let files = &about(&self.draft)["agentDigest"]["files"];
        if files.as_array().is_some_and(|files| !files.is_empty()) {
            return true;
        }
        let (db, step) = (Arc::clone(self.db), self.task.node.id.clone());
        // An answer that was taken over belongs to the run that it came from.
        let from = about(&self.draft)["reusedFrom"]["runId"].clone();
        let run = from.as_str().unwrap_or(&self.task.run_id).to_string();
        let look = move || crate::undo::changed_by(&db, &run, &step);
        tokio::task::spawn_blocking(look).await.unwrap_or(false)
    }

    /// Give the disagreements to the first AI, and what it says to those who
    /// disagree. `false`: another round would not change anything.
    async fn investigate(
        &self,
        round: u32,
        open: &[usize],
        opinions: &mut Opinions,
        answer: &mut String,
        texts: &[Text],
    ) -> Result<bool, Stop> {
        let points = |opinions: &Opinions, which: &[usize]| -> Vec<Point> {
            which
                .iter()
                .map(|at| opinions.points[*at].clone())
                .collect()
        };
        let question = Question {
            ai: self.writer.clone(),
            ask: Ask::Reply(points(opinions, open)),
            answer: answer.clone(),
            round,
        };
        let heard = self.ask(vec![question]).await?.pop();
        let Some(Heard { said, cut }) = heard else {
            return Ok(false);
        };
        let read = match &said {
            Err(problem) => {
                opinions.not_used = format!("The first AI did not answer. {problem}");
                return Ok(false);
            }
            Ok(_) if cut => {
                opinions.not_used =
                    "The texts are too long to show the first AI all of them again.".into();
                return Ok(false);
            }
            Ok(said) => second::read_reply(said),
        };
        let Some((mut replies, new)) = read else {
            opinions.not_used = "The first AI answered in the wrong form.".into();
            return Ok(false);
        };
        let new = new.filter(|new| new.trim() != answer.trim());
        let broken = match (&self.judge, &new) {
            (Some(judge), Some(new)) => judge.broken(new),
            _ => Vec::new(),
        };
        match new {
            Some(new) if broken.is_empty() => {
                *answer = new;
                opinions.corrected = true;
            }
            unused => {
                // Without a new answer nothing is corrected, whatever it says.
                replies.retain(|reply| reply.does == Does::Defends);
                opinions.not_used = match unused {
                    Some(_) => format!(
                        "The correction was not used. {}",
                        crate::checks::stopped(&broken)
                    ),
                    None => String::new(),
                };
            }
        }
        let again = second::replied(&mut opinions.points, open, &replies, texts);
        // Each of them only gets its own points.
        let mut asked: Vec<(Vec<usize>, Question)> = Vec::new();
        for one in &opinions.by {
            let own: Vec<usize> = (again.iter().copied())
                .filter(|at| opinions.points[*at].by == one.id)
                .collect();
            if own.is_empty() {
                continue;
            }
            let question = Question {
                ai: self.ai(&one.id),
                ask: Ask::Again(points(opinions, &own)),
                answer: answer.clone(),
                round,
            };
            asked.push((own, question));
        }
        if asked.is_empty() {
            return Ok(false);
        }
        let (own, questions): (Vec<_>, Vec<_>) = asked.into_iter().unzip();
        for (own, heard) in own.iter().zip(self.ask(questions).await?) {
            let read = heard.said.ok();
            // Who saw only a part cannot take a disagreement back.
            let read = read.filter(|_| !heard.cut);
            if let Some(raw) = read.and_then(|said| second::read_opinion(&said, true)) {
                second::looked_again(&mut opinions.points, own, raw, answer, texts);
            }
        }
        Ok(true)
    }

    /// Nobody can be asked any more, or nothing is open.
    fn close(&self, mut opinions: Opinions, answer: &str) -> Result<TaskOutcome, Stop> {
        if opinions.open().is_empty() {
            opinions.not_used.clear();
            return self.result(&opinions, answer, None);
        }
        match self.setting.when_open() {
            WhenOpen::GoOn => self.result(&opinions, answer, None),
            WhenOpen::Fail => {
                let why = second::stopped(&opinions);
                self.result(&opinions, answer, Some(&why))
            }
            WhenOpen::Ask if self.task.execution.trial.is_some() => Ok(rehearse::untested(
                self.db,
                self.task,
                "The AIs do not agree about its answer, and a test does not ask you.",
            )),
            WhenOpen::Ask => {
                let choices = second::choices(&opinions, answer);
                let mut mark = marked(&opinions, ASKS);
                mark["choices"] = json!(choices);
                let row = json!({
                    "questions": second::question(&opinions, &choices),
                    "notDispatched": true,
                    KEY: mark,
                });
                self.db.note_node_result(NewNodeResult {
                    stdout: answer,
                    structured_json: &row.to_string(),
                    ..NewNodeResult::simple(
                        &self.task.run_id,
                        &self.task.node.id,
                        crate::questions::ASKING,
                        Some(0),
                        None,
                    )
                });
                Ok(TaskOutcome::Asking)
            }
        }
    }

    /// The person was asked about this answer: do what they decided.
    fn after_the_person(&self) -> Result<Option<TaskOutcome>, Stop> {
        let Some(asked) = part(&self.visit, ASKS) else {
            return Ok(None);
        };
        let later = self.visit.iter().filter(|row| row.id > asked.id);
        let answers = later.rev().find_map(crate::questions::answers_of);
        let Some(answers) = answers else {
            return Ok(Some(TaskOutcome::Asking));
        };
        let mark = about(asked);
        let choices: Vec<second::Choice> =
            serde_json::from_value(mark[KEY]["choices"].clone()).unwrap_or_default();
        let unread = || Stop::Failed("Your decision could not be read.".into());
        let mut opinions = second::opinions_in(&mark).ok_or_else(unread)?;
        let (decided, answer) = second::decided(&choices, &answers).ok_or_else(unread)?;
        opinions.decided = Some(decided);
        let outcome = match answer {
            Some(answer) => self.result(&opinions, &answer, None),
            None => {
                self.result(&opinions, &asked.stdout, Some(second::YOU_STOPPED))?;
                // Not a failure that the run has a way for: nothing goes on.
                Ok(TaskOutcome::StoppedHere)
            }
        };
        outcome.map(Some)
    }

    /// The one row that counts as the result of the step.
    fn result(
        &self,
        opinions: &Opinions,
        answer: &str,
        problem: Option<&str>,
    ) -> Result<TaskOutcome, Stop> {
        let mut mark = about(&self.draft);
        if let Some(all) = mark.as_object_mut() {
            // Each question has a row of its own with these.
            for name in [
                "agentActivity",
                "agentUsage",
                "reusedFrom",
                "severity",
                crate::private_mode::TOLD,
            ] {
                all.remove(name);
            }
        }
        mark[KEY] = marked(opinions, RESULT);
        mark["notDispatched"] = json!(true);
        if let Some(severity) = crate::review::reported_severity(answer) {
            mark["severity"] = json!(severity);
        }
        if let Some(judge) = self.judge.as_ref().filter(|_| answer != self.draft.stdout) {
            // Only the person can go on with words that break a rule of theirs.
            judge.accept(answer, &mut mark);
        }
        let status = if problem.is_some() {
            "failed"
        } else {
            "succeeded"
        };
        self.db.note_node_result(NewNodeResult {
            stdout: answer,
            structured_json: &mark.to_string(),
            ..NewNodeResult::simple(
                &self.task.run_id,
                &self.task.node.id,
                status,
                Some(0),
                problem,
            )
        });
        Ok(match problem {
            Some(_) => TaskOutcome::Failed,
            None => TaskOutcome::Succeeded,
        })
    }

    /// Ask these AIs at the same time, except for what they said before.
    async fn ask(&self, questions: Vec<Question>) -> Result<Vec<Heard>, Stop> {
        let privacy = self.task.privacy(self.db);
        let language = self.task.language(self.db);
        let mut rules = crate::checks::section(&crate::checks::on(&self.task.node));
        if !self.rules.is_empty() {
            // A corrected answer keeps to them too.
            rules = format!("\n\n## {}\n\n{}\n{rules}", second::RULES, self.rules);
        }
        let earlier = earlier(self.db, self.task);
        let mut heard: Vec<Option<Heard>> = Vec::new();
        let mut calls = Vec::new();
        for (at, question) in questions.into_iter().enumerate() {
            heard.push(None);
            let nothing = |why: &str| Heard {
                said: Err(why.into()),
                cut: false,
            };
            let Some(ai) = question.ai else {
                heard[at] = Some(nothing("This AI is not there any more."));
                continue;
            };
            let part = match question.ask {
                Ask::Reply(_) => REPLY,
                _ => OPINION,
            };
            let parts = second::Parts {
                task: self.task_text.clone(),
                texts: self.texts.clone(),
                answer: question.answer,
                ask: question.ask,
                rules: rules.clone(),
                saw_more: self.saw_more,
                language,
                had_rules: !self.rules.is_empty(),
            };
            let Some(profile) = crate::rehearsal::answering_profile(ai.clone()) else {
                heard[at] = Some(nothing(second::NEEDS_A_READER));
                continue;
            };
            let (open, cut) =
                asking::opinion_question(parts.clone(), None).map_err(Stop::Failed)?;
            let key = name_of(&ai, &open);
            let known = |rows: &[StoredNodeResult], any: bool| {
                let mut rows = rows.iter().rev();
                rows.find(|row| {
                    let over = row.exit_code.is_some_and(|code| any || code == 0)
                        && (any || row.error.is_none());
                    over && about(row)[KEY]["key"] == key
                })
                .cloned()
            };
            // An answer of this visit counts whatever it was. After a failed
            // run only a good one does.
            if let Some(row) = known(&self.visit, true) {
                heard[at] = Some(Heard {
                    said: said_in(&row),
                    cut,
                });
                continue;
            }
            if let Some(row) = known(&earlier, false) {
                copy(self.db, self.task, &row)?;
                heard[at] = Some(Heard {
                    said: said_in(&row),
                    cut,
                });
                continue;
            }
            let own = trial::mark_of(&ai);
            if let Some(why) = trial::another_ai(self.task, &ai.id, &own) {
                return Err(Stop::Untested(why));
            }
            // The run can have waited for days, and an AI can be another one now,
            // also the one that wrote the answer.
            if let Some(conflict) =
                crate::private_mode::strict::checker_conflict(&privacy, &profile)
            {
                let writes = format!(
                    "'{}' may not get the texts of this step any more.",
                    profile.name
                );
                heard[at] = Some(nothing(match part {
                    REPLY => &writes,
                    _ => &conflict.problem,
                }));
                continue;
            }
            let to = asking::Addressee::of(self.db, &self.task.run_id, privacy.clone(), &profile)
                .map_err(Stop::Failed)?;
            let text = match &to.veil {
                None => open,
                Some(veil) => {
                    let hidden = asking::opinion_question(parts, Some(veil));
                    hidden.map_err(Stop::Failed)?.0
                }
            };
            let mark = json!({
                "part": part,
                "by": ai.id,
                "name": ai.name,
                trial::AI: own,
                "round": question.round,
                "key": key,
            });
            calls.push((
                at,
                cut,
                Call {
                    profile,
                    to,
                    text,
                    mark,
                },
            ));
        }
        if !calls.is_empty() {
            if self.flag.load(Ordering::SeqCst) {
                return Err(Stop::Cancelled);
            }
            if limit_reached(self.db, &self.task.run_id)? {
                return Err(Stop::Limit);
            }
            let mut set = JoinSet::new();
            for (at, cut, call) in calls {
                let line = Line {
                    db: Arc::clone(self.db),
                    run_id: self.task.run_id.clone(),
                    node_id: self.task.node.id.clone(),
                    steps: (self.workflow.nodes.iter())
                        .filter(|node| node.kind == NodeKind::Agent)
                        .map(|node| node.id.clone())
                        .collect(),
                    most: (self.task.execution.resolved_limits.max_agent_attempts)
                        .unwrap_or(u32::MAX),
                    flag: Arc::clone(self.flag),
                };
                set.spawn(async move { (at, cut, line.ask(call).await) });
            }
            let mut stop = None;
            while let Some(done) = set.join_next().await {
                match done {
                    Ok((at, cut, Ok(said))) => heard[at] = Some(Heard { said, cut }),
                    Ok((_, _, Err(why))) => stop = Some(why),
                    Err(error) => stop = Some(Stop::Failed(error.to_string())),
                }
            }
            if self.flag.load(Ordering::SeqCst) {
                stop = Some(Stop::Cancelled);
            }
            if let Some(stop) = stop {
                return Err(stop);
            }
        }
        Ok(heard.into_iter().flatten().collect())
    }
}

/// Whether the run has spent what it may, with the runs below it.
pub(super) fn limit_reached(db: &SqliteDb, run_id: &str) -> crate::db::DbResult<bool> {
    let (Some(run), Some(workflow)) = (db.get_run(run_id)?, db.get_run_workflow(run_id)?) else {
        return Ok(false);
    };
    let execution = run.execution;
    let rows = db.list_node_results(run_id)?;
    let below = crate::nested::Tick::read(db, &workflow, run_id, &rows)?;
    let limits = below.limits.as_ref().unwrap_or(&execution.resolved_limits);
    let limit = limits.spend_limit_usd.or(execution.options.spend_limit_usd);
    let spent = run_controls::reported_spend(&workflow, &rows, false).reported_usd;
    Ok(limit.is_some_and(|limit| spent + below.spent_usd >= limit))
}

/// The same question to the same AI has the same name.
fn name_of(ai: &AgentProfile, question: &str) -> String {
    let mut who = json!(ai);
    if let Some(all) = who.as_object_mut() {
        for name in [
            "name",
            "bestFor",
            "role",
            "defaultTimeoutSecs",
            "secondChoice",
        ] {
            all.remove(name);
        }
    }
    let mut hash = Sha256::new();
    hash.update(who.to_string().as_bytes());
    hash.update([0]);
    hash.update(question.as_bytes());
    (hash.finalize()[..16].iter())
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// What an AI said in this row, or why it said nothing.
fn said_in(row: &StoredNodeResult) -> Result<String, String> {
    let Some(error) = row.error.as_deref() else {
        return Ok(row.stdout.clone());
    };
    if about(row)["processTimeout"] == true {
        return Err("It did not answer in time.".into());
    }
    // The program says more than its number.
    let general = crate::agent_output::NOT_COMPLETED;
    let mut lines = row.stderr.lines().map(str::trim).rev();
    let line = lines.find(|line| !line.is_empty() && *line != general);
    let line = line.unwrap_or(match error {
        error if error == general => "It stopped before its answer was complete.",
        error => error,
    });
    Err(line.chars().take(300).collect())
}

/// One question on its way to an AI.
struct Call {
    profile: AgentProfile,
    to: asking::Addressee,
    text: String,
    mark: Value,
}

/// Everything that a question needs from its run.
struct Line {
    db: Arc<SqliteDb>,
    run_id: String,
    node_id: String,
    steps: HashSet<String>,
    most: u32,
    flag: Arc<AtomicBool>,
}

impl Line {
    async fn ask(self, call: Call) -> Result<Result<String, String>, Stop> {
        let Call {
            profile,
            to,
            text,
            mark,
        } = call;
        let db = &self.db;
        let program = profile.effective_executable();
        if !is_executable_available(&program) {
            return Ok(Err(format!("It needs '{program}', which was not found.")));
        }
        if let Some(problem) = crate::direct::missing(db, &profile) {
            return Ok(Err(problem));
        }
        let folder = Empty::new().map_err(|error| Stop::Failed(error.to_string()))?;
        let place = folder.0.to_string_lossy().into_owned();
        crate::codex_options::look(&profile, Some(&place)).await;
        let spec = build_agent_command(&profile, &text, Some(&place)).map_err(Stop::Failed)?;
        let (decode, output_note) = match structured_output(&profile) {
            StructuredOutput::Supported => (Some(profile.adapter), None),
            StructuredOutput::Unsupported => (None, None),
            StructuredOutput::Conflict(note) => (None, Some(note)),
        };
        let key = mark["key"].clone();
        let outcome = run_with_retries(RetryRequest {
            db,
            run_id: &self.run_id,
            node_id: &self.node_id,
            executable: &spec.executable,
            args: &spec.args,
            working_dir: spec.working_dir.as_deref(),
            timeout: Duration::from_secs(profile.default_timeout_secs.clamp(1, MAX_TIMEOUT_SECS)),
            retry: None,
            agent: None,
            stdin: spec.stdin.as_deref(),
            decode,
            output_note: output_note.as_deref(),
            command: None,
            extend_on_output: false,
            flag: &self.flag,
            usage: Some(UsageGate {
                agent_node_ids: self.steps.clone(),
                max_attempts: self.most,
            }),
            agent_meta: Some(&profile),
            policy: None,
            extra_meta: None,
            second: false,
            check: Some(Mark {
                key: KEY,
                value: mark,
            }),
            draft: None,
            questions: None,
            judge: None,
            asks: Some((&to, &text)),
            may_start_again: None,
        })
        .await;
        match outcome {
            TaskOutcome::UsageExhausted => return Err(Stop::Limit),
            TaskOutcome::Cancelled => return Err(Stop::Cancelled),
            TaskOutcome::Unsaved { .. } => return Err(Stop::Unsaved),
            _ => {}
        }
        let rows = db.list_node_results(&self.run_id)?;
        let mut rows = rows.iter().rev();
        let row = rows.find(|row| row.node_id == self.node_id && about(row)[KEY]["key"] == key);
        Ok(row.map_or_else(|| Err("It did not answer.".into()), said_in))
    }
}

/// An empty folder that is gone afterwards.
struct Empty(PathBuf);

impl Empty {
    fn new() -> std::io::Result<Self> {
        let name = format!("orchevia-opinion-{}", uuid::Uuid::new_v4().simple());
        let folder = std::env::temp_dir().join(name);
        std::fs::create_dir(&folder)?;
        Ok(Self(folder))
    }
}

impl Drop for Empty {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// What the next question in the same conversation is told, when the run went
/// on with other words than those that the AI remembers.
pub(super) fn since_then(row: &StoredNodeResult, mark: &Value) -> Option<String> {
    let opinions = second::opinions_in(mark).filter(Opinions::changed)?;
    let who = match opinions.decided {
        Some(Decided {
            chosen: Chosen::Take | Chosen::Own,
            ..
        }) => "The person",
        _ => "A check",
    };
    let answer = crate::outside::marked(&row.stdout, crate::outside::Outside::Text);
    Some(format!(
        "\n\n---\n{who} changed your last answer. This is the one that counts now:\n{answer}"
    ))
}
