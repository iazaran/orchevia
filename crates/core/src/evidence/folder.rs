//! What the files of a repository were when a check ran on them, so that a
//! later look can tell whether the check still stands for what is there.
//!
//! Kept is the commit and a fingerprint of each file that was not as in this
//! commit. A commit that the run makes afterwards from the very same files
//! changes nothing, and any other change is found by name.

use crate::exact::fingerprint;
use crate::git::git;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// Where a row of the run keeps it.
pub(crate) const KEY: &str = "workFolder";
/// The files that differ from the commit, at most.
const MOST: usize = 100;
/// All of them together, in bytes. A check never waits long for this.
const MOST_READ: u64 = 64 * 1024 * 1024;
const PATIENCE: u64 = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct State {
    pub folder: String,
    pub commit: String,
    /// By name in the repository. Empty for one that is gone.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub files: BTreeMap<String, String>,
}

/// The folder before a check and, when the check left something, after it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Tested {
    pub before: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<State>,
}

/// How the folder is now, compared with then.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Now {
    Same {
        /// The commit that holds exactly these files now.
        commit: Option<String>,
    },
    Changed {
        files: Vec<String>,
        commit: String,
    },
    /// The folder or its commit is not there any more.
    Unknown,
}

fn names(root: &str, args: &[&str]) -> Option<BTreeSet<String>> {
    let out = git(root, args, PATIENCE).ok()?;
    Some(
        out.split('\0')
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .collect(),
    )
}

/// What differs from a commit, also files that Git does not follow yet.
fn differing(root: &str, commit: &str) -> Option<BTreeSet<String>> {
    let mut all = names(
        root,
        &["diff", "--name-only", "--no-renames", "-z", commit, "--"],
    )?;
    let new = ["ls-files", "--others", "--exclude-standard", "-z"];
    all.extend(names(root, &new)?);
    Some(all)
}

/// `None` outside a repository, before its first commit, and when too much
/// differs to keep.
pub(crate) fn state_of(dir: &str) -> Option<State> {
    if !crate::git::inside_repository(Path::new(dir)) {
        return None;
    }
    let root = crate::git::discover_root(dir)?;
    let commit = crate::git::head_sha(&root).ok()?;
    let differing = differing(&root, &commit)?;
    let size =
        |name: &String| std::fs::metadata(Path::new(&root).join(name)).map_or(0, |meta| meta.len());
    if differing.len() > MOST || differing.iter().map(size).sum::<u64>() > MOST_READ {
        return None;
    }
    let files = differing
        .into_iter()
        .map(|name| {
            let version = fingerprint(&Path::new(&root).join(&name));
            (name, version)
        })
        .collect();
    Some(State {
        folder: root,
        commit,
        files,
    })
}

pub(crate) fn compare(tested: &Tested) -> Now {
    let then = &tested.before;
    if !crate::paths::is_folder(&then.folder) {
        return Now::Unknown;
    }
    let Some((commit, now)) = crate::git::head_sha(&then.folder)
        .ok()
        .zip(differing(&then.folder, &then.commit))
    else {
        return Now::Unknown;
    };
    let after = (tested.after.as_ref()).filter(|after| after.commit == then.commit);
    let names: BTreeSet<&String> = (now.iter())
        .chain(then.files.keys())
        .chain(after.into_iter().flat_map(|after| after.files.keys()))
        .collect();
    // As in the commit of then, or what it holds.
    let here: Vec<(&String, Option<String>)> = (names.into_iter())
        .map(|name| {
            let is_other = now.contains(name);
            (
                name,
                is_other.then(|| fingerprint(&Path::new(&then.folder).join(name))),
            )
        })
        .collect();
    let others = |state: &State| -> Vec<String> {
        (here.iter())
            .filter(|(name, here)| here.as_ref() != state.files.get(*name))
            .map(|(name, _)| (*name).clone())
            .collect()
    };
    // Everything as before the check, or everything as it left it. A part of
    // both was never tested together.
    let mut files = others(then);
    if let Some(after) = after {
        let left = others(after);
        if left.len() <= files.len() {
            files = left;
        }
    }
    if !files.is_empty() {
        return Now::Changed { files, commit };
    }
    let clean = names_differ(&then.folder).is_some_and(|names| names.is_empty());
    Now::Same {
        commit: clean.then_some(commit),
    }
}

fn names_differ(root: &str) -> Option<BTreeSet<String>> {
    differing(root, "HEAD")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap().to_string();
        let run = |args: &[&str]| git(&root, args, 10).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "a@example.com"]);
        run(&["config", "user.name", "A"]);
        std::fs::write(dir.path().join("a.txt"), "one").unwrap();
        std::fs::write(dir.path().join("b.txt"), "b").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "first"]);
        let root = crate::git::discover_root(&root).unwrap();
        (dir, root)
    }

    fn write(root: &str, name: &str, text: &str) {
        std::fs::write(Path::new(root).join(name), text).unwrap();
    }

    fn changed(now: &Now) -> Vec<&str> {
        match now {
            Now::Changed { files, .. } => files.iter().map(String::as_str).collect(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_commit_of_the_tested_files_changes_nothing() {
        let (_dir, root) = repo();
        write(&root, "a.txt", "two");
        write(&root, "new.txt", "new");
        let before = state_of(&root).unwrap();
        assert_eq!(before.files.len(), 2);
        let tested = Tested {
            before,
            after: None,
        };
        assert_eq!(compare(&tested), Now::Same { commit: None });
        git(&root, &["add", "."], 10).unwrap();
        git(&root, &["commit", "-qm", "second"], 10).unwrap();
        let head = crate::git::head_sha(&root).unwrap();
        assert_ne!(head, tested.before.commit);
        assert_eq!(compare(&tested), Now::Same { commit: Some(head) });
    }

    #[test]
    fn a_later_change_is_named() {
        let (_dir, root) = repo();
        write(&root, "a.txt", "two");
        let tested = Tested {
            before: state_of(&root).unwrap(),
            after: None,
        };
        write(&root, "a.txt", "three");
        write(&root, "b.txt", "changed");
        assert_eq!(changed(&compare(&tested)), ["a.txt", "b.txt"]);
        // Back to what was tested, and what was not is as in the commit.
        write(&root, "a.txt", "two");
        git(&root, &["checkout", "-q", "b.txt"], 10).unwrap();
        assert_eq!(compare(&tested), Now::Same { commit: None });
        // Taking the tested change back is a change too.
        git(&root, &["checkout", "-q", "a.txt"], 10).unwrap();
        assert_eq!(changed(&compare(&tested)), ["a.txt"]);
    }

    #[test]
    fn what_the_check_itself_leaves_is_no_change() {
        let (_dir, root) = repo();
        let before = state_of(&root).unwrap();
        write(&root, "coverage.txt", "90");
        let tested = Tested {
            before,
            after: state_of(&root),
        };
        assert_eq!(compare(&tested), Now::Same { commit: None });
        write(&root, "coverage.txt", "80");
        assert_eq!(changed(&compare(&tested)), ["coverage.txt"]);
    }

    /// Files from before the check beside files from after it were never tested
    /// together.
    #[test]
    fn a_mix_of_before_and_after_is_a_change() {
        let (_dir, root) = repo();
        let before = state_of(&root).unwrap();
        write(&root, "a.txt", "made anew");
        write(&root, "b.txt", "made anew");
        let tested = Tested {
            before,
            after: state_of(&root),
        };
        assert_eq!(compare(&tested), Now::Same { commit: None });
        write(&root, "a.txt", "one");
        assert_eq!(changed(&compare(&tested)), ["a.txt"]);
        write(&root, "b.txt", "b");
        assert!(matches!(compare(&tested), Now::Same { .. }));
        // Nearer to how it was before: the other one is named.
        write(&root, "b.txt", "else");
        assert_eq!(changed(&compare(&tested)), ["b.txt"]);
    }

    #[test]
    fn a_folder_without_git_or_that_is_gone_tells_nothing() {
        let (dir, root) = repo();
        let tested = Tested {
            before: state_of(&root).unwrap(),
            after: None,
        };
        drop(dir);
        assert_eq!(compare(&tested), Now::Unknown);
        let plain = tempfile::tempdir().unwrap();
        assert_eq!(state_of(plain.path().to_str().unwrap()), None);
    }
}
