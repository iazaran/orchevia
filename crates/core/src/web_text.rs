//! What a person would read in an answer from the web (v1.2.0): the text of a
//! page without its menus and scripts, and the entries of a feed as a list.
//!
//! Pages are never trusted and often broken, so this reads tag by tag, never
//! fails, and takes time in proportion to the length of the page.

use serde::{Deserialize, Serialize};
use std::borrow::Cow;

const MAX_ENTRIES: usize = 200;
const MAX_SUMMARY: usize = 2_000;
/// Less text than this is a menu or a notice, not the page.
const ENOUGH: usize = 200;

// -- Reading tags ------------------------------------------------------------------

enum Token<'a> {
    Text(&'a str),
    /// Text that has no codes such as `&amp;` in it.
    Plain(&'a str),
    Open(Tag<'a>),
    Close(String),
}

struct Tag<'a> {
    name: String,
    rest: &'a str,
}

impl Tag<'_> {
    /// `<br/>` in a feed.
    fn is_closed(&self) -> bool {
        self.rest.ends_with('/')
    }

    /// The value of an attribute; empty for one without a value.
    fn get(&self, wanted: &str) -> Option<String> {
        let mut rest = self.rest;
        loop {
            rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
            if rest.is_empty() {
                return None;
            }
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '=' || c == '/')
                .unwrap_or(rest.len())
                .max(rest.chars().next().map_or(1, char::len_utf8));
            let (name, after) = rest.split_at(end);
            let after = after.trim_start();
            let value;
            (value, rest) = match after.strip_prefix('=').map(str::trim_start) {
                None => ("", after),
                Some(text) => match text.chars().next() {
                    Some(quote @ ('"' | '\'')) => {
                        let text = text.get(1..).unwrap_or("");
                        text.split_once(quote).unwrap_or((text, ""))
                    }
                    _ => text.split_at(text.find(char::is_whitespace).unwrap_or(text.len())),
                },
            };
            if name.eq_ignore_ascii_case(wanted) {
                return Some(decode_codes(value).into_owned());
            }
        }
    }
}

struct Tokens<'a> {
    rest: &'a str,
    /// A quote stayed open once, so quotes no longer count.
    loose: bool,
    /// Skip the content of elements that hold code.
    page: bool,
}

/// Where a tag ends: at the first `>` outside of quotes.
fn tag_end(text: &str) -> Option<usize> {
    let mut quote = None;
    for (at, byte) in text.bytes().enumerate() {
        match (quote, byte) {
            (None, b'>') => return Some(at),
            (None, b'"' | b'\'') => quote = Some(byte),
            (Some(open), _) if open == byte => quote = None,
            _ => {}
        }
    }
    None
}

fn find_ignoring_case(text: &str, wanted: &str) -> Option<usize> {
    text.as_bytes()
        .windows(wanted.len())
        .position(|part| part.eq_ignore_ascii_case(wanted.as_bytes()))
}

impl<'a> Tokens<'a> {
    fn new(rest: &'a str, page: bool) -> Self {
        Self {
            rest,
            loose: false,
            page,
        }
    }

    fn skip_past(&mut self, end: &str) -> &'a str {
        let (inside, after) = self.rest.split_once(end).unwrap_or((self.rest, ""));
        self.rest = after;
        inside
    }
}

impl<'a> Iterator for Tokens<'a> {
    type Item = Token<'a>;

    fn next(&mut self) -> Option<Token<'a>> {
        loop {
            if self.rest.is_empty() {
                return None;
            }
            let Some(after) = self.rest.strip_prefix('<') else {
                let end = self.rest.find('<').unwrap_or(self.rest.len());
                let (text, rest) = self.rest.split_at(end);
                self.rest = rest;
                return Some(Token::Text(text));
            };
            if after.starts_with("!--") {
                self.skip_past("-->");
                continue;
            }
            if let Some(inside) = after.strip_prefix("![CDATA[") {
                self.rest = inside;
                return Some(Token::Plain(self.skip_past("]]>")));
            }
            let closing = after.starts_with('/');
            let name_at = usize::from(closing);
            let tag = after.get(name_at..).unwrap_or("");
            if after.starts_with(['!', '?']) {
                self.skip_past(">");
                continue;
            }
            if !tag.starts_with(|c: char| c.is_ascii_alphabetic()) {
                let (text, rest) = self.rest.split_at(1);
                self.rest = rest;
                return Some(Token::Text(text));
            }
            let end = match (!self.loose).then(|| tag_end(tag)).flatten() {
                Some(end) => end,
                None => {
                    self.loose = true;
                    let Some(end) = tag.find('>') else {
                        self.rest = "";
                        return None;
                    };
                    end
                }
            };
            let (inside, after) = tag.split_at(end);
            self.rest = after.get(1..).unwrap_or("");
            let split = inside
                .find(|c: char| c.is_whitespace() || c == '/')
                .unwrap_or(inside.len());
            let (name, rest) = inside.split_at(split);
            let name = name.to_ascii_lowercase();
            if closing {
                return Some(Token::Close(name));
            }
            if self.page && matches!(name.as_str(), "script" | "style") {
                let end = find_ignoring_case(self.rest, &format!("</{name}"));
                self.rest = end.and_then(|at| self.rest.get(at..)).unwrap_or("");
            }
            return Some(Token::Open(Tag { name, rest }));
        }
    }
}

/// The names of the characters 160 to 255, in order.
const LATIN: &str = "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";

fn code(name: &str) -> Option<char> {
    if let Some(number) = name.strip_prefix('#') {
        let number = match number.strip_prefix(['x', 'X']) {
            Some(hex) => u32::from_str_radix(hex, 16).ok()?,
            None => number.parse().ok()?,
        };
        return char::from_u32(number).filter(|c| *c != '\0');
    }
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "ndash" => '–',
        "mdash" => '—',
        "lsquo" => '‘',
        "rsquo" => '’',
        "sbquo" => '‚',
        "ldquo" => '“',
        "rdquo" => '”',
        "bdquo" => '„',
        "hellip" => '…',
        "bull" => '•',
        "euro" => '€',
        "trade" => '™',
        "rarr" => '→',
        "larr" => '←',
        "oelig" => 'œ',
        "OElig" => 'Œ',
        "scaron" => 'š',
        "Scaron" => 'Š',
        _ => {
            let at = LATIN.split(' ').position(|known| known == name)?;
            char::from_u32(160 + u32::try_from(at).ok()?)?
        }
    })
}

/// `Caf&eacute;` as `Café`.
fn decode_codes(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        let (before, after) = rest.split_at(at);
        out.push_str(before);
        let name = after.get(1..).unwrap_or("");
        let end = name.bytes().take(10).position(|b| b == b';');
        match end.and_then(|end| Some((code(name.get(..end)?)?, name.get(end + 1..)?))) {
            Some((found, after)) => {
                out.push(found);
                rest = after;
            }
            None => {
                out.push('&');
                rest = name;
            }
        }
    }
    out.push_str(rest);
    Cow::Owned(out)
}

// -- Pages -------------------------------------------------------------------------

/// Text as it is read: single spaces, and at most one empty line in a row.
#[derive(Default)]
struct Writer {
    out: String,
    /// Line breaks to add before the next text.
    breaks: usize,
    space: bool,
}

impl Writer {
    fn new_line(&mut self, count: usize) {
        self.breaks = self.breaks.max(count);
    }

    fn say(&mut self, text: &str) {
        for c in text.chars() {
            if c.is_whitespace() {
                self.space = true;
                continue;
            }
            if self.breaks > 0 && !self.out.is_empty() {
                self.out
                    .push_str("\n\n".get(..self.breaks.min(2)).unwrap_or("\n"));
            } else if self.space && !self.out.is_empty() {
                self.out.push(' ');
            }
            self.breaks = 0;
            self.space = false;
            self.out.push(c);
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Part {
    /// Only what the page marks as its main content.
    Main,
    /// The page without menus and small print.
    Body,
    All,
}

fn is_hidden(tag: &Tag<'_>) -> bool {
    let style = || tag.get("style").unwrap_or_default().replace(' ', "");
    tag.rest.contains("hidden") && tag.get("hidden").is_some_and(|v| v != "until-found")
        || tag.rest.contains("display") && style().contains("display:none")
}

fn is_void(name: &str) -> bool {
    matches!(
        name,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "source"
            | "track"
            | "wbr"
    )
}

/// More than a step keeps, in any language.
const MAX_TEXT: usize = 1_000_000;

fn read_page(html: &str, part: Part, base: Option<&reqwest::Url>) -> String {
    let mut to = Writer::default();
    // An element whose content is left out, and how many of its name are open.
    let mut skip: Option<(String, usize)> = None;
    let mut main = 0usize;
    let mut link: Option<(String, usize)> = None;
    let mut cells = 0usize;
    for token in Tokens::new(html, true) {
        // Thousands of links can write a long address each.
        if to.out.len() > MAX_TEXT {
            break;
        }
        if let Some((name, open)) = &mut skip {
            match &token {
                Token::Open(tag) if tag.name == *name => *open += 1,
                Token::Close(closed) if closed == name => *open -= 1,
                _ => {}
            }
            if *open == 0 {
                skip = None;
            }
            continue;
        }
        let heard = part != Part::Main || main > 0;
        match token {
            Token::Text(text) if heard => to.say(&decode_codes(text)),
            Token::Plain(text) if heard => to.say(text),
            Token::Text(_) | Token::Plain(_) => {}
            Token::Open(tag) => {
                let name = tag.name.as_str();
                let menu = part == Part::Body
                    && matches!(name, "nav" | "footer" | "aside" | "form" | "dialog");
                let silent = matches!(
                    name,
                    "head"
                        | "script"
                        | "style"
                        | "noscript"
                        | "template"
                        | "svg"
                        | "iframe"
                        | "object"
                        | "canvas"
                        | "select"
                        | "textarea"
                        | "button"
                        | "math"
                );
                if (menu || silent || is_hidden(&tag)) && !is_void(name) && !tag.is_closed() {
                    skip = Some((tag.name, 1));
                    continue;
                }
                match name {
                    "main" | "article" => {
                        main += 1;
                        to.new_line(2);
                    }
                    "br" => to.new_line(1),
                    "li" if heard => {
                        to.new_line(1);
                        to.say("- ");
                    }
                    "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if heard => {
                        to.new_line(2);
                        let level = usize::from(name.as_bytes().get(1).map_or(1, |b| b - b'0'));
                        to.say("######".get(..level).unwrap_or("#"));
                        to.space = true;
                    }
                    "tr" => {
                        to.new_line(1);
                        cells = 0;
                    }
                    "td" | "th" if heard => {
                        cells += 1;
                        if cells > 1 {
                            to.say(" | ");
                        }
                    }
                    "a" if heard => {
                        link = base.and_then(|base| {
                            let url = base.join(tag.get("href")?.trim()).ok()?;
                            let real = matches!(url.scheme(), "http" | "https");
                            let here = url.fragment().is_some() && url.path() == base.path();
                            (real && !here).then(|| (url.to_string(), to.out.len()))
                        });
                    }
                    _ => block_break(name, &mut to),
                }
            }
            Token::Close(name) => match name.as_str() {
                "main" | "article" => {
                    main = main.saturating_sub(1);
                    to.new_line(2);
                }
                "a" => {
                    if let Some((url, start)) = link.take() {
                        if to.out.len() > start {
                            to.say(&format!(" ({url})"));
                        }
                    }
                }
                "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => to.new_line(2),
                other => block_break(other, &mut to),
            },
        }
    }
    to.out
}

fn block_break(name: &str, to: &mut Writer) {
    match name {
        "p" | "table" | "blockquote" | "ul" | "ol" | "pre" | "section" | "figure" => to.new_line(2),
        "div" | "header" | "footer" | "nav" | "aside" | "form" | "dl" | "dt" | "dd" | "hr"
        | "address" | "figcaption" | "tr" | "li" | "option" | "body" => to.new_line(1),
        _ => {}
    }
}

fn title(html: &str) -> String {
    let mut tokens = Tokens::new(html, true);
    while let Some(token) = tokens.next() {
        match token {
            Token::Open(tag) if tag.name == "title" => {
                let mut to = Writer::default();
                if let Some(Token::Text(text)) = tokens.next() {
                    to.say(&decode_codes(text));
                }
                return to.out;
            }
            Token::Open(tag) if tag.name == "body" => break,
            _ => {}
        }
    }
    String::new()
}

/// The text of a page. With `links`, the address of each link follows it.
pub fn page(html: &str, links: Option<&reqwest::Url>) -> String {
    let long = |text: &String| text.chars().take(ENOUGH).count() == ENOUGH;
    let main = Some(read_page(html, Part::Main, links)).filter(long);
    let text = main
        .or_else(|| Some(read_page(html, Part::Body, links)).filter(long))
        .unwrap_or_else(|| read_page(html, Part::All, links));
    let title = title(html);
    if title.is_empty() || text.contains(&title) {
        text
    } else {
        format!("# {title}\n\n{text}")
    }
}

pub fn is_page(content_type: &str, text: &str) -> bool {
    let kind = content_type.to_ascii_lowercase();
    if kind.contains("html") {
        return true;
    }
    let start = start_of(text);
    (kind.is_empty() || kind.starts_with("text/plain"))
        && (start.starts_with("<!doctype html") || start.starts_with("<html"))
}

fn start_of(text: &str) -> String {
    let text = text.trim_start_matches('\u{feff}').trim_start();
    text.chars()
        .take(1_000)
        .collect::<String>()
        .to_ascii_lowercase()
}

// -- Feeds -------------------------------------------------------------------------

/// One entry of a feed: an article, a video or an episode.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    pub title: String,
    pub link: String,
    pub date: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    pub summary: String,
    pub id: String,
}

pub fn is_feed(text: &str) -> bool {
    let start = start_of(text);
    start.starts_with('<')
        && ["<rss", "<feed", "<rdf:rdf"]
            .iter()
            .any(|tag| start.contains(tag))
        && !start.contains("<html")
}

/// The entries of an RSS or Atom feed, as the feed orders them.
pub fn feed(xml: &str) -> Vec<Entry> {
    let mut entries = Vec::new();
    let mut entry: Option<Entry> = None;
    let mut open: Vec<String> = Vec::new();
    let mut text = String::new();
    for token in Tokens::new(xml, false) {
        match token {
            Token::Text(part) => text.push_str(&decode_codes(part)),
            Token::Plain(part) => text.push_str(part),
            Token::Open(tag) => {
                if matches!(tag.name.as_str(), "item" | "entry") {
                    entry = Some(Entry::default());
                    open.clear();
                    continue;
                }
                if let Some(entry) = &mut entry {
                    if tag.name == "link" && open.is_empty() {
                        let rel = tag.get("rel").unwrap_or_default();
                        if let Some(url) = tag.get("href").filter(|_| {
                            entry.link.is_empty() && (rel.is_empty() || rel == "alternate")
                        }) {
                            entry.link = url.trim().to_string();
                        }
                    }
                    if !tag.is_closed() {
                        // Text of an element that also holds others is no field,
                        // except for a text written as page code.
                        if !is_long_text(open.first()) {
                            text.clear();
                        }
                        open.push(tag.name);
                    }
                }
            }
            Token::Close(name) => {
                let Some(current) = &mut entry else {
                    continue;
                };
                if matches!(name.as_str(), "item" | "entry") {
                    let mut done = entry.take().unwrap_or_default();
                    if done.id.is_empty() {
                        done.id.clone_from(&done.link);
                    }
                    if done.link.is_empty() && done.id.starts_with("http") {
                        done.link.clone_from(&done.id);
                    }
                    entries.push(done);
                    if entries.len() == MAX_ENTRIES {
                        break;
                    }
                    continue;
                }
                open.pop();
                if is_long_text(open.first()) {
                    continue;
                }
                let depth = open.len();
                keep(current, &name, depth, text.trim());
                text.clear();
            }
        }
    }
    entries
}

fn is_long_text(name: Option<&String>) -> bool {
    name.is_some_and(|name| matches!(name.as_str(), "content" | "summary" | "description"))
}

fn keep(entry: &mut Entry, name: &str, depth: usize, text: &str) {
    if text.is_empty() {
        return;
    }
    let line = || text.split_whitespace().collect::<Vec<_>>().join(" ");
    let field = match (name, depth) {
        ("title", 0) => &mut entry.title,
        ("link", 0) => &mut entry.link,
        ("guid" | "id", 0) => &mut entry.id,
        ("author" | "dc:creator" | "itunes:author", 0) | ("name", 1) => &mut entry.author,
        ("pubdate" | "published" | "dc:date", 0) => {
            entry.date = date(text);
            return;
        }
        ("updated", 0) => {
            if entry.date.is_empty() {
                entry.date = date(text);
            }
            return;
        }
        ("description" | "summary", 0) => {
            entry.summary = summary(text);
            return;
        }
        ("content" | "content:encoded", 0) | ("media:description", _) => {
            if entry.summary.is_empty() {
                entry.summary = summary(text);
            }
            return;
        }
        _ => return,
    };
    if field.is_empty() {
        *field = if name == "title" {
            // A title can hold page code as well.
            read_page(&line(), Part::All, None)
        } else {
            line()
        };
    }
}

fn summary(text: &str) -> String {
    let text = if text.contains('<') || text.contains('&') {
        read_page(text, Part::All, None)
    } else {
        text.to_string()
    };
    if text.chars().count() <= MAX_SUMMARY {
        return text;
    }
    let mut short: String = text.chars().take(MAX_SUMMARY - 1).collect();
    short.push('…');
    short
}

/// Dates of all feeds alike, so that a list sorts by them.
fn date(text: &str) -> String {
    use chrono::{DateTime, SecondsFormat, Utc};
    DateTime::parse_from_rfc3339(text)
        .or_else(|_| DateTime::parse_from_rfc2822(text))
        .map_or_else(
            |_| text.to_string(),
            |at| {
                at.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::Secs, true)
            },
        )
}

/// The feed that a page names for its readers.
pub fn feed_address(html: &str, page: &reqwest::Url) -> Option<reqwest::Url> {
    Tokens::new(html, true).find_map(|token| match token {
        Token::Open(tag) if tag.name == "link" => {
            let kind = tag.get("type")?.to_ascii_lowercase();
            let rel = tag.get("rel")?.to_ascii_lowercase();
            let fits = rel.split_whitespace().any(|r| r == "alternate")
                && (kind.contains("rss+xml") || kind.contains("atom+xml"));
            let url = page.join(tag.get("href")?.trim()).ok()?;
            (fits && matches!(url.scheme(), "http" | "https")).then_some(url)
        }
        _ => None,
    })
}

// -- Letters -----------------------------------------------------------------------

/// The text of an answer, also of an older page that is not in UTF-8.
pub fn decode(bytes: &[u8], content_type: &str) -> String {
    let named = |text: &str| {
        let text = text.to_ascii_lowercase();
        let (_, name) = text.split_once("charset=")?;
        let name = name.trim_start_matches(['"', '\'']);
        let end = name.find(|c: char| !(c.is_ascii_alphanumeric() || "-_:.".contains(c)));
        encoding_rs::Encoding::for_label(name.get(..end.unwrap_or(name.len()))?.as_bytes())
    };
    let start = String::from_utf8_lossy(bytes.get(..bytes.len().min(2_048)).unwrap_or(bytes));
    // A feed names it as `encoding="…"`.
    let declared = || named(&start.replace("encoding=", "charset="));
    let encoding = named(content_type).or_else(|| {
        std::str::from_utf8(bytes)
            .is_err()
            .then(|| declared().unwrap_or(encoding_rs::WINDOWS_1252))
    });
    encoding
        .unwrap_or(encoding_rs::UTF_8)
        .decode(bytes)
        .0
        .into_owned()
}

#[cfg(test)]
mod tests;
