//! Passwords and keys in a template, which others may get as a file.
//!
//! Only what looks like one counts: a text about passwords, a reference such
//! as `{{input.token}}` and the name of a saved key are fine. These are rules
//! and they miss things. Mirrored by `src/lib/template-secrets.ts`;
//! `src/test/template-secrets.json` pins both.

use super::Template;
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;

/// Names whose value is a password, which can have several words.
const PASSWORD: &str =
    r"pass(?:word|wd|phrase|code)|pwd|passwort|kennwort|wachtwoord|mot de passe|contraseña";
/// Names whose value is a key.
const KEY: &str = r"secret|token|(?:api|access|secret|private)[ _-]?key";
const VALUE: &str = r#"[^\s"'”,;<>&]"#;
const START: &str = "(?:^|[^A-Za-z0-9_])";

struct Rules {
    /// What a run fills in.
    reference: Regex,
    private_key: Regex,
    /// How the keys of well-known services begin.
    known: Regex,
    signed: Regex,
    /// `https://ana:secret@shop.example.com`
    sign_in: Regex,
    bearer: Regex,
    basic: Regex,
    /// `password: …`, `"apiKey": "…"`, `TOKEN=…`
    field: Regex,
    said: Regex,
    in_address: Regex,
    /// An address that lets in everybody who knows it.
    hook: Regex,
    long: Regex,
    in_link: Regex,
    /// One word of a sentence, such as `Never` or `sign-in`.
    word: Regex,
    /// What stands there when nothing was filled in.
    empty: Regex,
    /// The value comes from another place: `$TOKEN`, `os.environ[`, `a.token`.
    is_reference: Regex,
    in_code: Regex,
    constant: Regex,
    dotted: Regex,
    is_secret: Regex,
    is_password: Regex,
    camel: Regex,
    between: Regex,
    scheme: Regex,
    assigned: Regex,
    option: Regex,
}

impl Rules {
    fn new() -> Result<Self, regex::Error> {
        let rule = |text: &str| Regex::new(text);
        let named = format!("{PASSWORD}|{KEY}");
        Ok(Self {
            reference: rule(r"\{\{[^{}]*\}\}")?,
            private_key: rule("-----BEGIN [A-Z0-9 ]*PRIVATE KEY")?,
            known: rule(&format!(
                r"{START}((?:gh[opusr]_|github_pat_|glpat-|sk-|[prs]k_(?:live|test)_|xox[abeoprs]-|xapp-|AKIA|ASIA|AIza|hf_|npm_|gsk_|dop_v1_|shpat_|whsec_|SG\.|ya29\.)[A-Za-z0-9_.-]{{12,}})"
            ))?,
            signed: rule(&format!(
                r"{START}(eyJ[A-Za-z0-9_-]{{8,}}\.[A-Za-z0-9_-]{{8,}})"
            ))?,
            sign_in: rule(r"://[^\s/:@]{1,100}:([^\s/@]{1,200})@")?,
            bearer: rule(&format!(
                r"(?i){START}bearer[ \t]+([A-Za-z0-9._~+/=-]{{12,}})"
            ))?,
            basic: rule(&format!(r"(?i){START}basic[ \t]+([A-Za-z0-9+/=]{{12,}})"))?,
            field: rule(&format!(
                r#"(?i)(?:{named})["'*]{{0,3}}[ \t]*[:=]([ \t]*["'“*]{{0,3}})({VALUE}{{4,}})"#
            ))?,
            said: rule(&format!(
                r#"(?i)(?:{named})[ \t]+(?:is|est|ist|es)[ \t]+["'“]?({VALUE}{{6,}})"#
            ))?,
            in_address: rule(r#"(?i)[?&](?:key|auth|sig|signature)=([^\s"'<>&#]{16,})"#)?,
            hook: rule(
                r#"(?i)://(?:[^\s"'<>]*[/.])?(?:web)?hooks?[^\s/"'<>]*/(?:[^\s/"'<>]+/)*([^\s/"'<>?#]{6,})"#,
            )?,
            long: rule("[A-Za-z0-9_-]{32,}")?,
            in_link: rule(r#"://[^\s"'<>]*$"#)?,
            word: rule(r"^\p{L}[\p{Ll}/-]*$")?,
            empty: rule(
                "(?i)^(?:null|none|true|false|string|required|optional|undefined|hidden|unknown|empty|password|secret|token)$",
            )?,
            is_reference: rule(r"(?i)^(?:[{$%@<]|[~.]?/|(?:file|env):|id=)|\{\{")?,
            in_code: rule(r"[(\[]")?,
            constant: rule("^[A-Z_]+$")?,
            dotted: rule(r"^[A-Za-z_]+(?:\.[A-Za-z_]+)+$")?,
            is_secret: rule(&format!(
                "(?i)(?:^| )(?:{named}|pass|authorization|(cookie))$"
            ))?,
            is_password: rule(&format!("(?i)(?:^| )(?:{PASSWORD}|pass)$"))?,
            camel: rule("([a-z])([A-Z])")?,
            between: rule(r"[^\p{L}\p{N}]+")?,
            scheme: rule(r"(?i)^(?:bearer|basic|token)[ \t]+")?,
            assigned: rule(r"(?s)^-{0,2}([A-Za-z0-9_-]+)=(.*)$")?,
            option: rule("^--?[A-Za-z0-9_-]+$")?,
        })
    }

    fn filled(&self, value: &str) -> bool {
        !self.empty.is_match(value)
            && !self.is_reference.is_match(value)
            && !self.in_code.is_match(value)
            && !self.constant.is_match(value)
            && !self.dotted.is_match(value)
    }

    fn code(&self, value: &str) -> bool {
        let sure = |part: &str| part.len() >= 4 && digit(part) && letter(part);
        self.filled(value) && parts(value).any(sure)
    }

    /// The first password or key in a text.
    fn in_text(&self, whole: &str) -> Option<String> {
        let text = self.reference.replace_all(whole, "{{}}");
        let text = text.as_ref();
        if self.private_key.is_match(text) {
            return Some("-----BEGIN PRIVATE KEY-----".into());
        }
        let first = |rule: &Regex, sure: &dyn Fn(&str, &str) -> bool| {
            rule.captures_iter(text).find_map(|hit| {
                let value = hit.get(hit.len() - 1)?.as_str();
                let value = value.trim_end_matches(['.', ')', '*', '`']);
                let before = hit.get(1).filter(|_| hit.len() > 2);
                sure(value, before.map_or("", |one| one.as_str())).then(|| value.to_string())
            })
        };
        let in_link = |value: &str| {
            let at = text.find(value).unwrap_or(0);
            self.in_link.is_match(&text[..at])
        };
        first(&self.known, &|_, _| true)
            .or_else(|| first(&self.signed, &|_, _| true))
            .or_else(|| first(&self.sign_in, &|value, _| self.filled(value)))
            .or_else(|| first(&self.bearer, &|value, _| digit(value)))
            .or_else(|| {
                first(&self.basic, &|value, _| {
                    mixed(value) || value.ends_with('=')
                })
            })
            .or_else(|| {
                first(&self.field, &|value, before| {
                    // “Password: never write it down” is a sentence.
                    let after_space = !before.is_empty() && before.trim().is_empty();
                    value.chars().count() >= 4
                        && self.filled(value)
                        && !(after_space && self.word.is_match(value))
                })
            })
            .or_else(|| first(&self.said, &|value, _| self.code(value)))
            .or_else(|| first(&self.in_address, &|value, _| self.code(value)))
            .or_else(|| first(&self.hook, &|value, _| self.code(value)))
            // The id of a document looks the same, but there it is part of an
            // address.
            .or_else(|| {
                first(&self.long, &|value, _| {
                    parts(value).any(|part| part.len() >= 24 && mixed(part)) && !in_link(value)
                })
            })
    }

    /// The value of a header, a field of an app or an option that is named so.
    fn in_pair(&self, name: &str, whole: &str) -> Option<String> {
        let name = self.camel.replace_all(name, "$1 $2");
        let name = self.between.replace_all(&name, " ");
        let named = self.is_secret.captures(name.trim())?;
        let value = self.scheme.replace(whole.trim(), "");
        if value.chars().count() < 4 {
            return None;
        }
        // A key has no spaces, so a text with some says what belongs there. A
        // password can.
        if value.contains(char::is_whitespace) && self.is_password.is_match(name.trim()) {
            return (!self.is_reference.is_match(&value)).then(|| value.into_owned());
        }
        if !self.filled(&value) {
            return None;
        }
        // A cookie can hold several values, also harmless ones.
        let sure = match named.get(1) {
            Some(_) => digit(&value) && letter(&value),
            None => !value.contains(char::is_whitespace),
        };
        sure.then(|| value.into_owned())
    }

    fn in_arguments(&self, all: &[Value]) -> Option<String> {
        let mut option = "";
        for one in all.iter().filter_map(Value::as_str) {
            let assigned = self.assigned.captures(one).and_then(|hit| {
                let (name, value) = (hit.get(1)?.as_str(), hit.get(2)?.as_str());
                self.in_pair(name, value)
            });
            let is_option = self.option.is_match(one);
            let found = match is_option {
                true => assigned,
                false => assigned.or_else(|| self.in_pair(option, one)),
            };
            if found.is_some() {
                return found;
            }
            option = if is_option { one } else { "" };
        }
        None
    }

    /// The first password or key below a value.
    fn find(&self, value: &Value, name: &str) -> Option<String> {
        match value {
            Value::String(text) => self.in_text(text),
            Value::Array(all) => (name == "args")
                .then(|| self.in_arguments(all))
                .flatten()
                .or_else(|| all.iter().find_map(|one| self.find(one, ""))),
            Value::Object(all) => {
                let text = |key: &str| all.get(key).and_then(Value::as_str);
                // A header, a value of an address or a question at the start.
                let given = text("value").or_else(|| text("default"));
                let pair = text("name").zip(given);
                pair.and_then(|(name, value)| self.in_pair(name, value))
                    .or_else(|| {
                        all.iter().find_map(|(key, one)| {
                            // Only the name of a key that is saved on a computer.
                            if name == "auth" && key == "key" {
                                return None;
                            }
                            let named = matches!(name, "mcpArgs" | "workflowInputs" | "fields");
                            (one.as_str().filter(|_| named))
                                .and_then(|text| self.in_pair(key, text))
                                .or_else(|| self.find(one, key))
                        })
                    })
            }
            _ => None,
        }
    }
}

fn digit(text: &str) -> bool {
    text.contains(|c: char| c.is_ascii_digit())
}

fn letter(text: &str) -> bool {
    text.contains(|c: char| c.is_ascii_alphabetic())
}

/// Letters of both cases and digits, as no word has.
fn mixed(text: &str) -> bool {
    digit(text)
        && text.contains(|c: char| c.is_ascii_lowercase())
        && text.contains(|c: char| c.is_ascii_uppercase())
}

fn parts(text: &str) -> impl Iterator<Item = &str> {
    text.split(['.', '_', '-'])
}

fn rules() -> Option<&'static Rules> {
    static RULES: OnceLock<Option<Rules>> = OnceLock::new();
    // That each of them can be read is checked by the tests.
    RULES.get_or_init(|| Rules::new().ok()).as_ref()
}

/// Why this template cannot be kept or sent, when it has a password in it.
pub(super) fn problem(template: &Template) -> Option<String> {
    let rules = rules()?;
    let find = |value: serde_json::Result<Value>| rules.find(&value.ok()?, "");
    let shown = |secret: &str| -> String {
        let letters = if secret.chars().count() >= 12 { 4 } else { 1 };
        secret.chars().take(letters).collect()
    };
    for node in &template.workflow.nodes {
        if let Some(found) = find(serde_json::to_value(node)) {
            let label = node.label.as_deref().unwrap_or(&node.id);
            let start = shown(&found);
            return Some(format!("The step “{label}” has something in it that looks like a password or a key: “{start}…”. Take it out. A step can use a saved key instead."));
        }
    }
    let workflow = serde_json::to_value(&template.workflow).map(|mut workflow| {
        if let Some(all) = workflow.as_object_mut() {
            all.remove("nodes");
        }
        workflow
    });
    let start = shown(&find(serde_json::to_value((
        &template.name,
        &template.description,
        workflow.ok()?,
        &template.start,
        &template.sources,
    )))?);
    Some(format!("The template has something in it that looks like a password or a key: “{start}…”. Take it out. A step can use a saved key instead."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_and_the_preview_agree_on_what_a_key_looks_like() {
        let shared: Value =
            serde_json::from_str(include_str!("../../../../src/test/template-secrets.json"))
                .unwrap();
        let rules = Rules::new().unwrap();
        let cases = shared["cases"].as_array().unwrap();
        assert!(cases.len() > 40);
        for case in cases {
            let found = rules.find(&case["in"], "");
            assert_eq!(found.as_deref(), case["found"].as_str(), "{}", case["in"]);
        }
    }

    #[test]
    fn no_built_in_template_has_a_key() {
        for template in super::super::builtin_templates() {
            assert_eq!(problem(&template), None, "{}", template.id);
        }
    }

    #[test]
    fn the_problem_names_the_step_and_shows_only_how_the_key_begins() {
        let mut template = super::super::builtin_templates().remove(0);
        template.workflow.nodes[1].label = Some("Get the news".into());
        template.workflow.nodes[1].config.message = Some("Use ghp_0123456789abcdefghij".into());
        assert_eq!(
            problem(&template).as_deref(),
            Some("The step “Get the news” has something in it that looks like a password or a key: “ghp_…”. Take it out. A step can use a saved key instead.")
        );
        template.workflow.nodes[1].config.message = None;
        template.description = "The password is hunter22.".into();
        let problem = problem(&template).unwrap();
        assert!(problem.starts_with("The template has"), "{problem}");
        assert!(problem.contains("“h…”"), "{problem}");
    }
}
