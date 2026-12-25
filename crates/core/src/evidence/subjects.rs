//! What a run is about and what it left: files, commits, pull requests, rows
//! of a table, messages and drafts, each compared with what is there now.

use super::{at, Changed, How, Looks, Now, One, Rows, Subject, SubjectKind};
use crate::actions::{Kind, State, Which};
use crate::db::{DbResult, StoredNodeResult};
use crate::exact::{fingerprint, Source, SourceKind};
use crate::fact_check::{LookedAt, ReadFolder};
use crate::git::git;
use crate::github::{default_executable, project_name, GhRunner};
use crate::undo::{ChangeKind, Left, LeftNow};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// Files that no step says it made, read for their name, all together.
const MOST_READ: u64 = 128 * 1024 * 1024;
const PATIENCE_SECS: u64 = 30;

pub(super) struct Subjects {
    pub list: Vec<Subject>,
    /// Steps that worked with something that changed since.
    pub outdated: HashMap<String, Changed>,
    pub can_ask: bool,
}

fn subject(kind: SubjectKind, how: How, name: impl Into<String>) -> Subject {
    Subject {
        kind,
        how,
        name: name.into(),
        place: String::new(),
        step: String::new(),
        size: None,
        version: String::new(),
        external_id: String::new(),
        at: String::new(),
        rows: None,
        now: Now::Unknown,
        changed: None,
        asked_at: None,
    }
}

fn saved(path: &Path) -> Option<String> {
    let at = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(chrono::DateTime::<chrono::Utc>::from(at).to_rfc3339())
}

/// The size and the hash in a fingerprint. A very large file has no hash.
fn parts(fingerprint: &str) -> (Option<u64>, String) {
    let (size, hash) = fingerprint.split_once(':').unwrap_or_default();
    let hash = if hash.len() == 64 { hash } else { "" };
    (size.parse().ok(), hash.to_string())
}

fn left(one: &One<'_>, file: &Left) -> Subject {
    let how = match file.kind {
        ChangeKind::New => How::New,
        ChangeKind::Changed => How::Changed,
        ChangeKind::Deleted => How::Deleted,
    };
    let (now, changed) = match &file.now {
        LeftNow::Same => (Now::Same, None),
        LeftNow::PutBack => (Now::PutBack, None),
        LeftNow::Unknown => (Now::Unknown, None),
        LeftNow::Changed(at) => (
            Now::Changed,
            Some(Changed {
                at: at.map(|at| at.to_rfc3339()),
                ..Changed::default()
            }),
        ),
        LeftNow::Gone => (
            Now::Changed,
            Some(Changed {
                gone: true,
                ..Changed::default()
            }),
        ),
    };
    Subject {
        place: file.path.clone(),
        step: (file.steps.last())
            .map(|step| one.step(step))
            .unwrap_or_default(),
        size: (how != How::Deleted).then_some(file.size),
        version: file.hash.clone().unwrap_or_default(),
        at: file.at.to_rfc3339(),
        now,
        changed,
        ..subject(SubjectKind::File, how, file.rel_path.clone())
    }
}

/// What a step read, in the version that it saw.
fn read_by(about: &Value) -> Vec<Source> {
    let mut read: Vec<Source> =
        serde_json::from_value(about["sources"].clone()).unwrap_or_default();
    read.extend(compared(about).files);
    read
}

/// What a check of facts read.
fn compared(about: &Value) -> LookedAt {
    serde_json::from_value(about["read"].clone()).unwrap_or_default()
}

fn folder(one: &One<'_>, row: &StoredNodeResult, read: ReadFolder) -> Subject {
    let path = Path::new(&read.place);
    let version = crate::fact_check::folder_version(path, &read.about);
    let (now, changed) = if read.version.is_empty() || version.is_empty() {
        (Now::Unknown, None)
    } else if version == read.version {
        (Now::Same, None)
    } else {
        (Now::Changed, Some(Changed::default()))
    };
    Subject {
        place: read.place,
        step: one.step(&row.node_id),
        at: at(row),
        now,
        changed,
        ..subject(SubjectKind::Folder, How::Read, read.name)
    }
}

fn since_read(source: &Source, looks: &Looks) -> (Now, Option<Changed>, Option<String>) {
    if source.kind == SourceKind::Commit {
        let Some(look) = looks.0.get(&source.place) else {
            return (Now::NotAsked, None, None);
        };
        let asked = Some(look.at.clone());
        return if look.version.is_empty() {
            (Now::NotAsked, None, None)
        } else if look.version == source.version {
            (Now::Same, None, asked)
        } else {
            let changed = Changed {
                revision: look.version.clone(),
                ..Changed::default()
            };
            (Now::Changed, Some(changed), asked)
        };
    }
    let path = Path::new(&source.place);
    let folder = path.parent().is_some_and(Path::is_dir);
    let now = fingerprint(path);
    if now == source.version {
        (Now::Same, None, None)
    } else if now.is_empty() && !folder {
        // The disk or the folder is not there now, so nobody can tell.
        (Now::Unknown, None, None)
    } else {
        let changed = Changed {
            at: saved(path),
            gone: now.is_empty(),
            ..Changed::default()
        };
        (Now::Changed, Some(changed), None)
    }
}

/// A commit that a step of the run made. It never changes, but it can be taken
/// out of every branch.
fn commit(one: &One<'_>, row: &StoredNodeResult, about: &Value) -> Option<Subject> {
    let id = about["commit"].as_str().filter(|id| !id.is_empty())?;
    if about["op"] != "commit" {
        return None;
    }
    let folder = about["folder"].as_str().unwrap_or_default();
    let title = git(folder, &["log", "-1", "--format=%s", id, "--"], 10);
    let contains = format!("--contains={id}");
    let branch = git(
        folder,
        &[
            "for-each-ref",
            "--count=1",
            "--format=%(refname:short)",
            &contains,
        ],
        10,
    );
    let (now, changed) = match (&title, &branch) {
        (Ok(_), Ok(branch)) if !branch.trim().is_empty() => (Now::Same, None),
        (Ok(_), Ok(_)) => {
            let gone = Changed {
                gone: true,
                ..Changed::default()
            };
            (Now::Changed, Some(gone))
        }
        _ => (Now::Unknown, None),
    };
    Some(Subject {
        place: folder.into(),
        step: one.step(&row.node_id),
        version: id.into(),
        at: at(row),
        now,
        changed,
        ..subject(
            SubjectKind::Commit,
            How::New,
            title
                .map(|title| title.trim().to_string())
                .unwrap_or_default(),
        )
    })
}

fn table(one: &One<'_>, row: &StoredNodeResult, about: &Value) -> Option<Subject> {
    let kept = about.get("recordsKept")?;
    let place = kept["place"].as_str().unwrap_or_default();
    let count = |name: &str| kept[name].as_u64().unwrap_or_default();
    Some(Subject {
        place: place.into(),
        step: one.step(&row.node_id),
        at: at(row),
        rows: Some(Rows {
            added: count("added"),
            already: count("alreadyThere"),
            waiting: count("toReview"),
        }),
        ..subject(
            SubjectKind::Table,
            if count("added") > 0 {
                How::Changed
            } else {
                How::Read
            },
            crate::record_table::name_of(Path::new(place)),
        )
    })
}

pub(super) fn of(one: &One<'_>, looks: &Looks) -> DbResult<Subjects> {
    let mut list: Vec<Subject> = Vec::new();
    // Files that cannot be looked at are no reason to show nothing at all.
    let (files, _) = crate::undo::left_by(one.db, &one.run.id).unwrap_or_default();
    let own: HashSet<&str> = files.iter().map(|file| file.path.as_str()).collect();
    list.extend(files.iter().map(|file| left(one, file)));
    let latest = one.latest();
    let practice = one.run.execution.options.practice() || one.run.execution.trial.is_some();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut changes: Vec<(String, i64, Changed)> = Vec::new();
    let mut can_ask = false;
    for row in one.rows.iter().filter(|row| one.is_result(row)) {
        let about = one.about(row);
        if row.status != "succeeded" || super::checks::not_real(one, row).is_some() {
            continue;
        }
        list.extend(commit(one, row, about));
        list.extend(table(one, row, about));
        // What an earlier round read is over.
        if latest.get(row.node_id.as_str()).map(|row| row.id) != Some(row.id) {
            continue;
        }
        for read in compared(about).folders {
            let read = folder(one, row, read);
            if let Some(changed) = &read.changed {
                changes.push((row.node_id.clone(), row.id, changed.clone()));
            }
            list.push(read);
        }
        for source in read_by(about) {
            let (now, changed, asked_at) = since_read(&source, looks);
            can_ask |= source.kind == SourceKind::Commit && !practice;
            // The run itself wrote it afterwards.
            if own.contains(source.place.as_str()) {
                continue;
            }
            if let Some(changed) = &changed {
                changes.push((row.node_id.clone(), row.id, changed.clone()));
            }
            if !seen.insert((source.place.clone(), source.version.clone())) {
                continue;
            }
            let is_commit = source.kind == SourceKind::Commit;
            let (size, hash) = parts(&source.version);
            let title = about["pr"]["title"].as_str().filter(|_| is_commit);
            let url = about["pr"]["url"].as_str().filter(|_| is_commit);
            list.push(Subject {
                place: url.map_or_else(|| source.place.clone(), str::to_string),
                step: one.step(&row.node_id),
                size: size.filter(|_| !is_commit),
                version: if is_commit { source.version } else { hash },
                at: at(row),
                now,
                changed,
                asked_at,
                ..subject(
                    if is_commit {
                        SubjectKind::PullRequest
                    } else {
                        SubjectKind::File
                    },
                    How::Read,
                    match title {
                        Some(title) => format!("{}: {title}", source.name),
                        None => source.name,
                    },
                )
            });
        }
    }
    let sent = one.db.list_outside_actions(&Which {
        run_id: Some(one.run.id.clone()),
        ..Which::default()
    })?;
    for action in sent.into_iter().rev() {
        let kind = match action.kind {
            Kind::Message => SubjectKind::Message,
            Kind::Draft => SubjectKind::Draft,
            Kind::Comment => SubjectKind::Comment,
            Kind::PullRequest => SubjectKind::PullRequest,
            _ => continue,
        };
        if action.state != State::Confirmed {
            continue;
        }
        let name = if action.title.trim().is_empty() {
            &action.target
        } else {
            &action.title
        };
        list.push(Subject {
            place: if action.url.is_empty() {
                action.target.clone()
            } else {
                action.url.clone()
            },
            step: one.step(&action.node_id),
            version: action.revision.clone(),
            external_id: action.external_id.clone(),
            at: action.updated_at.to_rfc3339(),
            // What was sent stays as it was sent.
            now: Now::Same,
            ..subject(kind, How::Sent, name.clone())
        });
    }
    Ok(Subjects {
        list,
        outdated: after(one, &changes),
        can_ask,
    })
}

/// The steps that worked with the older version: those after the one that read
/// it, when their result is later.
fn after(one: &One<'_>, changes: &[(String, i64, Changed)]) -> HashMap<String, Changed> {
    let mut outdated = HashMap::new();
    if changes.is_empty() {
        return outdated;
    }
    let pairs = crate::run_controls::dependency_pairs(&one.workflow);
    let latest = one.latest();
    for (node, row, changed) in changes {
        let from = HashSet::from([node.clone()]);
        let mut steps = crate::run_controls::closure_over(&pairs, &from);
        // The step that compared a text with its sources is out of date too.
        steps.insert(node.clone());
        for step in steps {
            if (latest.get(step.as_str())).is_some_and(|result| result.id >= *row) {
                outdated.entry(step).or_insert_with(|| changed.clone());
            }
        }
    }
    outdated
}

/// Files of the run's folders that no step was seen to make, such as those of
/// a run whose memory for undo is over. They were not touched since the run
/// ended, or they would not be in this list.
pub(super) fn listed(
    db: &crate::db::SqliteDb,
    run_id: &str,
    known: &HashSet<String>,
) -> (Vec<Subject>, bool) {
    let Ok(found) = crate::outputs::list_run_files(db, run_id) else {
        return (Vec::new(), false);
    };
    let mut budget = MOST_READ;
    let files = (found.files.iter())
        .filter(|file| !known.contains(&file.path))
        .map(|file| {
            let read = file.size <= budget;
            budget = budget.saturating_sub(file.size);
            let version = read.then(|| parts(&fingerprint(Path::new(&file.path))).1);
            Subject {
                place: file.path.clone(),
                size: Some(file.size),
                version: version.unwrap_or_default(),
                at: file.modified_at.to_rfc3339(),
                now: Now::Same,
                ..subject(SubjectKind::File, How::Made, file.rel_path.clone())
            }
        })
        .collect();
    (files, found.truncated)
}

// --- an online service

/// The pull requests that this run read, by their address.
pub(super) fn online(one: &One<'_>) -> Vec<String> {
    if one.run.execution.options.practice() || one.run.execution.trial.is_some() {
        return Vec::new();
    }
    let mut places: Vec<String> = (one.latest().values())
        .flat_map(|row| read_by(one.about(row)))
        .filter(|source| source.kind == SourceKind::Commit)
        .map(|source| source.place)
        .collect();
    places.sort();
    places.dedup();
    places
}

/// The newest commit of a pull request, from GitHub.
pub(super) fn ask(one: &One<'_>, place: &str) -> Result<String, String> {
    let unclear = || format!("Orchevia cannot tell which folder belongs to {place}.");
    let (project, number) = place.rsplit_once('#').ok_or_else(unclear)?;
    let number: u64 = number.parse().map_err(|_| unclear())?;
    let read = (one.rows.iter()).filter_map(|row| one.about(row)["folder"].as_str());
    let written = (one.workflow.nodes.iter()).filter_map(|node| node.config.working_dir.as_deref());
    let whole = (one.workflow.defaults.as_ref()).and_then(|all| all.repo_dir.as_deref());
    let root = read
        .chain(written)
        .chain(whole)
        .filter(|folder| crate::paths::is_folder(folder))
        .filter_map(crate::git::discover_root)
        // Another project can have the same number.
        .find(|root| project_name(root) == project)
        .ok_or_else(|| format!("The folder of {project} is not there any more."))?;
    let runner = GhRunner {
        executable: default_executable(),
        timeout_secs: PATIENCE_SECS,
    };
    let pr = crate::github::pr_details(&runner, &root, number)?;
    if pr.head_sha.is_empty() {
        Err("GitHub did not say which commit is the newest.".into())
    } else {
        Ok(pr.head_sha)
    }
}
