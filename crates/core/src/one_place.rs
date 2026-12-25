//! Whether two paths of a workflow can lead to one file (v1.2.0). The words of a
//! mail stay the words of the mail when a step saves them, however a later step
//! writes the path of the file: `evidence.txt`, `./evidence.txt`, the full path,
//! or a link. When nobody can tell, it counts as one place: then the text
//! confirms nothing. Mirrored by `src/lib/one-place.ts`; `src/test/theirs.json`
//! pins both.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use crate::file_step::{as_name, listed, only_a_name};
use crate::outside::Origins;
use crate::prompt::{referenced_variables, render_prompt};
use crate::workflow::{normalize_path_input, texts_in, NodeKind, Workflow};
use crate::worktree::RunWorktree;

/// Stands for any text, also with folders in it.
const ANY: char = '\0';
/// Stands for a part of a name. A text of others never leads to another folder.
const NAME: char = '\u{1}';
/// The folder of a workflow without a project.
const HERE: &str = "\u{2}";
/// No path is longer.
const MAX_PATH: usize = 4096;

/// What a run knows about its paths.
#[derive(Clone, Copy)]
pub struct Known<'a> {
    /// The values of this moment, by the names that a template uses.
    pub values: &'a HashMap<String, String>,
    pub(crate) origins: &'a Origins,
    /// Its own copy of the project.
    pub copy: Option<&'a RunWorktree>,
}

/// The values of a run as they stand in a path.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Values {
    read: HashMap<String, String>,
    written: HashMap<String, String>,
    /// Values with a list of files, to read.
    lists: HashMap<String, Vec<String>>,
}

/// The paths in the settings of a workflow.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Places {
    /// The path of a step that wrote a file, by the names of its result.
    saved: HashMap<String, String>,
    /// Where a path starts that is not a full one.
    base: String,
    /// The folders that it can start in, when the steps work in several.
    folders: Vec<String>,
    /// The run's own copy of the project, and the project.
    copy: Option<(String, String)>,
    /// Without them a value stands for itself, as in the editor.
    values: Option<Values>,
}

fn with_slashes(path: &str) -> String {
    path.replace('\\', "/")
}

/// `/work`, `~/work`, `C:/work`, or a value in front that can be one of them.
fn is_whole(path: &str) -> bool {
    let mut start = path.chars();
    let has_drive =
        start.next().is_some_and(|c| c.is_ascii_alphabetic()) && start.next() == Some(':');
    path == "~"
        || has_drive
        || path.starts_with(['/', ANY])
        || path.starts_with("~/")
        || path.starts_with("{{")
}

/// A path without `.`, `..` and `//`. What is above a folder that nobody knows
/// can be anything.
fn straight(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/').filter(|part| !matches!(*part, "" | ".")) {
        if part != ".." {
            parts.push(part);
            continue;
        }
        let is_open = |above: &str| {
            above == HERE || above == "~" || above.contains("{{") || above.contains(ANY)
        };
        if parts.pop().is_some_and(is_open) {
            parts.push("\0");
        }
    }
    let start = if path.starts_with('/') { "/" } else { "" };
    format!("{start}{}", parts.join("/"))
}

/// Many disks see no difference between these.
fn plain(path: &str) -> String {
    let path = straight(&with_slashes(path));
    icu_normalizer::ComposingNormalizerBorrowed::new_nfc()
        .normalize(&path)
        .to_lowercase()
}

/// A path that starts in this folder, unless it is a full one.
fn whole(base: &str, path: &str) -> String {
    let path = with_slashes(&normalize_path_input(path));
    if is_whole(&path) {
        path
    } else {
        format!("{base}/{path}")
    }
}

/// Where the links of a full path lead. A new file is where its folder is.
fn led_to(path: &str) -> Option<String> {
    let path = crate::workspace::plain_path_input(path);
    let full = Path::new(&path);
    if path.contains([ANY, NAME])
        || !full.is_absolute()
        || crate::paths::is_elsewhere(&path)
        || crate::paths::names_a_device(full)
    {
        return None;
    }
    let new = || {
        let folder = crate::paths::real(full.parent()?).ok()?;
        Some(folder.join(full.file_name()?))
    };
    let real = crate::paths::real(full).ok().or_else(new)?;
    Some(crate::paths::with_slashes(&real))
}

impl Values {
    /// Also for the values that a step of this workflow uses and nobody knows yet.
    fn of(workflow: &Workflow, run: Known<'_>) -> Self {
        let texts = workflow
            .nodes
            .iter()
            .flat_map(|node| texts_in(&node.config));
        let mut names: BTreeSet<String> =
            texts.flat_map(|text| referenced_variables(&text)).collect();
        names.extend(run.values.keys().cloned());
        let mut found = Self::default();
        for name in names {
            let value = run.values.get(&name).map(String::as_str);
            if let Some(files) = value.and_then(listed) {
                found.lists.insert(name.clone(), files);
            }
            // A step can write several files in a loop, one for each value.
            let is_sure = matches!(
                name.split_once('.'),
                Some(("input" | "run" | "workflow", _))
            );
            let once = value.filter(|_| is_sure);
            let (read, written) = (
                Self::in_path(run.origins, false, &name, value),
                Self::in_path(run.origins, true, &name, once),
            );
            found.read.insert(name.clone(), read);
            found.written.insert(name, written);
        }
        found
    }

    fn in_path(origins: &Origins, writes: bool, name: &str, value: Option<&str>) -> String {
        let any = || ANY.to_string();
        if only_a_name(writes, origins, name) {
            let part = value.map(as_name).filter(|part| !part.is_empty());
            return part.unwrap_or_else(|| if writes { NAME.to_string() } else { any() });
        }
        let is_path = |value: &&str| value.len() <= MAX_PATH && !value.contains(['\n', '\r', ANY]);
        value.filter(is_path).map_or_else(any, String::from)
    }
}

/// The template with each of its values. `other`: what stands for one that is
/// not there.
fn fill(
    template: &str,
    values: &HashMap<String, String>,
    other: impl Fn(&str) -> String,
) -> String {
    let names = referenced_variables(template).into_iter();
    let all = names.map(|name| {
        let value = values.get(&name).cloned();
        let value = value.unwrap_or_else(|| other(&name));
        (name, value)
    });
    render_prompt(template, &all.collect()).0
}

/// The value itself, as the settings name it.
fn itself(name: &str) -> String {
    format!("{{{{{name}}}}}")
}

impl Places {
    /// `run`: what is known while it runs. Without it a value stands for itself:
    /// the editor only says what it knows.
    pub fn of(workflow: &Workflow, run: Option<Known<'_>>) -> Self {
        // The result of a step that wrote a file is the place of this file.
        let saved = (workflow.nodes.iter())
            .filter(|node| node.kind == NodeKind::File)
            .filter_map(|node| Some((node, node.config.file.as_ref()?)))
            .filter(|(_, work)| work.action.gives_place())
            .flat_map(|(node, work)| {
                let path = || work.path.trim().to_string();
                let name = format!("node.{}", node.id);
                [(format!("{name}.output"), path()), (name, path())]
            })
            .collect();
        let project = workflow.defaults.as_ref();
        let project = project.and_then(|all| all.repo_dir.as_deref());
        let folders: BTreeSet<String> = (workflow.nodes.iter())
            .filter(|node| matches!(node.kind, NodeKind::File | NodeKind::Data))
            .map(|node| node.config.working_dir.as_deref().unwrap_or("").trim())
            .map(|own| {
                if own.is_empty() {
                    project.unwrap_or("")
                } else {
                    own
                }
            })
            .map(|folder| with_slashes(&normalize_path_input(folder)))
            .collect();
        let mut folders: Vec<String> = (folders.iter())
            .map(|folder| match folder.as_str() {
                whole if is_whole(whole) => whole.to_string(),
                inside => format!("{HERE}/{inside}"),
            })
            .collect();
        let base = match folders.len() {
            0 => format!("{HERE}/"),
            1 => folders.remove(0),
            // Steps that work in several folders mean several files with one path.
            _ => ANY.to_string(),
        };
        let copy = run.and_then(|run| run.copy);
        let copy = copy.filter(|copy| !copy.path.is_empty());
        Self {
            saved,
            base,
            folders,
            copy: copy.map(|copy| (plain(&copy.path), plain(&copy.repo))),
            values: run.map(|run| Values::of(workflow, run)),
        }
    }

    /// What a path in the settings of a step can lead to, to compare.
    pub fn at(&self, template: &str, writes: bool) -> BTreeSet<String> {
        let mut text = template.trim().to_string();
        for _ in 0..self.saved.len() {
            if text.len() > MAX_PATH {
                break;
            }
            text = fill(&text, &self.saved, itself);
        }
        if text.is_empty() {
            return BTreeSet::new();
        }
        let Some(values) = &self.values else {
            let own = fill(&text, &HashMap::new(), itself);
            return BTreeSet::from([self.spelled(&own)]);
        };
        let only = text
            .strip_prefix("{{")
            .and_then(|rest| rest.strip_suffix("}}"));
        let list = only.and_then(|name| values.lists.get(name.trim()));
        let paths = match list.filter(|_| !writes) {
            Some(files) => files.clone(),
            None => {
                let known = match writes {
                    true => &values.written,
                    false => &values.read,
                };
                let filled = fill(&text, known, |_| ANY.to_string());
                // Such a value can also lead out of the folder in front of it.
                let from = filled.rfind(ANY).unwrap_or(0);
                vec![filled[from..].to_string()]
            }
        };
        let mut found = BTreeSet::new();
        for path in paths {
            found.insert(self.spelled(&path));
            // A link leads somewhere from a folder that is known.
            for base in std::iter::once(&self.base).chain(&self.folders) {
                let real = led_to(&whole(base, &path));
                found.extend(real.map(|real| self.spelled(&real)));
            }
        }
        found
    }

    fn spelled(&self, path: &str) -> String {
        let place = plain(&whole(&self.base, path));
        let in_copy = self.copy.as_ref().and_then(|(copy, project)| {
            let rest = place.strip_prefix(copy.as_str())?;
            let is_there = rest.is_empty() || rest.starts_with('/');
            is_there.then(|| format!("{project}{rest}"))
        });
        in_copy.unwrap_or(place)
    }
}

/// Whether two texts with unknown parts can be the same text.
fn can_be_same(a: &str, b: &str) -> bool {
    let is_open = |c: char| c == ANY || c == NAME;
    if !a.contains(is_open) && !b.contains(is_open) {
        return a == b;
    }
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let takes = |open: char, c: char| open == ANY || (open == NAME && c != '/');
    // For each place in `b`: whether the rest of `a` can be the rest of `b`.
    let mut after = vec![false; b.len() + 2];
    for i in (0..=a.len()).rev() {
        let mut now = vec![false; b.len() + 2];
        for j in (0..=b.len()).rev() {
            now[j] = match (a.get(i), b.get(j)) {
                (None, None) => true,
                (Some(one), None) => is_open(*one) && after[j],
                (None, Some(other)) => is_open(*other) && now[j + 1],
                (Some(one), Some(other)) => {
                    ((is_open(*one) || takes(*other, *one)) && after[j])
                        || ((is_open(*other) || takes(*one, *other)) && now[j + 1])
                        || (one == other && after[j + 1])
                }
            };
        }
        after = now;
    }
    after[0]
}

/// The home folder and the folder of a workflow are full paths, too. Only for
/// two paths from the same one it does not matter which one it is.
fn can_be_one(a: &str, b: &str) -> bool {
    let start = |path: &str| {
        let first = path.split('/').next().unwrap_or("");
        [HERE, "~"].into_iter().find(|one| *one == first)
    };
    let open = |path: &str| match start(path) {
        Some(first) => format!("{ANY}{}", &path[first.len()..]),
        None => path.to_string(),
    };
    if start(a) == start(b) {
        can_be_same(a, b)
    } else {
        can_be_same(&open(a), &open(b))
    }
}

/// `offer (2).txt` can be the file that a step saved as `offer.txt`, when this
/// name was taken.
fn without_number(path: &str) -> Option<String> {
    let dot = path.rfind('.').filter(|dot| !path[*dot..].contains('/'));
    let (name, end) = path.split_at(dot.unwrap_or(path.len()));
    let (name, number) = name.strip_suffix(')')?.rsplit_once(" (")?;
    let is_number = (1..=3).contains(&number.len()) && number.bytes().all(|c| c.is_ascii_digit());
    is_number.then(|| format!("{name}{end}"))
}

/// Whether the file can be this place.
pub(crate) fn can_be(place: &str, file: &str) -> bool {
    can_be_one(place, file) || without_number(place).is_some_and(|one| can_be_one(&one, file))
}

/// Whether the file can be in this folder.
pub(crate) fn can_be_in(folder: &str, file: &str) -> bool {
    let folder = folder.strip_suffix('/').unwrap_or(folder);
    can_be_one(&format!("{folder}/{ANY}"), file)
}
