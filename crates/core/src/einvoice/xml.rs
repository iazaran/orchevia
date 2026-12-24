//! The XML of an invoice, read safely: no document type, no entities of its
//! own, nothing from elsewhere, and limits for everything.

use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::ResolveResult;
use quick_xml::{NsReader, XmlVersion};

const MAX_DEPTH: usize = 60;
const MAX_ELEMENTS: usize = 400_000;
const MAX_ATTRIBUTES: usize = 40;

/// The vocabularies that an invoice is written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Space {
    /// `Invoice` of UBL.
    UblInvoice,
    /// `CreditNote` of UBL.
    UblCredit,
    /// Single values of UBL, `cbc`.
    Basic,
    /// Groups of UBL, `cac`.
    Group,
    /// `CrossIndustryInvoice`, `rsm`.
    Cross,
    /// Everything in it, `ram`.
    Ram,
    /// Its plain values, `udt` and `qdt`.
    Plain,
    /// The envelope of the Peppol network.
    Envelope,
    /// ZUGFeRD 1, which is another form with the same names.
    OldZugferd,
    Other,
}

fn space_of(name: &str) -> Space {
    const UBL: &str = "urn:oasis:names:specification:ubl:schema:xsd:";
    const CII: &str = "urn:un:unece:uncefact:data:standard:";
    if let Some(name) = name.strip_prefix(UBL) {
        return match name {
            "Invoice-2" => Space::UblInvoice,
            "CreditNote-2" => Space::UblCredit,
            "CommonBasicComponents-2" => Space::Basic,
            "CommonAggregateComponents-2" => Space::Group,
            _ => Space::Other,
        };
    }
    if let Some(name) = name.strip_prefix(CII) {
        return match name {
            "CrossIndustryInvoice:100" => Space::Cross,
            "ReusableAggregateBusinessInformationEntity:100" => Space::Ram,
            "UnqualifiedDataType:100" | "QualifiedDataType:100" => Space::Plain,
            _ => Space::Other,
        };
    }
    if name.starts_with("urn:ferd:") {
        return Space::OldZugferd;
    }
    if name.ends_with("StandardBusinessDocumentHeader") {
        return Space::Envelope;
    }
    Space::Other
}

#[derive(Debug, Clone)]
pub(super) struct Element {
    pub space: Space,
    pub name: String,
    attributes: Vec<(String, String)>,
    /// Its own text, without spaces around it.
    pub text: String,
    pub children: Vec<Element>,
}

impl Element {
    /// For a group that is not there.
    pub fn empty() -> Self {
        Self {
            space: Space::Other,
            name: String::new(),
            attributes: Vec::new(),
            text: String::new(),
            children: Vec::new(),
        }
    }

    /// Whether this is an element with this name. Those of other vocabularies
    /// are not part of the invoice.
    fn is(&self, name: &str) -> bool {
        self.space != Space::Other && self.name == name
    }

    /// The children with this name.
    pub fn all<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Self> + 'a {
        self.children.iter().filter(move |one| one.is(name))
    }

    pub fn first(&self, name: &str) -> Option<&Self> {
        self.children.iter().find(|one| one.is(name))
    }

    /// The first element at the end of a path such as `Party/PostalAddress`.
    pub fn at(&self, path: &str) -> Option<&Self> {
        let mut here = self;
        for name in path.split('/') {
            here = here.first(name)?;
        }
        Some(here)
    }

    /// Every element at the end of a path.
    pub fn all_at(&self, path: &str) -> Vec<&Self> {
        path.split('/').fold(vec![self], |here, name| {
            let inside = here.into_iter().flat_map(|one| &one.children);
            inside.filter(|one| one.is(name)).collect()
        })
    }

    /// The text at the end of a path. Nothing in it is the same as nothing there.
    pub fn text_at(&self, path: &str) -> Option<String> {
        self.at(path).and_then(Self::said)
    }

    pub fn said(&self) -> Option<String> {
        (!self.text.is_empty()).then(|| self.text.clone())
    }

    pub fn attribute(&self, name: &str) -> Option<&str> {
        let found = self.attributes.iter().find(|(known, _)| known == name)?;
        Some(found.1.trim()).filter(|text| !text.is_empty())
    }

    /// This element and everything in it, with the path to each.
    pub fn walk<'a>(&'a self, path: &str, visit: &mut impl FnMut(&str, &'a Self)) {
        visit(path, self);
        for one in &self.children {
            one.walk(&format!("{path}/{}", one.name), visit);
        }
    }
}

/// The text of an XML file, whatever its encoding is.
pub(super) fn text_of(bytes: &[u8]) -> Result<String, String> {
    if let Some((encoding, length)) = encoding_rs::Encoding::for_bom(bytes) {
        return decoded(encoding, &bytes[length..]);
    }
    // The first line is ASCII in every other encoding that XML files have.
    let head: String = bytes
        .iter()
        .take(200)
        .map(|byte| char::from(*byte))
        .collect();
    let declared = head
        .strip_prefix("<?xml")
        .and_then(|rest| rest.split_once("?>"))
        .and_then(|(line, _)| line.split_once("encoding"))
        .and_then(|(_, rest)| {
            let rest = rest.trim_start().strip_prefix('=')?.trim_start();
            let sign = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
            rest[1..].split(sign).next().map(str::to_string)
        });
    let encoding = match declared {
        None => encoding_rs::UTF_8,
        Some(name) => encoding_rs::Encoding::for_label(name.as_bytes()).ok_or_else(|| {
            format!(
                "The file says that it is written in {}, which Orchevia does not know.",
                crate::values::quoted(&name)
            )
        })?,
    };
    decoded(encoding, bytes)
}

fn decoded(encoding: &'static encoding_rs::Encoding, bytes: &[u8]) -> Result<String, String> {
    let text = encoding.decode_without_bom_handling_and_without_replacement(bytes);
    text.map(std::borrow::Cow::into_owned)
        .ok_or_else(|| "The file holds characters that cannot be read. It may be damaged.".into())
}

fn damaged(text: &str, position: u64) -> String {
    let end = usize::try_from(position)
        .unwrap_or(text.len())
        .min(text.len());
    let line = text.as_bytes()[..end]
        .iter()
        .filter(|b| **b == b'\n')
        .count()
        + 1;
    format!("The XML of the file is damaged or not complete, near line {line}.")
}

const TOO_LARGE: &str = "The file is larger or deeper than any invoice, so it was not read.";

fn element(space: Space, start: &BytesStart<'_>) -> Option<Element> {
    let mut attributes = Vec::new();
    for one in start.attributes() {
        let one = one.ok()?;
        let name = one.key.as_ref();
        if name == "xmlns" || name.starts_with("xmlns:") {
            continue;
        }
        let value = one.normalized_value(XmlVersion::Implicit1_0).ok()?;
        attributes.push((
            one.key.local_name().as_ref().to_string(),
            value.into_owned(),
        ));
        if attributes.len() > MAX_ATTRIBUTES {
            return None;
        }
    }
    Some(Element {
        space,
        name: start.local_name().as_ref().to_string(),
        attributes,
        text: String::new(),
        children: Vec::new(),
    })
}

/// The first element of the file with everything in it.
pub(super) fn parse(text: &str) -> Result<Element, String> {
    let mut reader = NsReader::from_str(text);
    reader.config_mut().expand_empty_elements = true;
    let mut open: Vec<Element> = Vec::new();
    let mut root = None;
    let mut count = 0_usize;
    loop {
        let position = reader.buffer_position();
        let broken = || damaged(text, position);
        let (space, event) = reader.read_resolved_event().map_err(|_| broken())?;
        let space = match space {
            ResolveResult::Bound(name) => space_of(name.as_ref()),
            ResolveResult::Unbound => Space::Other,
            // A short name that stands for nothing.
            ResolveResult::Unknown(_) => return Err(broken()),
        };
        let mut say = |more: &str| match open.last_mut() {
            Some(here) => {
                here.text.push_str(more);
                true
            }
            None => more.trim().is_empty(),
        };
        match event {
            Event::Start(start) | Event::Empty(start) => {
                count += 1;
                if root.is_some() {
                    return Err(broken());
                }
                if count > MAX_ELEMENTS || open.len() >= MAX_DEPTH {
                    return Err(TOO_LARGE.into());
                }
                open.push(element(space, &start).ok_or_else(broken)?);
            }
            Event::End(_) => {
                let mut done = open.pop().ok_or_else(broken)?;
                done.text = done.text.trim().to_string();
                match open.last_mut() {
                    Some(parent) => parent.children.push(done),
                    None => root = Some(done),
                }
            }
            Event::Text(more) => {
                if !say(&more.xml10_content()) {
                    return Err(broken());
                }
            }
            Event::CData(more) => {
                if !say(&more.xml10_content()) {
                    return Err(broken());
                }
            }
            Event::GeneralRef(name) => {
                let sign = name.resolve_char_ref().map_err(|_| broken())?;
                let known = sign.map(String::from).or_else(|| {
                    let known = resolve_predefined_entity(name.as_ref())?;
                    Some(known.to_string())
                });
                // Only the five names that every XML file knows.
                if !known.is_some_and(|known| say(&known)) {
                    return Err(broken());
                }
            }
            Event::DocType(_) => {
                return Err("The file brings its own rules for reading it (a document type). No invoice needs that, and it can be used for harm, so it was not read.".into());
            }
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) => {}
            Event::Eof => break,
        }
    }
    root.filter(|_| open.is_empty())
        .ok_or_else(|| damaged(text, text.len() as u64))
}

/// Whether this could be XML at all.
pub(super) fn looks_like_xml(bytes: &[u8]) -> bool {
    let known_start = encoding_rs::Encoding::for_bom(bytes).map_or(0, |(_, length)| length);
    let rest = &bytes[known_start..];
    let first = rest
        .iter()
        .find(|byte| !byte.is_ascii_whitespace() && **byte != 0);
    first == Some(&b'<')
}
