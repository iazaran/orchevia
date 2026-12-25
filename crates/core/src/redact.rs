//! Find what a person may not want to show in a text: names, addresses,
//! phone numbers, folders, links, keys and account numbers (v1.2.0).
//!
//! These are rules, not an understanding. They miss things and they mark too
//! much, so a person always reads the text before it goes anywhere. Nothing
//! is replaced here: `src/lib/share-copy.ts` does that, where the person can
//! see it and turn it off.

use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Person,
    Mail,
    Phone,
    /// Money. Often the point of a report, so a person marks these.
    Amount,
    Folder,
    /// The name or number of a computer.
    Host,
    Link,
    /// A password, a token or a key.
    Secret,
    Account,
}

/// A place in the text, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

/// A longer text is only looked at up to here.
pub const MAX_TEXT: usize = 2_000_000;

struct Rule {
    kind: Kind,
    find: Regex,
    /// Only what this group matched. 0 is everything.
    group: usize,
    sure: fn(&str) -> bool,
}

fn always(_: &str) -> bool {
    true
}

/// Letters of both cases and digits, as no word has. A commit or a checksum
/// has only one case, and a report needs them.
fn looks_random(text: &str) -> bool {
    let has = |test: fn(&char) -> bool| text.chars().any(|c| test(&c));
    has(char::is_ascii_uppercase) && has(char::is_ascii_lowercase) && has(char::is_ascii_digit)
}

fn digits(text: &str) -> Vec<u32> {
    text.chars().filter_map(|c| c.to_digit(10)).collect()
}

fn is_card(text: &str) -> bool {
    let digits = digits(text);
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(at, digit)| match (at % 2, digit * 2) {
            (0, _) => *digit,
            (_, twice) => twice / 10 + twice % 10,
        })
        .sum();
    (13..=19).contains(&digits.len()) && sum.is_multiple_of(10) && digits.iter().any(|d| *d != 0)
}

fn is_iban(text: &str) -> bool {
    let plain: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    if !(15..=34).contains(&plain.len()) || !plain.is_ascii() {
        return false;
    }
    let (head, rest) = plain.split_at(4);
    rest.chars()
        .chain(head.chars())
        .try_fold(0u32, |left, c| {
            let value = c.to_digit(36)?;
            Some((left * if value > 9 { 100 } else { 10 } + value) % 97)
        })
        .is_some_and(|left| left == 1)
}

/// Not a day with a time, and not too short or long for a phone.
fn is_phone(text: &str) -> bool {
    let least = if text.starts_with('+') { 8 } else { 9 };
    let first = text.split_whitespace().next().unwrap_or_default();
    let is_day = first.split(['-', '.', '/']).count() == 3 && digits(first).len() <= 8;
    (least..=15).contains(&digits(text).len()) && !is_day
}

/// `127.0.0.1` says nothing about anybody. A version has no such parts.
fn is_address(text: &str) -> bool {
    text.parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| !ip.is_loopback() && !ip.is_unspecified() && !ip.is_broadcast())
}

/// A few words are no name, also after a greeting.
fn is_name(text: &str) -> bool {
    const OTHER: &[&str] = &[
        "all",
        "team",
        "sir",
        "madam",
        "everyone",
        "everybody",
        "there",
        "world",
        "colleague",
        "colleagues",
        "customer",
        "guest",
        "friend",
        "friends",
        "both",
        "you",
        "the",
        "this",
        "that",
        "yes",
        "no",
        "none",
        "unknown",
        "step",
        "file",
        "ai",
        "orchevia",
        "github",
        "claude",
        "codex",
        "gemini",
        "allemaal",
        "iedereen",
        "klant",
        "tous",
        "toutes",
        "client",
        "alle",
        "zusammen",
        "damen",
        "herren",
        "kunde",
        "todos",
        "todas",
        "equipo",
        "cliente",
        "person",
        "run",
        "workflow",
        // A title. The name behind it is found on its own.
        "mr",
        "mrs",
        "ms",
        "miss",
        "mx",
        "dr",
        "dra",
        "prof",
        "herr",
        "herrn",
        "frau",
        "monsieur",
        "madame",
        "mme",
        "mlle",
        "mevrouw",
        "meneer",
        "dhr",
        "mevr",
        "mw",
        "señor",
        "señora",
        "sr",
        "sra",
        "srta",
        "don",
        "doña",
    ];
    text.split_whitespace()
        .next()
        .is_some_and(|first| !OTHER.contains(&first.to_lowercase().trim_matches('.')))
}

/// One to three words with a capital, with `van der`, `de` or `al-` between.
const NAME: &str = r"\p{Lu}[\p{L}’'-]+(?:[ \t]+(?:(?:van|von|de|den|der|del|della|di|da|la|le|el|al|bin|ibn|ter|ten|zu)[ \t]+){0,2}\p{Lu}[\p{L}’'-]*\.?){0,3}";

fn rules() -> &'static [Rule] {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        let rule = |kind, group, sure, find: &str| {
            Regex::new(find).ok().map(|find| Rule {
                kind,
                find,
                group,
                sure,
            })
        };
        let person = |group, find: String| rule(Kind::Person, group, is_name, &find);
        // The first rule that marks a place keeps it.
        [
            rule(
                Kind::Secret,
                0,
                always,
                r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)",
            ),
            rule(
                Kind::Secret,
                0,
                always,
                r"\b(?:gh[opusr]_|github_pat_|glpat-|sk-|pk_live_|sk_live_|rk_live_|sk_test_|xox[abposr]-|xapp-|AKIA|ASIA|AIza|hf_|npm_|dop_v1_|SG\.|ya29\.)[\w.-]{8,}",
            ),
            rule(
                Kind::Secret,
                0,
                always,
                r"\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?",
            ),
            rule(
                Kind::Secret,
                1,
                |text| text.len() >= 4,
                r#"(?i)\b(?:[\w-]*(?:password|passwd|passphrase|api[_ -]?key|secret|token|access[_ -]?key)|passwort|wachtwoord|mot de passe)["']?[ \t]*(?:[:=]|\bis\b)[ \t]*["'“]?([^\s"'”,;]+)"#,
            ),
            rule(
                Kind::Secret,
                1,
                always,
                r"(?i)\b(?:bearer|basic)[ \t]+([\w.~+/=-]{12,})",
            ),
            rule(
                Kind::Link,
                0,
                always,
                r#"\b(?:https?|ftp|wss?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|ssh|git)://[^\s"'<>)\]`|]*[^\s"'<>)\]`|.,;:!?]"#,
            ),
            rule(
                Kind::Mail,
                0,
                always,
                r"[\p{L}\p{N}_.+%-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}",
            ),
            rule(Kind::Secret, 0, looks_random, r"\b[A-Za-z0-9_-]{28,}\b"),
            rule(
                Kind::Account,
                0,
                always,
                r"(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
            ),
            rule(
                Kind::Account,
                0,
                is_iban,
                r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b",
            ),
            rule(Kind::Account, 0, is_card, r"\b\d(?:[ -]?\d){12,18}\b"),
            rule(
                Kind::Account,
                0,
                always,
                r"\b(?:acct|cus|usr|user|org|team|sub|tenant)_[A-Za-z0-9]{6,}\b",
            ),
            rule(
                Kind::Account,
                1,
                |text| text.chars().any(|c| c.is_ascii_digit()),
                r"(?i)\b(?:account|customer|client|member|user|tenant|konto|kunden|klant|compte|rekening)[ \t-]*(?:id|no\.?|nr\.?|number|nummer|num[ée]ro)[ \t]*[:#=]?[ \t]*([A-Z0-9][A-Z0-9-]{3,})\b",
            ),
            // The owner and the project of `acme/shop#42`.
            rule(
                Kind::Account,
                1,
                always,
                r"(?:^|[\s(`])([A-Za-z0-9][\w-]*/[\w.-]+)#\d+\b",
            ),
            rule(
                Kind::Account,
                1,
                always,
                r"(?:^|[\s(,])(@[A-Za-z0-9][A-Za-z0-9-]{1,38})\b",
            ),
            // Up to the last part, and with it when it has no ending of a file.
            rule(
                Kind::Folder,
                1,
                always,
                r#"["'`“]((?:~|/[^/\s"'`”]+|[A-Za-z]:|\\\\[^\\\s"'`”]+)(?:[/\\][^/\\"'`”\n]+)+?)(?:[/\\][^/\\"'`”\n]*\.\p{L}\w{0,9})?[/\\]?["'`”]"#,
            ),
            rule(
                Kind::Folder,
                1,
                |text| {
                    text.starts_with(['~', '\\']) || text.contains(':') || is_real_folder(text)
                },
                r#"(?:^|[\s("'`“=:,\[])((?:~|/[^/\s"'`”<>|,;)\]]+|[A-Za-z]:|\\\\[^\\\s"'`”<>|,;)\]]+)(?:[/\\][^/\\\s"'`”<>|,;)\]]+)*?)(?:[/\\][^/\\\s"'`”<>|,;)\]]*\.\p{L}\w{0,9}|[/\\])?(?:[.:,;!?)\]"'`”<>|]*(?:\s|$)|:\d)"#,
            ),
            rule(
                Kind::Host,
                0,
                is_address,
                r"\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b",
            ),
            // Endings that are also those of files (`.rs`, `.py`, `.sh`) are
            // not here.
            rule(
                Kind::Host,
                0,
                always,
                r"(?i)\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|eu|be|nl|fr|de|uk|us|it|es|ch|at|io|dev|cloud|online|shop|hotel|travel|local|lan|internal|intranet|corp|home|localdomain)\b",
            ),
            rule(
                Kind::Phone,
                1,
                is_phone,
                r"(?:^|[^\w.+/-])(\+\d[\d ()./-]{6,20}\d|\(?0\d[\d ()./-]{6,18}\d|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?:$|[^\w/-])",
            ),
            rule(
                Kind::Amount,
                0,
                always,
                r"(?:[€$£¥]|\b(?:EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|AMD))[ \u{a0}]?\d[\d.,' \u{a0}]*\d|(?:[€$£¥]|\b(?:EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|AMD))[ \u{a0}]?\d|\b\d(?:[\d.,'\u{a0}]*\d)?[ \u{a0}]?(?:[€$£¥]|(?:EUR|USD|GBP|CHF|JPY|CAD|AUD|SEK|NOK|DKK|PLN|AMD|euros?|dollars?|pounds?)\b)",
            ),
            // Noor Haddad <noor@example.com>
            person(1, format!(r#"({NAME})["”]?[ \t]*[<(\[][ \t]*[^\s<>@]+@"#)),
            person(
                1,
                format!(
                    r"\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Herrn?|Frau|Monsieur|Madame|Mme|Mlle|Mevrouw|Meneer|Dhr|Mevr|Mw|Señora?|Sra?|Srta|Dra|Don|Doña)\.?[ \t]+({NAME})"
                ),
            ),
            person(
                1,
                format!(
                    r"(?m)(?:^|[\s“\x22>])(?:Dear|Hi|Hello|Hey|Beste|Geachte|Hallo|Hoi|Dag|Liebe[r]?|Cher|Chère|Bonjour|Salut|Good morning|Good evening|Goedemorgen|Guten Tag|Hola|Estimad[oa]|Querid[oa]|Buenos días|Buenas tardes)[ \t]+({NAME})[ \t]*(?:[,!:.]|$)"
                ),
            ),
            person(
                1,
                format!(
                    r"(?i:regards|best wishes|sincerely|thanks|thank you|groeten|groet|vriendelijke groeten|cordialement|grüßen|grüße|gruß|bien à vous|saludos|un saludo|saludo cordial|saludos cordiales|atentamente|gracias),?[ \t]*\r?\n+[ \t>*-]*({NAME})[ \t*]*(?:\r?\n|$)"
                ),
            ),
            person(
                1,
                format!(
                    r"(?m)(?:^|[\s(|*])(?i:name|guest|customer|client|contact|author|from|to|sender|signed|naam|gast|klant|nom|auteur|kunde|absender|invité|nombre|huésped|cliente|remitente)\*{{0,2}}[ \t]*:\*{{0,2}}[ \t]*({NAME})[ \t]*(?:[,;.|)<(]|$)"
                ),
            ),
        ]
        .into_iter()
        .flatten()
        .collect()
    })
}

/// `/home/ana` is a folder. `/orders/latest` may be a part of an address.
fn is_real_folder(text: &str) -> bool {
    const ROOTS: &[&str] = &[
        "home",
        "Users",
        "Volumes",
        "mnt",
        "media",
        "var",
        "tmp",
        "etc",
        "opt",
        "srv",
        "root",
        "usr",
        "private",
        "data",
        "workspace",
        "app",
        "run",
        "work",
        "projects",
    ];
    let mut parts = text.split('/').skip(1);
    let first = parts.next().unwrap_or_default();
    let more = parts.count();
    (more >= 1 && ROOTS.contains(&first)) || more >= 3
}

/// What this computer knows anyway, such as its own name.
pub type Known<'a> = [(Kind, &'a str)];

/// Everything in a text that somebody may not want to show, in its order.
/// Places do not overlap.
pub fn find(text: &str) -> Vec<Found> {
    find_with(text, &[])
}

pub fn find_with(text: &str, known: &Known<'_>) -> Vec<Found> {
    let end = text.floor_char_boundary(MAX_TEXT.min(text.len()));
    let text = &text[..end];
    let mut found: Vec<Found> = Vec::new();
    for rule in rules() {
        let mut from = 0;
        while let Some(hit) = rule.find.captures_at(text, from) {
            let whole = hit.get(0).map_or(text.len(), |whole| whole.end());
            let Some(place) = hit.get(rule.group) else {
                break;
            };
            // What came after the name may start the next one.
            from = place.end().max(from + 1).min(whole.max(from + 1));
            while !text.is_char_boundary(from) {
                from += 1;
            }
            let mut start = place.start();
            if rule.kind == Kind::Person {
                start += greeting(place.as_str());
            }
            let words = &text[start..place.end()];
            if !words.is_empty() && (rule.sure)(words) {
                mark(&mut found, rule.kind, start, place.end());
            }
            if from >= text.len() {
                break;
            }
        }
    }
    // The same name also counts where nothing before it says that it is one.
    let mut again: BTreeSet<(Kind, String)> = known
        .iter()
        .filter(|(_, value)| value.chars().count() > 2)
        .map(|(kind, value)| (*kind, (*value).to_string()))
        .collect();
    for one in &found {
        let words = &text[one.start..one.end];
        match one.kind {
            Kind::Person => {
                again.insert((Kind::Person, words.into()));
                let parts = words.split_whitespace();
                again.extend(
                    parts
                        .filter(|part| part.chars().count() > 2 && starts_large(part))
                        .map(|part| (Kind::Person, part.to_string())),
                );
            }
            Kind::Mail => again.extend(names_in(words).map(|name| (Kind::Person, name))),
            _ => {}
        }
    }
    let mut again: Vec<_> = again.into_iter().collect();
    again.sort_by_key(|(_, value)| std::cmp::Reverse(value.len()));
    for (kind, value) in again {
        for (start, words) in text.match_indices(value.as_str()) {
            let end = start + words.len();
            let inside = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
            if !inside(text[..start].chars().next_back()) && !inside(text[end..].chars().next()) {
                mark(&mut found, kind, start, end);
            }
        }
    }
    found.sort_by_key(|one| one.start);
    found
}

/// How long the greeting before a name is: “Dear Noor <noor@example.com>”.
fn greeting(name: &str) -> usize {
    const WORDS: &[&str] = &[
        "Dear", "Hi", "Hello", "Hey", "Beste", "Geachte", "Hallo", "Hoi", "Dag", "Liebe", "Lieber",
        "Cher", "Chère", "Bonjour", "Salut",
    ];
    let Some((first, rest)) = name.split_once([' ', '\t']) else {
        return 0;
    };
    if WORDS.contains(&first) {
        name.len() - rest.trim_start_matches([' ', '\t']).len()
    } else {
        0
    }
}

fn starts_large(word: &str) -> bool {
    word.chars().next().is_some_and(char::is_uppercase)
}

/// `noor.haddad@example.com` tells the names Noor and Haddad.
fn names_in(mail: &str) -> impl Iterator<Item = String> + '_ {
    const OFFICES: &[&str] = &[
        "info",
        "sales",
        "support",
        "contact",
        "hello",
        "admin",
        "office",
        "reply",
        "noreply",
        "team",
        "booking",
        "bookings",
        "reservations",
        "reservation",
        "billing",
        "invoice",
        "invoices",
        "mail",
        "service",
        "jobs",
        "shop",
        "news",
        "newsletter",
        "reception",
        "help",
        "test",
        "github",
        "notifications",
        "accounts",
        "orders",
        "order",
    ];
    let own = mail.split('@').next().unwrap_or_default();
    own.split(|c: char| !c.is_alphabetic())
        .filter(|part| part.chars().count() > 2 && !OFFICES.contains(&part.to_lowercase().as_str()))
        .filter_map(|part| {
            let mut letters = part.chars();
            let first = letters.next()?;
            Some(first.to_uppercase().chain(letters).collect())
        })
}

fn mark(found: &mut Vec<Found>, kind: Kind, start: usize, end: usize) {
    if !found.iter().any(|one| one.start < end && start < one.end) {
        found.push(Found { kind, start, end });
    }
}

/// One value of a text, wherever it stands. Mirrored by `PrivateText` in
/// `src/lib/share-copy.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateText {
    pub kind: Kind,
    pub value: String,
}

/// Each value once, in the order of the text.
pub fn values(text: &str, known: &Known<'_>) -> Vec<PrivateText> {
    let mut all: Vec<PrivateText> = Vec::new();
    let mut seen = BTreeSet::new();
    for one in find_with(text, known) {
        let value = &text[one.start..one.end];
        if seen.insert(value) {
            all.push(PrivateText {
                kind: one.kind,
                value: value.into(),
            });
        }
    }
    all
}

/// What this computer calls itself and the person who is signed in to it.
pub fn of_this_computer() -> Vec<(Kind, String)> {
    let read = |name: &str| std::env::var(name).ok();
    let host = read("COMPUTERNAME")
        .or_else(|| read("HOSTNAME"))
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok());
    let user = read("USER").or_else(|| read("USERNAME"));
    [(Kind::Host, host), (Kind::Person, user)]
        .into_iter()
        .filter_map(|(kind, value)| Some((kind, value?.trim().to_string())))
        .filter(|(_, value)| {
            // A common name would mark ordinary words of the text.
            const COMMON: &[&str] = &[
                "root",
                "user",
                "admin",
                "localhost",
                "runner",
                "home",
                "test",
            ];
            value.chars().count() > 2 && !COMMON.contains(&value.to_lowercase().as_str())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(text: &str) -> Vec<(Kind, &str)> {
        find(text)
            .into_iter()
            .map(|one| (one.kind, &text[one.start..one.end]))
            .collect()
    }

    #[test]
    fn it_finds_what_a_report_must_not_tell() {
        use Kind::*;
        for (text, wanted) in [
            (
                "Dear Noor,\nyour room is free.\n\nKind regards,\nLena Peeters",
                vec![(Person, "Noor"), (Person, "Lena Peeters")],
            ),
            (
                "Dear Mrs. Haddad, dear Dr Maes, thank you.",
                vec![(Person, "Haddad"), (Person, "Maes")],
            ),
            (
                "Estimada Sra. Ibáñez:\nsu mesa está libre.\n\nUn saludo,\nLucía Peña",
                vec![(Person, "Ibáñez"), (Person, "Lucía Peña")],
            ),
            (
                "Noor Haddad <noor@example.com> wrote. Noor asked again.",
                vec![
                    (Person, "Noor Haddad"),
                    (Mail, "noor@example.com"),
                    (Person, "Noor"),
                ],
            ),
            (
                "Dear Noor Haddad <noor@example.com>, Dear guest",
                vec![(Person, "Noor Haddad"), (Mail, "noor@example.com")],
            ),
            (
                "Mail of jan.maes@example.be: Jan and Maes, not January.",
                vec![
                    (Mail, "jan.maes@example.be"),
                    (Person, "Jan"),
                    (Person, "Maes"),
                ],
            ),
            (
                "Call +32 475 12 34 56 or 0475/12 34 56 or (555) 123-4567.",
                vec![
                    (Phone, "+32 475 12 34 56"),
                    (Phone, "0475/12 34 56"),
                    (Phone, "(555) 123-4567"),
                ],
            ),
            (
                "The deposit is €250, the rest EUR 1,200.50 or 80 euros.",
                vec![
                    (Amount, "€250"),
                    (Amount, "EUR 1,200.50"),
                    (Amount, "80 euros"),
                ],
            ),
            (
                "Saved /home/ana/shop/orders.csv and /home/ana/shop/src",
                vec![(Folder, "/home/ana/shop"), (Folder, "/home/ana/shop/src")],
            ),
            (
                r"In C:\Users\Ana\Desktop\list.xlsx, `/home/ana/My Files/a.txt` and ~/notes",
                vec![
                    (Folder, r"C:\Users\Ana\Desktop"),
                    (Folder, "/home/ana/My Files"),
                    (Folder, "~/notes"),
                ],
            ),
            (
                "On db.hotel.internal and 192.168.1.20, not on 127.0.0.1",
                vec![(Host, "db.hotel.internal"), (Host, "192.168.1.20")],
            ),
            (
                "See https://github.com/acme/shop/pull/42.",
                vec![(Link, "https://github.com/acme/shop/pull/42")],
            ),
            (
                "Comment on acme/shop#42 for @ana-dev",
                vec![(Account, "acme/shop"), (Account, "@ana-dev")],
            ),
            (
                "IBAN BE68 5390 0754 7034, card 4111 1111 1111 1111, customer no. K-20931",
                vec![
                    (Account, "BE68 5390 0754 7034"),
                    (Account, "4111 1111 1111 1111"),
                    (Account, "K-20931"),
                ],
            ),
        ] {
            assert_eq!(seen(text), wanted, "{text}");
        }
    }

    #[test]
    fn it_finds_keys_in_every_usual_form() {
        for (text, wanted) in [
            (
                format!("token {}{}", "ghp_", "a1B2".repeat(9)),
                format!("ghp_{}", "a1B2".repeat(9)),
            ),
            ("password: hunter22 now".into(), "hunter22".into()),
            ("API_KEY=\"abcd1234\"".into(), "abcd1234".into()),
            (
                "Authorization: Bearer abcdefghijklmnop".into(),
                "abcdefghijklmnop".into(),
            ),
            (
                format!("it is {}", "Zq9xLm2T".repeat(4)),
                "Zq9xLm2T".repeat(4),
            ),
        ] {
            assert_eq!(seen(&text), [(Kind::Secret, wanted.as_str())], "{text}");
        }
        let key = "-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----";
        assert_eq!(seen(key), [(Kind::Secret, key)]);
    }

    #[test]
    fn it_leaves_what_a_report_needs() {
        for text in [
            "3 checks ran, 1 was skipped. 1 thing is open.",
            "Commit 3f2a9c1b7d5e4f60718293a4b5c6d7e8f9012345 on 2026-12-24 at 14:05",
            "sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            "src/shipping.py, README.md, main.rs and run.sh",
            "orders of 100 or more, code has > 100",
            "and/or, 24/7, v1.2.0, exit code 1, 24.12.2026, 01-02-2026 14.05.33",
            "Step “Is it fine?” said No. Dear all, Hello World!",
            "GET /orders/latest answered 200",
            "python -m pytest -q: 12 passed in 0.03s",
        ] {
            assert!(seen(text).is_empty(), "{text}: {:?}", seen(text));
        }
    }

    #[test]
    fn names_of_this_computer_count_as_whole_words() {
        let text = "ana ran it on hotel-pc, not on hotel-pc2 or in banana.";
        let known = [(Kind::Host, "hotel-pc"), (Kind::Person, "ana")];
        let found: Vec<&str> = find_with(text, &known)
            .into_iter()
            .map(|one| &text[one.start..one.end])
            .collect();
        assert_eq!(found, ["ana", "hotel-pc"]);
    }

    #[test]
    fn each_value_is_told_once_and_a_long_text_is_quick() {
        let text = "Dear Noor,\nNoor, noor@example.com and noor@example.com";
        let all: Vec<_> = values(text, &[]).into_iter().map(|v| v.value).collect();
        assert_eq!(all, ["Noor", "noor@example.com"]);
        let long = "Dear Noor, see /home/ana/a.txt é ".repeat(6_000);
        let started = std::time::Instant::now();
        assert_eq!(values(&long, &[]).len(), 2);
        assert!(started.elapsed().as_secs() < 20);
    }
}
