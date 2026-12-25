//! What an AI says in its answer: a verdict, findings, that it tested
//! something, and tests that it proposes. All of it stays a statement. These
//! rules only find the sentences, so that the page can put what was really
//! observed beside them.

use crate::review::{extract_findings, reported_severity, ReviewFinding};
use regex::Regex;
use std::sync::OnceLock;

/// The longest sentence that is shown.
const MAX_SENTENCE: usize = 280;
const MAX_CLAIMS: usize = 5;
/// An answer is only read up to here.
const MAX_TEXT: usize = 200_000;

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Said {
    /// It is fine, or it is not. `None`: it does not say so, or both.
    pub good: Option<bool>,
    /// The sentence that says so, or the first one.
    pub words: String,
    /// The highest level that it reports.
    pub severity: Option<String>,
    pub findings: Vec<ReviewFinding>,
    /// Sentences that say that something was tested.
    pub claims: Vec<String>,
    /// Tests that it only proposes.
    pub proposals: Vec<String>,
}

struct Rules {
    verdict: Regex,
    fine: Regex,
    wrong: Regex,
    contrast: Regex,
    tested: Regex,
    proposed: Regex,
    denied: Regex,
    number: Regex,
}

fn rules() -> Option<&'static Rules> {
    static RULES: OnceLock<Option<Rules>> = OnceLock::new();
    RULES
        .get_or_init(|| {
            let rule = |text: &str| Regex::new(text).ok();
            Some(Rules {
                verdict: rule(
                    r"^(?:(?i:(?:final |my )?(?:verdict|result|decision|conclusion|review|status)[ \t]*[:=-]+[ \t]*)[*_`]*(?P<labelled>(?i:pass(?:ed)?|fail(?:ed)?|approved?|rejected?|changes requested|request changes|needs (?:work|changes)))|(?P<alone>PASS|FAIL))[*_`]*(?:$|[ \t]*[.:,;!(–—-])",
                )?,
                fine: rule(
                    r"(?i)\b(?:no (?:findings|issues|problems|blockers|bugs)|looks good|lgtm|works (?:as (?:described|expected|intended|asked)|correctly|fine|well)|(?:the|this) (?:change|code|fix|patch|implementation|solution) (?:works|is correct|is fine|is ok(?:ay)?)|nothing to (?:fix|change)|ready to merge|geen (?:problemen|fouten)|ziet er goed uit|aucun (?:problème|souci)|tout est correct|keine (?:Probleme|Fehler)|sieht gut aus)\b",
                )?,
                wrong: rule(
                    r"(?i)\b(?:off[- ]by[- ]one|(?:does|do|did|will) not (?:match|handle|meet|include|work|get|cover)|doesn['’]t (?:match|handle|meet|include|work|cover)|is (?:wrong|incorrect|broken)|(?:a|the|one) bug|boundary (?:error|bug|case is|is)|violates|klopt niet|ne correspond pas|stimmt nicht)\b",
                )?,
                contrast: rule(
                    r"(?i)\b(?:but|except|however|unless|if|not|although|though|until|once|would|should|maar|mais|aber|wenn)\b|n['’]t\b",
                )?,
                tested: rule(
                    r"(?i)\b(?:\d+ (?:tests? )?passed|tests? (?:all |now |still |suite )*(?:pass|passed|passes|passing|succeed|succeeded|are (?:all )?(?:green|passing|ok))|tests? (?:is|are|were|was) (?:all )?(?:run|green|successful)|(?:ran|run|executed|re-?ran) (?:all |the |every |unit |full |my |\w+ )*tests?|(?:i|we) (?:have |['’]ve )?(?:also )?(?:tested|verified|checked it)|(?:was|were|is|been) (?:manually |also |fully )?(?:tested|verified)|tested (?:it |this |that |with |on |against |the |both )|tests? (?:zijn |zijn allemaal )?(?:geslaagd|slagen)|getest|tests? (?:sont )?(?:réussis|passent|passés|au vert)|(?:j['’]ai )testé|tests? (?:sind |alle )*(?:bestanden|erfolgreich|grün)|getestet)",
                )?,
                proposed: rule(
                    r"(?i)(?:\b(?:propos\w*|suggest\w*|recommend\w*|consider|missing|add|adding|write|needs?|should|could|untested|no)\b[^.]{0,80}\btests?\b|\btests? (?:to add|idea|proposal|is missing|are missing|should)\b|\bvoorgestelde test|\btest proposé|\bvorgeschlagener test)",
                )?,
                denied: rule(
                    r"(?i)\b(?:not|never|no|none|without|cannot|could|should|would|will|please|if|niet|pas|nicht|geen|aucun|kein)\b|n['’]t\b|\?\s*$",
                )?,
                number: rule(r"(?:^|[^\w#:.,-])(\d+(?:[.,]\d+)?)(?:$|[^\w:.,-]|[.,:](?:\s|$))")?,
            })
        })
        .as_ref()
}

fn cut(text: &str) -> String {
    match text.char_indices().nth(MAX_SENTENCE) {
        Some((at, _)) => format!("{}…", text[..at].trim_end()),
        None => text.to_string(),
    }
}

/// The sentences outside code and finding blocks, without their marks.
fn sentences(text: &str) -> Vec<String> {
    let mut all = Vec::new();
    let mut code = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with("```") || line.starts_with("~~~") {
            code = !code;
            continue;
        }
        if code {
            continue;
        }
        let line = line
            .trim_start_matches(|c: char| {
                c.is_whitespace() || matches!(c, '#' | '>' | '*' | '-' | '•' | '_')
            })
            .trim_end_matches(['*', '_', ' ']);
        let mut start = 0;
        for (at, _) in line.match_indices(['.', '!', '?']) {
            let rest = &line[at + 1..];
            let next = rest.trim_start();
            let ends =
                rest.len() != next.len() && next.chars().next().is_some_and(|c| !c.is_lowercase());
            if ends {
                all.push(line[start..=at].trim().to_string());
                start = at + 1;
            }
        }
        all.push(line[start..].trim().to_string());
    }
    all.retain(|sentence| !sentence.is_empty());
    all
}

fn is_good(verdict: &str) -> bool {
    let verdict = verdict.to_ascii_lowercase();
    verdict.starts_with("pass") || verdict.starts_with("approve")
}

/// The verdicts that sentences give, one for each.
fn verdicts<'a>(rules: &Rules, sentences: &'a [String]) -> Vec<(bool, &'a String)> {
    (sentences.iter())
        .filter_map(|sentence| {
            let found = rules.verdict.captures(sentence)?;
            let word = found.name("labelled").or_else(|| found.name("alone"))?;
            Some((is_good(word.as_str()), sentence))
        })
        .collect()
}

pub(crate) fn read(text: &str, step: &str) -> Said {
    let text = &text[..text.floor_char_boundary(MAX_TEXT.min(text.len()))];
    let Some(rules) = rules() else {
        return Said::default();
    };
    let sentences = sentences(text);
    let findings = extract_findings(text, step);
    let severity = reported_severity(text);
    let mut said = Said {
        words: sentences.first().map(|one| cut(one)).unwrap_or_default(),
        severity: severity.map(str::to_string),
        ..Said::default()
    };
    let serious = |level: Option<&str>| matches!(level, Some("P0" | "P1" | "P2"));
    let verdicts = verdicts(rules, &sentences);
    let find = |rule: &Regex, sure: &dyn Fn(&str) -> bool| {
        (sentences.iter()).find(|sentence| rule.is_match(sentence) && sure(sentence))
    };
    if let Some((good, sentence)) = verdicts.first() {
        if verdicts.iter().all(|(other, _)| other == good) {
            said.good = Some(*good);
            said.words = cut(sentence);
        }
    } else if serious(severity) {
        said.good = Some(false);
        if let Some(first) = findings.first() {
            said.words = cut(&first.title);
        } else if let Some(sentence) = (sentences.iter())
            .find(|sentence| severity.is_some_and(|level| sentence.contains(level)))
        {
            said.words = cut(sentence);
        }
    } else {
        let fine = find(&rules.fine, &|one| !rules.contrast.is_match(one));
        let wrong = find(&rules.wrong, &|_| true);
        if let (Some(sentence), None) | (None, Some(sentence)) = (fine, wrong) {
            said.good = Some(fine.is_some());
            said.words = cut(sentence);
        }
    }
    for sentence in &sentences {
        if rules.proposed.is_match(sentence) {
            if said.proposals.len() < MAX_CLAIMS {
                said.proposals.push(cut(sentence));
            }
        } else if rules.tested.is_match(sentence)
            && !rules.denied.is_match(sentence)
            && said.claims.len() < MAX_CLAIMS
        {
            said.claims.push(cut(sentence));
        }
    }
    said.findings = findings;
    said
}

/// The numbers that a finding is about, such as the 100 of "exactly 100".
/// Levels, lines and the numbers of tickets are not among them.
pub(crate) fn values(text: &str) -> Vec<String> {
    let Some(rules) = rules() else {
        return Vec::new();
    };
    let mut found: Vec<String> = Vec::new();
    let mut from = 0;
    while let Some(hit) = rules.number.captures_at(text, from) {
        let Some(number) = hit.get(1) else { break };
        from = number.end();
        let before = text[..number.start()].trim_end().to_lowercase();
        let names_a_place = ["line", "lines", "regel", "ligne", "zeile", "step", "round"]
            .iter()
            .any(|word| before.ends_with(word));
        let number = number.as_str().to_string();
        if !names_a_place && !found.contains(&number) {
            found.push(number);
        }
    }
    found
}

/// The line of an output that names a value on its own. One that also tells of
/// a failure comes first.
pub(crate) fn line_with(output: &str, value: &str) -> Option<String> {
    const FAILS: &[&str] = &["fail", "assert", "error", "expected", "panicked", "✗", "×"];
    let alone = |line: &str| {
        line.match_indices(value).any(|(at, _)| {
            let part = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric());
            let before = line[..at].chars().next_back();
            let mut after = line[at + value.len()..].chars();
            let next = after.next();
            let fraction =
                matches!(next, Some('.' | ',')) && after.next().is_some_and(|c| c.is_ascii_digit());
            !part(before) && !matches!(before, Some('.' | ',')) && !part(next) && !fraction
        })
    };
    let lines = || output.lines().map(str::trim).filter(|line| alone(line));
    let fails = |line: &&str| {
        let line = line.to_lowercase();
        FAILS.iter().any(|word| line.contains(word))
    };
    lines().find(fails).or_else(|| lines().next()).map(cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_verdict_is_only_what_stands_for_one() {
        for (text, good) in [
            ("PASS", Some(true)),
            ("**Verdict: FAIL**\nThe limit is wrong.", Some(false)),
            ("Decision: approved", Some(true)),
            ("FAIL: orders of 100 pay for shipping", Some(false)),
            ("The change works. I read the code.", Some(true)),
            ("No issues found.", Some(true)),
            ("P1: the limit is off", Some(false)),
            ("No P0/P1 issues.", None),
            (
                "Orders of exactly 100 do not get free shipping, the ticket says 100 or more.",
                Some(false),
            ),
            // Both, or neither.
            ("PASS\n\nVerdict: FAIL", None),
            ("The change works if the total is above 100.", None),
            ("Passed 3 orders to the next step.", None),
            ("PASSWORD is needed", None),
            ("I changed the greeting.", None),
        ] {
            assert_eq!(read(text, "r").good, good, "{text}");
        }
    }

    #[test]
    fn a_claim_to_have_tested_is_not_a_proposal() {
        let said = read(
            "I changed the limit. All tests pass. I also tested it with 99 and 101.\n\
             - Proposed test: an order of exactly 100 is free.\n\
             - You should add a test for 100.\n\
             The tests do not pass on Windows. Did the tests pass?\n\
             ```\n12 passed\n```",
            "r",
        );
        assert_eq!(
            said.claims,
            ["All tests pass.", "I also tested it with 99 and 101."]
        );
        assert_eq!(
            said.proposals,
            [
                "Proposed test: an order of exactly 100 is free.",
                "You should add a test for 100."
            ]
        );
        for text in [
            "De tests zijn geslaagd.",
            "Les tests passent.",
            "Alle Tests sind erfolgreich.",
            "It was verified by hand.",
            "12 passed in 0.03s",
        ] {
            assert_eq!(read(text, "r").claims.len(), 1, "{text}");
        }
    }

    #[test]
    fn values_and_the_lines_that_name_them() {
        assert_eq!(
            values("P1 at line 12 of #42: exactly 100 is not free, 99.5 is (v2)."),
            ["100", "99.5"]
        );
        let output = "test_free[1000] ok\ntotal 100\nE  assert free_shipping(100) is True";
        assert_eq!(
            line_with(output, "100").unwrap(),
            "E  assert free_shipping(100) is True"
        );
        assert_eq!(line_with("1000 and 100.5 and x100", "100"), None);
    }
}
