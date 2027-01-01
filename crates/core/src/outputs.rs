//! Run deliverables. A step can return an explicit path or write inside
//! outputs/{{run.id}}/ in its own folder. Timestamps only check freshness.
//! They never turn a shared folder's unrelated files into run outputs.

use crate::agents::WorkingDirMode;
use crate::db::{SqliteDb, StoredNodeResult};
use crate::workflow::{Node, NodeKind, Workflow};
use chrono::{DateTime, Utc};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Folders never walked: dependencies, build output, caches and tool state.
const SKIPPED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "vendor",
    "venv",
    "__pycache__",
    "coverage",
    "Pods",
    "DerivedData",
    // Generated report sites: coverage, docs and test reports.
    "htmlcov",
    "_build",
    "playwright-report",
    "storybook-static",
    "inputs",
    "scratch",
    "cache",
    "tmp",
    "temp",
];
/// Lock files package managers rewrite on every install.
const LOCK_FILES: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "Cargo.lock",
    "composer.lock",
    "Gemfile.lock",
    "poetry.lock",
    "Pipfile.lock",
    "uv.lock",
    "deno.lock",
    "pubspec.lock",
    "Podfile.lock",
    "mix.lock",
    "flake.lock",
    "gradle.lockfile",
];
/// Leftovers of editors, downloads and compilers.
const SCRATCH_EXTENSIONS: &[&str] = &[
    "tmp",
    "temp",
    "swp",
    "swo",
    "part",
    "crdownload",
    "pyc",
    "pyo",
];
/// Files the system writes on its own (compared in lower case).
const SYSTEM_FILES: &[&str] = &["thumbs.db", "desktop.ini"];
/// How deep below a run folder files are looked for.
pub(crate) const MAX_DEPTH: usize = 8;
/// Entries visited in each run folder, so a home-folder repository stays
/// quick and one large folder cannot hide the others.
pub(crate) const MAX_VISITED: usize = 50_000;
/// Maximum number of verified outputs, newest first.
const MAX_FILES: usize = 300;
/// Text shown in a preview.
pub const MAX_TEXT_BYTES: u64 = 512 * 1024;
/// Images, audio, video and PDFs previewed inline.
pub const MAX_MEDIA_BYTES: u64 = 20 * 1024 * 1024;
/// File-system clocks and the run's clock can differ by a moment.
const CLOCK_SLACK: Duration = Duration::from_millis(10);
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunFileKind {
    Image,
    Video,
    Audio,
    Pdf,
    Markdown,
    Text,
    Document,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFile {
    pub path: String,
    pub folder: String,
    pub rel_path: String,
    pub size: u64,
    pub modified_at: DateTime<Utc>,
    pub kind: RunFileKind,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFiles {
    /// Folders looked in, as they exist now.
    pub folders: Vec<String>,
    pub files: Vec<RunFile>,
    /// The output cap or walk budget was reached.
    pub truncated: bool,
    /// Named files that could not be verified when a run finished.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
    /// Where a task that is done once works, while that folder is there, also when it
    /// only has files that no list shows. A browser reads from `null` that it is gone:
    /// an older computer does not know this field.
    pub task_folder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFilePreview {
    pub path: String,
    pub kind: RunFileKind,
    pub mime: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base64: Option<String>,
    /// Text cut at `MAX_TEXT_BYTES`, or media too large to show inline.
    pub truncated: bool,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// What a file is, by its extension. Mirrors `fileKindOf` in
/// `src/lib/outputs.ts`.
pub fn kind_of(path: &Path) -> RunFileKind {
    match extension(path).as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" | "bmp" | "ico" => {
            RunFileKind::Image
        }
        "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv" | "avi" => RunFileKind::Video,
        "mp3" | "wav" | "ogg" | "oga" | "m4a" | "flac" | "aac" | "opus" => RunFileKind::Audio,
        "pdf" => RunFileKind::Pdf,
        "md" | "markdown" | "mdx" => RunFileKind::Markdown,
        "txt" | "csv" | "tsv" | "json" | "jsonl" | "yaml" | "yml" | "toml" | "xml" | "html"
        | "htm" | "css" | "js" | "mjs" | "ts" | "tsx" | "jsx" | "py" | "rs" | "go" | "rb"
        | "java" | "kt" | "swift" | "c" | "h" | "cpp" | "sh" | "sql" | "log" | "ini" | "cfg"
        | "patch" | "diff" | "conf" | "srt" | "vtt" | "tex" | "rst" | "adoc" | "php" | "vue"
        | "svelte" => RunFileKind::Text,
        "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "odt" | "ods" | "odp" | "rtf"
        | "epub" | "key" | "pages" | "numbers" => RunFileKind::Document,
        _ => RunFileKind::Other,
    }
}

fn mime_of(path: &Path, kind: RunFileKind) -> &'static str {
    match extension(path).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "ogv" => "video/ogg",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "opus" => "audio/opus",
        "pdf" => "application/pdf",
        "md" | "markdown" | "mdx" => "text/markdown",
        "csv" => "text/csv",
        "json" | "jsonl" => "application/json",
        "html" | "htm" => "text/html",
        _ if kind == RunFileKind::Text => "text/plain",
        _ => "application/octet-stream",
    }
}

/// Opened with the default app: media, PDFs, office documents and plain
/// text formats. Scripts and programs never are, even when listed.
fn safe_to_open(path: &Path) -> bool {
    match kind_of(path) {
        // SVG can carry scripts, and its default app is often a browser.
        RunFileKind::Image => extension(path) != "svg",
        RunFileKind::Video
        | RunFileKind::Audio
        | RunFileKind::Pdf
        | RunFileKind::Markdown
        | RunFileKind::Document => true,
        // Web pages and XML open in a browser that runs their scripts from a
        // local file, so they are only shown (and revealed), never opened.
        RunFileKind::Text => matches!(
            extension(path).as_str(),
            "txt" | "csv" | "tsv" | "json" | "yaml" | "yml" | "srt" | "vtt" | "log"
        ),
        RunFileKind::Other => false,
    }
}

fn hidden(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy().starts_with('.')
}

pub(crate) fn skipped_dir(name: &std::ffi::OsStr) -> bool {
    hidden(name)
        || SKIPPED_DIRS
            .iter()
            .any(|skip| name.eq_ignore_ascii_case(skip))
        || name
            .to_string_lossy()
            .to_ascii_lowercase()
            .ends_with(".git")
}

/// Whether a changed file is worth listing, by its path inside the run
/// folder: nothing hidden or in a dependency or build folder, no copy of your
/// own file in `inputs/`, no lock file and no scratch leftover. Mirrors
/// `isListedRunFile` in `src/lib/outputs.ts`.
pub fn listed(rel: &Path) -> bool {
    use std::path::Component;
    let mut parts: Vec<&std::ffi::OsStr> = Vec::new();
    for part in rel.components() {
        match part {
            Component::Normal(name) => parts.push(name),
            Component::CurDir => {}
            _ => return false,
        }
    }
    let Some((name, dirs)) = parts.split_last() else {
        return false;
    };
    if hidden(name) || dirs.iter().any(|dir| skipped_dir(dir)) {
        return false;
    }
    let name = name.to_string_lossy();
    let lower = name.to_lowercase();
    !(LOCK_FILES.contains(&name.as_ref())
        || SYSTEM_FILES.contains(&lower.as_str())
        || name.ends_with('~')
        || name.starts_with("~$")
        || SCRATCH_EXTENSIONS.contains(&extension(Path::new(name.as_ref())).as_str()))
}

/// What `changedTask` in `repeated-work.ts` writes around the change and the earlier
/// answer of a task that is done again. Nobody asked for the files that the answer
/// names. A prompt that only has such tags of its own is read in full.
const CHANGE_NOTE: &str =
    "\n\nYou did this task before. The person read your answer and wants this to be different:\n\n";
const ANSWER_NOTE: &str = "\n\nYour answer so far:\n\n<earlier_answer>\n";
const ANSWER_END: &str = "\n</earlier_answer>\n\nDo the task again with that change.";

fn without_earlier_answer(prompt: &str) -> std::borrow::Cow<'_, str> {
    let parts = prompt.find(CHANGE_NOTE).and_then(|change| {
        let from = change + prompt[change..].find(ANSWER_NOTE)?;
        let to = prompt.rfind(ANSWER_END).filter(|to| from < *to)?;
        Some((&prompt[..from], &prompt[to..]))
    });
    match parts {
        Some((before, after)) => format!("{before}{after}").into(),
        None => prompt.into(),
    }
}

/// The files that a prompt asks for. Without them something is missing.
fn requested_paths(prompt: &str) -> Vec<String> {
    let prompt = without_earlier_answer(prompt);
    let mut paths = destinations(&prompt);
    let (replaced, _) = renamed_paths(&prompt, &paths);
    paths.retain(|path| !replaced.contains(path));
    paths
}

/// Files that a prompt names and that may be there or not: under the name before a
/// change, or under the name that only a renaming gives.
fn optional_paths(prompt: &str) -> BTreeSet<String> {
    let prompt = without_earlier_answer(prompt);
    let (mut replaced, others) = renamed_paths(&prompt, &destinations(&prompt));
    replaced.extend(others);
    replaced
}

/// A word without the signs around it.
fn bare(token: &str) -> &str {
    token
        .trim_matches(['"', '\'', '`', '*', ',', ':', ';', '(', ')'])
        .trim_end_matches('.')
        .trim_matches(['"', '\'', '`'])
}

/// The next word of a text. A name in quotes is one word, also with spaces in it.
fn next_token<'a>(words: &mut impl Iterator<Item = &'a str>) -> Option<String> {
    let mut token = words.next()?.to_string();
    if let Some(quote @ ('"' | '\'' | '`')) = token.chars().next() {
        while !token[1..].contains(quote) && token.len() < 1024 {
            let Some(next) = words.next() else { break };
            token.push(' ');
            token.push_str(next);
        }
    }
    Some(token)
}

/// A file, and not a product, a version or "e.g.".
fn names_file(name: &str) -> bool {
    file_token(name)
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "next.js" | "node.js" | "e.g" | "i.e"
        )
        && !extension(Path::new(name))
            .bytes()
            .all(|b| b.is_ascii_digit())
}

const NEGATIONS: [&str; 6] = ["don't", "never", "avoid", "not", "without", "no"];

/// All words of a sentence that only gives a file another name, or also says how long
/// it should be. Next to any other word "it" can be something else, such as a chart or
/// a summary.
#[rustfmt::skip]
const RENAMING: &[&str] = &[
    "a", "and", "answer", "as", "be", "but", "call", "called", "can", "change", "could",
    "create", "document", "export", "file", "from", "give", "i", "i'd", "in", "instead",
    "into", "it", "its", "just", "like", "longer", "make", "must", "name", "named", "new",
    "now", "of", "ok", "please", "put", "rename", "save", "shorter", "should", "simpler",
    "so", "store", "that", "the", "this", "to", "under", "want", "would", "write", "you",
];
/// What can stand between "rename" or "instead of" and the name of a file.
const BEFORE_A_NAME: &[&str] = &[
    "a", "and", "as", "file", "files", "from", "in", "into", "it", "or", "the", "to",
];

/// One sentence, word by word, for [`renamed_paths`].
struct Sentence {
    names: Vec<String>,
    words: Vec<String>,
}

impl Sentence {
    fn new(sentence: &[&str]) -> Self {
        let mut rest = sentence.iter().copied();
        let names: Vec<String> = std::iter::from_fn(|| next_token(&mut rest))
            .map(|token| bare(token.trim_end_matches(['!', '?'])).to_string())
            .collect();
        let words = names.iter().map(|name| name.to_ascii_lowercase()).collect();
        Self { names, words }
    }

    fn word(&self, at: usize) -> &str {
        self.words.get(at).map_or("", String::as_str)
    }

    fn word_before(&self, at: usize) -> &str {
        at.checked_sub(1).map_or("", |before| self.word(before))
    }

    fn has(&self, any: &[&str]) -> bool {
        self.words.iter().any(|word| any.contains(&word.as_str()))
    }

    /// Whether "rename", "call it" or "instead of" leads to the name at a place.
    fn led_by(&self, at: usize) -> Option<&'static str> {
        for to in (0..at).rev() {
            let (before, word) = (self.word_before(to), self.word(to));
            if word == "rename" || (word == "it" && matches!(before, "call" | "name")) {
                return Some("rename");
            }
            if word == "of" && before == "instead" {
                return Some("instead");
            }
            if !names_file(&self.names[to]) && !BEFORE_A_NAME.contains(&word) {
                return None;
            }
        }
        None
    }
}

/// "Save it as guide.md instead." and "Rename it to guide.md." give a file another
/// name. Gives the names before, and new names that no other word asks for. It is as
/// narrow as the rest, because a file that is taken for an old name is not missed any
/// more. Either the sentence says which name goes ("rename a.md to b.md", "instead of
/// a.md"), or it does nothing but give another name. Mirrors `replacedPaths` in
/// `src/lib/outputs.ts`.
fn renamed_paths(prompt: &str, asked: &[String]) -> (BTreeSet<String>, BTreeSet<String>) {
    let (mut replaced, mut others) = (BTreeSet::new(), BTreeSet::new());
    let lower = prompt.to_ascii_lowercase();
    if !["instead", "rename", "call it", "name it"]
        .iter()
        .any(|words| lower.contains(words))
    {
        return (replaced, others);
    }
    let mut earlier: Vec<String> = Vec::new();
    for line in prompt.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        for part in tokens.split_inclusive(|word| word.ends_with(['.', ';', '!', '?'])) {
            let wanted = destinations(&part.join(" "));
            let sentence = Sentence::new(part);
            let files: Vec<(usize, &String)> = (sentence.names.iter().enumerate())
                .filter(|(_, name)| names_file(name))
                .collect();
            let (old, fresh): (Vec<_>, Vec<_>) = files.iter().copied().partition(|(_, name)| {
                earlier.contains(name) || (replaced.contains(*name) && !wanted.contains(name))
            });
            let before = match fresh.last() {
                Some(&new) if !sentence.has(&["if", "unless", "when", "whenever", "otherwise"]) => {
                    names_before(&sentence, &old, &fresh, new, &wanted, &earlier)
                }
                _ => Vec::new(),
            };
            let fresh: Vec<String> = fresh.into_iter().map(|(_, name)| name.clone()).collect();
            if before.is_empty() {
                replaced.retain(|path| !wanted.contains(path));
                earlier.extend(
                    fresh
                        .into_iter()
                        .filter(|name| asked.contains(name) && !replaced.contains(name)),
                );
                continue;
            }
            earlier.retain(|path| !before.contains(path));
            replaced.extend(before);
            replaced.retain(|path| !fresh.contains(path));
            others.extend(fresh.iter().filter(|name| !asked.contains(name)).cloned());
            earlier.extend(fresh);
        }
    }
    (replaced, others)
}

/// The names that a sentence with the new name `new` takes away.
fn names_before(
    sentence: &Sentence,
    old: &[(usize, &String)],
    fresh: &[(usize, &String)],
    new: (usize, &String),
    wanted: &[String],
    earlier: &[String],
) -> Vec<String> {
    let (place, name) = new;
    let only = (sentence.names.iter().zip(&sentence.words))
        .all(|(name, word)| names_file(name) || RENAMING.contains(&word.as_str()));
    let renames = sentence.led_by(place) == Some("rename");
    let goes = |at: usize| {
        if (sentence.words[..at].iter()).any(|word| NEGATIONS.contains(&word.as_str())) {
            return false;
        }
        let led = sentence.led_by(at);
        if led == Some("instead") {
            return only || renames || fresh.iter().all(|(_, path)| wanted.contains(path));
        }
        matches!(sentence.word(at + 1), "as" | "to")
            && (led == Some("rename") || (only && sentence.has(&["instead"])))
    };
    let named: Vec<String> = (old.iter().filter(|(at, _)| goes(*at)))
        .map(|(_, path)| (*path).clone())
        .collect();
    let it = only
        && old.len() + fresh.len() == 1
        && !(sentence.words.windows(2)).any(|two| two[0] == "instead" && two[1] == "of")
        && (sentence.has(&["instead"])
            || (renames && matches!(sentence.word_before(place), "as" | "it" | "to")));
    if !it {
        return named;
    }
    // “It” is one file: the last one of this kind. Every other one is still wanted.
    let alike = |path: &&String| extension(Path::new(path)) == extension(Path::new(name));
    let it = (earlier.iter().rev().find(alike))
        .or_else(|| earlier.last().filter(|_| renames || !wanted.is_empty()));
    it.cloned().into_iter().collect()
}

/// A name alone never identifies a deliverable. Legacy authoring steps name
/// files after write verbs. Keep the grammar narrow: a read, a negation or a
/// new sentence ends a list, and a source in "write ... in source as target"
/// is not a destination. The mock uses the same examples and rules.
fn destinations(prompt: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let mut writing = false;
    let mut destination = false;
    let mut negated = false;
    let mut conditional = false;
    let mut checking = false;
    let mut words = prompt.split_whitespace();
    while let Some(token) = next_token(&mut words) {
        let name = bare(&token);
        let lower = name.to_ascii_lowercase();
        let sentence_end = token.ends_with(['.', ';', '!', '?']);
        match lower.as_str() {
            "if" | "unless" => {
                // "Check if X, then write Y" still requests Y. A conditional
                // deliverable ("if X, write Y") needs an actual result marker.
                conditional |= !checking;
                writing = false;
            }
            word if NEGATIONS.contains(&word) => {
                negated = true;
                writing = false;
            }
            "write" | "save" | "draw" | "render" | "create" | "generate" | "export" | "deliver"
            | "return" | "produce" | "capture" | "provide" | "make" | "update" | "append" => {
                writing = !negated && !conditional;
                destination = writing;
            }
            // The old image creator explicitly copies generated images. Other
            // copies (notably original inputs) aren't deliverable declarations.
            "copy" => {
                writing = !negated
                    && !conditional
                    && words.clone().take(3).eq(["each", "generated", "image"]);
                destination = false;
            }
            "read" | "open" | "check" | "review" | "use" | "using" | "scratch" | "temporary"
            | "intermediate" | "internal" | "debug" => writing = false,
            "in" if !matches!(words.clone().nth(1), Some("as" | "into")) => destination = writing,
            "as" | "named" | "to" | "into" | "called" => destination = writing,
            "and" | "then" | "only" | "file" | "files" | "a" | "the" => {}
            _ => {
                if writing && destination && names_file(name) {
                    let suffix = words
                        .clone()
                        .take(3)
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_ascii_lowercase();
                    if sentence_end
                        || ![
                            "if ",
                            "unless ",
                            "for internal ",
                            "as scratch",
                            "as a temporary",
                            "as an intermediate",
                            "for debugging",
                            "as input",
                        ]
                        .iter()
                        .any(|marker| suffix.starts_with(marker))
                    {
                        paths.push(name.to_string());
                    }
                } else {
                    destination = false;
                }
            }
        }
        checking = matches!(lower.as_str(), "check" | "verify" | "see" | "determine")
            && !token.ends_with(['.', ';', '!', '?', ',']);
        if sentence_end {
            writing = false;
            negated = false;
            conditional = false;
        } else if token.ends_with(',') || lower == "then" {
            negated = false;
        }
    }
    paths
}

/// The name without what only Windows has: a drive, and `\` between folders.
fn without_drive(name: &str) -> std::borrow::Cow<'_, str> {
    if !cfg!(windows) {
        return name.into();
    }
    let drive = |(drive, _): &(&str, &str)| {
        drive.len() == 1 && drive.bytes().all(|b| b.is_ascii_alphabetic())
    };
    let path = name.split_once(':').filter(drive);
    path.map_or(name, |(_, path)| path)
        .replace('\\', "/")
        .into()
}

fn file_token(name: &str) -> bool {
    let name = without_drive(name);
    let name = name.as_ref();
    let ext = extension(Path::new(name));
    !ext.is_empty()
        && ext.len() <= 16
        && ext.chars().all(|c| c.is_ascii_alphanumeric())
        && !name.contains(['$', '{', '}', '*', '?', ':', '\\', '\0', '\n', '\r'])
}

// Explicit markers and structured results can also name extensionless
// files. Keep URLs and arbitrary text out of local path resolution.
fn declared_path(name: &str) -> bool {
    file_token(name)
        || (!name.is_empty()
            && name.len() <= 1024
            && without_drive(name)
                .chars()
                .all(|c| c.is_alphanumeric() || "/._-".contains(c)))
}

/// Only intentional, named results. Never mine arbitrary logs, code blocks,
/// JSON strings, CLI activity, input arguments or file extensions for paths.
fn returned_paths(stdout: &str, metadata: &serde_json::Value, legacy_creator: bool) -> Vec<String> {
    let mut paths = Vec::new();
    let json = serde_json::from_str::<serde_json::Value>(stdout.trim()).ok();
    for data in [Some(metadata), json.as_ref()].into_iter().flatten() {
        for key in [
            "outputs",
            "outputFiles",
            "deliverables",
            "evidence",
            "outputPath",
            "outputFile",
        ] {
            let value = &data[key];
            let entries = value
                .as_array()
                .map_or(std::slice::from_ref(value), Vec::as_slice);
            for entry in entries {
                if let Some(path) = entry.as_str().or_else(|| entry["path"].as_str()) {
                    if declared_path(path) {
                        paths.push(path.to_string());
                    }
                }
            }
        }
    }
    if json.is_some() {
        return paths;
    }
    let sole_line = stdout.trim().lines().count() == 1;
    let mut fenced = false;
    for line in stdout.lines() {
        let line = line.trim();
        if line.starts_with("```") {
            fenced = !fenced;
            continue;
        }
        if fenced || line.len() > 1024 {
            continue;
        }
        let line = line.trim_start_matches(['-', '*', ' ']);
        // Older video templates say "Wrote cuts/…"; creator templates
        // explicitly ask for a final list of the files written.
        let marker = line.split_once(':').and_then(|(label, path)| {
            matches!(
                label.trim_matches('*').to_ascii_lowercase().as_str(),
                "output" | "deliverable" | "evidence" | "output file"
            )
            .then_some(path)
        });
        let path = marker.or_else(|| {
            // Multi-line command logs often say "Wrote" for scratch files.
            if legacy_creator || sole_line || line.starts_with("Wrote cuts/") {
                line.strip_prefix("Wrote ")
                    .or_else(|| line.strip_prefix("Saved "))
                    .or_else(|| {
                        (legacy_creator
                            && (!line.contains(' ')
                                || line.starts_with('`')
                                || line.starts_with('[')))
                        .then_some(line)
                    })
            } else {
                None
            }
        });
        if let Some(path) = path {
            let path = path
                .trim_matches([' ', '*', '"', '\'', '`'])
                .trim_end_matches('.')
                .trim_matches('`');
            let path = path
                .split_once("](")
                .and_then(|(_, target)| target.strip_suffix(')'))
                .unwrap_or(path);
            if file_token(path) || (marker.is_some() && declared_path(path)) {
                paths.push(path.to_string());
            }
        }
    }
    paths
}

/// Older image and spreadsheet templates give numbered examples, with
/// alternative formats and optional charts. Only a snapshot with the exact
/// output instructions can claim that series. Missing alternatives are normal.
fn creator_series(prompt: &str, count: usize) -> Vec<String> {
    let mut names = Vec::new();
    if prompt.contains("end by listing the files you wrote") {
        for (prefix, ext, limit) in [
            ("image", "png", count.min(4)),
            ("image", "svg", count.min(4)),
            ("chart", "png", 3),
        ] {
            if prompt.contains(&format!("{prefix}-1.{ext}, {prefix}-2.{ext} and so on")) {
                names.extend((1..=limit).map(|i| format!("{prefix}-{i}.{ext}")));
            }
        }
    }
    names
}

/// Resolve only template values that can name a path. In particular, prose
/// supplied by a previous step or an input is never parsed as an instruction.
fn output_paths(
    node: &Node,
    row: &StoredNodeResult,
    metadata: &serde_json::Value,
    vars: &HashMap<String, String>,
) -> Vec<String> {
    let prompt = node.config.prompt.as_deref().unwrap_or_default();
    let creator =
        node.kind == NodeKind::Agent && prompt.contains("end by listing the files you wrote");
    let mut paths = returned_paths(&row.stdout, metadata, creator);
    if node.kind == NodeKind::Agent {
        let rendered = crate::prompt::render_prompt_lenient(prompt, vars);
        let examples = creator_series(prompt, 2);
        paths.extend(
            requested_paths(&rendered)
                .into_iter()
                .filter(|name| !examples.contains(name)),
        );
    } else if node.kind == NodeKind::Command && paths.is_empty() {
        // Older direct commands can declare a destination without a report.
        // Don't treat every redirection or filename in shell code as a file
        // to return. Shared outputs/ needs an explicit write to an exact name.
        let mut previous = "";
        for raw in &node.config.args {
            let arg = crate::prompt::render_prompt_lenient(raw, vars);
            if let Some(path) = arg.strip_prefix("--output=").or_else(|| {
                (previous == "--output" || (previous == "-o" && arg.starts_with("outputs/")))
                    .then_some(arg.as_str())
            }) {
                if declared_path(path) {
                    paths.push(path.to_string());
                }
            }
            if previous.starts_with('-') && previous.ends_with('c') && !raw.contains("{{run.id}}") {
                let mut prior = "";
                for token in arg.split_whitespace() {
                    let path = token.trim_matches(['"', '\'', ';']);
                    if matches!(prior, ">" | ">>" | "--output" | "-o")
                        && path.starts_with("outputs/")
                        && file_token(path)
                    {
                        paths.push(path.to_string());
                    }
                    prior = token;
                }
            }
            previous = raw;
        }
    }
    paths
}

/// Never walk a bare repository, including one with no .git suffix, even
/// when a step's own directory is inside it.
pub(crate) fn git_storage(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|n| n.to_string_lossy().to_ascii_lowercase().ends_with(".git"))
        || (path.join("HEAD").is_file() && path.join("objects").is_dir())
}

/// Whether nothing on the way from `folder` to `path` is a file or a folder
/// that Windows hides. Names that start with a dot are [`listed`]'s part.
fn shown(folder: &Path, path: &Path) -> bool {
    !path
        .ancestors()
        .take_while(|above| *above != folder)
        .any(crate::paths::is_hidden_by_system)
}

/// The place in the step folder that a step named as its result, or `None`
/// for one outside. `folder` is what the step was given, `canonical` where it is.
fn named_result(folder: &Path, canonical: &Path, name: &str) -> Option<PathBuf> {
    let path = crate::paths::from_output(name);
    // `COM1` is a device in every folder.
    if crate::paths::names_a_device(&path) {
        return None;
    }
    let rel = if crate::paths::is_relative(&path) {
        &path
    } else {
        path.strip_prefix(folder)
            .or_else(|_| path.strip_prefix(canonical))
            .ok()
            .or_else(|| below_other_spelling(&path, folder, canonical))?
    };
    let path = listed(rel).then(|| spelled(canonical.join(rel)))?;
    // `CARGO.LOCK` is the `Cargo.lock` on the disk.
    path.strip_prefix(canonical)
        .is_ok_and(listed)
        .then_some(path)
}

/// Windows accepts several spellings of the step folder, and only a look at the
/// disk tells. The path comes from a program, so another computer is never asked
/// about it, except the one that has the step folder.
fn below_other_spelling<'a>(path: &'a Path, folder: &Path, canonical: &Path) -> Option<&'a Path> {
    let root = |path: &Path| {
        let first = path.components().next();
        first.map(|part| part.as_os_str().to_string_lossy().replace('/', "\\"))
    };
    let here = |known: &Path| matches!((root(path), root(known)), (Some(a), Some(b)) if a.eq_ignore_ascii_case(&b));
    let elsewhere = crate::paths::is_elsewhere(&path.to_string_lossy());
    if !cfg!(windows) || (elsewhere && !here(folder) && !here(canonical)) {
        return None;
    }
    let mut above = path.ancestors().skip(1);
    let same = above.find(|above| crate::paths::real(above).is_ok_and(|real| real == canonical))?;
    path.strip_prefix(same).ok()
}

/// The path with its names as they are on the disk: Windows and macOS find
/// `Report.pdf` also as `report.pdf`. A link keeps its own name, and is refused later.
fn spelled(path: PathBuf) -> PathBuf {
    let plain = |path: &Path| crate::paths::with_slashes(path).to_lowercase();
    let real = || crate::paths::real(&path).ok();
    let found = cfg!(any(windows, target_os = "macos")).then(real).flatten();
    found
        .filter(|real| plain(real) == plain(&path))
        .unwrap_or(path)
}

/// Only a run-specific subtree can contribute unnamed files. Never walk
/// shared workspaces or shared outputs/ looking for recent changes.
fn owned_paths(folder: &Path, run_id: &str, candidates: &mut BTreeSet<PathBuf>) -> bool {
    if run_id.is_empty()
        || !run_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return false;
    }
    let owned = spelled(folder.join("outputs").join(run_id));
    if crate::paths::real(&owned).as_ref().ok() != Some(&owned) || !shown(folder, &owned) {
        return false;
    }
    let mut stack = vec![(owned, 0)];
    let mut visited = 0;
    while let Some((dir, depth)) = stack.pop() {
        if git_storage(&dir) {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_VISITED {
                return true;
            }
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if crate::paths::is_hidden_by_system(&entry.path()) {
                continue;
            }
            if kind.is_dir() && depth + 1 < MAX_DEPTH && !skipped_dir(&entry.file_name()) {
                stack.push((entry.path(), depth + 1));
            } else if kind.is_file() && listed(Path::new(&entry.file_name())) {
                candidates.insert(entry.path());
            }
        }
    }
    false
}

/// Canonical roots of the run's effective step folders.
pub fn run_folders(db: &SqliteDb, run_id: &str) -> Result<Vec<PathBuf>, String> {
    Ok(list_run_files(db, run_id)?
        .folders
        .into_iter()
        .map(PathBuf::from)
        .collect())
}

/// `folders` without one nested in another.
fn outermost(mut folders: Vec<PathBuf>) -> Vec<PathBuf> {
    let nested: Vec<PathBuf> = folders
        .iter()
        .filter(|f| folders.iter().any(|o| o != *f && f.starts_with(o)))
        .cloned()
        .collect();
    folders.retain(|f| !nested.contains(f));
    folders
}

/// A file's status change time (Unix), when the system reports one. On Windows
/// the time it was made: a copy there is a new file that may keep the older
/// modification time.
fn status_changed_at(meta: &std::fs::Metadata) -> Option<SystemTime> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let secs = u64::try_from(meta.ctime()).ok()?;
        let nanos = u64::try_from(meta.ctime_nsec()).unwrap_or(0);
        SystemTime::UNIX_EPOCH
            .checked_add(Duration::from_secs(secs))?
            .checked_add(Duration::from_nanos(nanos))
    }
    #[cfg(not(unix))]
    {
        meta.created().ok()
    }
}

/// Whether a file changed in `[since, until]`: its modification time, or its
/// status change time, falls inside. The status time catches a copy that
/// kept an older modification time (`cp -p`, `tar`, `curl -R`); either time
/// alone suffices, so renaming or opening a file later never hides it. On
/// Windows the second time is the one it was made, which also stays when
/// somebody edits the file after the run: then its content is not the run's.
fn changed_within(meta: &std::fs::Metadata, since: SystemTime, until: Option<SystemTime>) -> bool {
    if cfg!(windows) && replaced_later(meta, until) {
        return false;
    }
    change_times(meta)
        .into_iter()
        .flatten()
        .any(|at| at >= since && until.is_none_or(|end| at <= end))
}

/// Whether the file has another content since the run ended. On Windows also a
/// copy that kept an older modification time: it was made later.
fn replaced_later(meta: &std::fs::Metadata, until: Option<SystemTime>) -> bool {
    let [modified, made] = change_times(meta);
    let later = |at: Option<SystemTime>| at.zip(until).is_some_and(|(at, end)| at > end);
    later(modified) || (cfg!(windows) && later(made))
}

/// The two times [`changed_within`] looks at: modified and status changed.
pub(crate) fn change_times(meta: &std::fs::Metadata) -> [Option<SystemTime>; 2] {
    [meta.modified().ok(), status_changed_at(meta)]
}

/// An attempt's recorded folder wins. Older runs have the workflow snapshot,
/// the recorded workspace and, for profile-bound steps, the profile folder.
fn step_folder(
    node: &Node,
    metadata: &serde_json::Value,
    workflow: &Workflow,
    profiles: &[crate::agents::AgentProfile],
    workspace: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(folder) = metadata.get("outputFolder") {
        return folder.as_str().map(PathBuf::from);
    }
    if node.kind == NodeKind::Agent {
        if let Some(profile) = profiles
            .iter()
            .find(|p| Some(&p.id) == node.config.agent_profile_id.as_ref())
        {
            match profile.working_dir_mode {
                WorkingDirMode::Profile => {
                    return profile.working_dir.as_deref().map(PathBuf::from)
                }
                WorkingDirMode::Inherit => return None,
                WorkingDirMode::Node => {}
            }
        }
    }
    let repo = workflow
        .defaults
        .as_ref()
        .and_then(|d| d.repo_dir.as_deref());
    [node.config.working_dir.as_deref(), repo]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| workspace.map(Path::to_path_buf))
}

/// A run's outputs, with what a search for its other changes needs.
struct Collected {
    outputs: RunFiles,
    /// Every output found, also those over the listing cap.
    known: BTreeSet<PathBuf>,
    inputs: BTreeSet<PathBuf>,
    /// The canonical folders that steps worked in, nested ones included.
    steps: Vec<PathBuf>,
    since: SystemTime,
    until: Option<SystemTime>,
}

/// Resolve named results directly, so unrelated files never use its budget.
pub fn list_run_files(db: &SqliteDb, run_id: &str) -> Result<RunFiles, String> {
    Ok(collect(db, run_id)?.outputs)
}

fn collect(db: &SqliteDb, run_id: &str) -> Result<Collected, String> {
    let run = db
        .get_run(run_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Run not found.".to_string())?;
    let snapshot = db.get_run_snapshot(run_id).map_err(|e| e.to_string())?;
    let immutable = snapshot.is_some();
    let workflow = match snapshot {
        Some(wf) => wf,
        None => db
            .get_run_workflow(run_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Run not found.".to_string())?,
    };
    let worktree = run.execution.worktree.as_ref();
    let workflow = crate::worktree::bind(&workflow, worktree);
    // The files of a removed worktree are in Git; nothing there is missing.
    let gone = worktree
        .filter(|w| w.removed.is_some())
        .map(|w| PathBuf::from(&w.path));
    // A Motif summary has no file tools. Its neutral cwd must never
    // become a search root, even if a title looks like an output marker.
    if crate::motif::enabled(&workflow) {
        return Ok(Collected {
            outputs: RunFiles {
                folders: vec![],
                files: vec![],
                truncated: false,
                missing: vec![],
                task_folder: None,
            },
            known: BTreeSet::new(),
            inputs: BTreeSet::new(),
            steps: vec![],
            since: SystemTime::UNIX_EPOCH,
            until: None,
        });
    }
    let profiles = db.list_agent_profiles().unwrap_or_default();
    let workspace = run
        .execution
        .workspace
        .as_ref()
        .map(PathBuf::from)
        .or_else(|| {
            crate::workspace::root(db)
                .map(|root| crate::workspace::workflow_folder(&root, &workflow.name, &workflow.id))
        });
    let mut vars = HashMap::from([
        ("workflow.id".to_string(), workflow.id.clone()),
        ("run.id".to_string(), run_id.to_string()),
    ]);
    for (key, value) in &run.inputs {
        if value.len() <= 255 && !value.contains(char::is_whitespace) {
            vars.insert(format!("input.{key}"), value.clone());
        }
    }
    let mut roots = BTreeSet::new();
    let mut steps = BTreeSet::new();
    let mut requested = BTreeSet::new();
    let mut candidates = BTreeSet::new();
    let rows = db.list_node_results(run_id).map_err(|e| e.to_string())?;
    for row in rows.iter().filter(|_| !run.execution.options.dry_run) {
        if !matches!(
            row.status.as_str(),
            "running" | "succeeded" | "failed" | "cancelled" | "retrying"
        ) {
            continue;
        }
        let Some(node) = workflow.nodes.iter().find(|n| {
            n.id == row.node_id
                && (matches!(n.kind, NodeKind::Agent | NodeKind::Command | NodeKind::File)
                    || n.config.app_action.is_some())
        }) else {
            continue;
        };
        let metadata =
            serde_json::from_str(&row.structured_json).unwrap_or(serde_json::Value::Null);
        if metadata.get("reusedFrom").is_some()
            || metadata.get("feedbackCheck").is_some()
            || (metadata["notDispatched"] == true && !crate::second_opinion::is_result(&metadata))
            || metadata["simulated"] == true
        {
            continue;
        }
        // It says itself which file it wrote, and it changes nothing else.
        let wrote = metadata["file"]["wrote"].as_str();
        let one_file = node.kind == NodeKind::File || node.config.app_action.is_some();
        if one_file && wrote.is_none() {
            continue;
        }
        let Some(folder) = step_folder(node, &metadata, &workflow, &profiles, workspace.as_deref())
        else {
            continue;
        };
        if !folder.is_absolute() {
            continue;
        }
        let canonical = crate::paths::real(&folder).unwrap_or_else(|_| folder.clone());
        // Recorded canonical folders must not silently follow a replacement link.
        if metadata.get("outputFolder").is_some() && canonical != folder {
            continue;
        }
        if canonical.ancestors().any(git_storage)
            || gone.as_ref().is_some_and(|dir| canonical.starts_with(dir))
        {
            continue;
        }
        // A workflow edited since a pre-snapshot run must never be able to
        // add outputs retroactively. Honor only the old step's own reply.
        let paths = if let Some(wrote) = wrote.filter(|_| one_file) {
            vec![wrote.to_string()]
        } else if immutable {
            if node.kind == NodeKind::Agent {
                let count = run
                    .inputs
                    .get("count")
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(2);
                let prompt = node.config.prompt.as_deref().unwrap_or_default();
                candidates.extend(
                    creator_series(prompt, count)
                        .iter()
                        .map(|name| canonical.join(name))
                        .filter(|path| shown(&canonical, path)),
                );
                let rendered = crate::prompt::render_prompt_lenient(prompt, &vars);
                candidates.extend(
                    optional_paths(&rendered)
                        .iter()
                        .filter_map(|name| named_result(&folder, &canonical, name))
                        .filter(|path| shown(&canonical, path)),
                );
            }
            output_paths(node, row, &metadata, &vars)
        } else {
            returned_paths(&row.stdout, &metadata, false)
        };
        for name in paths {
            requested.extend(
                named_result(&folder, &canonical, &name).filter(|path| shown(&canonical, path)),
            );
        }
        // Without a copy of the workflow as it ran, its folder today may be
        // another one: only a folder the step recorded is searched for changes.
        if !one_file && (immutable || metadata.get("outputFolder").is_some()) {
            steps.insert(canonical.clone());
        }
        roots.insert(canonical);
    }
    let since = SystemTime::from(run.started_at)
        .checked_sub(CLOCK_SLACK)
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let finished = matches!(
        run.status,
        crate::db::RunStatus::Succeeded
            | crate::db::RunStatus::Failed
            | crate::db::RunStatus::Cancelled
    );
    let until = run.finished_at.filter(|_| finished).map(SystemTime::from);
    let mut truncated = false;
    candidates.extend(requested.iter().cloned());
    let mut inputs = BTreeSet::new();
    for folder in &roots {
        truncated |= owned_paths(folder, run_id, &mut candidates);
        for input in &workflow.inputs {
            if input.path_kind() == Some("folder") {
                continue;
            }
            let given = run.inputs.get(&input.name);
            for file in given.map(|value| input.paths_in(value)).unwrap_or_default() {
                let input = folder.join(file);
                inputs.insert(crate::paths::real(&input).unwrap_or(input));
            }
        }
    }
    let steps: Vec<PathBuf> = steps.into_iter().collect();
    // Preserve paths relative to the repository in nested step folders.
    // It is a display root only and cannot contribute additional files.
    if let Some(repo) = workflow
        .defaults
        .as_ref()
        .and_then(|d| d.repo_dir.as_deref())
        .filter(|dir| Path::new(dir).is_absolute())
        .and_then(|dir| crate::paths::real(dir).ok())
        .filter(|dir| roots.iter().any(|root| root.starts_with(dir)))
    {
        roots.insert(repo);
    }
    let folders = outermost(roots.into_iter().collect());
    let mut files = Vec::new();
    let mut missing = Vec::new();
    for path in candidates {
        let Some(folder) = folders.iter().find(|f| path.starts_with(f)) else {
            continue;
        };
        let Ok(rel) = path.strip_prefix(folder) else {
            continue;
        };
        // Named and owned outputs were both filtered inside their own
        // step folder. A display root like repo/tmp must not filter twice.
        if inputs.contains(&path)
            || path.to_str().is_none()
            || rel
                .components()
                .any(|part| part.as_os_str().eq_ignore_ascii_case("inputs"))
        {
            continue;
        }
        if path
            .ancestors()
            .skip(1)
            .take_while(|p| p != folder)
            .any(git_storage)
        {
            continue;
        }
        let meta = std::fs::symlink_metadata(&path).ok();
        // A new run or the user may have replaced a deliverable since this
        // run ended. It no longer belongs here and was not a failed delivery.
        if meta
            .as_ref()
            .is_some_and(|m| m.is_file() && replaced_later(m, until))
        {
            continue;
        }
        let meta = meta.filter(|m| m.is_file() && changed_within(m, since, until));
        let Some((meta, modified)) = meta
            .and_then(|m| m.modified().ok().map(|modified| (m, modified)))
            .filter(|_| crate::paths::real(&path).is_ok_and(|real| real == path))
        else {
            if finished && requested.contains(&path) && missing.len() < MAX_FILES {
                missing.push(crate::paths::with_slashes(rel));
            }
            continue;
        };
        files.push(RunFile {
            kind: kind_of(&path),
            path: path.to_string_lossy().into_owned(),
            folder: folder.to_string_lossy().into_owned(),
            rel_path: crate::paths::with_slashes(rel),
            size: meta.len(),
            modified_at: DateTime::<Utc>::from(modified),
        });
    }
    files.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    let known = files.iter().map(|f| PathBuf::from(&f.path)).collect();
    truncated |= files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    Ok(Collected {
        outputs: RunFiles {
            folders: folders
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect(),
            files,
            truncated,
            missing,
            task_folder: task_folder(&run, &workflow),
        },
        known,
        inputs,
        steps,
        since,
        until,
    })
}

fn task_folder(run: &crate::db::StoredRun, workflow: &Workflow) -> Option<String> {
    run.execution.file.as_ref().filter(|file| file.is_once())?;
    let own = workflow
        .nodes
        .iter()
        .filter_map(|node| node.config.working_dir.as_deref())
        .map(str::trim)
        .find(|folder| !folder.is_empty());
    let folder = own.or(run.execution.workspace.as_deref())?;
    Path::new(folder).is_dir().then(|| folder.to_string())
}

/// Text formats that are reports rather than logs or code.
const REPORT_EXTENSIONS: &[&str] = &["csv", "tsv", "txt", "html", "htm", "srt", "vtt"];

/// Whether Git's view of a file keeps it in the other changes. New or changed
/// files stay. Files that match the last commit go: a checkout touches them
/// all. Ignored documents, media and reports stay. Without an answer a file
/// stays.
fn kept_by_git(file: &RunFile, state: crate::git::FileState) -> bool {
    use crate::git::FileState;
    match state {
        FileState::Changed | FileState::Unknown => true,
        FileState::Unchanged => false,
        FileState::Ignored => match file.kind {
            RunFileKind::Text => {
                REPORT_EXTENSIONS.contains(&extension(Path::new(&file.path)).as_str())
            }
            RunFileKind::Other => false,
            _ => true,
        },
    }
}

/// Files that changed in the run's step folders while it worked and that no
/// step named as a result. Read on demand only: this walks shared folders, and
/// other programs can change files there too.
pub fn list_changed_files(db: &SqliteDb, run_id: &str) -> Result<RunFiles, String> {
    let run = collect(db, run_id)?;
    let folders = outermost(run.steps.clone());
    let mut files = Vec::new();
    let mut truncated = false;
    for folder in &folders {
        // A file belongs to the innermost step folder that holds it. That
        // folder's own `inputs/` and Git rules decide, so a worktree inside
        // another checkout answers for itself.
        let mut scopes: Vec<&PathBuf> =
            run.steps.iter().filter(|s| s.starts_with(folder)).collect();
        scopes.sort_by_key(|scope| std::cmp::Reverse(scope.components().count()));
        let mut found: Vec<Vec<(PathBuf, RunFile)>> = scopes.iter().map(|_| vec![]).collect();
        let mut visited = 0usize;
        let mut stack = vec![(folder.clone(), 0usize)];
        'walk: while let Some((dir, depth)) = stack.pop() {
            if git_storage(&dir) {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                visited += 1;
                if visited > MAX_VISITED {
                    truncated = true;
                    break 'walk;
                }
                // `file_type` does not follow links, so a link never leads
                // outside the folder.
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                let path = entry.path();
                if kind.is_dir() {
                    // A step can work inside a folder that is otherwise skipped.
                    if depth + 1 < MAX_DEPTH
                        && (!(skipped_dir(&entry.file_name())
                            || crate::paths::is_hidden_by_system(&path))
                            || run.steps.iter().any(|step| step.starts_with(&path)))
                    {
                        stack.push((path, depth + 1));
                    }
                    continue;
                }
                if !kind.is_file() || run.known.contains(&path) || run.inputs.contains(&path) {
                    continue;
                }
                let Some((group, scope)) = scopes
                    .iter()
                    .enumerate()
                    .find(|(_, scope)| path.starts_with(scope))
                else {
                    continue;
                };
                if !path.strip_prefix(scope).is_ok_and(listed) || path.to_str().is_none() {
                    continue;
                }
                let Some((meta, modified)) = entry
                    .metadata()
                    .ok()
                    .filter(|m| changed_within(m, run.since, run.until) && shown(scope, &path))
                    .and_then(|m| m.modified().ok().map(|at| (m, at)))
                else {
                    continue;
                };
                let rel = path.strip_prefix(folder).unwrap_or(&path);
                let file = RunFile {
                    kind: kind_of(&path),
                    path: path.to_string_lossy().into_owned(),
                    folder: folder.to_string_lossy().into_owned(),
                    rel_path: crate::paths::with_slashes(rel),
                    size: meta.len(),
                    modified_at: DateTime::<Utc>::from(modified),
                };
                if let Some(group) = found.get_mut(group) {
                    group.push((path, file));
                }
            }
        }
        // Git is asked only about what was found.
        for (scope, group) in scopes.iter().zip(found) {
            let (paths, group): (Vec<PathBuf>, Vec<RunFile>) = group.into_iter().unzip();
            match crate::git::file_states(scope, &paths) {
                Some(states) => files.extend(
                    group
                        .into_iter()
                        .zip(states)
                        .filter_map(|(file, state)| kept_by_git(&file, state).then_some(file)),
                ),
                None => files.extend(group),
            }
        }
    }
    files.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.path.cmp(&b.path))
    });
    truncated |= files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    Ok(RunFiles {
        folders: folders
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
        files,
        truncated,
        missing: vec![],
        task_folder: None,
    })
}

/// Resolve only a path that this run currently lists: an output, or one of the
/// other changes. This gates preview, open, reveal and save.
pub fn run_file(db: &SqliteDb, run_id: &str, path: &str) -> Result<RunFile, String> {
    // Windows writes one path with `/` and with `\`.
    let asked = Path::new(path);
    let same =
        |file: &RunFile| file.path == path || (cfg!(windows) && Path::new(&file.path) == asked);
    let named = |files: RunFiles| files.files.into_iter().find(same);
    if let Some(file) = named(list_run_files(db, run_id)?) {
        return Ok(file);
    }
    named(list_changed_files(db, run_id)?)
        .ok_or_else(|| "This file is no longer available in this run.".to_string())
}

/// Open exactly the listed regular file. Checking the descriptor as well as
/// the path catches a folder or file replaced with a link after listing.
fn open_checked(file: &RunFile) -> Result<std::fs::File, String> {
    let path = Path::new(&file.path);
    let itself = || crate::paths::open_itself(std::fs::OpenOptions::new().read(true), path);
    let handle = itself().map_err(|e| e.to_string())?;
    let opened = handle.metadata().map_err(|e| e.to_string())?;
    let changed = "That output changed. Refresh the run's files and try again.";
    if !opened.is_file()
        || opened.len() != file.size
        || opened.modified().ok().map(DateTime::<Utc>::from) != Some(file.modified_at)
        || crate::paths::of_open_file(&handle).is_some_and(|real| real != path)
        || !crate::paths::real(path).is_ok_and(|real| real == path)
    {
        return Err(changed.into());
    }
    // A step still running could swap a folder for a link between the check and
    // the open, so the file there now must be the one that was opened.
    if !itself()
        .and_then(|now| crate::paths::same_file(&handle, &now))
        .unwrap_or(false)
    {
        return Err(changed.into());
    }
    Ok(handle)
}

/// Only the native Save dialog supplies a destination. Recheck after the
/// dialog, stream the original bytes (not a preview), then replace atomically.
pub fn save_run_file(
    db: &SqliteDb,
    run_id: &str,
    path: &str,
    destination: &Path,
) -> Result<(), String> {
    use std::io::Read;
    let file = run_file(db, run_id, path)?;
    let mut source = open_checked(&file)?;
    if !destination.is_absolute()
        || destination.file_name().is_none()
        || crate::paths::real(destination).is_ok_and(|real| real == Path::new(path))
        || destination.is_symlink()
    {
        return Err("Choose a different file for the copy.".into());
    }
    let temp =
        destination.with_file_name(format!(".orchevia-{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut output =
        crate::private_file::create(&temp).map_err(|e| format!("Could not save the file: {e}"))?;
    let written =
        std::io::copy(&mut source.by_ref().take(file.size), &mut output).and_then(|size| {
            let meta = source.metadata()?;
            if size == file.size
                && size == meta.len()
                && DateTime::<Utc>::from(meta.modified()?) == file.modified_at
            {
                output.sync_all()
            } else {
                Err(std::io::Error::other("The source file changed."))
            }
        });
    drop(output);
    if let Err(error) = written.and_then(|()| std::fs::rename(&temp, destination)) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("Could not save the file: {error}"));
    }
    Ok(())
}

/// The exact original for a browser Save a copy. Never return preview text
/// (which may be truncated or decoded lossily) as a complete document.
pub fn download_run_file(db: &SqliteDb, run_id: &str, path: &str) -> Result<String, String> {
    use std::io::Read;
    let file = run_file(db, run_id, path)?;
    if file.size > MAX_MEDIA_BYTES {
        return Err("Save files over 20 MiB on the computer.".into());
    }
    let mut handle = open_checked(&file)?;
    let mut bytes = Vec::new();
    handle
        .by_ref()
        .take(file.size)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let after = handle.metadata().map_err(|e| e.to_string())?;
    if bytes.len() as u64 != file.size
        || after.len() != file.size
        || after.modified().ok().map(DateTime::<Utc>::from) != Some(file.modified_at)
    {
        return Err("The source file changed. Refresh and try again.".into());
    }
    Ok(base64(&bytes))
}

/// A listed file's content for preview: text (cut at 512 KiB) or base64 for
/// images, audio, video and PDFs up to 20 MiB. Other files have no content.
pub fn read_run_file(db: &SqliteDb, run_id: &str, path: &str) -> Result<RunFilePreview, String> {
    use std::io::Read;
    let listed = run_file(db, run_id, path)?;
    let handle = open_checked(&listed)?;
    let file = Path::new(&listed.path);
    let size = listed.size;
    let kind = listed.kind;
    let mut preview = RunFilePreview {
        path: file.to_string_lossy().into_owned(),
        kind,
        mime: mime_of(file, kind).to_string(),
        size,
        text: None,
        base64: None,
        truncated: false,
    };
    let limit = match kind {
        RunFileKind::Image | RunFileKind::Video | RunFileKind::Audio | RunFileKind::Pdf => {
            if size > MAX_MEDIA_BYTES {
                preview.truncated = true;
                return Ok(preview);
            }
            MAX_MEDIA_BYTES
        }
        RunFileKind::Markdown | RunFileKind::Text => MAX_TEXT_BYTES,
        RunFileKind::Document | RunFileKind::Other => return Ok(preview),
    };
    let mut bytes = Vec::new();
    handle
        .take(limit)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if limit == MAX_TEXT_BYTES {
        preview.truncated = size > MAX_TEXT_BYTES;
        preview.text = Some(String::from_utf8_lossy(&bytes).into_owned());
    } else {
        preview.base64 = Some(base64(&bytes));
    }
    Ok(preview)
}

/// Open a listed file with its default app, or (`reveal`) show it in its
/// folder. Scripts and programs are never opened.
pub fn open_run_file(db: &SqliteDb, run_id: &str, path: &str, reveal: bool) -> Result<(), String> {
    // The system opener takes a path, so a link swapped in after this check
    // is out of reach; the check is made as late as possible.
    let listed = run_file(db, run_id, path)?;
    let _handle = open_checked(&listed)?;
    let file = Path::new(&listed.path);
    if reveal {
        return crate::desktop::reveal_path(file);
    }
    if !safe_to_open(file) {
        return Err(
            "Orchevia opens documents, images, audio and video only. Use Show in folder for other files."
                .into(),
        );
    }
    crate::desktop::open_path(file)
}

/// Open a file that came with a message, or show it in its folder. It comes from
/// somebody outside, so nothing that could run is ever opened.
pub fn open_received(file: &Path, reveal: bool) -> Result<(), String> {
    if reveal {
        return crate::desktop::reveal_path(file);
    }
    if !safe_to_open(file) {
        return Err(
            "Orchevia opens documents, images, audio and video only. Use Show in folder for other files."
                .into(),
        );
    }
    crate::desktop::open_path(file)
}

/// Standard base64 with padding (RFC 4648), for data URLs.
pub fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18u32, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(char::from(TABLE[((n >> shift) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow::{Node, NodeConfig, Position, Workflow, WorkflowDefaults};

    #[test]
    fn base64_matches_rfc_4648_vectors() {
        for (input, expected) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
            ("fooba", "Zm9vYmE="),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64(input.as_bytes()), expected);
        }
        assert_eq!(base64(&[0xff, 0xfe, 0xfd]), "//79");
    }

    /// Shared with `src/lib/outputs.test.ts`.
    #[test]
    fn kinds_follow_the_extension() {
        let cases = [
            ("cover.PNG", RunFileKind::Image),
            ("a/b/shot.webp", RunFileKind::Image),
            ("logo.svg", RunFileKind::Image),
            ("clip.mp4", RunFileKind::Video),
            ("clip.webm", RunFileKind::Video),
            ("voice.mp3", RunFileKind::Audio),
            ("deck.pdf", RunFileKind::Pdf),
            ("post.md", RunFileKind::Markdown),
            ("data.csv", RunFileKind::Text),
            ("page.html", RunFileKind::Text),
            ("brief.docx", RunFileKind::Document),
            ("archive.zip", RunFileKind::Other),
            ("Makefile", RunFileKind::Other),
        ];
        for (name, kind) in cases {
            assert_eq!(kind_of(Path::new(name)), kind, "{name}");
        }
        assert!(safe_to_open(Path::new("x.mp4")));
        assert!(safe_to_open(Path::new("x.csv")));
        for unsafe_name in [
            "run.sh",
            "tool.py",
            "app.js",
            "x.desktop",
            "x.command",
            "x.exe",
            "page.html",
            "feed.xml",
            "image-1.svg",
        ] {
            assert!(!safe_to_open(Path::new(unsafe_name)), "{unsafe_name}");
        }
    }

    /// Shared with `src/lib/outputs.test.ts`.
    #[test]
    fn listing_and_requests_match_the_mock() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../src/test/run-file-listing.json")).unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let path = case["path"].as_str().unwrap();
            assert_eq!(listed(Path::new(path)), case["listed"], "{path}");
        }
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../../src/test/run-file-outputs.json")).unwrap();
        for case in cases {
            if let Some(prompt) = case["prompt"].as_str() {
                assert_eq!(
                    serde_json::json!(requested_paths(prompt)),
                    case["paths"],
                    "{prompt}"
                );
                let optional = case.get("optional").cloned();
                assert_eq!(
                    serde_json::json!(optional_paths(prompt)),
                    optional.unwrap_or_else(|| serde_json::json!([])),
                    "{prompt}"
                );
            } else {
                let stdout = case["stdout"].as_str().unwrap();
                assert_eq!(
                    serde_json::json!(returned_paths(
                        stdout,
                        &case["metadata"],
                        case["creator"] == true
                    )),
                    case["paths"],
                    "{stdout}"
                );
            }
        }
    }

    fn result(db: &SqliteDb, run: &str, step: &str, stdout: &str) {
        db.record_node_result(crate::db::NewNodeResult {
            stdout,
            ..crate::db::NewNodeResult::simple(run, step, "succeeded", Some(0), None)
        })
        .unwrap();
    }

    #[test]
    fn listing_budget_and_access_apply_only_to_eligible_files() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let wf = workflow(
            vec![step("export", NodeKind::Command, None)],
            Some(root.to_str().unwrap()),
        );
        record_run(&db, &wf, "run-a");
        result(&db, "run-a", "export", "Output: report.csv");
        std::fs::write(root.join("report.csv"), "result").unwrap();
        let outputs = root.join("outputs/run-a");
        std::fs::create_dir_all(&outputs).unwrap();
        std::fs::create_dir_all(root.join("outputs/run-b")).unwrap();
        std::fs::write(root.join("outputs/run-b/unrelated.md"), "no").unwrap();
        for n in 0..=MAX_FILES {
            std::fs::write(root.join(format!("outputs/scratch-{n}.json")), "{}").unwrap();
        }
        let listing = list_run_files(&db, "run-a").unwrap();
        assert!(!listing.truncated);
        assert_eq!(listing.files.len(), 1);
        assert_eq!(listing.files[0].rel_path, "report.csv");
        for n in 0..=MAX_FILES {
            std::fs::write(outputs.join(format!("file-{n}.csv")), "result").unwrap();
        }
        let listing = list_run_files(&db, "run-a").unwrap();
        assert!(listing.truncated);
        assert_eq!(listing.files.len(), MAX_FILES);
        let unlisted = std::fs::read_dir(&outputs)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|p| listing.files.iter().all(|f| Path::new(&f.path) != p))
            .unwrap();
        assert!(read_run_file(&db, "run-a", unlisted.to_str().unwrap()).is_err());
        assert!(
            save_run_file(&db, "run-a", unlisted.to_str().unwrap(), &root.join("copy")).is_err()
        );
    }

    fn git_in(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap()
            .status;
        assert!(status.success(), "git {args:?}");
    }

    #[test]
    fn in_a_repository_only_declared_files_are_listed_even_if_ignored() {
        let has_git = std::process::Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_git {
            return;
        }
        let repo = tempfile::tempdir().unwrap();
        let root = crate::paths::real(repo.path()).unwrap();
        git_in(&root, &["init", "-q", "-b", "main"]);
        git_in(&root, &["config", "user.email", "test@orchevia.dev"]);
        git_in(&root, &["config", "user.name", "Orchevia Test"]);
        std::fs::write(
            root.join(".gitignore"),
            "storage/\n*.log\nreports/\nout/\noutputs/\n",
        )
        .unwrap();
        std::fs::create_dir_all(root.join("docker")).unwrap();
        std::fs::write(root.join("docker/default.conf"), "listen 80;\n").unwrap();
        std::fs::write(root.join("app.php"), "<?php\n").unwrap();
        // An output folder kept out with the placeholder idiom.
        std::fs::create_dir_all(root.join("output")).unwrap();
        std::fs::write(root.join("output/.gitignore"), "*\n!.gitignore\n").unwrap();
        git_in(&root, &["add", "."]);
        git_in(&root, &["commit", "-q", "-m", "init"]);
        let db = SqliteDb::open_in_memory().unwrap();
        let wf = workflow(
            vec![step("a", NodeKind::Command, None)],
            Some(root.to_str().unwrap()),
        );
        db.upsert_workflow(&wf).unwrap();
        db.create_run("repo", &wf.id, &Default::default()).unwrap();
        result(
            &db,
            "repo",
            "a",
            "Output: outputs/charts/requested.log\nOutput: reports/audit.pdf",
        );
        // Even a changed source, an ignored report, or a new nested repository
        // remains private unless the step declares a deliverable there.
        for name in [
            "docker/default.conf",
            "app.php",
            "review.md",
            "test.log",
            "storage/cache/outputs/cached.json",
            "outputs/charts/requested.log",
            "reports/audit.pdf",
            "site/index.md",
        ] {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "changed").unwrap();
        }
        git_in(&root.join("site"), &["init", "-q"]);
        git_in(
            &root,
            &["init", "-q", "--bare", "outputs/repo/nested/store"],
        );
        std::fs::write(
            root.join("outputs/repo/nested/store/objects/data.json"),
            "{}",
        )
        .unwrap();
        std::fs::create_dir_all(root.join("outputs/repo/nested/repo.git/objects")).unwrap();
        std::fs::write(
            root.join("outputs/repo/nested/repo.git/objects/id.json"),
            "{}",
        )
        .unwrap();
        let listing = list_run_files(&db, "repo").unwrap();
        let mut names: Vec<_> = listing.files.iter().map(|f| f.rel_path.as_str()).collect();
        names.sort();
        assert_eq!(names, ["outputs/charts/requested.log", "reports/audit.pdf"]);
    }

    #[test]
    fn a_nested_working_directory_is_not_a_filter_and_rewrites_are_not_missing() {
        let dir = tempfile::tempdir().unwrap();
        let repo = crate::paths::real(dir.path()).unwrap();
        let inside = repo.join("tmp/reports");
        std::fs::create_dir_all(&inside).unwrap();
        let wf = workflow(
            vec![step("write", NodeKind::Command, inside.to_str())],
            repo.to_str(),
        );
        let db = SqliteDb::open_in_memory().unwrap();
        record_run(&db, &wf, "nested");
        let file = inside.join("report.csv");
        std::fs::write(&file, "first").unwrap();
        result(
            &db,
            "nested",
            "write",
            "Output: report.csv\nOutput: absent.log",
        );
        db.finish_run("nested", crate::db::RunStatus::Succeeded)
            .unwrap();
        let before = list_run_files(&db, "nested").unwrap();
        assert_eq!(before.files.len(), 1);
        assert_eq!(before.files[0].rel_path, "tmp/reports/report.csv");
        std::thread::sleep(Duration::from_millis(60));
        std::fs::write(&file, "later").unwrap();
        let after = list_run_files(&db, "nested").unwrap();
        assert!(after.files.is_empty());
        assert_eq!(after.missing, ["tmp/reports/absent.log"]);
    }

    #[test]
    fn each_step_folder_keeps_its_own_requests_and_inputs() {
        let has_git = std::process::Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_git {
            return;
        }
        let repo = tempfile::tempdir().unwrap();
        let root = crate::paths::real(repo.path()).unwrap();
        git_in(&root, &["init", "-q", "-b", "main"]);
        git_in(&root, &["config", "user.email", "test@orchevia.dev"]);
        git_in(&root, &["config", "user.name", "Orchevia Test"]);
        std::fs::write(root.join(".gitignore"), "out/\nreports/\n*.log\n").unwrap();
        std::fs::write(root.join("app.log"), "tracked once").unwrap();
        git_in(&root, &["add", ".gitignore"]);
        git_in(&root, &["add", "-f", "app.log"]);
        git_in(&root, &["commit", "-q", "-m", "init"]);
        for dir in ["out", "jobs", "reports"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let wf = workflow(
            vec![
                step(
                    "export",
                    NodeKind::Command,
                    Some(&root.join("out").to_string_lossy()),
                ),
                step(
                    "copy",
                    NodeKind::Command,
                    Some(&root.join("jobs").to_string_lossy()),
                ),
            ],
            Some(&root.to_string_lossy()),
        );
        let db = SqliteDb::open_in_memory().unwrap();
        record_run(&db, &wf, "run-scopes");
        result(&db, "run-scopes", "export", "Output: results.json");
        result(
            &db,
            "run-scopes",
            "copy",
            "Output: summary.md\nOutput: inputs/sales.csv",
        );
        std::fs::write(root.join("out/results.json"), "{}").unwrap();
        // A copy of the user's file in a nested step's `inputs/`.
        std::fs::create_dir_all(root.join("jobs/inputs")).unwrap();
        std::fs::write(root.join("jobs/inputs/sales.csv"), "a,b").unwrap();
        std::fs::write(root.join("jobs/summary.md"), "# Sum").unwrap();
        std::fs::write(root.join("jobs/results.json"), "{}").unwrap();
        std::fs::write(root.join("reports/summary.csv"), "a,b").unwrap();
        let listed = list_run_files(&db, "run-scopes").unwrap();
        let mut names: Vec<_> = listed.files.iter().map(|f| f.rel_path.as_str()).collect();
        names.sort();
        assert_eq!(names, ["jobs/summary.md", "out/results.json"]);
    }

    fn workflow(nodes: Vec<Node>, repo: Option<&str>) -> Workflow {
        Workflow {
            schema_version: crate::workflow::CURRENT_SCHEMA_VERSION,
            id: "wf-files".into(),
            name: "Files".into(),
            inputs: vec![],
            defaults: repo.map(|r| WorkflowDefaults {
                repo_dir: Some(r.into()),
                branch: None,
                ..Default::default()
            }),
            limits: None,
            nodes,
            edges: vec![],
        }
    }

    fn step(id: &str, kind: NodeKind, dir: Option<&str>) -> Node {
        Node {
            id: id.into(),
            kind,
            position: Position { x: 0.0, y: 0.0 },
            config: NodeConfig {
                working_dir: dir.map(str::to_string),
                ..NodeConfig::default()
            },
            label: None,
        }
    }

    fn record_run(db: &SqliteDb, wf: &Workflow, run_id: &str) {
        db.upsert_workflow(wf).unwrap();
        db.create_run_with_workflow(run_id, wf, &Default::default())
            .unwrap();
    }

    fn changed_names(db: &SqliteDb, run_id: &str) -> Vec<String> {
        let mut names: Vec<_> = list_changed_files(db, run_id)
            .unwrap()
            .files
            .into_iter()
            .map(|f| f.rel_path)
            .collect();
        names.sort();
        names
    }

    #[test]
    fn other_changes_are_listed_apart_from_named_outputs_and_can_be_read() {
        let db = SqliteDb::open_in_memory().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let root = crate::paths::real(repo.path()).unwrap();
        std::fs::write(root.join("old.md"), "before the run").unwrap();
        std::thread::sleep(CLOCK_SLACK + Duration::from_millis(300));
        let wf = workflow(
            vec![step("a", NodeKind::Agent, None)],
            Some(&root.to_string_lossy()),
        );
        record_run(&db, &wf, "run-changes");
        std::fs::write(root.join("early.txt"), "no step ran yet").unwrap();
        assert!(changed_names(&db, "run-changes").is_empty());
        result(&db, "run-changes", "a", "Output: post.md");
        for dir in [
            "src",
            "inputs",
            "node_modules/pkg",
            "store.git",
            "outputs/run-changes",
        ] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        for (path, text) in [
            ("post.md", "# Post"),
            ("outputs/run-changes/chart.csv", "a,b"),
            ("src/app.ts", "export {};"),
            ("inputs/sales.csv", "a,b"),
            ("node_modules/pkg/index.js", "x"),
            ("store.git/HEAD", "ref"),
            (".env", "SECRET=1"),
            ("pnpm-lock.yaml", "lock"),
        ] {
            std::fs::write(root.join(path), text).unwrap();
        }
        #[cfg(any(unix, windows))]
        {
            let outside = tempfile::tempdir().unwrap();
            std::fs::write(outside.path().join("private.txt"), "x").unwrap();
            crate::process::test_support::symlink(outside.path(), root.join("linked")).unwrap();
            crate::process::test_support::symlink(
                outside.path().join("private.txt"),
                root.join("link.txt"),
            )
            .unwrap();
        }
        assert_eq!(
            changed_names(&db, "run-changes"),
            ["early.txt", "src/app.ts"]
        );
        // The list of results does not grow with them.
        let named = list_run_files(&db, "run-changes").unwrap();
        assert_eq!(named.files.len(), 2);
        let read =
            |path: &str| read_run_file(&db, "run-changes", &root.join(path).to_string_lossy());
        assert_eq!(
            read("src/app.ts").unwrap().text.as_deref(),
            Some("export {};")
        );
        for path in [
            ".env",
            "old.md",
            "inputs/sales.csv",
            "link.txt",
            "store.git/HEAD",
        ] {
            assert!(
                read(path).unwrap_err().contains("no longer available"),
                "{path}"
            );
        }
    }

    /// Quotes are not allowed in names on Windows.
    const REVIEW: &str = if cfg!(windows) {
        "review 'final' résumé.md"
    } else {
        "review \"final\" résumé.md"
    };

    #[test]
    fn in_a_repository_other_changes_are_what_git_sees_as_new_or_changed() {
        let has_git = std::process::Command::new("git")
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_git {
            return;
        }
        let repo = tempfile::tempdir().unwrap();
        let root = crate::paths::real(repo.path()).unwrap();
        git_in(&root, &["init", "-q", "-b", "main"]);
        git_in(&root, &["config", "user.email", "test@orchevia.dev"]);
        git_in(&root, &["config", "user.name", "Orchevia Test"]);
        std::fs::write(root.join(".gitignore"), "storage/\n*.log\nreports/\nout/\n").unwrap();
        std::fs::write(root.join("app.php"), "<?php\n").unwrap();
        std::fs::write(root.join("server.conf"), "listen 80;\n").unwrap();
        git_in(&root, &["add", "."]);
        git_in(&root, &["commit", "-q", "-m", "init"]);
        for dir in ["storage", "reports", "out", "site"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let wf = workflow(
            vec![
                step("edit", NodeKind::Command, None),
                step(
                    "export",
                    NodeKind::Command,
                    Some(&root.join("out").to_string_lossy()),
                ),
            ],
            Some(&root.to_string_lossy()),
        );
        let db = SqliteDb::open_in_memory().unwrap();
        record_run(&db, &wf, "run-git");
        result(&db, "run-git", "edit", "");
        result(&db, "run-git", "export", "");
        // Written again without a change, as a checkout does with every file.
        std::fs::write(root.join("server.conf"), "listen 80;\n").unwrap();
        std::fs::write(root.join("app.php"), "<?php echo 1;\n").unwrap();
        std::fs::write(root.join(REVIEW), "# Review").unwrap();
        // Committed by the run: the commit is the record.
        std::fs::write(root.join("CHANGES.txt"), "done").unwrap();
        git_in(&root, &["add", "CHANGES.txt"]);
        git_in(&root, &["commit", "-q", "-m", "run"]);
        // Ignored caches and logs stay out. Ignored reports stay.
        std::fs::write(root.join("storage/compiled.php"), "<?php").unwrap();
        std::fs::write(root.join("test.log"), "ok").unwrap();
        std::fs::write(root.join("reports/audit.pdf"), "%PDF").unwrap();
        std::fs::write(root.join("reports/summary.csv"), "a,b").unwrap();
        // A step that works in an ignored folder: everything there is its own.
        std::fs::write(root.join("out/results.json"), "{}").unwrap();
        // Another repository inside: this one does not answer for its files.
        git_in(&root.join("site"), &["init", "-q"]);
        std::fs::write(root.join("site/index.md"), "# Site").unwrap();
        assert_eq!(
            changed_names(&db, "run-git"),
            [
                "app.php",
                "out/results.json",
                "reports/audit.pdf",
                "reports/summary.csv",
                REVIEW,
                "site/index.md",
            ]
        );
    }

    #[test]
    fn named_outputs_keep_previews_and_skip_old_or_hidden_files() {
        let db = SqliteDb::open_in_memory().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let old = repo.path().join("old.md");
        std::fs::write(&old, "before the run").unwrap();
        // Written well before the run starts (past the clock slack).
        std::thread::sleep(CLOCK_SLACK + Duration::from_millis(300));
        let wf = workflow(
            vec![step("a", NodeKind::Agent, None)],
            Some(&repo.path().to_string_lossy()),
        );
        record_run(&db, &wf, "run-files");
        result(&db, "run-files", "a", "Output: old.md\nOutput: post.md\nOutput: out/images/cover.png\nOutput: node_modules/pkg/index.js");
        std::fs::create_dir_all(repo.path().join("out/images")).unwrap();
        std::fs::write(repo.path().join("post.md"), "# Post").unwrap();
        std::fs::write(repo.path().join("out/images/cover.png"), [137, 80, 78, 71]).unwrap();
        std::fs::create_dir_all(repo.path().join("node_modules/pkg")).unwrap();
        std::fs::write(repo.path().join("node_modules/pkg/index.js"), "x").unwrap();
        std::fs::create_dir_all(repo.path().join(".git")).unwrap();
        std::fs::write(repo.path().join(".git/HEAD"), "ref").unwrap();
        std::fs::write(repo.path().join(".env"), "SECRET=1").unwrap();
        let listed = list_run_files(&db, "run-files").unwrap();
        let mut names: Vec<_> = listed.files.iter().map(|f| f.rel_path.clone()).collect();
        names.sort();
        assert_eq!(names, ["out/images/cover.png", "post.md"]);
        assert!(!listed.truncated);
        let cover = listed
            .files
            .iter()
            .find(|f| f.rel_path.ends_with("cover.png"))
            .unwrap();
        assert_eq!(cover.kind, RunFileKind::Image);
        assert_eq!(cover.size, 4);

        let preview = read_run_file(&db, "run-files", &cover.path).unwrap();
        assert_eq!(preview.mime, "image/png");
        assert_eq!(preview.base64.as_deref(), Some("iVBORw=="));
        let post = read_run_file(
            &db,
            "run-files",
            &crate::paths::real(repo.path().join("post.md"))
                .unwrap()
                .to_string_lossy(),
        )
        .unwrap();
        assert_eq!(post.text.as_deref(), Some("# Post"));
        assert_eq!(post.kind, RunFileKind::Markdown);
    }

    #[test]
    fn files_outside_the_run_or_hidden_are_refused() {
        let db = SqliteDb::open_in_memory().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let wf = workflow(
            vec![step("c", NodeKind::Command, None)],
            Some(&repo.path().to_string_lossy()),
        );
        record_run(&db, &wf, "run-guard");
        result(
            &db,
            "run-guard",
            "c",
            "Output: run.sh\nOutput: link.md\nOutput: .env\nOutput: node_modules/readme.md",
        );
        let outside = elsewhere.path().join("secret.md");
        std::fs::write(&outside, "no").unwrap();
        let err = read_run_file(&db, "run-guard", &outside.to_string_lossy()).unwrap_err();
        assert!(err.contains("no longer available"), "{err}");
        std::fs::write(repo.path().join(".env"), "SECRET=1").unwrap();
        let err = read_run_file(
            &db,
            "run-guard",
            &repo.path().join(".env").to_string_lossy(),
        )
        .unwrap_err();
        assert!(err.contains("no longer available"), "{err}");
        std::fs::create_dir_all(repo.path().join("node_modules")).unwrap();
        std::fs::write(repo.path().join("node_modules/readme.md"), "x").unwrap();
        assert!(read_run_file(
            &db,
            "run-guard",
            &repo.path().join("node_modules/readme.md").to_string_lossy()
        )
        .is_err());
        let traversal = format!("{}/../{}", repo.path().display(), outside.display());
        assert!(read_run_file(&db, "run-guard", &traversal).is_err());
        #[cfg(any(unix, windows))]
        {
            let link = repo.path().join("link.md");
            crate::process::test_support::symlink(&outside, &link).unwrap();
            let err = read_run_file(&db, "run-guard", &link.to_string_lossy()).unwrap_err();
            assert!(err.contains("no longer available"), "{err}");
            let listed = list_run_files(&db, "run-guard").unwrap();
            assert!(listed.files.iter().all(|f| !f.rel_path.contains("link")));
        }
        std::fs::write(repo.path().join("run.sh"), "echo hi").unwrap();
        let err = open_run_file(
            &db,
            "run-guard",
            &crate::paths::real(repo.path().join("run.sh"))
                .unwrap()
                .to_string_lossy(),
            false,
        )
        .unwrap_err();
        assert!(err.contains("Show in folder"), "{err}");
    }

    #[test]
    fn workspace_and_profile_folders_count_and_nested_ones_merge() {
        let db = SqliteDb::open_in_memory().unwrap();
        let root = tempfile::tempdir().unwrap();
        db.set_setting(
            crate::workspace::WORKSPACE_ROOT_SETTING,
            &root.path().to_string_lossy(),
        )
        .unwrap();
        let wf = workflow(vec![step("a", NodeKind::Agent, None)], None);
        let folder = crate::workspace::workflow_folder(root.path(), &wf.name, &wf.id);
        std::fs::create_dir_all(folder.join("sub")).unwrap();
        let mut wf = wf;
        wf.nodes.push(step(
            "c",
            NodeKind::Command,
            Some(&folder.join("sub").to_string_lossy()),
        ));
        record_run(&db, &wf, "run-ws");
        result(&db, "run-ws", "a", "Output: big.txt\nOutput: large.png");
        result(&db, "run-ws", "c", "");
        let folders = run_folders(&db, "run-ws").unwrap();
        assert_eq!(folders, [crate::paths::real(&folder).unwrap()]);
        // A text preview stops at the limit and says so.
        let big = crate::paths::real(&folder).unwrap().join("big.txt");
        std::fs::write(&big, "x".repeat(MAX_TEXT_BYTES as usize + 10)).unwrap();
        let preview = read_run_file(&db, "run-ws", &big.to_string_lossy()).unwrap();
        assert!(preview.truncated);
        assert_eq!(preview.text.unwrap().len(), MAX_TEXT_BYTES as usize);
        let open = crate::private_file::tests::open_folder();
        let copy = open.path().join("copy.txt");
        save_run_file(&db, "run-ws", big.to_str().unwrap(), &copy).unwrap();
        crate::private_file::tests::assert_private(&copy);
        assert_eq!(std::fs::read(&copy).unwrap(), std::fs::read(&big).unwrap());
        assert_eq!(
            download_run_file(&db, "run-ws", big.to_str().unwrap()).unwrap(),
            base64(&std::fs::read(&big).unwrap())
        );
        let large = big.with_file_name("large.png");
        std::fs::File::create(&large)
            .unwrap()
            .set_len(MAX_MEDIA_BYTES + 1)
            .unwrap();
        assert!(download_run_file(&db, "run-ws", large.to_str().unwrap()).is_err());
        let preview = read_run_file(&db, "run-ws", large.to_str().unwrap()).unwrap();
        assert!(preview.truncated);
        assert!(preview.base64.is_none());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_copy_that_keeps_an_old_modification_time_still_counts() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("kept.mp4");
        std::fs::write(&file, "x").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(86_400))
            .unwrap();
        let since = SystemTime::now() - Duration::from_secs(60);
        let copy = std::fs::metadata(file).unwrap();
        assert!(changed_within(&copy, since, None));
        // Made after the run ended, so it replaced what the run left.
        #[cfg(windows)]
        {
            let hours = |count: u64| SystemTime::now() - Duration::from_secs(count * 3600);
            assert!(!changed_within(&copy, hours(48), Some(hours(1))));
        }
    }

    #[test]
    fn an_edit_after_the_run_is_not_part_of_it() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let wf = workflow(vec![step("c", NodeKind::Command, None)], root.to_str());
        record_run(&db, &wf, "run-over");
        result(&db, "run-over", "c", "Output: report.md");
        for name in ["report.md", "notes.txt", "kept.txt"] {
            std::fs::write(root.join(name), "from the run").unwrap();
        }
        db.finish_run("run-over", crate::db::RunStatus::Succeeded)
            .unwrap();
        assert_eq!(changed_names(&db, "run-over"), ["kept.txt", "notes.txt"]);
        std::thread::sleep(Duration::from_millis(300));
        for name in ["report.md", "notes.txt"] {
            std::fs::write(root.join(name), "private, and written later").unwrap();
        }
        assert_eq!(changed_names(&db, "run-over"), ["kept.txt"]);
        let named = list_run_files(&db, "run-over").unwrap();
        assert!(named.files.is_empty() && named.missing.is_empty());
        let notes = root.join("notes.txt");
        assert!(read_run_file(&db, "run-over", notes.to_str().unwrap()).is_err());
    }

    #[test]
    fn a_result_is_named_inside_the_step_folder_only() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        std::fs::create_dir(root.join("out")).unwrap();
        std::fs::write(root.join("out/Report.pdf"), "x").unwrap();
        let named = |name: &str| named_result(dir.path(), &root, name);
        let report = root.join("out").join("Report.pdf");
        assert_eq!(named("out/Report.pdf"), Some(report.clone()));
        assert_eq!(named("./out/new.pdf"), Some(root.join("out/new.pdf")));
        let full = dir.path().join("out").join("Report.pdf");
        assert_eq!(named(full.to_str().unwrap()), Some(report.clone()));
        let outside = std::env::temp_dir().join("a.pdf");
        for name in ["../a.pdf", outside.to_str().unwrap()] {
            assert_eq!(named(name), None, "{name}");
        }
        // The names on the disk count, however the step wrote them.
        #[cfg(target_os = "macos")]
        {
            let found = named("OUT/report.PDF").unwrap();
            assert_eq!(found.as_os_str(), report.as_os_str());
        }
        #[cfg(windows)]
        {
            let shouted = full.to_str().unwrap().to_uppercase();
            for name in ["OUT\\report.PDF", shouted.as_str()] {
                let found = named(name).unwrap();
                assert_eq!(found.as_os_str(), report.as_os_str(), "{name}");
            }
            // Another computer or a device is not even asked.
            let started = std::time::Instant::now();
            for name in [
                r"\\203.0.113.7\share\report.pdf",
                "//203.0.113.7/share/report.pdf",
                r"\\.\PhysicalDrive0",
                r"\\?\UNC\203.0.113.7\share\report.pdf",
                "COM1",
                "out/nul",
                r"C:\elsewhere\COM1\report.pdf",
            ] {
                assert_eq!(named(name), None, "{name}");
            }
            assert!(started.elapsed() < Duration::from_secs(2));
            // A step folder on another computer keeps its results.
            let share = Path::new(r"\\203.0.113.7\share\work");
            assert!(
                below_other_spelling(Path::new(r"\\203.0.113.7\other\a"), share, share).is_none()
            );
        }
    }

    /// Hidden by its attribute, not by a dot in front.
    #[cfg(windows)]
    #[test]
    fn what_windows_hides_is_no_result() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let hide = |path: &Path| {
            let mut attrib = std::process::Command::new("attrib");
            assert!(attrib.arg("+h").arg(path).status().unwrap().success());
        };
        let wf = workflow(vec![step("c", NodeKind::Command, None)], root.to_str());
        record_run(&db, &wf, "run-hidden");
        result(
            &db,
            "run-hidden",
            "c",
            "Output: report.txt\nOutput: private/a.txt\nOutput: shown.txt",
        );
        let own = root.join("outputs/run-hidden");
        for folder in [root.join("private"), own.clone()] {
            std::fs::create_dir_all(folder).unwrap();
        }
        for name in [
            "report.txt",
            "private/a.txt",
            "shown.txt",
            "other.txt",
            "notes.txt",
        ] {
            std::fs::write(root.join(name), "x").unwrap();
        }
        std::fs::write(own.join("one.txt"), "x").unwrap();
        std::fs::write(own.join("two.txt"), "x").unwrap();
        for path in [
            "report.txt",
            "private",
            "other.txt",
            "outputs/run-hidden/two.txt",
        ] {
            hide(&root.join(path));
        }
        let named = list_run_files(&db, "run-hidden").unwrap();
        let mut names: Vec<_> = named.files.iter().map(|f| f.rel_path.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["outputs/run-hidden/one.txt", "shown.txt"]);
        assert_eq!(changed_names(&db, "run-hidden"), ["notes.txt"]);
        let hidden = root.join("report.txt");
        assert!(read_run_file(&db, "run-hidden", hidden.to_str().unwrap()).is_err());
    }

    #[test]
    fn a_paused_run_keeps_listing_edits_made_while_it_waits() {
        let db = SqliteDb::open_in_memory().unwrap();
        let repo = tempfile::tempdir().unwrap();
        let wf = workflow(
            vec![step("a", NodeKind::Agent, None)],
            Some(&repo.path().to_string_lossy()),
        );
        record_run(&db, &wf, "run-paused");
        result(&db, "run-paused", "a", "Output: prompts.md");
        db.finish_run("run-paused", crate::db::RunStatus::Paused)
            .unwrap();
        let later = SystemTime::now() + Duration::from_secs(60);
        let file = repo.path().join("prompts.md");
        std::fs::write(&file, "edited while waiting").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(later)
            .unwrap();
        assert_eq!(list_run_files(&db, "run-paused").unwrap().files.len(), 1);
        // A finished run's window closes: writes after it are not the run's.
        let before = SystemTime::now() - Duration::from_secs(120);
        assert!(!changed_within(
            &std::fs::metadata(file).unwrap(),
            before - Duration::from_secs(60),
            Some(before)
        ));
    }

    #[test]
    fn named_legacy_outputs_must_have_been_requested_or_explicitly_returned_by_an_executed_step() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let mut author = step("a", NodeKind::Agent, None);
        author.config.prompt = Some("Read source.md. Write report.md and requested.patch. Save screenshot.png and missing.log.".into());
        let mut skipped = step("b", NodeKind::Agent, None);
        skipped.config.prompt = Some("Write skipped.md.".into());
        let wf = workflow(vec![author, skipped], Some(root.to_str().unwrap()));
        record_run(&db, &wf, "legacy");
        for name in [
            "source.md",
            "report.md",
            "requested.patch",
            "screenshot.png",
            "skipped.md",
            "clipboard.png",
            "scratch.json",
            "trace.log",
            "usage.json",
        ] {
            std::fs::write(root.join(name), "result").unwrap();
        }
        result(
            &db,
            "legacy",
            "a",
            r#"{"outputs":["trace.log"],"input":"usage.json"}"#,
        );
        db.finish_run("legacy", crate::db::RunStatus::Succeeded)
            .unwrap();
        let listing = list_run_files(&db, "legacy").unwrap();
        let mut names: Vec<_> = listing.files.iter().map(|f| f.rel_path.as_str()).collect();
        names.sort();
        assert_eq!(
            names,
            [
                "report.md",
                "requested.patch",
                "screenshot.png",
                "trace.log"
            ]
        );
        assert_eq!(listing.missing, ["missing.log"]);
        // Without a copy of the workflow as it ran, its folder may be another
        // one by now: nothing else in there is shown.
        assert!(!changed_names(&db, "legacy").is_empty());
        db.connection()
            .unwrap()
            .execute("UPDATE runs SET workflow_definition = NULL", [])
            .unwrap();
        assert!(changed_names(&db, "legacy").is_empty());
        db.connection()
            .unwrap()
            .execute(
                "UPDATE runs SET workflow_definition = ?1",
                [serde_json::to_string(&wf).unwrap()],
            )
            .unwrap();
        let patch = root.join("requested.patch");
        let path = patch.to_str().unwrap();
        assert_eq!(
            read_run_file(&db, "legacy", path).unwrap().text.as_deref(),
            Some("result")
        );
        let copy = root.join("copy.patch");
        save_run_file(&db, "legacy", path, &copy).unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"result");
        assert!(save_run_file(&db, "legacy", path, &patch).is_err());
        std::fs::remove_file(&patch).unwrap();
        #[cfg(any(unix, windows))]
        crate::process::test_support::symlink(root.join("source.md"), &patch).unwrap();
        assert!(read_run_file(&db, "legacy", path).is_err());
        assert!(open_run_file(&db, "legacy", path, true).is_err());
        assert!(save_run_file(&db, "legacy", path, &copy).is_err());
        assert_eq!(std::fs::read(&copy).unwrap(), b"result");
    }

    /// The first run wrote `setup.md`, then somebody wanted another name for it.
    #[test]
    fn a_file_under_the_name_before_a_change_is_listed_but_not_missing() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let mut author = step("a", NodeKind::Agent, None);
        author.config.prompt =
            Some("Save the setup as setup.md.\n\nSave it as guide.md instead.".into());
        let wf = workflow(vec![author], Some(root.to_str().unwrap()));
        for (run, written) in [
            ("renamed", vec!["guide.md"]),
            ("both", vec!["guide.md", "setup.md"]),
        ] {
            record_run(&db, &wf, run);
            for name in &written {
                std::fs::write(root.join(name), run).unwrap();
            }
            result(&db, run, "a", "Done.");
            db.finish_run(run, crate::db::RunStatus::Succeeded).unwrap();
            let listing = list_run_files(&db, run).unwrap();
            let mut names: Vec<_> = listing.files.iter().map(|f| &f.rel_path).collect();
            names.sort();
            assert_eq!(names, written, "{run}");
            assert!(listing.missing.is_empty(), "{:?}", listing.missing);
            for name in written {
                std::fs::remove_file(root.join(name)).unwrap();
            }
        }
        // The new name is what somebody asked for.
        record_run(&db, &wf, "none");
        result(&db, "none", "a", "Done.");
        db.finish_run("none", crate::db::RunStatus::Succeeded)
            .unwrap();
        assert_eq!(list_run_files(&db, "none").unwrap().missing, ["guide.md"]);
    }

    #[test]
    fn legacy_creator_series_honor_the_run_count_and_skip_missing_alternatives() {
        let db = SqliteDb::open_in_memory().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let mut author = step("images", NodeKind::Agent, None);
        author.config.prompt = Some("Write image-1.png, image-2.png and so on. Alternatively draw image-1.svg, image-2.svg and so on. Write images.md and end by listing the files you wrote.".into());
        let wf = workflow(vec![author], Some(root.to_str().unwrap()));
        db.upsert_workflow(&wf).unwrap();
        db.create_run(
            "series",
            &wf.id,
            &HashMap::from([("count".into(), "3".into())]),
        )
        .unwrap();
        result(&db, "series", "images", "");
        for name in [
            "image-1.svg",
            "image-2.svg",
            "image-3.svg",
            "image-4.svg",
            "chart-1.png",
            "images.md",
        ] {
            std::fs::write(root.join(name), "generated").unwrap();
        }
        db.finish_run("series", crate::db::RunStatus::Succeeded)
            .unwrap();
        let listing = list_run_files(&db, "series").unwrap();
        let mut names: Vec<_> = listing.files.iter().map(|f| f.rel_path.as_str()).collect();
        names.sort();
        assert_eq!(
            names,
            ["image-1.svg", "image-2.svg", "image-3.svg", "images.md"]
        );
        assert!(listing.missing.is_empty());
    }

    #[cfg(any(unix, windows))]
    #[tokio::test]
    async fn run_id_is_available_to_commands_and_scopes_dynamic_files() {
        use std::sync::Arc;
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let script = "set -eu; d=outputs/{{run.id}}; mkdir -p \"$d\"; echo data > \"$d/returned.log\"; echo other > outputs/unrelated.log";
        let wf = Workflow::from_json(&serde_json::json!({
            "schemaVersion": 6, "id":"wf", "name":"Run files", "defaults":{"repoDir": root},
            "nodes":[{"id":"s","type":"start"},
                {"id":"export","type":"command","config":{"executable":"sh","args":["-c",script]}},
                {"id":"e","type":"end"}],
            "edges":[{"id":"one","source":"s","target":"export"},{"id":"two","source":"export","target":"e"}]
        }).to_string()).unwrap();
        let engine = crate::engine::Engine::new(db.clone(), Default::default());
        db.upsert_workflow(&wf).unwrap();
        engine.start_run(&wf, "fresh", &Default::default()).unwrap();
        engine.execute(wf, "fresh".into()).await;
        let listing = list_run_files(&db, "fresh").unwrap();
        assert_eq!(
            listing
                .files
                .iter()
                .map(|f| f.rel_path.as_str())
                .collect::<Vec<_>>(),
            ["outputs/fresh/returned.log"]
        );
    }

    #[cfg(any(unix, windows))]
    #[tokio::test]
    async fn real_command_reports_one_deliverable_among_unrelated_activity() {
        use std::sync::Arc;
        let db = Arc::new(SqliteDb::open_in_memory().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let root = crate::paths::real(dir.path()).unwrap();
        let script = r#"set -eu
            mkdir -p outputs nested/data/objects nested/data/refs
            touch running
            for i in $(seq 1 80); do
              if test -f clipboard.png; then break; fi
              sleep 0.05
            done
            test -f clipboard.png
            echo ref > nested/data/HEAD
            echo metadata > nested/data/config
            echo scratch > queue.json
            echo intermediate > change.patch
            echo diagnostic > outputs/trace.json
            echo result > outputs/asked.json
            echo 'Output: outputs/asked.json'"#;
        let wf = Workflow::from_json(&serde_json::json!({
            "schemaVersion": 6, "id":"wf", "name":"Run files",
            "defaults":{"repoDir": root},
            "nodes":[{"id":"s","type":"start"},
                {"id":"export","type":"command","config":{"executable":"sh","args":["-c",script]}},
                {"id":"e","type":"end"}],
            "edges":[{"id":"one","source":"s","target":"export"},{"id":"two","source":"export","target":"e"}]
        }).to_string()).unwrap();
        let engine = crate::engine::Engine::new(db.clone(), Default::default());
        db.upsert_workflow(&wf).unwrap();
        engine.start_run(&wf, "live", &Default::default()).unwrap();
        let unrelated = async {
            for _ in 0..100 {
                if root.join("running").exists() {
                    std::fs::write(root.join("outputs/screenshot.png"), "unrelated").unwrap();
                    std::fs::write(root.join("clipboard.png"), "unrelated").unwrap();
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            panic!("step never started");
        };
        tokio::join!(engine.execute(wf, "live".into()), unrelated);
        assert_eq!(
            db.get_run("live").unwrap().unwrap().status,
            crate::db::RunStatus::Succeeded
        );
        let listing = list_run_files(&db, "live").unwrap();
        assert_eq!(
            listing
                .files
                .iter()
                .map(|f| f.rel_path.as_str())
                .collect::<Vec<_>>(),
            ["outputs/asked.json"]
        );
        assert!(!listing.truncated);
        // The rest is no result. It stays apart, for those who look for it.
        assert_eq!(
            changed_names(&db, "live"),
            [
                "change.patch",
                "clipboard.png",
                "outputs/screenshot.png",
                "outputs/trace.json",
                "queue.json",
                "running",
            ]
        );
        let copy = root.join("copy.json");
        save_run_file(&db, "live", &listing.files[0].path, &copy).unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"result\n");
    }
}
