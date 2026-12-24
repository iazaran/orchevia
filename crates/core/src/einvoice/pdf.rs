//! The files that a PDF carries. A Factur-X or ZUGFeRD invoice is a PDF with the
//! invoice as XML in it.
//!
//! This reads as much of a PDF as that needs: its objects, also packed ones, the
//! way from its catalog to the files, and the usual compression. It opens no
//! pages, runs nothing, and stops at fixed limits.

use flate2::read::ZlibDecoder;
use std::collections::HashMap;
use std::io::Read;
use std::ops::Range;

const MAX_OBJECTS: usize = 400_000;
const MAX_DEPTH: usize = 40;
const MAX_ATTACHED: usize = 50;
/// One unpacked file.
pub(super) const MAX_FILE: usize = 25 * 1024 * 1024;
/// Everything that is unpacked together.
const MAX_ALL: usize = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
enum Object {
    /// Also numbers with a point and what this has no use for.
    Nothing,
    Whole(i64),
    Text(Vec<u8>),
    Name(String),
    List(Vec<Object>),
    Dictionary(Vec<(String, Object)>),
    Link(u32),
}

impl Object {
    fn get(&self, name: &str) -> Option<&Self> {
        let Self::Dictionary(entries) = self else {
            return None;
        };
        entries
            .iter()
            .find(|(known, _)| known == name)
            .map(|(_, one)| one)
    }

    fn is_name(&self, wanted: &str) -> bool {
        matches!(self, Self::Name(name) if name == wanted)
    }
}

fn is_space(byte: u8) -> bool {
    matches!(byte, 0 | b'\t' | b'\n' | 12 | b'\r' | b' ')
}

fn is_sign(byte: u8) -> bool {
    matches!(
        byte,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn skip_spaces(&mut self) {
        while let Some(byte) = self.peek() {
            if byte == b'%' {
                while self.peek().is_some_and(|b| b != b'\n' && b != b'\r') {
                    self.at += 1;
                }
            } else if is_space(byte) {
                self.at += 1;
            } else {
                break;
            }
        }
    }

    fn word(&mut self) -> &[u8] {
        let start = self.at;
        while self.peek().is_some_and(|b| !is_space(b) && !is_sign(b)) {
            self.at += 1;
        }
        &self.bytes[start..self.at]
    }

    fn comes(&mut self, word: &[u8]) -> bool {
        let is_next = self.bytes[self.at..].starts_with(word);
        if is_next {
            self.at += word.len();
        }
        is_next
    }

    fn name(&mut self) -> String {
        self.at += 1;
        let raw = self.word().to_vec();
        let mut plain = Vec::with_capacity(raw.len());
        let mut at = 0;
        while at < raw.len() {
            let code = (raw[at] == b'#')
                .then(|| raw.get(at + 1..at + 3))
                .flatten()
                .and_then(|hex| std::str::from_utf8(hex).ok())
                .and_then(|hex| u8::from_str_radix(hex, 16).ok());
            plain.push(code.unwrap_or(raw[at]));
            at += if code.is_some() { 3 } else { 1 };
        }
        String::from_utf8_lossy(&plain).into_owned()
    }

    fn text(&mut self) -> Option<Vec<u8>> {
        self.at += 1;
        let mut open = 1;
        let mut text = Vec::new();
        loop {
            let byte = self.peek()?;
            self.at += 1;
            match byte {
                b'(' => open += 1,
                b')' => {
                    open -= 1;
                    if open == 0 {
                        return Some(text);
                    }
                }
                b'\\' => {
                    let next = self.peek()?;
                    self.at += 1;
                    match next {
                        b'n' => text.push(b'\n'),
                        b'r' => text.push(b'\r'),
                        b't' => text.push(b'\t'),
                        b'b' => text.push(8),
                        b'f' => text.push(12),
                        b'0'..=b'7' => {
                            let mut code = u32::from(next - b'0');
                            for _ in 0..2 {
                                let Some(more @ b'0'..=b'7') = self.peek() else {
                                    break;
                                };
                                code = code * 8 + u32::from(more - b'0');
                                self.at += 1;
                            }
                            text.push((code & 0xff) as u8);
                        }
                        b'\r' => {
                            self.comes(b"\n");
                        }
                        b'\n' => {}
                        other => text.push(other),
                    }
                    continue;
                }
                _ => {}
            }
            text.push(byte);
        }
    }

    fn hex(&mut self) -> Option<Vec<u8>> {
        self.at += 1;
        let start = self.at;
        while self.peek()? != b'>' {
            self.at += 1;
        }
        let text = from_hex(&self.bytes[start..self.at]);
        self.at += 1;
        Some(text)
    }

    fn object(&mut self, depth: usize) -> Option<Object> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.skip_spaces();
        match self.peek()? {
            b'/' => Some(Object::Name(self.name())),
            b'(' => self.text().map(Object::Text),
            b'[' => {
                self.at += 1;
                let mut items = Vec::new();
                loop {
                    self.skip_spaces();
                    if self.comes(b"]") {
                        return Some(Object::List(items));
                    }
                    items.push(self.object(depth + 1)?);
                }
            }
            b'<' if self.bytes.get(self.at + 1) == Some(&b'<') => {
                self.at += 2;
                let mut entries = Vec::new();
                loop {
                    self.skip_spaces();
                    if self.comes(b">>") {
                        return Some(Object::Dictionary(entries));
                    }
                    if self.peek()? != b'/' {
                        return None;
                    }
                    let name = self.name();
                    entries.push((name, self.object(depth + 1)?));
                }
            }
            b'<' => self.hex().map(Object::Text),
            byte if is_sign(byte) => None,
            _ => {
                let first = whole(self.word());
                let Some(number) = first else {
                    return Some(Object::Nothing);
                };
                // `12 0 R` is a link to object 12.
                let after = self.at;
                self.skip_spaces();
                let second = whole(self.word());
                self.skip_spaces();
                let is_link = second.is_some() && self.word() == b"R";
                if let (true, Ok(number)) = (is_link, u32::try_from(number)) {
                    return Some(Object::Link(number));
                }
                self.at = after;
                Some(Object::Whole(number))
            }
        }
    }
}

fn whole(word: &[u8]) -> Option<i64> {
    std::str::from_utf8(word).ok()?.parse().ok()
}

fn from_hex(text: &[u8]) -> Vec<u8> {
    let digits: Vec<u8> = text
        .iter()
        .filter_map(|b| char::from(*b).to_digit(16))
        .filter_map(|digit| u8::try_from(digit).ok())
        .collect();
    digits
        .chunks(2)
        .map(|pair| pair[0] * 16 + pair.get(1).copied().unwrap_or(0))
        .collect()
}

fn from_ascii85(text: &[u8]) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    let mut group: Vec<u32> = Vec::new();
    for byte in text.iter().copied().filter(|b| !is_space(*b)) {
        match byte {
            b'~' => break,
            b'z' if group.is_empty() => all.extend([0; 4]),
            b'!'..=b'u' => {
                group.push(u32::from(byte - b'!'));
                if group.len() == 5 {
                    all.extend(ascii85_group(&group)?);
                    group.clear();
                }
            }
            _ => return None,
        }
    }
    if group.len() > 1 {
        let length = group.len() - 1;
        group.resize(5, 84);
        all.extend(&ascii85_group(&group)?[..length]);
    }
    Some(all)
}

fn ascii85_group(group: &[u32]) -> Option<[u8; 4]> {
    let number = group
        .iter()
        .try_fold(0_u32, |sum, digit| sum.checked_mul(85)?.checked_add(*digit))?;
    Some(number.to_be_bytes())
}

struct Found {
    object: Object,
    stream: Option<Range<usize>>,
}

/// A file that the PDF carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Attached {
    pub name: String,
    pub bytes: Vec<u8>,
}

struct Pdf<'a> {
    bytes: &'a [u8],
    objects: HashMap<u32, Found>,
    /// The catalog, as the last list of objects names it.
    root: Option<Object>,
    is_locked: bool,
    unpacked: usize,
}

const END: &[u8] = b"endstream";
const TOO_MUCH: &str = "The PDF holds more than Orchevia unpacks, so it was not read.";

impl<'a> Pdf<'a> {
    /// Go through the file once. An object that was written again later counts
    /// as it was written last.
    fn read(bytes: &'a [u8]) -> Result<Self, String> {
        let mut pdf = Self {
            bytes,
            objects: HashMap::new(),
            root: None,
            is_locked: false,
            unpacked: 0,
        };
        let numbers = numbers_of(bytes);
        // Behind the last one, no object needs to be searched for its end.
        let last_end = (bytes.windows(END.len())).rposition(|part| part == END);
        let mut at = 0;
        while let Some((word, start)) = next_mark(bytes, at) {
            let mut reader = Reader {
                bytes,
                at: start + word.len(),
            };
            at = reader.at;
            let Some(object) = reader.object(0) else {
                continue;
            };
            let after = reader.at;
            if word == b"trailer" {
                pdf.learn(&object);
                at = after;
                continue;
            }
            let Some(number) = number_before(bytes, start) else {
                continue;
            };
            let stream =
                last_end.and_then(|last| stream_after(bytes, after, &object, &numbers, last));
            at = stream.as_ref().map_or(after, |range| range.end);
            let is = |name: &str| object.get("Type").is_some_and(|kind| kind.is_name(name));
            if is("XRef") {
                pdf.learn(&object);
            }
            let found = Found { object, stream };
            if found
                .object
                .get("Type")
                .is_some_and(|kind| kind.is_name("ObjStm"))
                && !pdf.is_locked
            {
                pdf.unpack_objects(&found)?;
            }
            pdf.objects.insert(number, found);
            if pdf.objects.len() > MAX_OBJECTS {
                return Err(TOO_MUCH.into());
            }
        }
        Ok(pdf)
    }

    /// What the end of the file, or one of its parts, tells about it.
    fn learn(&mut self, about: &Object) {
        self.is_locked |= about.get("Encrypt").is_some();
        if let Some(root) = about.get("Root") {
            self.root = Some(root.clone());
        }
    }

    fn unpack_objects(&mut self, pack: &Found) -> Result<(), String> {
        let of = |name: &str| match pack.object.get(name) {
            Some(Object::Whole(number)) => usize::try_from(*number).ok(),
            _ => None,
        };
        let (Some(count), Some(first)) = (of("N"), of("First")) else {
            return Ok(());
        };
        let Some(bytes) = self.unpacked_stream(pack)? else {
            return Ok(());
        };
        let mut heads = Reader {
            bytes: &bytes,
            at: 0,
        };
        for _ in 0..count.min(MAX_OBJECTS) {
            heads.skip_spaces();
            let number = whole(heads.word()).and_then(|number| u32::try_from(number).ok());
            heads.skip_spaces();
            let offset = whole(heads.word()).and_then(|offset| usize::try_from(offset).ok());
            let (Some(number), Some(offset)) = (number, offset) else {
                break;
            };
            let at = first.saturating_add(offset);
            if at >= bytes.len() {
                continue;
            }
            let mut reader = Reader { bytes: &bytes, at };
            if let Some(object) = reader.object(0) {
                let stream = None;
                self.objects.insert(number, Found { object, stream });
            }
        }
        Ok(())
    }

    fn follow<'b>(&'b self, object: &'b Object) -> Option<&'b Object> {
        let mut here = object;
        for _ in 0..8 {
            let Object::Link(number) = here else {
                return Some(here);
            };
            here = &self.objects.get(number)?.object;
        }
        None
    }

    fn get<'b>(&'b self, object: &'b Object, name: &str) -> Option<&'b Object> {
        self.follow(self.follow(object)?.get(name)?)
    }

    /// What a stream holds. `None`: it is packed in a way that no invoice uses,
    /// or it is damaged.
    fn unpacked_stream(&mut self, found: &Found) -> Result<Option<Vec<u8>>, String> {
        let Some(range) = &found.stream else {
            return Ok(None);
        };
        let mut data = self.bytes[range.clone()].to_vec();
        let filters: Vec<Object> = match found.object.get("Filter").and_then(|one| self.follow(one))
        {
            None => Vec::new(),
            Some(Object::List(names)) => names.clone(),
            Some(one) => vec![one.clone()],
        };
        let hints = match (found.object.get("DecodeParms")).and_then(|one| self.follow(one)) {
            None => Vec::new(),
            Some(Object::List(all)) => all.clone(),
            Some(one) => vec![one.clone()],
        };
        let is_changed = |one: &Object| {
            let predictor = self.get(one, "Predictor");
            matches!(predictor, Some(Object::Whole(number)) if *number > 1)
        };
        if hints.iter().any(is_changed) || filters.len() > 4 {
            return Ok(None);
        }
        for filter in filters {
            let Object::Name(name) = filter else {
                return Ok(None);
            };
            let next = match name.as_str() {
                "FlateDecode" | "Fl" => inflated(&data)?,
                "ASCIIHexDecode" | "AHx" => Some(from_hex(&data)),
                "ASCII85Decode" | "A85" => from_ascii85(&data),
                _ => None,
            };
            let Some(next) = next else {
                return Ok(None);
            };
            data = next;
        }
        self.unpacked += data.len();
        if self.unpacked > MAX_ALL {
            return Err(TOO_MUCH.into());
        }
        Ok(Some(data))
    }

    /// The descriptions of the files: those in the list of names, and those that
    /// belong to the whole document.
    fn descriptions(&self) -> Vec<Object> {
        let mut found = Vec::new();
        let Some(root) = self.root.as_ref() else {
            return found;
        };
        if let Some(names) =
            (self.get(root, "Names")).and_then(|names| self.get(names, "EmbeddedFiles"))
        {
            self.names_in(names, 0, &mut found);
        }
        if let Some(Object::List(files)) = self.get(root, "AF") {
            found.extend(files.iter().cloned());
        }
        found.truncate(MAX_ATTACHED * 2);
        found
    }

    fn names_in(&self, tree: &Object, depth: usize, found: &mut Vec<Object>) {
        if depth > 10 || found.len() > MAX_ATTACHED {
            return;
        }
        if let Some(Object::List(pairs)) = self.get(tree, "Names") {
            found.extend(pairs.iter().skip(1).step_by(2).cloned());
        }
        if let Some(Object::List(kids)) = self.get(tree, "Kids") {
            for kid in kids {
                self.names_in(kid, depth + 1, found);
            }
        }
    }

    fn attached(&mut self) -> Result<Vec<Attached>, String> {
        let mut places: Vec<(String, u32)> = Vec::new();
        for description in self.descriptions() {
            let Some(files) = self.get(&description, "EF") else {
                continue;
            };
            let file = ["UF", "F"].iter().find_map(|name| files.get(name));
            let name = ["UF", "F"]
                .iter()
                .find_map(|name| self.get(&description, name));
            let Some(Object::Link(number)) = file else {
                continue;
            };
            let name = match name {
                Some(Object::Text(text)) => name_of(text),
                _ => String::new(),
            };
            if !places.iter().any(|(_, known)| known == number) {
                places.push((name, *number));
            }
        }
        let mut all = Vec::new();
        for (name, number) in places.into_iter().take(MAX_ATTACHED) {
            let Some(found) = self.objects.remove(&number) else {
                continue;
            };
            match self.unpacked_stream(&found)? {
                Some(bytes) => all.push(Attached { name, bytes }),
                None if name.to_ascii_lowercase().ends_with(".xml") => {
                    return Err(format!(
                        "The PDF carries the file {}, but it is damaged or packed in a way that Orchevia cannot read.",
                        crate::values::quoted(&name)
                    ));
                }
                None => {}
            }
        }
        Ok(all)
    }
}

/// The objects that are only a whole number. The length of a stream can be one
/// of them, and a stream that is a PDF itself has ends of streams in it.
fn numbers_of(bytes: &[u8]) -> HashMap<u32, Vec<i64>> {
    let mut found: HashMap<u32, Vec<i64>> = HashMap::new();
    let mut at = 0;
    while let Some((word, start)) = next_mark(bytes, at) {
        at = start + word.len();
        let mut reader = Reader { bytes, at };
        reader.skip_spaces();
        let value = whole(reader.word());
        reader.skip_spaces();
        if let (Some(value), true) = (value, reader.comes(b"endobj")) {
            if let Some(number) = number_before(bytes, start) {
                let all = found.entry(number).or_default();
                if all.len() < 8 && !all.contains(&value) {
                    all.push(value);
                }
            }
        }
    }
    found
}

/// The next place where an object or the end of a part begins.
fn next_mark(bytes: &[u8], from: usize) -> Option<(&'static [u8], usize)> {
    let mut at = from;
    while at < bytes.len() {
        let rest = &bytes[at..];
        if rest.starts_with(b"obj") && at > 0 && is_space(bytes[at - 1]) {
            return Some((b"obj", at));
        }
        if rest.starts_with(b"trailer") {
            return Some((b"trailer", at));
        }
        at += 1;
    }
    None
}

/// The number in `12 0 obj`.
fn number_before(bytes: &[u8], at: usize) -> Option<u32> {
    let mut end = at;
    let mut back = |wanted: fn(u8) -> bool| {
        let stop = end;
        while end > 0 && wanted(bytes[end - 1]) {
            end -= 1;
        }
        (end < stop).then_some(end..stop)
    };
    back(is_space)?;
    back(|b| b.is_ascii_digit())?;
    back(is_space)?;
    let digits = back(|b| b.is_ascii_digit())?;
    std::str::from_utf8(&bytes[digits]).ok()?.parse().ok()
}

fn find(bytes: &[u8], wanted: &[u8], from: usize) -> Option<usize> {
    let rest = bytes.get(from..)?;
    rest.windows(wanted.len())
        .position(|part| part == wanted)
        .map(|at| from + at)
}

/// The place of the data that belongs to an object.
fn stream_after(
    bytes: &[u8],
    at: usize,
    object: &Object,
    numbers: &HashMap<u32, Vec<i64>>,
    last_end: usize,
) -> Option<Range<usize>> {
    let mut reader = Reader { bytes, at };
    reader.skip_spaces();
    if !reader.comes(b"stream") {
        return None;
    }
    if !reader.comes(b"\r\n") {
        reader.comes(b"\n");
    }
    let start = reader.at;
    let lengths = match object.get("Length") {
        Some(Object::Whole(length)) => vec![*length],
        Some(Object::Link(number)) => numbers.get(number).cloned().unwrap_or_default(),
        _ => Vec::new(),
    };
    for length in lengths {
        let Some(end) = usize::try_from(length)
            .ok()
            .and_then(|length| start.checked_add(length))
            .filter(|end| *end <= bytes.len())
        else {
            continue;
        };
        let mut after = Reader { bytes, at: end };
        after.skip_spaces();
        if after.comes(END) {
            return Some(start..end);
        }
    }
    if start > last_end {
        return None;
    }
    let end = find(bytes, END, start)?;
    Some(start..end)
}

fn inflated(data: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let mut all = Vec::new();
    let limit = MAX_FILE as u64 + 1;
    let read = ZlibDecoder::new(data).take(limit).read_to_end(&mut all);
    if all.len() > MAX_FILE {
        return Err(TOO_MUCH.into());
    }
    Ok(read.is_ok().then_some(all))
}

/// The name of a file: UTF-16, UTF-8 or the simple characters of a PDF.
fn name_of(text: &[u8]) -> String {
    match encoding_rs::Encoding::for_bom(text) {
        Some((encoding, length)) => {
            let (name, _) = encoding.decode_without_bom_handling(&text[length..]);
            name.into_owned()
        }
        None => text.iter().map(|byte| char::from(*byte)).collect(),
    }
}

pub(super) fn is_pdf(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(1024)];
    find(head, b"%PDF-", 0).is_some()
}

/// The files in a PDF. The limits are kept also for files that were made to
/// exceed them.
pub(super) fn attached(bytes: &[u8]) -> Result<Vec<Attached>, String> {
    let mut pdf = Pdf::read(bytes)?;
    if pdf.is_locked {
        return Err("The PDF is protected with a password or with rights, so Orchevia cannot look into it. Ask the sender for one without protection.".into());
    }
    pdf.attached()
}
