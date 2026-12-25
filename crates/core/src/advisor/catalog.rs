//! What the advisor knows about work: words for topics and for what a step
//! does, the parts of each kind of work, and the next steps that exist. All of
//! it is in one file that the browser twin reads too.

use super::{By, NextKind, Part, Shape, Source, Why};
use crate::claims::plain_text;
use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

type Lists = BTreeMap<String, String>;

#[derive(Debug, Default, Deserialize)]
struct Listed {
    #[serde(default)]
    topics: BTreeMap<String, ListedTopic>,
    #[serde(default)]
    actions: BTreeMap<String, ListedAction>,
    #[serde(default)]
    then: Lists,
    #[serde(default)]
    first: Lists,
    #[serde(default)]
    and: Lists,
    #[serde(default)]
    step: Lists,
    #[serde(default)]
    replies: Vec<String>,
    #[serde(default)]
    shapes: BTreeMap<String, ListedShape>,
}

#[derive(Debug, Default, Deserialize)]
struct ListedTopic {
    words: Lists,
    /// Says little: another topic of the same text comes first.
    #[serde(default)]
    general: bool,
    /// What a person does in the end, by the name of the action.
    #[serde(default)]
    person: Vec<String>,
    #[serde(default)]
    care: Option<Why>,
    /// The ready-made assistant for this topic.
    #[serde(default)]
    assistant: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ListedAction {
    by: By,
    #[serde(default)]
    why: Option<Why>,
    words: Lists,
}

#[derive(Debug, Default, Deserialize)]
struct ListedShape {
    parts: Vec<ListedPart>,
    next: Vec<Next>,
    /// The ready-made workflow for one topic.
    #[serde(default, rename = "for")]
    by_topic: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
enum ListedPart {
    Plain(String, By),
    Person(String, By, Why),
}

/// A next step that exists.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Next {
    pub kind: NextKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant: Option<String>,
}

/// Words in plain letters. A `*` at an end stands for more letters there.
#[derive(Debug, Default)]
struct Words {
    exact: HashSet<String>,
    begins: Vec<String>,
    ends: Vec<String>,
}

impl Words {
    fn of(lists: &Lists) -> Self {
        let mut words = Self::default();
        for word in lists.values().flat_map(|list| list.split(", ")) {
            if let Some(end) = word.strip_prefix('*') {
                words.ends.push(end.to_string());
            } else if let Some(begin) = word.strip_suffix('*') {
                words.begins.push(begin.to_string());
            } else {
                words.exact.insert(word.to_string());
            }
        }
        words
    }

    fn has(&self, word: &str) -> bool {
        self.exact.contains(word)
            || self.begins.iter().any(|begin| word.starts_with(begin))
            || self.ends.iter().any(|end| word.ends_with(end))
    }
}

/// Phrases of one or more words, the longest first.
fn phrases(lists: &Lists) -> Vec<Vec<String>> {
    let mut found: Vec<Vec<String>> = (lists.values())
        .flat_map(|list| list.split(", "))
        .map(|phrase| phrase.split(' ').map(str::to_string).collect())
        .collect();
    found.sort_by_key(|phrase: &Vec<String>| std::cmp::Reverse(phrase.len()));
    found
}

struct Topic {
    name: String,
    words: Words,
    general: bool,
    person: Vec<String>,
    care: Option<Why>,
    assistant: Option<String>,
}

struct Action {
    by: By,
    why: Option<Why>,
    words: Words,
}

pub(super) struct Catalog {
    topics: Vec<Topic>,
    actions: BTreeMap<String, Action>,
    pub then: Vec<Vec<String>>,
    pub first: Vec<Vec<String>>,
    pub and: HashSet<String>,
    pub step: HashSet<String>,
    replies: HashSet<String>,
    shapes: BTreeMap<String, ListedShape>,
}

/// What a step does, as far as its words tell.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Does {
    /// `None`: the words do not tell.
    pub by: Option<By>,
    pub why: Option<Why>,
    /// Who prepares it, when a person does it in the end.
    pub help: Option<By>,
}

pub(super) fn words_of(text: &str) -> Vec<String> {
    let plain = plain_text(text);
    let words = plain.split(' ').filter(|word| !word.is_empty());
    words.map(str::to_string).collect()
}

impl Catalog {
    pub fn get() -> &'static Self {
        static CATALOG: OnceLock<Catalog> = OnceLock::new();
        CATALOG.get_or_init(|| {
            // A test reads it. Without it no work is found, and none is made up.
            let listed: Listed =
                serde_json::from_str(include_str!("../../../../src/lib/advisor-catalog.json"))
                    .unwrap_or_default();
            let set = |lists: &Lists| -> HashSet<String> {
                let words = lists.values().flat_map(|list| list.split(", "));
                words.map(str::to_string).collect()
            };
            let mut topics: Vec<Topic> = (listed.topics.into_iter())
                .map(|(name, topic)| Topic {
                    name,
                    words: Words::of(&topic.words),
                    general: topic.general,
                    person: topic.person,
                    care: topic.care,
                    assistant: topic.assistant,
                })
                .collect();
            // A word can belong to two of them, such as a payslip that ends
            // like an invoice.
            topics.sort_by_key(|topic| topic.care.is_none());
            Self {
                topics,
                actions: (listed.actions.into_iter())
                    .map(|(name, action)| {
                        let words = Words::of(&action.words);
                        let (by, why) = (action.by, action.why);
                        (name, Action { by, why, words })
                    })
                    .collect(),
                then: phrases(&listed.then),
                first: phrases(&listed.first),
                and: set(&listed.and),
                step: set(&listed.step),
                replies: listed.replies.into_iter().collect(),
                shapes: listed.shapes,
            }
        })
    }

    /// The topic of a word.
    pub fn topic(&self, word: &str) -> Option<&str> {
        self.topic_with(word).map(|topic| topic.name.as_str())
    }

    fn topic_with(&self, word: &str) -> Option<&Topic> {
        self.topics.iter().find(|topic| topic.words.has(word))
    }

    /// What a text is about: a topic that needs care before every other one,
    /// then the first.
    pub fn topic_of(&self, words: &[String]) -> Option<&str> {
        let found = || words.iter().filter_map(|word| self.topic_with(word));
        let first = found()
            .find(|topic| topic.care.is_some())
            .or_else(|| found().find(|topic| !topic.general))
            .or_else(|| found().next())?;
        Some(&first.name)
    }

    pub fn care(&self, topic: &str) -> Option<Why> {
        let found = self.topics.iter().find(|one| one.name == topic);
        found.and_then(|topic| topic.care)
    }

    /// The ready-made assistant that prepares it.
    fn assistant(&self, topic: &str) -> Option<&str> {
        let found = self.topics.iter().find(|one| one.name == topic);
        found.and_then(|topic| topic.assistant.as_deref())
    }

    /// Somebody has to decide each time.
    pub fn decides(&self, topic: &str) -> bool {
        let found = self.topics.iter().find(|one| one.name == topic);
        found.is_some_and(|topic| topic.person.iter().any(|name| name == "decide"))
    }

    /// Words in front of a subject that only say that it is an answer.
    pub fn is_reply(&self, word: &str) -> bool {
        self.replies.contains(word)
    }

    pub fn does(&self, words: &[String]) -> Does {
        let mut does = Does::default();
        for word in words {
            for action in self.actions.values().filter(|one| one.words.has(word)) {
                match action.by {
                    By::Person if does.by != Some(By::Person) => {
                        does.by = Some(By::Person);
                        does.why = action.why;
                    }
                    By::Person => {}
                    by => does.help = Some(does.help.map_or(by, |known| known.max(by))),
                }
            }
        }
        if does.by.is_none() {
            does.by = does.help.take();
        }
        does
    }

    /// The parts of a kind of work, with what the topic adds for a person.
    pub fn parts(&self, shape: Shape, topic: Option<&str>) -> Vec<Part> {
        let mut parts: Vec<Part> = (self.shapes.get(shape.name()))
            .into_iter()
            .flat_map(|shape| &shape.parts)
            .map(|part| match part.clone() {
                ListedPart::Plain(what, by) => Part {
                    what,
                    by,
                    why: None,
                },
                ListedPart::Person(what, by, why) => Part {
                    what,
                    by,
                    why: Some(why),
                },
            })
            .collect();
        // Work that is only started or waits says nothing about its topic.
        if matches!(shape, Shape::Started | Shape::Waiting | Shape::Process) {
            return parts;
        }
        let topic = topic.and_then(|name| self.topics.iter().find(|one| one.name == name));
        for name in topic.into_iter().flat_map(|topic| &topic.person) {
            if parts.iter().all(|part| part.what != *name) {
                let why = self.actions.get(name).and_then(|action| action.why);
                parts.push(Part {
                    what: name.clone(),
                    by: By::Person,
                    why,
                });
            }
        }
        if let Some(why) = topic.and_then(|topic| topic.care) {
            parts.push(Part {
                what: "judge".into(),
                by: By::Person,
                why: Some(why),
            });
        }
        parts
    }

    pub fn next(&self, shape: Shape, topic: Option<&str>) -> Vec<Next> {
        let Some(listed) = self.shapes.get(shape.name()) else {
            return Vec::new();
        };
        let mut next = listed.next.clone();
        if let Some(template) = topic.and_then(|topic| listed.by_topic.get(topic)) {
            next.retain(|one| one.kind != NextKind::Template);
            next.insert(
                0,
                Next {
                    kind: NextKind::Template,
                    template: Some(template.clone()),
                    assistant: None,
                },
            );
        }
        // An assistant prepares new work. These belong to a workflow that is there.
        let theirs = matches!(shape, Shape::Started | Shape::Corrected | Shape::Waiting);
        if let Some(id) = topic
            .and_then(|topic| self.assistant(topic))
            .filter(|_| !theirs)
        {
            next.insert(
                next.len().min(1),
                Next {
                    kind: NextKind::Assistant,
                    template: None,
                    assistant: Some(id.to_string()),
                },
            );
        }
        next
    }
}

/// Files with rows, and files that people make for their work. Others, such
/// as the parts of a program, are no work to hand over.
pub(super) fn file_shape(extension: &str) -> Option<Shape> {
    match extension {
        "csv" | "tsv" | "xls" | "xlsx" | "ods" => Some(Shape::Tables),
        "pdf" | "doc" | "docx" | "odt" | "rtf" | "txt" | "md" | "xml" | "eml" | "msg" | "ppt"
        | "pptx" | "odp" | "jpg" | "jpeg" | "png" | "heic" | "tif" | "tiff" | "webp" | "mp3"
        | "m4a" | "wav" | "mp4" | "mov" | "zip" | "vtt" | "srt" => Some(Shape::Files),
        _ => None,
    }
}

impl Source {
    pub fn name(self) -> &'static str {
        match self {
            Self::Folder => "folder",
            Self::Mail => "mail",
            Self::Table => "table",
            Self::Runs => "runs",
            Self::Ai => "ai",
            Self::Process => "process",
        }
    }
}

impl Shape {
    pub fn name(self) -> &'static str {
        match self {
            Self::Files => "files",
            Self::Tables => "tables",
            Self::Answers => "answers",
            Self::Attachments => "attachments",
            Self::Reading => "reading",
            Self::Rows => "rows",
            Self::Asked => "asked",
            Self::Started => "started",
            Self::Corrected => "corrected",
            Self::Waiting => "waiting",
            Self::Process => "process",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LISTED: &str = include_str!("../../../../src/lib/advisor-catalog.json");

    #[test]
    fn the_catalog_can_be_read_and_fits_the_app() {
        let listed: Listed = serde_json::from_str(LISTED).unwrap();
        assert_eq!(listed.topics.len(), 19);
        let lists = (listed.topics.values().map(|topic| &topic.words))
            .chain(listed.actions.values().map(|action| &action.words))
            .chain([&listed.then, &listed.first, &listed.and, &listed.step]);
        for list in lists {
            let languages: Vec<&str> = list.keys().map(String::as_str).collect();
            assert_eq!(languages, ["de", "en", "es", "fr", "nl"], "{list:?}");
            for word in list.values().flat_map(|list| list.split(", ")) {
                let letters = word.trim_matches('*');
                assert_eq!(plain_text(letters), letters, "{word}");
                // A short word with an open end fits nearly everything.
                assert!(!word.contains('*') || letters.len() >= 4, "{word}");
            }
        }
        let templates = crate::templates::builtin_templates();
        for shape in Shape::ALL {
            let known = listed.shapes.get(shape.name()).unwrap();
            assert!(!known.next.is_empty(), "{shape:?}");
            let named = (known.next.iter()).filter_map(|next| next.template.as_ref());
            for template in named.chain(known.by_topic.values()) {
                assert!(
                    templates.iter().any(|one| one.id == *template),
                    "{template}"
                );
            }
            for topic in known.by_topic.keys() {
                assert!(listed.topics.contains_key(topic), "{topic}");
            }
        }
        for topic in listed.topics.values() {
            for action in &topic.person {
                assert!(listed.actions.contains_key(action), "{action}");
            }
        }
    }

    #[test]
    fn a_text_has_the_topic_that_needs_the_most_care() {
        let topic = |text: &str| Catalog::get().topic_of(&words_of(text));
        for (text, wanted) in [
            ("Invoice 2026-118", "invoice"),
            ("Votre facture n° 12", "invoice"),
            ("Verkoopfactuur 7", "invoice"),
            ("Eingangsrechnung Müller", "invoice"),
            ("Sus facturas", "invoice"),
            ("Bestellbestätigung 4711", "order"),
            ("Réclamation sur ma commande", "complaint"),
            ("Bewerbung als Köchin", "applicant"),
            ("Question about my contract", "contract"),
            ("Gehaltsabrechnung Mai", "payslip"),
            ("Question about my booking", "booking"),
            ("A question", "question"),
        ] {
            assert_eq!(topic(text), Some(wanted), "{text}");
        }
        for text in ["Border control", "Hello from Lina", "", "請求書"] {
            assert_eq!(topic(text), None, "{text}");
        }
    }

    #[test]
    fn a_step_says_who_does_it() {
        let does = |text: &str| Catalog::get().does(&words_of(text));
        let person = |why, help| Does {
            by: Some(By::Person),
            why: Some(why),
            help,
        };
        assert_eq!(
            does("Write the reply and send it"),
            person(Why::Sending, Some(By::Ai))
        );
        assert_eq!(does("Payez la facture"), person(Why::Paying, None));
        // The person says yes, and a rule can put it away afterwards.
        assert_eq!(
            does("Genehmigen und ablegen"),
            person(Why::Deciding, Some(By::Rule))
        );
        assert_eq!(does("Genehmigen"), person(Why::Deciding, None));
        assert_eq!(does("Llamar al cliente"), person(Why::People, None));
        assert_eq!(does("Vat het verslag samen").by, None);
        // Words that are a verb in one language and a thing in another.
        for text in [
            "Copy the VAT number",
            "Enter the phone number",
            "Adresse der Firma kopieren",
            "Copiar los datos del negocio",
            "Noter le numéro de téléphone",
        ] {
            assert_eq!(does(text).by, Some(By::Rule), "{text}");
        }
        assert_eq!(does("Lees de mail").by, Some(By::Ai));
        assert_eq!(
            does("Datei herunterladen und umbenennen").by,
            Some(By::Rule)
        );
        assert_eq!(does("Copy the total and write a note").by, Some(By::Ai));
    }
}
