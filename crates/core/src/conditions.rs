//! Constrained condition expressions (Milestone 3).
//!
//! A condition is a small boolean formula over string variables:
//!
//! ```text
//! node.review1.severity contains "P0" or node.review2.severity contains "P0"
//! command.exitCode == 0
//! input.branch != "main"
//! run.time < {{input.opens}}
//! ```
//!
//! There is intentionally no scripting: no arithmetic, no function calls, no
//! property access beyond dotted variable names, no shell. The left side of
//! each clause is always a variable reference resolved from run variables. The
//! right side is a literal (optionally double-quoted), or one answer of the
//! start form or one value of the run in double braces. In quotes, that is a
//! literal too.

use crate::language::{forms_of_reason, Language};
use crate::workflow::{ConditionClause, ConditionConfig, ConditionLogic, ConditionOp};
use std::collections::HashMap;

/// Parse text into a [`ConditionConfig`]. Clauses join with a single logic
/// (`and` / `or`); mixing both in one expression is rejected.
pub fn parse_condition(text: &str) -> Result<ConditionConfig, String> {
    let tokens = tokenize(text)?;
    if tokens.is_empty() {
        return Err("Condition must not be empty.".to_string());
    }
    // Split on top-level and/or connectors.
    let mut clauses = Vec::new();
    let mut logic: Option<ConditionLogic> = None;
    let mut current: Vec<(String, bool)> = Vec::new();
    let mut tokens = tokens.into_iter().peekable();
    while let Some((token, quoted)) = tokens.next() {
        let lower = token.to_ascii_lowercase();
        // The two-word `not contains` operator, as the TypeScript parser reads it.
        if !quoted
            && lower == "not"
            && tokens
                .peek()
                .is_some_and(|(next, q)| !q && next.eq_ignore_ascii_case("contains"))
        {
            tokens.next();
            current.push(("not contains".to_string(), false));
            continue;
        }
        if !quoted && (lower == "and" || lower == "or") {
            if current.is_empty() {
                return Err("Condition has a dangling 'and'/'or'.".to_string());
            }
            clauses.push(parse_clause(&current)?);
            current.clear();
            let this = if lower == "and" {
                ConditionLogic::And
            } else {
                ConditionLogic::Or
            };
            match logic {
                None => logic = Some(this),
                Some(existing) if existing != this => {
                    return Err(
                        "Mixing 'and' and 'or' needs explicit grouping, which is not supported. Split into nested conditions.".to_string(),
                    );
                }
                _ => {}
            }
            continue;
        }
        current.push((token, quoted));
    }
    if current.is_empty() {
        return Err("Condition ends with a dangling 'and'/'or'.".to_string());
    }
    clauses.push(parse_clause(&current)?);
    Ok(ConditionConfig {
        logic: logic.unwrap_or(ConditionLogic::And),
        clauses,
    })
}

/// Render a [`ConditionConfig`] back to canonical text.
pub fn render_condition(config: &ConditionConfig) -> String {
    let joiner = match config.logic {
        ConditionLogic::And => " and ",
        ConditionLogic::Or => " or ",
    };
    config
        .clauses
        .iter()
        .map(|c| {
            let right = match c.named() {
                Some(name) => format!("{{{{{name}}}}}"),
                None => quoted(&c.right),
            };
            format!("{} {} {right}", quoted(&c.left), c.op.symbol())
        })
        .collect::<Vec<_>>()
        .join(joiner)
}

/// Evaluate a condition against run variables. Missing left-hand variables
/// and non-numeric operands for comparisons are errors (fail closed: the
/// caller records the node as failed rather than guessing a branch).
pub fn eval_condition(
    config: &ConditionConfig,
    vars: &HashMap<String, String>,
) -> Result<bool, String> {
    eval_condition_in(config, vars, None)
}

/// The same for a run whose results are in this `language`: a reason of a list
/// step, such as `Nothing fits.`, counts in every language of the app.
pub fn eval_condition_in(
    config: &ConditionConfig,
    vars: &HashMap<String, String>,
    language: Option<Language>,
) -> Result<bool, String> {
    if config.clauses.is_empty() {
        return Err("Condition has no clauses.".to_string());
    }
    let mut results = Vec::with_capacity(config.clauses.len());
    for clause in &config.clauses {
        results.push(eval_clause(clause, vars, language)?);
    }
    Ok(match config.logic {
        ConditionLogic::And => results.into_iter().all(|b| b),
        ConditionLogic::Or => results.into_iter().any(|b| b),
    })
}

/// The one input or value of the run that a text names, such as
/// `{{input.closes}}`. Nothing else can be compared with, not even the result
/// of a step. Whether a clause means the name or the text is in the clause
/// ([`ConditionClause::named`]).
pub(crate) fn compared_value(right: &str) -> Option<&str> {
    let name = right.trim().strip_prefix("{{")?.strip_suffix("}}")?.trim();
    let named = name.starts_with("input.") || name.starts_with("run.");
    (named && crate::prompt::is_valid_name(name)).then_some(name)
}

/// Why a clause cannot compare with the value that it asks for.
pub(crate) fn no_value(right: &str) -> String {
    format!("“{right}” is not one answer from the start or one value of the run, so nothing can be compared with it.")
}

fn eval_clause(
    clause: &ConditionClause,
    vars: &HashMap<String, String>,
    language: Option<Language>,
) -> Result<bool, String> {
    let known = |name: &str| {
        vars.get(name).ok_or_else(|| {
            format!("Unknown variable '{name}'. Available: workflow.*, input.*, node.*.")
        })
    };
    let left = known(&clause.left)?;
    let right = match clause.named() {
        Some(name) => known(name)?,
        None if clause.variable => return Err(no_value(&clause.right)),
        None => &clause.right,
    };
    let is_any = |same: &dyn Fn(&String) -> bool| forms_of_reason(right, language).iter().any(same);
    Ok(match clause.op {
        ConditionOp::Equals => is_any(&|one| left == one),
        ConditionOp::VerdictIs => {
            let verdict = left.trim();
            if !crate::workflow::is_verdict(verdict) || !crate::workflow::is_verdict(right) {
                return Err(format!(
                    "Expected exactly PASS or FAIL from '{}'. Check the reply of that step before you continue.",
                    clause.left
                ));
            }
            verdict == right
        }
        ConditionOp::NotEquals => !is_any(&|one| left == one),
        ConditionOp::Contains => is_any(&|one| left.contains(one.as_str())),
        ConditionOp::NotContains => !is_any(&|one| left.contains(one.as_str())),
        ConditionOp::Greater
        | ConditionOp::Less
        | ConditionOp::GreaterOrEqual
        | ConditionOp::LessOrEqual => {
            // Two times of a day, such as `{{run.time}}` and 18:00.
            let (l, r) = match (clock(left), clock(right)) {
                (Some(l), Some(r)) => (l, r),
                _ => (
                    (left.trim().parse::<f64>()).map_err(|_| {
                        format!("'{}' is not numeric (value '{}').", clause.left, left)
                    })?,
                    (right.trim().parse::<f64>())
                        .map_err(|_| format!("Right side '{right}' is not numeric."))?,
                ),
            };
            match clause.op {
                ConditionOp::Greater => l > r,
                ConditionOp::Less => l < r,
                ConditionOp::GreaterOrEqual => l >= r,
                ConditionOp::LessOrEqual => l <= r,
                _ => unreachable!("numeric branch"),
            }
        }
    })
}

/// The minutes of a time such as `8:30`. 24:00 is the end of the day.
fn clock(text: &str) -> Option<f64> {
    let (hour, minute) = text.trim().split_once(':')?;
    let number = |part: &str, most: u32| {
        let fits = (1..=2).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit());
        part.parse::<u32>().ok().filter(|n| fits && *n <= most)
    };
    let minutes = number(hour, 24)? * 60 + number(minute, 59).filter(|_| minute.len() == 2)?;
    (minutes <= 24 * 60).then_some(f64::from(minutes))
}

fn parse_clause(tokens: &[(String, bool)]) -> Result<ConditionClause, String> {
    let whole = || {
        let texts: Vec<&str> = tokens.iter().map(|(text, _)| text.as_str()).collect();
        texts.join(" ")
    };
    let [(left, _), (op_text, _), (right, quoted)] = tokens else {
        return Err(if tokens.len() < 3 {
            format!(
                "Clause '{}' needs the form `<variable> <operator> <value>`.",
                whole()
            )
        } else {
            format!(
                "Clause '{}' has extra text. Quote values containing spaces.",
                whole()
            )
        });
    };
    if !is_reference(left) {
        return Err(format!(
            "Left side '{left}' must be a variable like node.review1.severity, input.branch, or workflow.name."
        ));
    }
    let op = ConditionOp::parse(op_text).ok_or_else(|| {
        format!(
            "Unknown operator '{op_text}'. Use one of ==, !=, contains, not contains, verdict, >, <, >=, <=."
        )
    })?;
    Ok(ConditionClause {
        left: left.clone(),
        op,
        right: right.clone(),
        variable: !quoted && compared_value(right).is_some(),
    })
}

fn is_reference(s: &str) -> bool {
    !s.starts_with("item.") && crate::prompt::is_valid_name(s)
}

fn quoted(s: &str) -> String {
    if needs_quotes(s) {
        format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        s.to_string()
    }
}

/// Quote what the parser would otherwise split or unescape, and a text that
/// reads as a connector or as the name of a value.
fn needs_quotes(s: &str) -> bool {
    s.is_empty()
        || compared_value(s).is_some()
        || s.chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\\')
        || s.eq_ignore_ascii_case("and")
        || s.eq_ignore_ascii_case("or")
}

/// Split text into tokens, honouring double quotes (with backslash escapes).
/// Each token says whether it was quoted: a quoted one is always a value.
fn tokenize(text: &str) -> Result<Vec<(String, bool)>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    let mut in_token = false;
    let mut quoted = false;
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '\\' {
                match chars.next() {
                    Some(escaped) => current.push(escaped),
                    None => return Err("Condition ends with a dangling escape.".to_string()),
                }
            } else if c == '"' {
                in_quotes = false;
            } else {
                current.push(c);
            }
            continue;
        }
        match c {
            '"' => {
                in_quotes = true;
                in_token = true;
                quoted = true;
            }
            c if c.is_whitespace() => {
                if in_token {
                    tokens.push((std::mem::take(&mut current), quoted));
                    in_token = false;
                    quoted = false;
                }
            }
            _ => {
                current.push(c);
                in_token = true;
            }
        }
    }
    if in_quotes {
        return Err("Condition has an unterminated quote.".to_string());
    }
    if in_token {
        tokens.push((current, quoted));
    }
    Ok(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect()
    }

    #[derive(serde::Deserialize)]
    struct Shared {
        vars: HashMap<String, String>,
        cases: Vec<Decided>,
        texts: Vec<Written>,
    }

    #[derive(serde::Deserialize)]
    struct Decided {
        #[serde(flatten)]
        clause: ConditionClause,
        is: Option<bool>,
    }

    #[derive(serde::Deserialize)]
    struct Written {
        text: String,
        right: String,
        #[serde(default)]
        variable: bool,
    }

    fn shared() -> Shared {
        serde_json::from_str(include_str!("../../../src/test/conditions.json")).unwrap()
    }

    #[test]
    fn both_sides_decide_alike() {
        let Shared { vars, cases, .. } = shared();
        for Decided { clause, is } in cases {
            let config = ConditionConfig {
                logic: ConditionLogic::And,
                clauses: vec![clause],
            };
            let answer = eval_condition(&config, &vars);
            assert_eq!(answer.as_ref().ok(), is.as_ref(), "{config:?}: {answer:?}");
        }
    }

    #[test]
    fn a_text_in_quotes_is_no_value() {
        for one in shared().texts {
            let config = parse_condition(&one.text).expect("parse");
            let [clause] = config.clauses.as_slice() else {
                panic!("{}", one.text)
            };
            assert_eq!(clause.right, one.right);
            assert_eq!(clause.variable, one.variable, "{}", one.text);
            assert_eq!(render_condition(&config), one.text);
        }
    }

    #[test]
    fn a_saved_text_stays_one_and_a_value_says_so() {
        let text = serde_json::json!({"left":"a","op":"equals","right":"{{input.name}}"});
        let clause: ConditionClause = serde_json::from_value(text.clone()).unwrap();
        assert_eq!(clause.named(), None);
        assert_eq!(serde_json::to_value(&clause).unwrap(), text);
        let value =
            serde_json::json!({"left":"a","op":"equals","right":"{{input.name}}","variable":true});
        let clause: ConditionClause = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(clause.named(), Some("input.name"));
        assert_eq!(serde_json::to_value(&clause).unwrap(), value);
    }

    #[test]
    fn rendering_round_trips_every_value() {
        for right in ["a b\\c", "or", "AND", "x\\\"y z", "\"", "C:\\path", "plain"] {
            let config = ConditionConfig {
                logic: ConditionLogic::And,
                clauses: vec![ConditionClause {
                    left: "input.x".into(),
                    op: ConditionOp::Equals,
                    right: right.into(),
                    variable: false,
                }],
            };
            let text = render_condition(&config);
            assert_eq!(parse_condition(&text), Ok(config), "{right} -> {text}");
        }
        let joined = parse_condition(r#"input.a == "or" or input.b == and2"#).unwrap();
        assert_eq!(joined.clauses.len(), 2);
        // Both sides read the two-word operator, and neither reads it quoted
        // as two values.
        let not = parse_condition(r#"input.a not contains "P0""#).unwrap();
        assert_eq!(not.clauses[0].op, ConditionOp::NotContains);
        assert!(parse_condition(r#"input.a "not" "contains" x"#).is_err());
    }

    #[test]
    fn parses_and_evaluates_contains() {
        let config = parse_condition(r#"review.severity contains "P0""#).expect("parse");
        assert_eq!(config.clauses.len(), 1);
        assert!(eval_condition(&config, &vars(&[("review.severity", "P0 found")])).expect("eval"));
        assert!(!eval_condition(&config, &vars(&[("review.severity", "clean")])).expect("eval"));
    }

    #[test]
    fn a_verdict_is_exactly_pass_or_fail() {
        let pass = parse_condition("node.review.output verdict PASS").expect("parse");
        assert_eq!(pass.clauses[0].op, ConditionOp::VerdictIs);
        assert_eq!(render_condition(&pass), "node.review.output verdict PASS");
        let eval = |reply: &str| eval_condition(&pass, &vars(&[("node.review.output", reply)]));
        assert_eq!(eval("PASS"), Ok(true));
        assert_eq!(eval("PASS\n"), Ok(true));
        assert_eq!(eval("FAIL"), Ok(false));
        // The same edges as in `conditions.test.ts`.
        assert_eq!(eval("\u{85}PASS\u{a0}"), Ok(true));
        for reply in [
            "",
            "pass",
            "Verdict: PASS",
            "BYPASS",
            "PASS\nFAIL",
            "\u{feff}PASS",
        ] {
            assert!(eval(reply).unwrap_err().contains("PASS or FAIL"), "{reply}");
        }
        // One unreadable reply fails the step, whatever the other clause says.
        let either = parse_condition("a verdict FAIL or b verdict FAIL").expect("parse");
        assert!(eval_condition(&either, &vars(&[("a", "FAIL"), ("b", "?")])).is_err());
    }

    #[test]
    fn older_versions_can_read_a_saved_verdict() {
        let clause = |json: serde_json::Value| -> ConditionClause {
            serde_json::from_value(json).expect("clause")
        };
        let saved = serde_json::json!({"left":"a","op":"equals","right":"PASS","strict":true});
        let verdict = clause(serde_json::json!({"left":"a","op":"verdictIs","right":"PASS"}));
        assert_eq!(verdict.op, ConditionOp::VerdictIs);
        assert_eq!(serde_json::to_value(&verdict).unwrap(), saved);
        assert_eq!(clause(saved), verdict);
        let plain = serde_json::json!({"left":"a","op":"equals","right":"PASS"});
        assert_eq!(serde_json::to_value(clause(plain.clone())).unwrap(), plain);
    }

    #[test]
    fn equality_and_inequality() {
        let eq = parse_condition("command.exitCode == 0").expect("parse");
        assert!(eval_condition(&eq, &vars(&[("command.exitCode", "0")])).expect("eval"));
        let ne = parse_condition("input.branch != main").expect("parse");
        assert!(eval_condition(&ne, &vars(&[("input.branch", "dev")])).expect("eval"));
    }

    #[test]
    fn numeric_comparisons() {
        let gt = parse_condition("node.n.exitCode > 0").expect("parse");
        assert!(eval_condition(&gt, &vars(&[("node.n.exitCode", "2")])).expect("eval"));
        assert!(!eval_condition(&gt, &vars(&[("node.n.exitCode", "0")])).expect("eval"));
    }

    #[test]
    fn or_logic() {
        let config = parse_condition(r#"a contains "P0" or b contains "P1""#).expect("parse");
        assert_eq!(config.logic, ConditionLogic::Or);
        assert!(eval_condition(&config, &vars(&[("a", "x"), ("b", "P1")])).expect("eval"));
        assert!(!eval_condition(&config, &vars(&[("a", "x"), ("b", "y")])).expect("eval"));
    }

    #[test]
    fn mixed_and_or_rejected() {
        assert!(parse_condition(r#"a == "1" and b == "2" or c == "3""#).is_err());
    }

    #[test]
    fn unknown_operator_rejected() {
        assert!(parse_condition("a ~= b").is_err());
    }

    #[test]
    fn missing_variable_is_error() {
        let config = parse_condition("node.ghost.output == x").expect("parse");
        assert!(eval_condition(&config, &vars(&[])).is_err());
    }

    #[test]
    fn round_trips_through_render() {
        for text in [
            r#"node.r.severity contains "P0""#,
            "command.exitCode == 0",
            "a != b or c != d",
        ] {
            let config = parse_condition(text).expect("parse");
            let rendered = render_condition(&config);
            let reparsed = parse_condition(&rendered).expect("reparse");
            assert_eq!(config, reparsed, "round trip for {text}");
        }
    }
}
