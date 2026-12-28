//! A table of records in a CSV file (v1.2.0): read it, add rows and change one,
//! and leave everything else byte for byte as it is.
//!
//! A person can have made the table by hand or in a spreadsheet, so its signs,
//! line ends, columns and letters stay what they are.

use crate::data::{column_key, csv_line, no_formula};
use std::collections::{HashMap, HashSet};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read, Write};
use std::ops::Range;
use std::path::Path;

/// A table is read as a whole.
const MAX_TABLE: u64 = 32 * 1024 * 1024;
const MARK: &[u8] = b"\xef\xbb\xbf";

/// The letters of the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Letters {
    Utf8,
    /// What Excel writes for "CSV" on many computers.
    Windows,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Cell {
    /// With its quotes.
    at: Range<usize>,
    text: String,
}

/// A line with something in it. Its cells can have line breaks of their own.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Line {
    /// Without the line end.
    at: Range<usize>,
    cells: Vec<Cell>,
}

impl Line {
    fn is_empty(&self) -> bool {
        self.cells.iter().all(|cell| cell.text.trim().is_empty())
    }
}

/// A table as it is in its file at one moment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Table {
    bytes: Vec<u8>,
    /// The file is there. An empty one gets the names of the columns too.
    pub exists: bool,
    letters: Letters,
    sign: u8,
    line_end: &'static str,
    pub columns: Vec<String>,
    rows: Vec<Line>,
}

/// How the cells of a new table are separated. `None`: the file is no table.
pub(crate) fn sign_of(path: &Path) -> Option<char> {
    let end = path.extension()?.to_string_lossy().to_ascii_lowercase();
    match end.as_str() {
        "csv" => Some(','),
        "tsv" => Some('\t'),
        _ => None,
    }
}

pub(crate) fn name_of(path: &Path) -> String {
    path.file_name()
        .map_or_else(String::new, |name| name.to_string_lossy().into_owned())
}

/// Text in the letters of Windows, for the table `name` that has them.
pub(crate) fn old_letters(text: &str, name: &str) -> Result<Vec<u8>, String> {
    let (bytes, _, odd) = encoding_rs::WINDOWS_1252.encode(text);
    if odd {
        return Err(format!(
            "“{name}” is stored with old letters that have no place for “{}”. Open it in your spreadsheet program and save it as “CSV UTF-8”. Nothing was written.",
            text.trim().chars().take(60).collect::<String>()
        ));
    }
    Ok(bytes.into_owned())
}

fn unfit(name: &str, meta: &std::fs::Metadata) -> Option<String> {
    if !meta.is_file() {
        return Some(format!("“{name}” is not a file."));
    }
    (meta.len() > MAX_TABLE)
        .then(|| format!("“{name}” is larger than 32 MB. Move older rows to another table first."))
}

/// What is wrong with the file as far as that can be seen without opening it.
pub(crate) fn seen_from_outside(path: &Path) -> Option<String> {
    unfit(&name_of(path), &std::fs::metadata(path).ok()?)
}

/// The content of the file. `None`: there is no file.
pub(crate) fn bytes_of(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let name = name_of(path);
    let cannot = |error: std::io::Error| match error.kind() {
        ErrorKind::PermissionDenied => format!("Orchevia may not open “{name}”."),
        _ => format!("“{name}” cannot be opened: {error}"),
    };
    let file = match crate::paths::open_itself(OpenOptions::new().read(true), path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(cannot(error)),
    };
    if let Some(problem) = unfit(&name, &file.metadata().map_err(cannot)?) {
        return Err(problem);
    }
    let mut bytes = Vec::new();
    file.take(MAX_TABLE)
        .read_to_end(&mut bytes)
        .map_err(cannot)?;
    Ok(Some(bytes))
}

impl Table {
    /// Read the table. One that is not there yet gets the columns `new`.
    pub fn read(path: &Path, new: &[String]) -> Result<Self, String> {
        let sign = sign_of(path).ok_or("Choose a table that ends in .csv or .tsv.")?;
        let found = bytes_of(path)?;
        Self::of(found, sign, new, &name_of(path))
    }

    fn of(found: Option<Vec<u8>>, sign: char, new: &[String], name: &str) -> Result<Self, String> {
        let exists = found.is_some();
        let bytes = found.unwrap_or_default();
        if bytes.starts_with(&[0xff, 0xfe])
            || bytes.starts_with(&[0xfe, 0xff])
            || bytes.contains(&0)
        {
            return Err(format!(
                "“{name}” is not stored as a CSV file in UTF-8. Open it in your spreadsheet program and save it as “CSV UTF-8”."
            ));
        }
        let letters = if std::str::from_utf8(&bytes).is_ok() {
            Letters::Utf8
        } else {
            Letters::Windows
        };
        let start = if bytes.starts_with(MARK) {
            MARK.len()
        } else {
            0
        };
        let mut table = Self {
            exists,
            letters,
            sign: if sign == '\t' { b'\t' } else { b',' },
            line_end: "\n",
            columns: Vec::new(),
            rows: Vec::new(),
            bytes,
        };
        let mut start = start;
        if sign != '\t' {
            table.sign = table.usual_sign(start);
            // A first line with only this tells Excel the sign.
            let rest = &table.bytes[start..];
            let first = rest.split(|b| *b == b'\n').next().unwrap_or(rest);
            if let [b's' | b'S', b'e' | b'E', b'p' | b'P', b'=', sign, end @ ..] = first {
                if matches!(end, [] | [b'\r']) && matches!(sign, b',' | b';' | b'\t' | b'|') {
                    table.sign = *sign;
                    start = (start + first.len() + 1).min(table.bytes.len());
                }
            }
        }
        let mut lines = table.lines(start).map_err(|line| {
            format!("A quotation mark in line {line} of “{name}” is never closed, so nobody can tell where its rows end. Correct the table first.")
        })?;
        lines.retain(|line| !line.is_empty());
        if lines.is_empty() {
            table.columns = new.to_vec();
            return Ok(table);
        }
        let ends = table.bytes.iter().filter(|b| **b == b'\n').count();
        let long = table.bytes.windows(2).filter(|w| *w == b"\r\n").count();
        if long * 2 > ends {
            table.line_end = "\r\n";
        }
        table.columns = (lines.remove(0).cells)
            .into_iter()
            .map(|cell| cell.text.trim().to_string())
            .collect();
        table.rows = lines;
        Ok(table)
    }

    /// The sign between the cells of the first line.
    fn usual_sign(&self, start: usize) -> u8 {
        let (mut inside, mut has_text) = (false, false);
        let mut counts = [(b',', 0), (b';', 0), (b'\t', 0)];
        for b in &self.bytes[start..] {
            inside ^= *b == b'"';
            has_text |= !b.is_ascii_whitespace();
            if *b == b'\n' && !inside && has_text {
                break;
            }
            for (sign, count) in &mut counts {
                *count += usize::from(!inside && b == sign);
            }
        }
        let mut most = counts[0];
        for one in counts {
            if one.1 > most.1 {
                most = one;
            }
        }
        most.0
    }

    /// `Err`: the line in which a quotation mark opens that is never closed.
    fn lines(&self, start: usize) -> Result<Vec<Line>, usize> {
        let bytes = &self.bytes;
        let mut lines = Vec::new();
        let mut cells: Vec<Cell> = Vec::new();
        let (mut line_start, mut cell_start) = (start, start);
        let mut quoted: Option<usize> = None;
        let mut at = start;
        let cell = |range: Range<usize>| Cell {
            text: self.unquoted(&bytes[range.clone()]),
            at: range,
        };
        while at < bytes.len() {
            let b = bytes[at];
            if quoted.is_some() {
                if b == b'"' {
                    if bytes.get(at + 1) == Some(&b'"') {
                        at += 1;
                    } else {
                        quoted = None;
                    }
                }
            } else if b == b'"' && at == cell_start {
                quoted = Some(at);
            } else if b == self.sign {
                cells.push(cell(cell_start..at));
                cell_start = at + 1;
            } else if b == b'\n' {
                let end = if at > cell_start && bytes[at - 1] == b'\r' {
                    at - 1
                } else {
                    at
                };
                cells.push(cell(cell_start..end));
                lines.push(Line {
                    at: line_start..end,
                    cells: std::mem::take(&mut cells),
                });
                (line_start, cell_start) = (at + 1, at + 1);
            }
            at += 1;
        }
        if let Some(open) = quoted {
            return Err(1 + bytes[..open].iter().filter(|b| **b == b'\n').count());
        }
        if line_start < bytes.len() {
            let end = bytes.len() - usize::from(bytes.ends_with(b"\r") && cell_start < bytes.len());
            cells.push(cell(cell_start..end));
            lines.push(Line {
                at: line_start..end,
                cells,
            });
        }
        Ok(lines)
    }

    fn text_of(&self, raw: &[u8]) -> String {
        match self.letters {
            Letters::Utf8 => String::from_utf8_lossy(raw).into_owned(),
            Letters::Windows => encoding_rs::WINDOWS_1252
                .decode_without_bom_handling(raw)
                .0
                .into_owned(),
        }
    }

    /// The text of a cell, as [`crate::data`] reads it.
    fn unquoted(&self, raw: &[u8]) -> String {
        let text = self.text_of(raw);
        let Some(inner) = text.strip_prefix('"') else {
            return text;
        };
        let mut plain = String::with_capacity(inner.len());
        let mut chars = inner.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                } else {
                    // What stands behind the closing mark belongs to it too.
                    plain.extend(chars);
                    break;
                }
            }
            plain.push(c);
        }
        plain
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    /// A cell as it reads, or nothing where a row is too short.
    pub fn cell(&self, row: usize, column: usize) -> &str {
        let line = self.rows.get(row);
        line.and_then(|line| line.cells.get(column))
            .map_or("", |cell| &cell.text)
    }

    /// A row as it stands in the file.
    pub fn row_text(&self, row: usize) -> String {
        let raw = self.rows.get(row).map_or(0..0, |line| line.at.clone());
        self.text_of(&self.bytes[raw])
    }

    /// The table without these rows, each once and the last one like it.
    /// `false`: one of them is not here as it was written.
    pub fn leave_out(&mut self, lines: &[String]) -> bool {
        if lines.is_empty() {
            return true;
        }
        let mut places: HashMap<String, Vec<usize>> = HashMap::new();
        for (at, row) in self.rows.iter().enumerate() {
            let cells: Vec<String> = row.cells.iter().map(|cell| cell.text.clone()).collect();
            places.entry(self.line(&cells)).or_default().push(at);
        }
        let found = lines.iter().map(|line| places.get_mut(line)?.pop());
        let Some(gone) = found.collect::<Option<HashSet<usize>>>() else {
            return false;
        };
        let mut at = 0..;
        self.rows
            .retain(|_| at.next().is_none_or(|at| !gone.contains(&at)));
        true
    }

    /// The column of each field, by its name in any way of writing it.
    pub fn columns_of(&self, fields: &[String], name: &str) -> Result<Vec<usize>, String> {
        let keys: Vec<String> = self.columns.iter().map(|one| column_key(one)).collect();
        let mut missing = Vec::new();
        let mut found: Vec<usize> = Vec::new();
        for field in fields {
            let exact = self.columns.iter().position(|one| one == field.trim());
            let key = column_key(field);
            let alike: Vec<usize> = (0..keys.len()).filter(|at| keys[*at] == key).collect();
            match exact.or_else(|| alike.first().copied()) {
                Some(at) if exact.is_none() && alike.len() > 1 => {
                    return Err(format!(
                        "“{name}” has two columns for “{field}”: {} and {}. Give one of them another name.",
                        self.columns[at], self.columns[alike[1]]
                    ));
                }
                Some(at) => found.push(at),
                None => missing.push(format!("“{field}”")),
            }
        }
        if missing.is_empty() {
            return Ok(found);
        }
        Err(format!(
            "“{name}” has no column for {}. Its columns are {}. Add the missing ones to the first line of the table, or change the fields of the step. Nothing was written.",
            missing.join(", "),
            self.columns.join(", ")
        ))
    }

    /// A new row as a line of this table, with `cells` in the order of its
    /// columns. No cell can be a formula.
    pub fn line(&self, cells: &[String]) -> String {
        let safe: Vec<String> = cells.iter().map(|cell| no_formula(cell.clone())).collect();
        csv_line(&safe, char::from(self.sign))
    }

    /// A row with some cells changed. The others stay as they are written.
    pub fn changed_line(&self, row: usize, cells: &[(usize, String)]) -> String {
        let old = self.rows.get(row);
        let count = old.map_or(0, |line| line.cells.len());
        let last = cells.iter().map(|(at, _)| at + 1).max().unwrap_or(0);
        let parts: Vec<String> = (0..count.max(last))
            .map(|at| {
                if let Some((_, text)) = cells.iter().find(|(column, _)| *column == at) {
                    return self.line(std::slice::from_ref(text));
                }
                let raw = old.and_then(|line| line.cells.get(at));
                raw.map_or_else(String::new, |cell| {
                    self.text_of(&self.bytes[cell.at.clone()])
                })
            })
            .collect();
        parts.join(&char::from(self.sign).to_string())
    }

    /// The first line, for a person.
    pub fn head(&self) -> String {
        csv_line(&self.columns, char::from(self.sign))
    }

    /// The whole file with new rows at its end and other text in some rows.
    pub fn with(
        &self,
        added: &[String],
        changed: &[(usize, String)],
        name: &str,
    ) -> Result<Vec<u8>, String> {
        let letters = |text: &str| -> Result<Vec<u8>, String> {
            if self.letters == Letters::Utf8 {
                return Ok(text.as_bytes().to_vec());
            }
            old_letters(text, name)
        };
        let mut all = Vec::with_capacity(self.bytes.len() + 256 * added.len());
        let mut from = 0;
        let mut changed: Vec<&(usize, String)> = changed.iter().collect();
        changed.sort_by_key(|(row, _)| *row);
        for (row, text) in changed {
            let Some(line) = self.rows.get(*row) else {
                continue;
            };
            all.extend_from_slice(&self.bytes[from..line.at.start]);
            all.extend(letters(text)?);
            from = line.at.end;
        }
        all.extend_from_slice(&self.bytes[from..]);
        if added.is_empty() {
            return Ok(all);
        }
        if !all.is_empty() && all != MARK && !all.ends_with(b"\n") {
            all.extend_from_slice(self.line_end.as_bytes());
        }
        if self.is_new() {
            // Excel takes a CSV file for one with old letters without it.
            if all.is_empty() && self.sign == b',' {
                all.extend_from_slice(MARK);
            }
            all.extend(letters(&self.head())?);
            all.extend_from_slice(self.line_end.as_bytes());
        }
        for line in added {
            all.extend(letters(line)?);
            all.extend_from_slice(self.line_end.as_bytes());
        }
        Ok(all)
    }

    /// The file has no first line yet.
    fn is_new(&self) -> bool {
        self.rows.is_empty()
            && self
                .bytes
                .iter()
                .all(|b| b.is_ascii_whitespace() || MARK.contains(b))
    }

    /// Whether the file is still what was read.
    fn is_still_there(&self, path: &Path) -> Result<bool, String> {
        Ok(match bytes_of(path)? {
            Some(now) => self.exists && now == self.bytes,
            None => !self.exists,
        })
    }

    /// Put `content` in the place of the file, whole or not at all. `false`:
    /// somebody changed the table since it was read, and it is left alone.
    pub fn replace_with<T>(
        &self,
        path: &Path,
        content: &[u8],
        follow: impl Fn(&Path) -> T,
    ) -> Result<bool, String> {
        let name = name_of(path);
        let cannot = |error: std::io::Error| {
            let open = matches!(error.raw_os_error(), Some(5 | 32 | 33)) && cfg!(windows);
            if open || error.kind() == ErrorKind::PermissionDenied {
                format!("“{name}” cannot be saved. It may be open in another program. Close it there, then try again. Nothing was written.")
            } else {
                format!("“{name}” cannot be saved: {error}. Nothing was written.")
            }
        };
        let folder = path.parent().unwrap_or(Path::new("."));
        let hidden = folder.join(format!(".orchevia-{}", uuid::Uuid::new_v4().simple()));
        let written = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&hidden)
            .and_then(|mut file| {
                file.write_all(content)?;
                file.sync_all()
            });
        let done = written.map_err(cannot).and_then(|()| {
            if let Ok(meta) = std::fs::metadata(path) {
                if meta.permissions().readonly() {
                    return Err(format!(
                        "“{name}” may only be read, so nothing was written. Allow changes to it first."
                    ));
                }
                let _ = std::fs::set_permissions(&hidden, meta.permissions());
            }
            if !self.is_still_there(path)? {
                return Ok(false);
            }
            let _followed = follow(path);
            let moved = if self.exists {
                std::fs::rename(&hidden, path)
            } else {
                crate::paths::move_to_free(&hidden, path)
            };
            match moved {
                Ok(()) => Ok(true),
                Err(error) if !self.exists && error.kind() == ErrorKind::AlreadyExists => Ok(false),
                Err(error) => Err(cannot(error)),
            }
        });
        if !matches!(done, Ok(true)) {
            let _ = std::fs::remove_file(&hidden);
        }
        done
    }
}

/// Whether a spreadsheet program seems to have the table open: it leaves a file
/// beside it as long as that takes.
pub(crate) fn is_open_elsewhere(path: &Path) -> bool {
    let name = name_of(path);
    [format!(".~lock.{name}#"), format!("~${name}")]
        .iter()
        .any(|lock| path.with_file_name(lock).exists())
}

#[cfg(test)]
#[path = "record_table_tests.rs"]
mod tests;
