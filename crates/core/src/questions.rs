//! Questions an AI step asks the person running it (v0.5.3).
//!
//! Headless CLIs cannot stop and ask. Claude Code has no AskUserQuestion tool
//! in print mode, so a skill or plugin that interviews the user falls back to
//! questions in plain text, and the step "succeeds" with nothing done. A step
//! with `askQuestions` gets [`protocol_section`] in its prompt: it ends its
//! reply with one ```` ```orchevia-questions ```` block. The engine records
//! that attempt as [`ASKING`]; once nothing else can run, the run pauses; the
//! person answers in Runs ([`ANSWERED`] row); and the step runs again with the
//! questions and answers in its prompt ([`history_section`]).
//!
//! Mirrored by `src/lib/questions.ts`; `src/test/questions-parity.json` pins
//! the parsing and prompt text on both sides.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use crate::db::StoredNodeResult;

/// The fence info string that marks a questions block.
pub const QUESTIONS_FENCE: &str = "orchevia-questions";
/// A step attempt that ended by asking: not a result, the visit goes on.
pub const ASKING: &str = "asking";
/// The person's answers to the asking row before it (not an attempt).
pub const ANSWERED: &str = "answered";
/// A feedback check's row on its step: it leaves the step's questions open.
pub const FEEDBACK_CHECK: &str = "checked";

/// Question rounds a step may ask when it sets none.
pub const DEFAULT_ROUNDS: u32 = 3;
/// The most question rounds a step may set.
pub const MAX_ROUNDS: u32 = 10;
/// Questions kept from one block.
pub const MAX_QUESTIONS: usize = 12;
/// Options kept for one question.
pub const MAX_OPTIONS: usize = 8;
pub const MAX_QUESTION_CHARS: usize = 1000;
pub const MAX_HEADER_CHARS: usize = 40;
pub const MAX_LABEL_CHARS: usize = 200;
pub const MAX_DESCRIPTION_CHARS: usize = 500;
pub const MAX_ID_CHARS: usize = 40;
/// The longest typed answer.
pub const MAX_ANSWER_CHARS: usize = 4000;
/// How much of the reply before the block the next round's prompt repeats.
pub const MAX_INTRO_CHARS: usize = 4000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionOption {
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: String,
    /// A short label (a chip in the answer form).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub header: String,
    pub question: String,
    /// Choices to pick from; the person can always type an answer instead.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<QuestionOption>,
    /// More than one option may be picked.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub multi_select: bool,
}

/// What an asking attempt records under `questions` in its row metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionRound {
    /// 1-based round within the step's visit.
    pub round: u32,
    /// The reply before the block (what the step said while asking).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub intro: String,
    pub items: Vec<Question>,
}

/// The person's answer to one question. No choice and no text means "decide
/// yourself".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
}

impl Answer {
    pub fn is_skipped(&self) -> bool {
        self.choices.is_empty() && self.text.trim().is_empty()
    }
}

/// One round of a visit: what was asked, and the answers once they came.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AskedRound {
    pub result_id: i64,
    pub round: QuestionRound,
    pub answers: Option<Vec<Answer>>,
}

/// Whether a row is part of a question exchange rather than a step result.
pub fn is_question_row(status: &str) -> bool {
    status == ASKING || status == ANSWERED
}

/// The rounds a step may ask: its setting, else [`DEFAULT_ROUNDS`].
pub fn allowed_rounds(max_question_rounds: Option<u32>) -> u32 {
    max_question_rounds
        .unwrap_or(DEFAULT_ROUNDS)
        .clamp(1, MAX_ROUNDS)
}

/// Text kept to `max` characters, without control characters (line breaks
/// only where `multiline`).
fn clean(text: &str, max: usize, multiline: bool) -> String {
    let kept: String = text
        .chars()
        .filter(|c| !c.is_control() || (multiline && (*c == '\n' || *c == '\t')))
        .map(|c| if c == '\t' { ' ' } else { c })
        .collect();
    let trimmed = kept.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut cut: String = trimmed.chars().take(max.saturating_sub(1)).collect();
        cut = cut.trim_end().to_string();
        cut.push('…');
        cut
    }
}

/// A stable id: letters, digits, `-` and `_`, else `q<n>`.
fn clean_id(raw: Option<&str>, index: usize) -> String {
    let id: String = raw
        .unwrap_or("")
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .take(MAX_ID_CHARS)
        .collect();
    let id = id.trim_matches('-').to_string();
    if id.is_empty() {
        format!("q{}", index + 1)
    } else {
        id
    }
}

fn str_field<'a>(value: &'a serde_json::Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(|v| v.as_str()))
}

fn question_from_value(value: &serde_json::Value, index: usize) -> Option<Question> {
    if let Some(text) = value.as_str() {
        let question = clean(text, MAX_QUESTION_CHARS, true);
        return (!question.is_empty()).then(|| Question {
            id: format!("q{}", index + 1),
            header: String::new(),
            question,
            options: Vec::new(),
            multi_select: false,
        });
    }
    let question = clean(
        str_field(value, &["question", "text", "prompt"])?,
        MAX_QUESTION_CHARS,
        true,
    );
    if question.is_empty() {
        return None;
    }
    let mut seen = HashSet::new();
    let options = value
        .get("options")
        .or_else(|| value.get("choices"))
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let (label, description) = match item.as_str() {
                        Some(label) => (label, ""),
                        None => (
                            str_field(item, &["label", "value", "title"])?,
                            str_field(item, &["description", "detail"]).unwrap_or(""),
                        ),
                    };
                    let label = clean(label, MAX_LABEL_CHARS, false);
                    (!label.is_empty() && seen.insert(label.to_lowercase())).then(|| {
                        QuestionOption {
                            label,
                            description: clean(description, MAX_DESCRIPTION_CHARS, true),
                        }
                    })
                })
                .take(MAX_OPTIONS)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let multi_select = ["multiSelect", "multiselect", "multiple", "multi_select"]
        .iter()
        .any(|key| value.get(*key).and_then(|v| v.as_bool()) == Some(true));
    Some(Question {
        id: clean_id(str_field(value, &["id", "key", "name"]), index),
        header: clean(
            str_field(value, &["header", "title", "topic"]).unwrap_or(""),
            MAX_HEADER_CHARS,
            false,
        ),
        question,
        multi_select: multi_select && options.len() > 1,
        options,
    })
}

/// One question per line, for a block that is not JSON: list markers and
/// numbering are dropped.
fn questions_from_lines(body: &str) -> Vec<serde_json::Value> {
    body.lines()
        .map(|line| {
            let line = line.trim();
            let line = line.trim_start_matches(['-', '*', '•']).trim_start();
            let digits = line.chars().take_while(char::is_ascii_digit).count();
            let rest = &line[digits..];
            let line = if digits > 0 && (rest.starts_with('.') || rest.starts_with(')')) {
                rest[1..].trim_start()
            } else {
                line
            };
            line.to_string()
        })
        .filter(|line| !line.is_empty())
        .map(serde_json::Value::String)
        .collect()
}

/// The questions in a block body: `{"questions": [...]}`, a bare array, or
/// one question per line.
fn questions_from_body(body: &str) -> Vec<Question> {
    let items = match serde_json::from_str::<serde_json::Value>(body.trim()) {
        Ok(serde_json::Value::Array(items)) => items,
        Ok(value @ serde_json::Value::Object(_)) => match value.get("questions") {
            Some(serde_json::Value::Array(items)) => items.clone(),
            _ => vec![value],
        },
        _ => questions_from_lines(body),
    };
    let mut ids = HashSet::new();
    items
        .iter()
        .enumerate()
        .filter_map(|(index, item)| question_from_value(item, index))
        .take(MAX_QUESTIONS)
        .map(|mut question| {
            let base = question.id.clone();
            let mut n = 2;
            while !ids.insert(question.id.clone()) {
                question.id = format!("{base}-{n}");
                n += 1;
            }
            question
        })
        .collect()
}

/// The last questions block in a step's reply, with the text before it.
/// `None` when there is no block or it holds no question.
pub fn parse_questions(reply: &str) -> Option<(String, Vec<Question>)> {
    let lines: Vec<&str> = reply.lines().collect();
    let mut found = None;
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index].trim();
        let opens = line
            .strip_prefix("```")
            .is_some_and(|info| info.trim().eq_ignore_ascii_case(QUESTIONS_FENCE));
        if opens {
            let close = (index + 1..lines.len())
                .find(|j| lines[*j].trim() == "```")
                .unwrap_or(lines.len());
            found = Some((index, close));
            index = close;
        }
        index += 1;
    }
    let (open, close) = found?;
    let questions = questions_from_body(&lines[open + 1..close].join("\n"));
    if questions.is_empty() {
        return None;
    }
    let intro = clean(&lines[..open].join("\n"), MAX_INTRO_CHARS, true);
    Some((intro, questions))
}

/// Check and tidy the person's answers to `questions`: known ids once each,
/// choices from the question's options (one unless it allows more), typed
/// text within [`MAX_ANSWER_CHARS`]. Returned in question order; a question
/// left out is answered "decide yourself".
pub fn validate_answers(questions: &[Question], answers: &[Answer]) -> Result<Vec<Answer>, String> {
    let mut seen = HashSet::new();
    for answer in answers {
        let Some(question) = questions.iter().find(|q| q.id == answer.id) else {
            return Err(format!("There is no question '{}' to answer.", answer.id));
        };
        if !seen.insert(answer.id.as_str()) {
            return Err(format!("Question '{}' is answered twice.", answer.id));
        }
        if answer.text.chars().count() > MAX_ANSWER_CHARS {
            return Err(format!(
                "Answers must be at most {MAX_ANSWER_CHARS} characters."
            ));
        }
        if !question.multi_select && answer.choices.len() > 1 {
            return Err(format!(
                "'{}' takes one choice.",
                if question.header.is_empty() {
                    &question.question
                } else {
                    &question.header
                }
            ));
        }
        for choice in &answer.choices {
            if !question.options.iter().any(|o| &o.label == choice) {
                return Err(format!("'{choice}' is not one of the choices."));
            }
        }
    }
    Ok(questions
        .iter()
        .map(|question| {
            let given = answers.iter().find(|a| a.id == question.id);
            let mut choices: Vec<String> = Vec::new();
            for choice in given.map(|a| a.choices.as_slice()).unwrap_or_default() {
                if !choices.contains(choice) {
                    choices.push(choice.clone());
                }
            }
            Answer {
                id: question.id.clone(),
                choices,
                text: given
                    .map(|a| clean(&a.text, MAX_ANSWER_CHARS, true))
                    .unwrap_or_default(),
            }
        })
        .collect())
}

/// Steps whose latest row is an unanswered question: they wait for the
/// person and are not ready to run.
pub fn open_questions(rows: &[StoredNodeResult]) -> HashSet<String> {
    let mut latest: std::collections::HashMap<&str, &str> = std::collections::HashMap::new();
    // A feedback check on the step (`checked`) neither answers nor replaces
    // its questions.
    for row in rows.iter().filter(|r| r.status != FEEDBACK_CHECK) {
        latest.insert(&row.node_id, &row.status);
    }
    latest
        .into_iter()
        .filter(|(_, status)| *status == ASKING)
        .map(|(id, _)| id.to_string())
        .collect()
}

/// A row's question round, from its metadata.
pub fn round_of(row: &StoredNodeResult) -> Option<QuestionRound> {
    let value: serde_json::Value = serde_json::from_str(&row.structured_json).ok()?;
    serde_json::from_value(value.get("questions")?.clone()).ok()
}

/// Whether a row asks the person about opinions that do not agree.
pub(crate) fn is_second_opinion(row: &StoredNodeResult) -> bool {
    serde_json::from_str::<serde_json::Value>(&row.structured_json)
        .is_ok_and(|value| value.get(crate::second_opinion::KEY).is_some())
}

/// A row's answers, from its metadata.
pub fn answers_of(row: &StoredNodeResult) -> Option<Vec<Answer>> {
    let value: serde_json::Value = serde_json::from_str(&row.structured_json).ok()?;
    serde_json::from_value(value.get("answers")?.clone()).ok()
}

/// The question rounds of `node_id`'s current visit, in order: everything
/// after its last result row.
pub fn visit_history(rows: &[StoredNodeResult], node_id: &str) -> Vec<AskedRound> {
    let mut history: Vec<AskedRound> = Vec::new();
    // A question about a second opinion is one of Orchevia, not of the step.
    let mut theirs = false;
    for row in rows.iter().filter(|r| r.node_id == node_id) {
        match row.status.as_str() {
            ASKING => {
                theirs = is_second_opinion(row);
                if let Some(round) = round_of(row).filter(|_| !theirs) {
                    history.push(AskedRound {
                        result_id: row.id,
                        round,
                        answers: None,
                    });
                }
            }
            ANSWERED => {
                if let Some(last) = history.last_mut().filter(|_| !theirs) {
                    last.answers = Some(answers_of(row).unwrap_or_default());
                }
            }
            "succeeded" | "failed" | "skipped" | "cancelled" | "approved" | "rejected" => {
                history.clear();
            }
            _ => {}
        }
    }
    history
}

/// What the step is told about asking (while it may ask) or not asking (once
/// its rounds are used up).
pub fn protocol_section(asked: u32, allowed: u32) -> String {
    if asked >= allowed {
        return "\n\n---\nQuestions: you have asked all the questions this step allows. Do not ask more and do not wait for answers: decide anything still open yourself, say briefly what you assumed, and do the work.".to_string();
    }
    format!(
        "\n\n---\nQuestions for the person running this step (round {} of {allowed}):\n\
If you need something only the person can tell you (a choice, a preference, a fact you cannot find), ask instead of guessing. This includes the questions a skill or plugin would ask: this run cannot show AskUserQuestion or any interactive prompt, so ask here. Ask everything you need at once, then stop without starting the work. End your reply with exactly one block like this:\n\
```{QUESTIONS_FENCE}\n\
{{\"questions\":[{{\"id\":\"audience\",\"header\":\"Audience\",\"question\":\"Who will read this?\",\"options\":[{{\"label\":\"Developers\",\"description\":\"Technical detail is welcome\"}},{{\"label\":\"Executives\"}}],\"multiSelect\":false}}]}}\n\
```\n\
Each question has a short header (at most {MAX_HEADER_CHARS} characters), the question, and 2 to 6 options when there are natural choices (the person can always type their own answer). Set multiSelect to true when several options can apply. At most {MAX_QUESTIONS} questions. If you need nothing more, do the work and leave the block out.",
        asked + 1
    )
}

/// The earlier rounds of this visit, with the person's answers, for the
/// prompt of the attempt that continues the work.
pub fn history_section(history: &[AskedRound]) -> String {
    let mut out = String::new();
    for asked in history {
        out.push_str(&format!(
            "\n\n---\nYour questions in round {} and the person's answers:",
            asked.round.round
        ));
        if !asked.round.intro.is_empty() {
            out.push_str(&format!(
                "\nWhat you wrote before asking:\n{}",
                asked.round.intro
            ));
        }
        for (index, question) in asked.round.items.iter().enumerate() {
            let title = if question.header.is_empty() {
                question.question.clone()
            } else {
                format!("{} — {}", question.header, question.question)
            };
            out.push_str(&format!("\n{}. {title}", index + 1));
            let answer = asked
                .answers
                .as_ref()
                .and_then(|answers| answers.iter().find(|a| a.id == question.id));
            match answer.filter(|a| !a.is_skipped()) {
                Some(answer) => {
                    let mut parts: Vec<String> = Vec::new();
                    if !answer.choices.is_empty() {
                        parts.push(answer.choices.join("; "));
                    }
                    if !answer.text.trim().is_empty() {
                        parts.push(answer.text.trim().to_string());
                    }
                    out.push_str(&format!("\n   Answer: {}", parts.join(" — ")));
                }
                None => {
                    out.push_str("\n   No answer: decide this yourself and say what you assumed.")
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn row(id: i64, node: &str, status: &str, structured: serde_json::Value) -> StoredNodeResult {
        StoredNodeResult {
            id,
            run_id: "r".into(),
            node_id: node.into(),
            status: status.into(),
            exit_code: None,
            stdout: String::new(),
            stderr: String::new(),
            error: None,
            started_at: Utc::now(),
            finished_at: Some(Utc::now()),
            attempt: 1,
            duration_ms: 0,
            structured_json: structured.to_string(),
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ParseCase {
        name: String,
        reply: String,
        expected: Option<ParsedCase>,
    }

    #[derive(Deserialize, Debug, PartialEq)]
    #[serde(rename_all = "camelCase")]
    struct ParsedCase {
        intro: String,
        questions: Vec<Question>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        parse: Vec<ParseCase>,
        protocol_first: String,
        protocol_last: String,
        history: Vec<QuestionRound>,
        history_answers: Vec<Vec<Answer>>,
        history_text: String,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(include_str!("../../../src/test/questions-parity.json"))
            .expect("questions fixture")
    }

    #[test]
    fn parsing_matches_the_shared_fixture() {
        for case in fixture().parse {
            let parsed = parse_questions(&case.reply)
                .map(|(intro, questions)| ParsedCase { intro, questions });
            assert_eq!(parsed, case.expected, "{}", case.name);
        }
    }

    #[test]
    fn prompt_sections_match_the_shared_fixture() {
        let fixture = fixture();
        assert_eq!(protocol_section(0, 3), fixture.protocol_first);
        assert_eq!(protocol_section(3, 3), fixture.protocol_last);
        let history: Vec<AskedRound> = fixture
            .history
            .into_iter()
            .zip(fixture.history_answers)
            .enumerate()
            .map(|(i, (round, answers))| AskedRound {
                result_id: i as i64,
                round,
                answers: Some(answers),
            })
            .collect();
        assert_eq!(history_section(&history), fixture.history_text);
    }

    /// Regenerate the expected values: `cargo test -p orchevia-core
    /// write_questions_fixture -- --ignored`, then `pnpm exec prettier --write
    /// src/test/questions-parity.json`.
    #[test]
    #[ignore = "writes src/test/questions-parity.json"]
    fn write_questions_fixture() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../src/test/questions-parity.json");
        let mut value: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
        for case in value["parse"].as_array_mut().expect("parse cases") {
            let reply = case["reply"].as_str().expect("reply").to_string();
            case["expected"] = match parse_questions(&reply) {
                Some((intro, questions)) => {
                    serde_json::json!({"intro": intro, "questions": questions})
                }
                None => serde_json::Value::Null,
            };
        }
        value["protocolFirst"] = serde_json::json!(protocol_section(0, 3));
        value["protocolLast"] = serde_json::json!(protocol_section(3, 3));
        let rounds: Vec<QuestionRound> =
            serde_json::from_value(value["history"].clone()).expect("history");
        let answers: Vec<Vec<Answer>> =
            serde_json::from_value(value["historyAnswers"].clone()).expect("answers");
        let history: Vec<AskedRound> = rounds
            .into_iter()
            .zip(answers)
            .enumerate()
            .map(|(i, (round, answers))| AskedRound {
                result_id: i as i64,
                round,
                answers: Some(answers),
            })
            .collect();
        value["historyText"] = serde_json::json!(history_section(&history));
        std::fs::write(&path, serde_json::to_string_pretty(&value).expect("json")).expect("write");
    }

    #[test]
    fn answers_are_checked_against_the_questions() {
        let (_, questions) = parse_questions(
            "```orchevia-questions\n{\"questions\":[{\"id\":\"tone\",\"question\":\"Tone?\",\"options\":[\"Formal\",\"Casual\"]},{\"id\":\"topics\",\"question\":\"Topics?\",\"options\":[\"A\",\"B\"],\"multiSelect\":true},{\"question\":\"Anything else?\"}]}\n```",
        )
        .expect("questions");
        let answer = |id: &str, choices: &[&str], text: &str| Answer {
            id: id.into(),
            choices: choices.iter().map(|c| (*c).to_string()).collect(),
            text: text.into(),
        };
        let ok = validate_answers(
            &questions,
            &[
                answer("topics", &["A", "B", "A"], ""),
                answer("tone", &["Formal"], " keep it short "),
            ],
        )
        .expect("valid");
        assert_eq!(ok.len(), 3, "every question, in order");
        assert_eq!(ok[0].text, "keep it short");
        assert_eq!(ok[1].choices, ["A", "B"]);
        assert!(ok[2].is_skipped());
        for (answers, message) in [
            (vec![answer("nope", &[], "x")], "no question"),
            (
                vec![answer("tone", &["Formal", "Casual"], "")],
                "one choice",
            ),
            (vec![answer("tone", &["Loud"], "")], "not one of"),
            (
                vec![answer("q3", &[], "a"), answer("q3", &[], "b")],
                "twice",
            ),
            (
                vec![answer("q3", &[], &"x".repeat(MAX_ANSWER_CHARS + 1))],
                "at most",
            ),
        ] {
            let error = validate_answers(&questions, &answers).expect_err(message);
            assert!(error.contains(message), "{error}");
        }
    }

    #[test]
    fn a_visit_keeps_its_rounds_and_answers_until_a_result() {
        let round = |n: u32| serde_json::json!({"questions": {"round": n, "items": [{"id": "a", "question": "A?"}]}});
        let rows = vec![
            row(1, "s", ASKING, round(1)),
            row(
                2,
                "s",
                ANSWERED,
                serde_json::json!({"answers": [{"id": "a", "text": "yes"}]}),
            ),
            row(3, "s", "succeeded", serde_json::json!({})),
            row(4, "s", ASKING, round(1)),
            row(5, "s", ANSWERED, serde_json::json!({"answers": []})),
            row(6, "s", ASKING, round(2)),
            row(7, "other", ASKING, round(1)),
            row(8, "other", ANSWERED, serde_json::json!({"answers": []})),
            // A feedback check on the step leaves its questions open.
            row(9, "s", FEEDBACK_CHECK, serde_json::json!({})),
        ];
        let history = visit_history(&rows, "s");
        assert_eq!(history.len(), 2, "the earlier visit ended with a result");
        assert_eq!(history[0].answers, Some(vec![]));
        assert_eq!(history[1].round.round, 2);
        assert!(history[1].answers.is_none());
        assert_eq!(open_questions(&rows), HashSet::from(["s".to_string()]));
        assert!(is_question_row(ASKING) && is_question_row(ANSWERED));
        assert!(!is_question_row("succeeded"));
        assert_eq!(allowed_rounds(None), DEFAULT_ROUNDS);
        assert_eq!(allowed_rounds(Some(99)), MAX_ROUNDS);
    }
}
