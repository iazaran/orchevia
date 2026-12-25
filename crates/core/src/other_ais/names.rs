//! What a workflow is called for another AI, and what that AI is called here.

use sha2::{Digest, Sha256};

/// The tool that tells how a run is doing. No workflow gets this name.
pub const STATUS_TOOL: &str = "orchevia_run_status";
/// Some apps allow 60 letters for the name of the app and the tool together.
const MOST_LETTERS: usize = 40;
/// How much of the name that an app gives itself is kept.
const MOST_OF_APP: usize = 60;

/// The words for an app that does not say its name.
pub const NO_NAME: &str = "another app";

/// Letters that are two letters, or that do not come apart into a plain letter
/// and a mark.
fn plain(letter: char) -> Option<&'static str> {
    Some(match letter {
        'ß' => "ss",
        'æ' => "ae",
        'œ' => "oe",
        'ø' => "o",
        'đ' | 'ð' => "d",
        'ł' => "l",
        'þ' => "th",
        'ı' => "i",
        'ħ' => "h",
        _ => return None,
    })
}

/// A name of plain letters, digits and `_` that no other tool has. The same
/// name gives the same tool, so that an app that knows it still finds it.
pub(crate) fn tool_name(name: &str, id: &str, taken: &dyn Fn(&str) -> bool) -> String {
    let lower = name.to_lowercase();
    let apart = icu_normalizer::DecomposingNormalizerBorrowed::new_nfd().normalize(&lower);
    let mut name = String::new();
    let mut lost = false;
    for letter in apart.chars() {
        match plain(letter) {
            Some(letters) => name.push_str(letters),
            None if letter.is_ascii_alphanumeric() => name.push(letter),
            None => {
                lost |= letter.is_alphanumeric();
                let mark = ('\u{300}'..='\u{36f}').contains(&letter);
                if !mark && !name.is_empty() && !name.ends_with('_') {
                    name.push('_');
                }
            }
        }
    }
    name.truncate(MOST_LETTERS);
    let mut name = name.trim_matches('_').to_string();
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        name = format!("workflow_{name}").trim_matches('_').to_string();
        name.truncate(MOST_LETTERS);
    }
    let digest = Sha256::digest(id.as_bytes());
    let id: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    let used = |name: &str| name == STATUS_TOOL || taken(name);
    if !lost && !used(&name) {
        return name;
    }
    let with = |letters: usize| {
        let mut short = name.clone();
        short.truncate(MOST_LETTERS - letters - 1);
        format!("{}_{}", short.trim_end_matches('_'), &id[..letters])
    };
    // Two ids that begin the same are not likely, and still no reason to give
    // one workflow the name of another.
    [4, 8, 16, 32]
        .into_iter()
        .map(with)
        .find(|name| !used(name))
        .unwrap_or_else(|| with(38))
}

/// Marks that turn the direction of a text around or cannot be seen.
fn is_unseen(letter: char) -> bool {
    matches!(letter, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}'
        | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}'
        | '\u{e0000}'..='\u{e007f}')
}

/// The name that an app gives itself, as a short plain text. Nobody checks it.
pub(crate) fn app_name(name: Option<&str>, title: Option<&str>) -> String {
    let clean = |text: &str| -> String {
        let text: String = text
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .filter(|c| !is_unseen(*c))
            .collect();
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        match words.chars().count() > MOST_OF_APP {
            true => {
                let short: String = words.chars().take(MOST_OF_APP - 1).collect();
                format!("{}…", short.trim_end())
            }
            false => words,
        }
    };
    let name = clean(name.unwrap_or(""));
    // What these apps call themselves in the protocol, and what people know.
    let known = match name.to_ascii_lowercase().as_str() {
        "claude-ai" => Some("Claude Desktop"),
        "claude-code" => Some("Claude Code"),
        "codex-mcp-client" => Some("Codex"),
        "cursor-vscode" => Some("Cursor"),
        "gemini-cli-mcp-client" => Some("Gemini CLI"),
        "visual studio code" => Some("Visual Studio Code"),
        _ => None,
    };
    if let Some(known) = known {
        return known.into();
    }
    [clean(title.unwrap_or("")), name]
        .into_iter()
        .find(|text| text.chars().any(char::is_alphanumeric))
        .unwrap_or_else(|| NO_NAME.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_has_a_plain_name_that_stays() {
        let free = |name: &str| tool_name(name, "one", &|_| false);
        assert_eq!(free("Weekly report"), "weekly_report");
        assert_eq!(free("  Früh- & Spätschicht (2)! "), "fruh_spatschicht_2");
        assert_eq!(free("Žluťoučký kůň"), "zlutoucky_kun");
        assert_eq!(free("Straße"), "strasse");
        assert_eq!(free("2026 numbers"), "workflow_2026_numbers");
        assert_eq!(free("Weekly report"), free("Weekly report"));
        let long = free(&"very long name ".repeat(9));
        assert!(long.len() <= MOST_LETTERS && !long.ends_with('_'), "{long}");
        // Names of which not every letter is left.
        for name in ["Շաբաթական", "週報", "Отчёт 7", "🙂", ""] {
            let tool = free(name);
            assert!(tool.starts_with("workflow"), "{name}: {tool}");
            assert!(tool.len() <= MOST_LETTERS);
            assert!(tool
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'));
        }
        assert_ne!(free("週報"), "workflow");
    }

    #[test]
    fn no_two_tools_have_one_name() {
        let second = tool_name("Report", "one", &|name| name == "report");
        assert!(
            second.starts_with("report_") && second.len() == 11,
            "{second}"
        );
        let third = tool_name("Report", "one", &|name| name == "report" || name == second);
        assert!(third.starts_with(&second) && third.len() == 15, "{third}");
        let status = tool_name("Orchevia run status", "one", &|_| false);
        assert_ne!(status, STATUS_TOOL);
    }

    #[test]
    fn the_name_of_an_app_is_a_short_plain_text() {
        let name = |text: &str| app_name(Some(text), None);
        assert_eq!(name("claude-ai"), "Claude Desktop");
        assert_eq!(name("My\u{1b}[31m\nEditor"), "My [31m Editor");
        assert_eq!(name("evil\u{202e}gnp.exe\u{200b}"), "evilgnp.exe");
        assert_eq!(app_name(Some("tool-x"), Some("Tool X")), "Tool X");
        assert_eq!(app_name(Some("tool-x"), Some(" \u{200b} ")), "tool-x");
        assert_eq!(app_name(None, None), NO_NAME);
        assert_eq!(name("…"), NO_NAME);
        assert_eq!(name(&"n".repeat(500)).chars().count(), MOST_OF_APP);
    }
}
