//! What Orchevia writes into a new workflow is in the language of the person.
//! From then on the workflow is theirs, and its texts stay as they are. The app
//! does it itself for the examples that a person opens (`src/lib/your-words.ts`,
//! the twin of this); here it is for the workflows that the core makes, such as
//! the jobs of an assistant.
//!
//! A prompt stays as it was tested, and so do words that a step looks for.

use crate::data::DataOp;
use crate::language::Language;
use crate::pick::Pick;
use crate::workflow::{NodeConfig, Workflow, WorkflowInput};

/// A text in a step, such as `Late: {{node.count.output}}`. `None`: nobody
/// reads it, or a condition looks for it, such as `NOTHING`.
pub(crate) fn words_in(text: &str) -> Option<&str> {
    let text = text.trim();
    let mut rest = text;
    let mut words = String::new();
    while let Some((before, after)) = rest.split_once("{{") {
        words.push_str(before);
        words.push(' ');
        rest = after.split_once("}}").map_or("", |(_, after)| after);
    }
    words.push_str(rest);
    let mut row = 0;
    let mut wordy = false;
    for sign in words.chars() {
        row = if sign.is_alphabetic() { row + 1 } else { 0 };
        wordy |= row > 1;
    }
    let code = text.chars().all(|sign| sign.is_uppercase());
    (wordy && !code).then_some(text)
}

/// Only as a whole: a half of it in another language helps nobody.
fn whole(text: &mut String, language: Language) {
    if let Some(found) = words_in(text).and_then(|bare| Some((bare, language.whole(bare)?))) {
        let (bare, shown) = found;
        *text = text.replacen(bare, &shown, 1);
    }
}

/// The words in front of a value: `, room ` is about `room`.
fn lead(pick: &mut Pick, language: Language) {
    let signs = |sign: char| sign.is_whitespace() || ",.;".contains(sign);
    let mut bare = pick.lead.trim_start_matches(signs).trim_end().to_string();
    let old = bare.clone();
    whole(&mut bare, language);
    if !old.is_empty() {
        pick.lead = pick.lead.replacen(&old, &bare, 1);
    }
}

fn config(config: &mut NodeConfig, language: Language) {
    for text in [&mut config.message, &mut config.subject]
        .into_iter()
        .flatten()
    {
        let all = language.whole(text.trim());
        *text = all.unwrap_or_else(|| language.say(text));
    }
    // A rule is also what the person reads, and a test finds it, not its words.
    for check in &mut config.checks {
        whole(&mut check.says, language);
    }
    if let Some(text) = config.file.as_mut().and_then(|file| file.text.as_mut()) {
        whole(text, language);
    }
    for change in config.data.iter_mut().flat_map(|data| &mut data.changes) {
        match change {
            DataOp::Text {
                template, empty, ..
            } => {
                whole(template, language);
                whole(empty, language);
            }
            DataOp::Pick(picks) => {
                for pick in &mut picks.values {
                    lead(pick, language);
                }
            }
            DataOp::Check(check) => {
                for source in &mut check.sources {
                    whole(&mut source.name, language);
                }
            }
            _ => {}
        }
    }
}

/// A value that is filled in already and reads like words, not `main` or `1d`.
fn usual(text: &mut String, language: Language) {
    let sentence = text.contains(char::is_whitespace);
    if sentence || text.starts_with(char::is_uppercase) {
        whole(text, language);
    }
}

/// Inputs that a decision compares with the time of the run. `{{run.weekday}}` is
/// `Saturday` in every language, so their values stay as they are.
fn of_the_run(workflow: &Workflow) -> Vec<String> {
    (workflow.nodes.iter())
        .filter_map(|node| node.config.condition.as_ref())
        .flat_map(|condition| &condition.clauses)
        .filter(|clause| (clause.named()).is_some_and(|name| name.starts_with("run.")))
        .map(|clause| clause.left.clone())
        .collect()
}

fn input(input: &mut WorkflowInput, compared: &str, kept: &[String], language: Language) {
    for text in [&mut input.label, &mut input.description]
        .into_iter()
        .flatten()
    {
        *text = language.say(text);
    }
    // A decision that looks for an answer needs the answer as it was written.
    let now = kept.contains(&format!("input.{}", input.name));
    let free = |text: &String| !now && !compared.contains(&serde_json::json!(text).to_string());
    if input.options.is_empty() {
        if let Some(text) = input.default.as_mut().filter(|text| free(text)) {
            usual(text, language);
        }
    } else if input.options.iter().all(free) {
        if let Some(text) = &mut input.default {
            if input.options.contains(text) {
                *text = language.say(text);
            }
        }
        for text in &mut input.options {
            *text = language.say(text);
        }
    }
}

/// A workflow that was just made from an example.
pub fn in_your_words(workflow: &mut Workflow, language: Language) {
    let configs: Vec<&NodeConfig> = workflow.nodes.iter().map(|node| &node.config).collect();
    let compared = serde_json::json!(configs).to_string();
    let kept = of_the_run(workflow);
    workflow.name = language.say(&workflow.name);
    for node in &mut workflow.nodes {
        if let Some(label) = &mut node.label {
            *label = language.say(label);
        }
        config(&mut node.config, language);
    }
    for one in &mut workflow.inputs {
        input(one, &compared, &kept, language);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_words_for_people_count() {
        for (text, wanted) in [
            ("No invoice is late.", true),
            ("- {{item.name}}: ends on {{item.end}}", true),
            ("- {{item.question}}", false),
            ("{{node.facts.output}}", false),
            ("# {{input.entryTitle}}\n\n{{input.entryUrl}}", false),
            ("NOTHING", false),
            ("", false),
            (" , ", false),
        ] {
            assert_eq!(words_in(text).is_some(), wanted, "{text}");
        }
    }

    #[test]
    fn every_built_in_example_keeps_its_values_and_its_prompts() {
        for template in crate::templates::builtin_templates() {
            for language in [
                Language::English,
                Language::French,
                Language::Dutch,
                Language::German,
                Language::Spanish,
            ] {
                let before = &template.workflow;
                let mut after = before.clone();
                in_your_words(&mut after, language);
                if language == Language::English {
                    assert_eq!(after, *before);
                }
                let about = format!("{} {}", template.id, language.code());
                assert_eq!(
                    crate::workflow::validate_workflow(&after),
                    crate::workflow::validate_workflow(before),
                    "{about}"
                );
                for (new, old) in after.nodes.iter().zip(&before.nodes) {
                    assert_eq!(new.config.prompt, old.config.prompt, "{about}");
                    assert_eq!(new.config.condition, old.config.condition, "{about}");
                    // A value that a translation lost would be missed by nobody.
                    let used = |config: &NodeConfig| {
                        let text = serde_json::json!(config).to_string();
                        let mut names = crate::prompt::referenced_variables(&text);
                        names.sort();
                        names
                    };
                    assert_eq!(used(&new.config), used(&old.config), "{about} {}", old.id);
                }
            }
        }
    }

    #[test]
    fn days_that_a_decision_compares_with_today_stay_as_the_run_knows_them() {
        let template = crate::templates::builtin_templates()
            .into_iter()
            .find(|one| one.id == "reply-when-closed")
            .unwrap();
        let mut german = template.workflow.clone();
        in_your_words(&mut german, Language::German);
        let days = |workflow: &Workflow| {
            let input = (workflow.inputs.iter()).find(|one| one.name == "closed");
            let input = input.unwrap();
            (input.options.clone(), input.default.clone())
        };
        assert_eq!(days(&german), days(&template.workflow));
        assert!(days(&german).0.contains(&"Saturday, Sunday".to_string()));
        // What nobody compares is in the language of the person.
        let answer = (german.inputs.iter()).find(|one| one.name == "answer");
        assert!(!answer.unwrap().default.clone().unwrap().contains("Thank"));
    }

    #[test]
    fn the_new_ids_of_its_steps_change_no_words() {
        for template in crate::templates::builtin_templates() {
            for language in [Language::French, Language::German] {
                let mut wanted = template.workflow.clone();
                in_your_words(&mut wanted, language);
                let ids = |step: &str| format!("node-{step}-new");
                let map = (template.workflow.nodes.iter())
                    .map(|node| (node.id.clone(), ids(&node.id)))
                    .collect();
                let mut made = template.workflow.clone();
                for (node, wanted) in made.nodes.iter_mut().zip(&mut wanted.nodes) {
                    for config in [&mut node.config, &mut wanted.config] {
                        crate::workflow_document::remap_config_references(config, &map).unwrap();
                    }
                }
                in_your_words(&mut made, language);
                for (made, wanted) in made.nodes.iter().zip(&wanted.nodes) {
                    let about = format!("{} {} {}", template.id, language.code(), made.id);
                    assert_eq!(made.config, wanted.config, "{about}");
                }
            }
        }
    }
}
