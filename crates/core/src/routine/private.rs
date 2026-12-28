//! What a file must not tell about its author, found in every text of it.
//!
//! The rules are those of `redact.rs`: they miss things and they mark too
//! much. So a key stops the file, and for everything else the person decides:
//! put another word in its place, or keep it.

use super::{Routine, Sample};
use crate::redact::{self, Kind};
use crate::workflow::Workflow;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// Something that was found. Mirrors `RoutineFind` in `src/lib/routine.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Find {
    pub kind: Kind,
    /// A key only shows how it begins.
    pub value: String,
    /// Where it stands, in words.
    pub places: Vec<String>,
    /// The word that takes its place.
    pub word: String,
    /// It opens something, so the file cannot have it.
    pub blocks: bool,
    /// Only in examples, whose values the person called made up.
    pub made_up: bool,
}

/// What the person wants for a value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub value: String,
    pub keep: bool,
}

/// What this computer knows about the person.
pub type Known = Vec<(Kind, String)>;

pub fn known_here() -> Known {
    let mut known = redact::of_this_computer();
    let home = crate::workspace::home_dir();
    let own = home.as_deref().and_then(Path::file_name);
    if let Some(own) = own.map(|name| name.to_string_lossy().into_owned()) {
        let common = ["root", "home", "user", "users", "admin", "runner", "test"];
        let named = own.chars().count() > 2 && !common.contains(&own.to_lowercase().as_str());
        if named && !known.iter().any(|(_, value)| *value == own) {
            known.push((Kind::Person, own));
        }
    }
    known
}

/// Addresses that nobody has: they are there for examples.
fn is_reserved(host: &str) -> bool {
    let host = host.to_lowercase();
    let host = host.split(':').next().unwrap_or("");
    let under = |name: &str| host == name || host.ends_with(&format!(".{name}"));
    ["example.com", "example.org", "example.net", "example.edu"]
        .into_iter()
        .chain(["example", "test", "invalid", "localhost"])
        .any(under)
        || ["192.0.2.", "198.51.100.", "203.0.113.", "127."]
            .iter()
            .any(|start| host.starts_with(start))
}

fn host_of(link: &str) -> &str {
    let rest = link.split_once("://").map_or(link, |(_, rest)| rest);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    host.rsplit_once('@').map_or(host, |(_, host)| host)
}

/// An address that lets anybody in who has it: a webhook, a link with a
/// password or a signature in it.
fn opens(link: &str) -> bool {
    let lower = link.to_lowercase();
    let rest = lower.split_once("://").map_or(lower.as_str(), |(_, r)| r);
    let (place, query) = rest.split_once('?').unwrap_or((rest, ""));
    let mut parts = place.split('/');
    let host = parts.next().unwrap_or("");
    let hooks = |part: &str| {
        part.split(['.', '-', '_'])
            .any(|word| matches!(word, "hook" | "hooks" | "webhook" | "webhooks"))
    };
    const NAMES: &[&str] = &[
        "key",
        "apikey",
        "api_key",
        "token",
        "access_token",
        "auth",
        "secret",
        "sig",
        "signature",
        "password",
        "pwd",
        "code",
    ];
    // Long, with letters and digits: nobody chose such a name.
    let random = |part: &str| {
        part.len() >= 20
            && part.chars().any(|c| c.is_ascii_digit())
            && part.chars().any(|c| c.is_ascii_alphabetic())
            && !part.contains(['-', '.', '_', ' '])
    };
    let parts: Vec<&str> = parts.collect();
    let last = parts.iter().rposition(|part| !part.is_empty());
    host.contains('@')
        || (hooks(host) && last.is_some())
        || (parts.iter()).position(|part| hooks(part)) < last && parts.iter().any(|p| hooks(p))
        || parts.iter().any(|part| random(part))
        || query.split('&').any(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            NAMES.contains(&name) && value.len() >= 4 && !value.starts_with("{{")
        })
}

/// A place in a text that the person has to decide about, in bytes.
struct Spot {
    kind: Kind,
    start: usize,
    end: usize,
    blocks: bool,
}

/// `{{…}}` alone is a value that a run fills in.
fn only_values(text: &str) -> bool {
    let text = text.trim();
    let inner = text.strip_prefix("{{").and_then(|t| t.strip_suffix("}}"));
    inner.is_some_and(|inner| !inner.contains("{{"))
}

/// Everything in a text, also in a very long one. The rules read only the start
/// of a text, so a long one comes in parts.
fn found_in(text: &str, known: &redact::Known<'_>) -> Vec<redact::Found> {
    const PART: usize = 100_000;
    if text.len() <= PART {
        return redact::find_with(text, known);
    }
    let mut found = Vec::new();
    let mut from = 0;
    while from < text.len() {
        let most = text.floor_char_boundary((from + PART).min(text.len()));
        let part = &text[from..most];
        // Not in the middle of a value.
        let end = match part.rfind(['\n', ' ']) {
            Some(at) if most < text.len() => at + 1,
            _ => part.len(),
        };
        let part = &part[..end];
        found.extend(
            redact::find_with(part, known)
                .into_iter()
                .map(|one| redact::Found {
                    start: from + one.start,
                    end: from + one.end,
                    ..one
                }),
        );
        from += part.len().max(1);
    }
    found
}

fn spots(text: &str, known: &redact::Known<'_>) -> Vec<Spot> {
    let mut found = Vec::new();
    for one in found_in(text, known) {
        let mut end = one.end;
        let mut value = &text[one.start..end];
        // A value in an address or in a password is filled in by a run.
        if let Some(at) = value.find("{{").filter(|_| one.kind != Kind::Person) {
            value = &value[..at];
            end = one.start + at;
        }
        if value.trim().is_empty() || only_values(value) {
            continue;
        }
        let harmless = match one.kind {
            Kind::Mail => value.rsplit_once('@').is_some_and(|(_, h)| is_reserved(h)),
            Kind::Link => value.ends_with("://") || (is_reserved(host_of(value)) && !opens(value)),
            Kind::Host => is_reserved(value),
            _ => false,
        };
        if harmless {
            continue;
        }
        let blocks = match one.kind {
            // “The password is wrong” tells no password.
            Kind::Secret => {
                let before = text[..one.start].trim_end_matches(['"', '\'', '“', ' ', '\t']);
                !(before.to_lowercase().ends_with(" is")
                    && (value.trim_end_matches(['.', '!', '?']).chars())
                        .all(|c| c.is_lowercase() && c.is_alphabetic()))
            }
            Kind::Link => opens(value),
            _ => false,
        };
        found.push(Spot {
            kind: if blocks { Kind::Secret } else { one.kind },
            start: one.start,
            end,
            blocks,
        });
    }
    found
}

/// Where a text of the file stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum As {
    Words,
    /// Other parts of the file point to it, so it has no spaces.
    Name,
}

type Path_ = Vec<String>;

/// Whether the text at this place is a name that other parts point to.
fn is_name(path: &[String]) -> bool {
    let at = |back: usize| {
        path.len()
            .checked_sub(back)
            .and_then(|index| path.get(index))
            .map_or("", String::as_str)
    };
    match at(1) {
        "id" | "source" | "target" | "nodeId" | "left" => at(2) != "data",
        "step" => at(3) == "answers",
        "name" => at(3) == "inputs" && path.first().is_some_and(|one| one == "workflow"),
        _ => matches!(at(2), "contextRefs" | "inputRefs"),
    }
}

/// Calls `each` with every text and its place. The names of the inputs of an
/// example are texts too.
fn walk(value: &mut Value, path: &mut Path_, each: &mut dyn FnMut(&mut String, &[String], As)) {
    match value {
        Value::String(text) => {
            let kind = if is_name(path) { As::Name } else { As::Words };
            each(text, path, kind);
        }
        Value::Array(all) => {
            for (at, one) in all.iter_mut().enumerate() {
                path.push(at.to_string());
                walk(one, path, each);
                path.pop();
            }
        }
        Value::Object(all) => {
            let named = path.first().is_some_and(|one| one == "routine")
                && path.last().is_some_and(|one| one == "inputs");
            if named {
                let old = std::mem::take(all);
                for (mut name, one) in old {
                    each(&mut name, path, As::Name);
                    all.insert(name, one);
                }
            }
            for (name, one) in all.iter_mut() {
                path.push(name.clone());
                walk(one, path, each);
                path.pop();
            }
        }
        _ => {}
    }
}

/// A setting of a step, for people.
fn setting(name: &str) -> &str {
    match name {
        "prompt" => "the task",
        "message" => "the text",
        "subject" => "the title",
        "args" => "the command",
        "executable" => "the program",
        "workingDir" => "the folder",
        "scriptFile" => "the script",
        "http" => "the address and what goes with it",
        "website" => "the website",
        "data" => "the list and what happens to it",
        "file" => "the file",
        "condition" => "the condition",
        "mcpArgs" | "appAction" => "what the app gets",
        "checks" => "the checks of the answer",
        "mcpServerId" | "mcpTool" => "the app",
        "gitOp" | "githubOp" => "what it does there",
        "ticketKey" => "the ticket",
        "sendTo" => "who gets it",
        "draft" => "the mailbox",
        "unfinished" => "what is missing",
        "agentRole" => "the role of the AI",
        "requiredTools" => "the tools",
        _ => "a setting",
    }
}

/// The place of a text, in words.
fn place(root: &Value, path: &[String]) -> String {
    let at = |index: usize| path.get(index).map_or("", String::as_str);
    let named = |list: &str, key: &str| {
        let index: usize = at(2).parse().unwrap_or(usize::MAX);
        let one = &root[at(0)][list][index];
        let name = one[key].as_str().filter(|name| !name.trim().is_empty());
        let name = name.or_else(|| one["id"].as_str().or_else(|| one["name"].as_str()));
        super::short(name.unwrap_or(""), 60)
    };
    match (at(0), at(1)) {
        ("workflow", "name") => "The name of the workflow".into(),
        ("workflow", "nodes") => {
            let step = named("nodes", "label");
            match at(3) {
                "config" => format!("The step “{step}”: {}", setting(at(4))),
                _ => format!("The name of the step “{step}”"),
            }
        }
        ("workflow", "inputs") => {
            format!("The question “{}” at the start", named("inputs", "label"))
        }
        ("workflow", "defaults") if at(2) == "aiRules" => "The rules for every AI step".into(),
        ("workflow", _) => "The settings of the workflow".into(),
        ("routine", "description") => "The description".into(),
        ("routine", "license") => "The licence".into(),
        ("routine", "author") => "The author".into(),
        ("routine", "examples") => {
            let example = named("examples", "name");
            let part = match at(3) {
                "inputs" => "its values",
                "answers" => "the answer of a step",
                "expected" => "its result",
                _ => "its name",
            };
            format!("The example “{example}”: {part}")
        }
        _ => "The file".into(),
    }
}

/// The texts of a file as one value, with the places that [`place`] knows.
fn parts(workflow: &Workflow, routine: &Routine) -> Value {
    serde_json::json!({
        "workflow": workflow,
        "routine": {
            "description": routine.description,
            "license": routine.license,
            "author": routine.author,
            "examples": routine.examples,
        },
    })
}

/// The word that stands for a value. It can stand where the value stood.
fn word(kind: Kind, number: usize) -> String {
    match kind {
        Kind::Person => format!("Person {number}"),
        Kind::Mail => format!("person{number}@example.com"),
        Kind::Phone => format!("Phone {number}"),
        Kind::Amount => format!("Amount {number}"),
        Kind::Folder => format!("~/Folder-{number}"),
        Kind::Host => format!("host{number}.example.com"),
        Kind::Link => format!("https://example.com/{number}"),
        Kind::Secret => format!("Secret {number}"),
        Kind::Account => format!("Account {number}"),
    }
}

/// The number of a value that is such a word already, for example in a routine
/// that came as a file itself.
fn number_of(kind: Kind, value: &str) -> Option<usize> {
    let digits: String = value.chars().filter(char::is_ascii_digit).collect();
    let number = digits.parse().ok()?;
    (word(kind, number) == value).then_some(number)
}

fn slug(word: &str) -> String {
    let mapped = word
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' });
    let text: String = mapped.collect();
    text.trim_matches('-').to_lowercase()
}

/// How a key is shown: enough to know which one it is.
fn masked(value: &str) -> String {
    let link = value.split_once("://").map(|(scheme, _)| {
        let host = host_of(value);
        format!("{scheme}://{host}/…")
    });
    link.unwrap_or_else(|| {
        let shown = if value.chars().count() >= 12 { 4 } else { 1 };
        let start: String = value.chars().take(shown).collect();
        format!("{start}…")
    })
}

/// Everything in the file that needs a decision, or that stops it.
pub(crate) fn search(workflow: &Workflow, routine: &Routine, known: &Known) -> Vec<Find> {
    let mut root = parts(workflow, routine);
    let names = root.clone();
    let folders = folders_of(workflow, &routine.examples);
    let people = people_in(&mut root);
    let known: Vec<(Kind, &str)> = (known.iter())
        .map(|(kind, value)| (*kind, value.as_str()))
        .chain(folders.iter().map(|folder| (Kind::Folder, folder.as_str())))
        .chain(people.iter().map(|name| (Kind::Person, name.as_str())))
        .collect();
    let mut found: Vec<Find> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut taken: HashSet<(Kind, usize)> = HashSet::new();
    let mut before = String::new();
    let mut keys: Vec<String> = Vec::new();
    walk(&mut root, &mut Vec::new(), &mut |text, path, _| {
        let example = path.get(1).is_some_and(|part| part == "examples");
        let author = path.get(1).is_some_and(|part| part == "author");
        let mut add = |kind: Kind, value: &str, blocks: bool| {
            if let Some(number) = number_of(kind, value) {
                taken.insert((kind, number));
                return;
            }
            let place = place(&names, path);
            if let Some(known) = index.get(value).and_then(|at| found.get_mut(*at)) {
                known.made_up &= example;
                known.blocks |= blocks;
                if !known.places.contains(&place) {
                    known.places.push(place);
                }
                return;
            }
            index.insert(value.into(), found.len());
            found.push(Find {
                kind,
                value: value.into(),
                places: vec![place],
                word: String::new(),
                blocks,
                made_up: example,
            });
        };
        for spot in spots(text, &known) {
            let value = &text[spot.start..spot.end];
            if spot.blocks {
                keys.push(value.into());
            }
            // The author gives a name of their own.
            if !author || spot.blocks {
                add(spot.kind, value, spot.blocks);
            }
        }
        // `password` and its value stand apart in a file, and so do
        // `--token` and what comes after it.
        let own = context(&names, path).unwrap_or_else(|| std::mem::take(&mut before));
        if !own.is_empty() && !text.contains('\n') {
            let line = format!("{own}: {text}");
            for spot in spots(&line, &[]) {
                if spot.blocks && spot.start > own.len() {
                    keys.push(line[spot.start..spot.end].into());
                    add(spot.kind, &line[spot.start..spot.end], spot.blocks);
                }
            }
        }
        before = option_name(text, path);
    });
    keys.sort_by_key(|key| std::cmp::Reverse(key.len()));
    let mut counts: HashMap<Kind, usize> = HashMap::new();
    for one in &mut found {
        let number = counts.entry(one.kind).or_default();
        *number += 1;
        while taken.contains(&(one.kind, *number)) {
            *number += 1;
        }
        one.word = word(one.kind, *number);
        if one.blocks {
            one.kind = Kind::Secret;
        }
        // A key can also stand in the name of a step, or in a longer value.
        for key in &keys {
            let shown = masked(key);
            one.value = one.value.replace(key, &shown);
            for place in &mut one.places {
                *place = place.replace(key, &shown);
            }
        }
        one.places.dedup();
    }
    found
}

/// The names of people in the whole file. In one text it is clear that a word
/// is a name, and in another one it is not.
fn people_in(root: &mut Value) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    walk(root, &mut Vec::new(), &mut |text, path, _| {
        if path.get(1).is_some_and(|part| part == "author") {
            return;
        }
        for spot in spots(text, &[]) {
            if spot.kind != Kind::Person {
                continue;
            }
            let whole = &text[spot.start..spot.end];
            let parts = whole.split_whitespace();
            let parts = parts.filter(|part| part.chars().next().is_some_and(char::is_uppercase));
            for name in std::iter::once(whole).chain(parts) {
                if name.chars().count() > 2 && !found.iter().any(|known| known == name) {
                    found.push(name.into());
                }
            }
        }
    });
    found
}

/// The name that a value has in a pair, a header, a question or a table.
fn context(root: &Value, path: &[String]) -> Option<String> {
    let last = path.last()?;
    if last.parse::<usize>().is_ok() {
        return None;
    }
    if matches!(last.as_str(), "value" | "default" | "text" | "right") {
        let mut above = root;
        for part in &path[..path.len() - 1] {
            above = match part.parse::<usize>() {
                Ok(index) => &above[index],
                Err(_) => &above[part.as_str()],
            };
        }
        if let Some(name) = above["name"].as_str() {
            return Some(name.to_string());
        }
    }
    Some(last.clone())
}

/// `token` for the argument `--token`: the next one is its value.
fn option_name(text: &str, path: &[String]) -> String {
    let argument = path.iter().any(|part| part == "args");
    if !argument || !text.starts_with('-') || text.contains(['=', ' ']) {
        return String::new();
    }
    text.trim_start_matches('-').to_string()
}

/// Folders of the settings that name one. A rule for texts can miss them.
pub(super) fn folders_of(workflow: &Workflow, samples: &[Sample]) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut add = |path: &str, whole: bool| {
        let path = path.trim();
        let folder = if whole && !path.contains("{{") {
            // `x` is no part of it: it only makes the last folder count.
            super::fit::own_folder(&format!("{}/x", path.trim_end_matches(['/', '\\'])))
                .map(str::to_string)
        } else {
            super::fit::own_folder(path).map(str::to_string)
        };
        found.extend(folder.filter(|folder| !found.contains(folder)));
    };
    let project = workflow.defaults.as_ref();
    if let Some(folder) = project.and_then(|one| one.repo_dir.as_deref()) {
        add(folder, true);
    }
    for node in &workflow.nodes {
        for (path, folder) in super::fit::paths_of(node) {
            add(path, folder);
        }
    }
    for input in &workflow.inputs {
        let Some(kind) = input.path_kind() else {
            continue;
        };
        let given = samples.iter().filter_map(|one| one.inputs.get(&input.name));
        for value in given.chain(&input.default) {
            for path in input.paths_in(value) {
                add(&path, kind == "folder");
            }
        }
    }
    found
}

/// What is left to decide: everything that stops the file, and every value
/// that the person said nothing about.
pub(crate) fn undecided<'a>(
    finds: &'a [Find],
    decisions: &'a [Decision],
) -> impl Iterator<Item = &'a Find> {
    finds
        .iter()
        .filter(|find| find.blocks || !decisions.iter().any(|one| one.value == find.value))
}

/// The same file with other words where the person wants them.
pub(crate) fn replaced(
    workflow: &Workflow,
    routine: &Routine,
    finds: &[Find],
    decisions: &[Decision],
) -> Result<(Workflow, Routine), String> {
    let gone = |find: &&Find| {
        !find.blocks && (decisions.iter()).any(|one| one.value == find.value && !one.keep)
    };
    let words: Vec<(Kind, &str, &str)> = (finds.iter().filter(gone))
        .map(|find| (find.kind, find.value.as_str(), find.word.as_str()))
        .collect();
    if words.is_empty() {
        return Ok((workflow.clone(), routine.clone()));
    }
    let mut root = parts(workflow, routine);
    walk(&mut root, &mut Vec::new(), &mut |text, _, how| {
        *text = swapped(text, &words, how);
    });
    let broken = |error: serde_json::Error| format!("The file could not be written: {error}");
    let mut routine = routine.clone();
    let text = |value: &Value| value.as_str().unwrap_or("").to_string();
    routine.description = text(&root["routine"]["description"]);
    routine.license = text(&root["routine"]["license"]);
    routine.examples =
        serde_json::from_value(root["routine"]["examples"].take()).map_err(broken)?;
    let workflow = serde_json::from_value(root["workflow"].take()).map_err(broken)?;
    Ok((workflow, routine))
}

/// A text with other words. A name in `{{…}}` stays one name.
fn swapped(text: &str, words: &[(Kind, &str, &str)], how: As) -> String {
    let known: Vec<(Kind, &str)> = words
        .iter()
        .map(|(kind, value, _)| (*kind, *value))
        .collect();
    let mut out = String::new();
    let mut from = 0;
    for spot in spots(text, &known) {
        let value = &text[spot.start..spot.end];
        let Some((_, _, word)) = words.iter().find(|(_, one, _)| *one == value) else {
            continue;
        };
        let before = &text[..spot.start];
        let inside = before.rfind("{{") > before.rfind("}}");
        out.push_str(&text[from..spot.start]);
        if inside || how == As::Name {
            out.push_str(&slug(word));
        } else {
            out.push_str(word);
        }
        from = spot.end;
    }
    out.push_str(&text[from..]);
    out
}

/// A text with some values changed, longest first. For an example that a
/// person makes up from a real one.
pub(crate) fn with_words(text: &str, words: &[(Kind, String, String)]) -> String {
    let words: Vec<(Kind, &str, &str)> = (words.iter())
        .map(|(kind, value, word)| (*kind, value.as_str(), word.as_str()))
        .collect();
    swapped(text, &words, As::Words)
}

/// Every text below a value, changed in its place.
pub(crate) fn each_text(value: &mut Value, change: &dyn Fn(&str) -> String) {
    match value {
        Value::String(text) => *text = change(text),
        Value::Array(all) => all.iter_mut().for_each(|one| each_text(one, change)),
        Value::Object(all) => all.values_mut().for_each(|one| each_text(one, change)),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_that_opens_something_is_a_key() {
        for link in [
            "https://hooks.slack.com/services/T0/B0/x",
            "https://discord.com/api/webhooks/123/abc",
            "https://ana:secret@shop.example.be/",
            "https://shop.be/export?token=abcd1234",
            "https://shop.be/share/a1b2c3d4e5f6a7b8c9d0e1",
        ] {
            assert!(opens(link), "{link}");
        }
        for link in [
            "https://shop.be/news",
            "https://shop.be/help/webhooks",
            "https://shop.be/search?q=chairs&code={{input.code}}",
            "https://shop.be/2026/a-very-long-title-of-a-page-with-20-words",
        ] {
            assert!(!opens(link), "{link}");
        }
    }

    #[test]
    fn values_that_a_run_fills_in_and_addresses_for_examples_are_no_find() {
        for text in [
            "Authorization: Bearer {{input.token}}",
            "password: {{input.password}}",
            "Mail noor@example.com or see https://example.org/a and shop.test",
        ] {
            assert_eq!(spots(text, &[]).len(), 0, "{text}");
        }
        let text = "Open https://shop.be/{{input.page}} now";
        let found = spots(text, &[]);
        assert_eq!(&text[found[0].start..found[0].end], "https://shop.be/");
    }

    #[test]
    fn a_sentence_about_a_password_does_not_stop_the_file() {
        let blocks = |text: &str| -> Vec<bool> {
            spots(text, &[]).into_iter().map(|one| one.blocks).collect()
        };
        assert_eq!(blocks("Say that the password is wrong."), [false]);
        assert_eq!(blocks("The password is hunter22."), [true]);
        assert_eq!(blocks("password: wrong"), [true]);
    }

    #[test]
    fn a_word_in_a_name_of_a_value_keeps_the_name_whole() {
        let words = vec![(Kind::Person, "Joost", "Person 1")];
        assert_eq!(
            swapped("Hi Joost, {{node.ask-Joost.output}}", &words, As::Words),
            "Hi Person 1, {{node.ask-person-1.output}}"
        );
        assert_eq!(swapped("ask-Joost", &words, As::Name), "ask-person-1");
    }
}
