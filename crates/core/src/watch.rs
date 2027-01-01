//! What the newer watcher kinds look at and remember: failed checks, new
//! issues and changes in a folder (v1.1.0).
//!
//! Everything here is plain data in, plain data out. `scheduler.rs` asks
//! GitHub or the disk, stores the state in SQLite and starts the runs.
//!
//! All kinds share three rules. The first check only records what is already
//! there. What is on its way into a run is written down first, so a crash
//! neither loses an event nor runs it twice. And text that other people choose (issue titles,
//! file names) is never trusted: see [`safe_value`], [`outside_text`] and [`mark_outside`].

use crate::outputs::{change_times, git_storage, listed, skipped_dir, MAX_DEPTH, MAX_VISITED};
use crate::outside::{Outside, OUTSIDE_INPUTS};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::{Duration, SystemTime};

// -- Values that reach a workflow ----------------------------------------------

/// Whether a value from outside may become a workflow input. Inputs are put
/// into commands, prompts and tool arguments as they are, so a name that a
/// shell, a script or a template would read as more than a name is refused,
/// and so is a word that looks like an option (`report --force.pdf`). Spaces,
/// brackets, accents and other letters are fine.
/// Mirrors `safeValue` in `src/lib/watch.ts`.
pub fn safe_value(value: &str) -> bool {
    !value.trim().is_empty()
        && value.len() <= 1024
        && !value.contains("{{")
        && !value.contains("}}")
        && !value
            .split(char::is_whitespace)
            .any(|word| word.len() > 1 && word.starts_with('-'))
        && !value.chars().any(|c| {
            matches!(
                c,
                '$' | '`' | '\\' | '"' | '\'' | ';' | '&' | '|' | '<' | '>' | '*' | '?'
            ) || invisible(c)
        })
}

/// The longest text of an event, in characters.
pub const MAX_OUTSIDE_TEXT: usize = 20_000;

/// Check one detail of an event right before it goes into a run, whatever
/// found it. A list of files is JSON, so its parts are checked.
pub fn safe_event_value(name: &str, value: &str) -> bool {
    match OUTSIDE_INPUTS.iter().find(|(known, _)| *known == name) {
        Some(_) if matches!(name, "filePath" | "mailId" | "mailThread") => safe_value(value),
        Some((_, Outside::File)) => serde_json::from_str::<Vec<String>>(value)
            .is_ok_and(|paths| paths.iter().all(|path| safe_value(path))),
        Some((_, Outside::Link)) => value.is_empty() || safe_link(value).as_deref() == Some(value),
        Some((_, Outside::Text | Outside::Told)) => {
            value.chars().count() <= MAX_OUTSIDE_TEXT && outside_text(value) == value
        }
        None => safe_value(value),
    }
}

/// A text of somebody else as an input: what cannot be seen or would be read
/// as a variable is taken out. Its words and lines stay as they are.
/// Mirrors `outsideText` in `src/lib/watch.ts`.
pub fn outside_text(text: &str) -> String {
    cut_outside(text).0
}

/// Whether such a text is whole, or too long for a run.
pub(crate) fn fits_outside(text: &str) -> bool {
    !cut_outside(text).1
}

fn cut_outside(text: &str) -> (String, bool) {
    let mut cut = false;
    let mut clean = String::new();
    let (mut before, mut count) = (' ', 0);
    for c in text.replace("\r\n", "\n").chars() {
        // Between each pair, also in `}}}` at the end of a JSON text.
        let brace = matches!(c, '{' | '}') && c == before;
        count += 1 + usize::from(brace);
        if count > MAX_OUTSIDE_TEXT {
            cut = true;
            break;
        }
        if brace {
            clean.push(' ');
        }
        clean.push(if c != '\n' && invisible(c) { ' ' } else { c });
        before = c;
    }
    (clean.trim().to_string(), cut)
}

/// What a watcher found, short enough for a message: the subject of a mail, the
/// titles of entries or the names of files.
pub(crate) fn found(inputs: &std::collections::HashMap<String, String>) -> Option<String> {
    inputs.get("watcherKind")?;
    let known = |name: &str| {
        let value = inputs.get(name)?;
        let base = |path: &str| path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
        let parts: Vec<String> = match name {
            "filePath" => vec![base(value)],
            "filePaths" => {
                let paths: Vec<String> = serde_json::from_str(value).ok()?;
                paths.iter().map(|path| base(path)).collect()
            }
            "entries" => {
                let entries: Vec<serde_json::Value> = serde_json::from_str(value).ok()?;
                let title = |entry: &serde_json::Value| Some(entry["title"].as_str()?.to_string());
                entries.iter().filter_map(title).collect()
            }
            // Each with its link below, and an empty line between them.
            "entryList" => (value.split("\n\n"))
                .filter_map(|entry| entry.lines().next().map(str::to_string))
                .collect(),
            _ => vec![value.replace('\n', ", ")],
        };
        Some(plain_line(&parts.join(", "), 120)).filter(|text| !text.is_empty())
    };
    let names =
        "mailSubject mailFrom entryTitle entries entryList fileNames filePaths filePath pageUrl";
    names.split(' ').find_map(known)
}

/// The same on one line for a command: characters that a shell or a program
/// would read as more than text become ones that look like them. The result
/// is always a [`safe_value`], or empty.
pub fn plain_line(text: &str, limit: usize) -> String {
    let words: Vec<String> = text
        .chars()
        .map(|c| match c {
            '\'' | '`' | '"' => '’',
            '\\' => '/',
            '$' => '＄',
            '&' => '＆',
            ';' => '；',
            '|' => '｜',
            '*' => '＊',
            '?' => '？',
            '<' => '‹',
            '>' => '›',
            '{' => '(',
            '}' => ')',
            c if invisible(c) => ' ',
            c => c,
        })
        .collect::<String>()
        .split_whitespace()
        .map(|word| match word.strip_prefix('-') {
            Some(rest) if !rest.is_empty() => format!("–{}", rest.trim_start_matches('-')),
            _ => word.to_string(),
        })
        .collect();
    let mut line = String::new();
    for c in words.join(" ").chars() {
        if line.len() + c.len_utf8() > limit {
            break;
        }
        line.push(c);
    }
    line.trim_end().to_string()
}

/// The address of a page that somebody else wrote, without anything a shell
/// reads, and without the parts that only count readers.
pub fn safe_link(link: &str) -> Option<String> {
    let mut url = reqwest::Url::parse(link.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none_or(str::is_empty)
    {
        return None;
    }
    let counts = |name: &str| {
        name.starts_with("utm_") || matches!(name, "fbclid" | "gclid" | "mc_cid" | "mc_eid")
    };
    if let Some(query) = url.query() {
        let kept: Vec<&str> = query
            .split('&')
            .filter(|part| !counts(part.split('=').next().unwrap_or_default()))
            .collect();
        let kept = kept.join("&");
        url.set_query(Some(kept.as_str()).filter(|kept| !kept.is_empty()));
    }
    let mut safe = String::new();
    for c in url.as_str().chars() {
        if c.is_ascii_graphic() && !"$`\\\"';|<>*{}".contains(c) {
            safe.push(c);
        } else {
            for byte in c.encode_utf8(&mut [0; 4]).bytes() {
                safe.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    (safe.len() <= 2_000).then_some(safe)
}

/// Words that a person looks for: any of them is enough, letter case does not
/// matter. Mirrors `mentions` in `src/lib/watch.ts`.
pub fn mentions(text: &str, words: Option<&str>) -> bool {
    let Some(words) = words else {
        return true;
    };
    let text = text.to_lowercase();
    words
        .split(',')
        .map(str::trim)
        .filter(|word| !word.is_empty())
        .any(|word| text.contains(&word.to_lowercase()))
}

/// Mirrors `wordsProblem` in `src/lib/watch.ts`.
pub fn words_problem(words: &str) -> Option<&'static str> {
    if words.chars().count() > 300 || words.contains(invisible) {
        return Some("The words are too long. Write up to 300 characters.");
    }
    if words.split(',').any(|word| word.trim().is_empty()) {
        return Some(
            "There is an empty part between two commas. Write words such as 'invoice, receipt'.",
        );
    }
    None
}

/// The page or feed to look at. Mirrors `watchedAddressProblem`.
pub fn address_problem(address: &str) -> Option<String> {
    let host = address
        .strip_prefix("https://")
        .or_else(|| address.strip_prefix("http://"));
    let fits = host.is_some_and(|host| !host.is_empty() && !host.starts_with('/'))
        && address.len() <= 2_000
        && !address.contains(|c: char| c.is_whitespace() || invisible(c))
        && !address.contains("{{")
        && reqwest::Url::parse(address)
            .is_ok_and(|url| url.username().is_empty() && url.password().is_none());
    (!fits).then(|| "The address must start with https:// or http://, without spaces.".into())
}

/// Control characters, line separators and the marks that reorder text.
pub(crate) fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
            | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffd}'
            | '\u{e0000}'..='\u{e007f}')
}

/// A refused name as it can be shown in a notice: short, on one line.
pub fn shown_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if invisible(c) { '_' } else { c })
        .take(80)
        .collect();
    if name.chars().count() > 80 {
        format!("{clean}…")
    } else {
        clean
    }
}

/// Why a watcher cannot look at a branch or pass its name on. Mirrors
/// `branchProblem` in `src/lib/watch.ts`.
pub fn branch_problem(branch: &str) -> Option<String> {
    (crate::git::validate_branch_name(branch).is_err()
        || !safe_value(branch)
        || branch.contains(|c: char| c.is_whitespace() || c == '{' || c == '}'))
    .then(|| "Branch name is not valid. Write a name such as 'main'.".into())
}

/// Why a label cannot be used. `gh` reads a comma as "and also this label".
/// Mirrors `labelProblem` in `src/lib/watch.ts`.
pub fn label_problem(label: &str) -> Option<&'static str> {
    (label.chars().count() > 100 || label.contains(',') || label.contains(invisible))
        .then_some("Write one label, without commas.")
}

/// Why a file name pattern cannot be used: `*.pdf`, or several with commas.
/// Mirrors `patternProblem` in `src/lib/watch.ts`.
pub fn pattern_problem(pattern: &str) -> Option<&'static str> {
    if pattern.chars().count() > 200 {
        return Some("Name pattern is too long.");
    }
    if pattern.contains(['/', '\\']) {
        return Some("Name pattern must be a file name such as '*.pdf', without folders.");
    }
    if pattern.split(',').any(|part| part.trim().is_empty()) {
        return Some("Name pattern has an empty part. Write patterns such as '*.pdf, *.docx'.");
    }
    None
}

/// Whether a file name fits one of the comma-separated patterns. `*` stands
/// for any text, `?` for one character; letter case does not matter.
pub fn name_matches(name: &str, pattern: &str) -> bool {
    let name: Vec<char> = name.to_lowercase().chars().collect();
    pattern.split(',').any(|part| {
        let part: Vec<char> = part.trim().to_lowercase().chars().collect();
        // Greedy match that goes back to the last `*` when it gets stuck.
        let (mut n, mut p) = (0, 0);
        let mut star: Option<(usize, usize)> = None;
        while n < name.len() {
            match part.get(p) {
                Some('*') => {
                    star = Some((p, n));
                    p += 1;
                }
                Some(c) if *c == '?' || Some(c) == name.get(n) => {
                    n += 1;
                    p += 1;
                }
                _ => match star {
                    Some((at, from)) => {
                        star = Some((at, from + 1));
                        p = at + 1;
                        n = from + 1;
                    }
                    None => return false,
                },
            }
        }
        part.iter().skip(p).all(|c| *c == '*')
    })
}

// -- Failed checks ---------------------------------------------------------------

/// A run that pushes a fix makes a new commit, and its checks may fail too.
/// After this many runs in a row the watcher waits for passing checks.
pub const MAX_CHECK_RUNS: u32 = 3;

/// What is remembered for each branch or PR (`main`, `#12`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CheckState {
    /// The failing commits that were recorded or started a run, newest last.
    /// A branch can go back to an earlier one.
    pub handled: BTreeMap<String, Vec<String>>,
    /// Runs since the checks last passed.
    pub runs: BTreeMap<String, u32>,
    /// Commits that already failed while other checks were still running.
    pub early: BTreeMap<String, String>,
    /// Failing commits that wait for a free place.
    pub waiting: BTreeMap<String, String>,
}

impl CheckState {
    /// Whether a failing commit may start a run now. Other checks usually
    /// finish soon and may fail too, so wait for them, but one check at most:
    /// a check that never reports must not hide the failure.
    pub fn settled(&mut self, key: &str, sha: &str, pending: bool) -> bool {
        if pending && self.early.get(key).map(String::as_str) != Some(sha) {
            self.early.insert(key.into(), sha.into());
            return false;
        }
        true
    }

    /// The check after a pause recorded what fails now. What waited before the
    /// pause and still fails waits again, also when it waited for the other
    /// checks of its commit.
    pub(crate) fn put_back(&mut self, kept: Self) {
        for (waited, here) in [
            (kept.waiting, &mut self.waiting),
            (kept.early, &mut self.early),
        ] {
            for (key, sha) in waited {
                let known = self.handled.get_mut(&key);
                if let Some(known) = known.filter(|known| known.contains(&sha)) {
                    known.retain(|one| *one != sha);
                    here.insert(key, sha);
                }
            }
        }
    }

    /// Record a failing commit: it never starts another run.
    pub fn handle(&mut self, key: &str, sha: &str) {
        self.early.remove(key);
        self.waiting.remove(key);
        let known = self.handled.entry(key.into()).or_default();
        known.retain(|earlier| earlier != sha);
        known.push(sha.into());
        if known.len() > 20 {
            known.remove(0);
        }
    }

    pub fn is_handled(&self, key: &str, sha: &str) -> bool {
        self.handled
            .get(key)
            .is_some_and(|known| known.iter().any(|earlier| earlier == sha))
    }

    pub fn passed(&mut self, key: &str) {
        self.early.remove(key);
        self.runs.remove(key);
    }

    /// Keep the newest PRs: a repository never needs more than this.
    pub fn trim(&mut self) {
        while self.handled.len() > 500 {
            let Some(oldest) = self
                .handled
                .keys()
                .min_by_key(|key| key.trim_start_matches('#').parse::<u64>().unwrap_or(0))
                .cloned()
            else {
                return;
            };
            self.handled.remove(&oldest);
            self.runs.remove(&oldest);
            self.early.remove(&oldest);
        }
    }
}

// -- New issues --------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IssueState {
    /// The newest issue at the first check. Only later ones are new, also when
    /// an older issue gets the label afterwards.
    pub after: u64,
    pub handled: BTreeSet<u64>,
    /// New ones that wait for a free place.
    pub waiting: BTreeSet<u64>,
}

impl IssueState {
    pub fn is_new(&self, number: u64) -> bool {
        (number > self.after || self.waiting.contains(&number)) && !self.handled.contains(&number)
    }

    /// What waited before a pause waits again.
    pub(crate) fn put_back(&mut self, kept: Self) {
        self.waiting.extend(kept.waiting);
    }

    pub fn trim(&mut self) {
        while self.handled.len() > 500 {
            if let Some(oldest) = self.handled.pop_first() {
                self.after = self.after.max(oldest);
            }
        }
    }
}

// -- Folder changes ----------------------------------------------------------------

/// Matching files one watcher follows. A larger folder is an error, not a
/// silent gap.
pub const MAX_WATCHED: usize = 5_000;
/// Files that may wait when each starts its own run, and files one run gets
/// when it takes a list. A bigger burst (an unpacked archive, a branch
/// switch) must not start hundreds of runs.
pub const MAX_WAITING: usize = 100;
/// File times and the run's clock can differ a little; some disks keep whole
/// seconds only.
const TIME_SLACK: Duration = Duration::from_secs(2);

/// One file as a check found it.
#[derive(Debug, Clone, PartialEq)]
pub struct FoundFile {
    /// Path below the watched folder.
    pub path: String,
    /// Size and modification time: a different value is a changed file.
    pub stamp: String,
    pub empty: bool,
    /// When it was modified, and when its status changed: a copy can keep an
    /// older modification time.
    pub changed: [Option<SystemTime>; 2],
}

impl FoundFile {
    /// Size in bytes, as the stamp keeps it.
    pub fn size(&self) -> u64 {
        let size = self.stamp.split(':').next().unwrap_or_default();
        size.parse().unwrap_or(0)
    }

    /// Whether nothing changed it for this long. A clock that was set back
    /// says nothing about it.
    pub fn quiet_for(&self, time: Duration) -> bool {
        let now = SystemTime::now();
        (self.changed.iter().flatten())
            .all(|at| now.duration_since(*at).map_or(true, |since| since >= time))
    }

    /// Whether it changed while a run of the same workflow was working.
    fn by_run(&self, spans: &[WorkSpan]) -> bool {
        spans.iter().any(|(start, end)| {
            let start = SystemTime::from(*start);
            let start = start.checked_sub(TIME_SLACK).unwrap_or(start);
            let end = end
                .map(SystemTime::from)
                .map(|end| end.checked_add(TIME_SLACK).unwrap_or(end));
            self.changed
                .iter()
                .flatten()
                .any(|at| *at >= start && end.is_none_or(|end| *at <= end))
        })
    }
}

/// When a run of the workflow was working; `None` while it still does.
pub type WorkSpan = (DateTime<Utc>, Option<DateTime<Utc>>);

/// Whether an issue was opened while a run was working. GitHub's clock and
/// this computer's can differ a little.
pub fn opened_during(created_at: &str, spans: &[WorkSpan]) -> bool {
    let slack = chrono::Duration::seconds(30);
    let Ok(at) = created_at.parse::<DateTime<Utc>>() else {
        return !spans.is_empty();
    };
    spans
        .iter()
        .any(|(start, end)| at >= *start - slack && end.is_none_or(|end| at <= end + slack))
}

/// Why a folder cannot be looked through.
#[derive(Debug, Clone, PartialEq)]
pub enum ScanProblem {
    Gone,
    Unreadable(String),
    /// More files and folders than one look visits.
    TooLarge,
    /// More files than a watcher can follow.
    TooMany,
}

/// [`scan`] in the words of a watcher.
pub fn scan_folder(folder: &str, pattern: Option<&str>) -> Result<Vec<FoundFile>, String> {
    scan(folder, pattern).map_err(|problem| match problem {
        ScanProblem::Gone => format!("Folder not found: {folder}"),
        ScanProblem::Unreadable(error) => format!("Cannot read the folder {folder}: {error}"),
        ScanProblem::TooLarge => format!(
            "{folder} holds more than {MAX_VISITED} files and folders. Watch a smaller folder."
        ),
        ScanProblem::TooMany => format!(
            "{folder} holds more than {MAX_WATCHED} files to watch. Watch a smaller folder or add a name pattern."
        ),
    })
}

/// Look through a folder: nothing hidden, no Git, dependency, build or cache
/// folder, no link followed, no unfinished download. Same rules and bounds as
/// the files of a run (`outputs.rs`).
pub fn scan(folder: &str, pattern: Option<&str>) -> Result<Vec<FoundFile>, ScanProblem> {
    match scan_some(folder, pattern, MAX_WATCHED, &|| false)? {
        (found, None) => Ok(found),
        (_, Some(problem)) => Err(problem),
    }
}

/// The same for a look that can do with a part: what was found until there
/// was too much or somebody stopped it, and why it ended there.
pub(crate) fn scan_some(
    folder: &str,
    pattern: Option<&str>,
    most: usize,
    stopped: &dyn Fn() -> bool,
) -> Result<(Vec<FoundFile>, Option<ScanProblem>), ScanProblem> {
    let root = Path::new(folder);
    if !root.is_dir() {
        return Err(ScanProblem::Gone);
    }
    let mut found = Vec::new();
    let mut visited = 0;
    let mut problem = None;
    let mut stack = vec![(root.to_path_buf(), 0)];
    'folders: while let Some((dir, depth)) = stack.pop() {
        // A bare Git store has no `.git` in its name.
        if depth > 0 && git_storage(&dir) {
            continue;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if depth == 0 => return Err(ScanProblem::Unreadable(error.to_string())),
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_VISITED || stopped() {
                problem = Some(ScanProblem::TooLarge);
                break 'folders;
            }
            // `file_type` does not follow links.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name();
            if kind.is_dir() {
                // Safari keeps an unfinished download in `name.download/`.
                let downloading = name.to_string_lossy().ends_with(".download");
                if depth + 1 < MAX_DEPTH && !downloading && !skipped_dir(&name) {
                    stack.push((entry.path(), depth + 1));
                }
                continue;
            }
            if !kind.is_file()
                || !listed(Path::new(&name))
                || pattern.is_some_and(|p| !name_matches(&name.to_string_lossy(), p))
            {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if found.len() == most {
                problem = Some(ScanProblem::TooMany);
                break 'folders;
            }
            let path = entry.path();
            let modified = meta
                .modified()
                .ok()
                .and_then(|at| at.duration_since(SystemTime::UNIX_EPOCH).ok())
                .map_or(0, |at| at.as_nanos());
            found.push(FoundFile {
                path: crate::paths::with_slashes(path.strip_prefix(root).unwrap_or(&path)),
                stamp: format!("{}:{modified}", meta.len()),
                empty: meta.len() == 0,
                changed: change_times(&meta),
            });
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((found, problem))
}

/// A new or changed file that has not started a run yet.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WaitingFile {
    pub stamp: String,
    /// It looked the same in two checks: nothing is still writing it.
    pub settled: bool,
    /// Order of arrival, so the oldest file goes first.
    pub order: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FolderState {
    /// Every file that is recorded, with its last known stamp. A file that
    /// disappears stays here: a disk that comes back is not new work.
    pub seen: BTreeMap<String, String>,
    pub waiting: BTreeMap<String, WaitingFile>,
    pub arrivals: u64,
    /// The last run this watcher started, until a check after it finished.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run: Option<StartedRun>,
    /// Files that changed while that run worked (the first few names).
    pub left_out: Vec<String>,
    pub left_out_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedRun {
    pub id: String,
    pub at: DateTime<Utc>,
}

/// What a check could not use.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct FolderNotes {
    /// Names that are not safe in a workflow, ready to show.
    pub refused: Vec<String>,
    /// Files of a burst that was too big.
    pub overflow: usize,
}

/// What the workflow gets from a new file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gets {
    /// Where it is, for commands and programs too: only a safe name.
    Path,
    /// Its name as a text to read. Every name will do, and an empty file is
    /// one as well.
    Name,
}

/// How long an empty file must stay as it is to count by its name. Browsers
/// create the final name empty and fill it at the end.
const STAYS_EMPTY: Duration = Duration::from_secs(120);

/// Whether an empty file got its content since it was recorded.
fn filled_since(seen: Option<&String>, file: &FoundFile) -> bool {
    !file.empty && seen.is_some_and(|stamp| stamp.starts_with("0:"))
}

impl FolderState {
    /// First check: everything there is already known.
    pub fn first(files: &[FoundFile]) -> Self {
        Self {
            seen: files
                .iter()
                .map(|file| (file.path.clone(), file.stamp.clone()))
                .collect(),
            ..Self::default()
        }
    }

    /// Compare a check with what is known. Files the workflow itself changed
    /// are recorded without starting anything; other new or changed files
    /// wait, and settle once two checks in a row find them the same.
    /// `spans` says when the workflow was working, `limit` how many files may
    /// wait at once.
    pub fn review(
        &mut self,
        folder: &str,
        files: &[FoundFile],
        spans: &[WorkSpan],
        limit: usize,
        gets: Gets,
    ) -> FolderNotes {
        let mut notes = FolderNotes::default();
        let present: BTreeMap<&str, &FoundFile> = files
            .iter()
            .map(|file| (file.path.as_str(), file))
            .collect();
        self.waiting
            .retain(|path, _| present.contains_key(path.as_str()));
        for file in files {
            if self.seen.get(&file.path) == Some(&file.stamp) {
                self.waiting.remove(&file.path);
                continue;
            }
            // Its name was told when it was still empty.
            if gets == Gets::Name && filled_since(self.seen.get(&file.path), file) {
                self.waiting.remove(&file.path);
                self.seen.insert(file.path.clone(), file.stamp.clone());
                continue;
            }
            // It was waiting before the run, so the run did not cause it.
            if let Some(waiting) = self.waiting.get_mut(&file.path) {
                let ready = waiting.settled
                    || !file.empty
                    || (gets == Gets::Name && file.quiet_for(STAYS_EMPTY));
                waiting.settled = waiting.stamp == file.stamp && ready;
                waiting.stamp.clone_from(&file.stamp);
                continue;
            }
            if file.by_run(spans) {
                self.seen.insert(file.path.clone(), file.stamp.clone());
                self.left_out_count += 1;
                if self.left_out.len() < 3 {
                    self.left_out.push(shown_name(&file.path));
                }
                continue;
            }
            if file.empty && gets == Gets::Path {
                continue;
            }
            if gets == Gets::Path && !safe_value(&full_path(folder, &file.path)) {
                self.seen.insert(file.path.clone(), file.stamp.clone());
                notes.refused.push(shown_name(&file.path));
                continue;
            }
            if self.waiting.len() >= limit {
                self.seen.insert(file.path.clone(), file.stamp.clone());
                notes.overflow += 1;
                continue;
            }
            self.arrivals += 1;
            self.waiting.insert(
                file.path.clone(),
                WaitingFile {
                    stamp: file.stamp.clone(),
                    settled: false,
                    order: self.arrivals,
                },
            );
        }
        if self.seen.len() > 2 * MAX_WATCHED {
            self.seen
                .retain(|path, _| present.contains_key(path.as_str()));
        }
        notes
    }

    /// The check after a pause recorded every file. What waited before the
    /// pause and is still there waits again.
    pub(crate) fn put_back(&mut self, mut kept: Self) {
        self.arrivals = self.arrivals.max(kept.arrivals);
        for (path, file) in kept.waiting {
            if self.seen.remove(&path).is_some() {
                if let Some(older) = kept.seen.remove(&path) {
                    self.seen.insert(path.clone(), older);
                }
                self.waiting.insert(path, file);
            }
        }
    }

    /// Files that may start a run now, the first to arrive first.
    pub fn settled(&self) -> Vec<String> {
        let mut ready: Vec<(&u64, &String)> = self
            .waiting
            .iter()
            .filter(|(_, file)| file.settled)
            .map(|(path, file)| (&file.order, path))
            .collect();
        ready.sort_unstable();
        ready.into_iter().map(|(_, path)| path.clone()).collect()
    }

    /// A file that never starts a run waits no more.
    pub(crate) fn leave_out(&mut self, path: &str) {
        if let Some(file) = self.waiting.remove(path) {
            self.seen.insert(path.to_string(), file.stamp);
        }
    }

    /// Hand files over to a run: they never start another one unchanged.
    pub fn claim(&mut self, paths: &[String]) {
        for path in paths {
            self.leave_out(path);
        }
        self.left_out.clear();
        self.left_out_count = 0;
    }
}

/// A name as a person reads it, whole and on one line. What cannot be seen, or
/// would turn the text around, becomes `_`.
pub fn whole_name(name: &str) -> String {
    name.chars()
        .map(|c| if invisible(c) { '_' } else { c })
        .collect()
}

/// With `/` on every system: a shell reads `\` as more than part of a name.
pub fn full_path(folder: &str, path: &str) -> String {
    crate::paths::with_slashes(&Path::new(folder).join(path))
}
