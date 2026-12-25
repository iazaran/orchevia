//! What a push would send (v1.2.0).
//!
//! Git itself sees that a commit is there already, so the same push once more
//! changes nothing. It is only the same while it names the same commits: the
//! branch can have moved on since the try whose answer got lost. So a name for
//! everything that decides what is sent and where stays with the line in the
//! record, and only a push with the same name is done again.
//!
//! What is not known here for sure, such as an option of a newer Git, counts as
//! another push. Then the person is asked.

use crate::actions::digest;
use crate::process::is_cut;

/// How long Git may take to say what is there.
const PATIENCE_SECS: u64 = 10;

/// Options that change nothing about what is sent, or that throw nothing away.
const HARMLESS: &[&str] = &[
    "--verbose",
    "--quiet",
    "--progress",
    "--no-progress",
    "--porcelain",
    "--set-upstream",
    "--verify",
    "--no-verify",
    "--thin",
    "--no-thin",
    "--atomic",
    "--no-atomic",
    "--ipv4",
    "--ipv6",
    "--no-force-with-lease",
    "--no-follow-tags",
    "--no-tags",
];
/// Options that send more than the commits that are named.
const MORE: &[&str] = &["--all", "--branches", "--tags", "--follow-tags"];
/// The same as letters, which can stand together.
const LETTERS: &str = "vqun46";

/// A push as it is written, when it can be done again at all.
#[derive(Debug, PartialEq, Eq)]
struct Push<'a> {
    /// What stands before `push`, such as another folder.
    general: Vec<&'a str>,
    remote: Option<&'a str>,
    /// What is sent, and where to: `main`, `HEAD:refs/heads/x`.
    refs: Vec<&'a str>,
    /// Every branch and every tag matters.
    all: bool,
    /// So does what was fetched, as a pattern names that too.
    fetched: bool,
}

/// Where Git keeps what it fetched.
const FETCHED: &str = "refs/remotes/";

/// Read the arguments of Git. `None`: this is no push, it uses force or deletes
/// something, or it says something that is not known here.
fn read<'a>(args: &[&'a str]) -> Option<Push<'a>> {
    let mut push = Push {
        general: Vec::new(),
        remote: None,
        refs: Vec::new(),
        all: false,
        fetched: false,
    };
    let mut rest = args.iter().copied();
    loop {
        match rest.next()? {
            "push" => break,
            one @ ("-C" | "-c") => push.general.extend([one, rest.next()?]),
            one @ ("-P" | "--no-pager") => push.general.push(one),
            _ => return None,
        }
    }
    let mut places = Vec::new();
    let mut only_places = false;
    for arg in rest {
        if only_places || !arg.starts_with('-') || arg == "-" {
            places.push(arg);
        } else if arg == "--" {
            only_places = true;
        } else if MORE.contains(&arg) {
            push.all = true;
        } else if arg.starts_with("--") {
            HARMLESS.contains(&arg).then_some(())?;
        } else {
            let letters = arg.trim_start_matches('-');
            letters
                .chars()
                .all(|one| LETTERS.contains(one))
                .then_some(())?;
        }
    }
    let mut places = places.into_iter();
    push.remote = places.next();
    push.refs = places.collect();
    for one in &push.refs {
        let (from, _) = one.split_once(':').unwrap_or((one, ""));
        // By force, or nothing at all: that deletes.
        if from.is_empty() || from.starts_with(['+', '^', '-']) || *one == "tag" {
            return None;
        }
        if let Some((start, _)) = from.split_once('*') {
            push.all = true;
            push.fetched |= FETCHED.starts_with(start) || start.starts_with(FETCHED);
        }
    }
    Some(push)
}

/// What a push sends, as far as it can be compared with another one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Sends {
    /// A name for it: the same name is the same push.
    Known(String),
    /// Git has more branches and tags than Orchevia reads.
    TooMany,
}

/// Why such a push is not done again.
pub(super) const TOO_MANY: &str = "This project has too many branches and tags to compare, so nobody can tell whether the same push once more would send something new.";

impl Sends {
    /// Whether this surely is the push that had this name.
    pub fn is(&self, name: &str) -> bool {
        matches!(self, Self::Known(own) if own == name)
    }

    /// What the record keeps. Empty: it cannot be compared later.
    pub fn name(&self) -> &str {
        match self {
            Self::Known(name) => name,
            Self::TooMany => "",
        }
    }
}

/// What `git args` would send from this folder now. `None`: it is no push that
/// can be done again, or nobody can tell what it sends.
pub(super) fn sends(folder: &str, args: &[String]) -> Option<Sends> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let push = read(&args)?;
    let git = |args: &[&str]| {
        let args = [&push.general, args].concat();
        crate::git::git(folder, &args, PATIENCE_SECS).ok()
    };
    let settings = git(&["config", "--null", "--list"]).filter(|all| !is_cut(all))?;
    let settings: Vec<(&str, &str)> = (settings.split('\0'))
        .filter(|one| !one.is_empty())
        .map(|one| one.split_once('\n').unwrap_or((one, "true")))
        .collect();
    let says = |name: &str| {
        let last = settings.iter().rev().find(|(key, _)| *key == name);
        last.map_or("", |(_, value)| *value)
    };
    let is_no = |value: &str| {
        matches!(
            value.to_ascii_lowercase().as_str(),
            "" | "no" | "false" | "off" | "0" | "check"
        )
    };
    let mut of_remotes = settings
        .iter()
        .filter(|(key, _)| key.starts_with("remote."));
    // A branch can have any name, also one that reads like a no.
    if of_remotes
        .any(|(key, value)| key.ends_with(".push") || (key.ends_with(".mirror") && !is_no(value)))
        || says("push.default") == "matching"
        || !is_no(says("push.recursesubmodules"))
        || !is_no(says("submodule.recurse"))
    {
        return None;
    }

    // Where HEAD points to matters when the push does not name a branch.
    let own_branch =
        push.refs.is_empty() || push.refs.iter().any(|one| matches!(*one, "HEAD" | "@"));
    let upstream = matches!(says("push.default"), "upstream" | "tracking");
    let branch = if own_branch {
        git(&["rev-parse", "--symbolic-full-name", "HEAD"])?
    } else {
        String::new()
    };
    let branch = branch.trim();
    let about_branch = format!(
        "branch.{}.",
        branch.strip_prefix("refs/heads/").unwrap_or(branch)
    );
    let mut parts: Vec<String> = Vec::new();
    for (key, value) in &settings {
        let matters = ["remote.", "push.", "url."]
            .iter()
            .any(|start| key.starts_with(start))
            || (upstream && key.starts_with("branch."))
            || (own_branch && push.refs.is_empty() && key.starts_with(&about_branch));
        if matters {
            parts.extend([(*key).to_string(), (*value).to_string()]);
        }
    }
    parts.push(branch.to_string());
    let commit = |name: &str| {
        let found = git(&["rev-parse", "--verify", "--quiet", name])?;
        (!found.trim().is_empty()).then(|| found.trim().to_string())
    };
    if push.refs.is_empty() {
        parts.push(commit("HEAD")?);
    }
    for one in &push.refs {
        parts.push((*one).to_string());
        let from = one.split(':').next().unwrap_or(one);
        if !from.contains('*') {
            parts.push(commit(from)?);
        }
    }
    if push.all || !is_no(says("push.followtags")) {
        let all = git(&["for-each-ref", "--format=%(objectname) %(refname)"])?;
        // A new one can be in the part that is missing.
        if is_cut(&all) {
            return Some(Sends::TooMany);
        }
        // A push itself changes what counts as fetched, so that only matters
        // when it is sent.
        let is_sent = |line: &&str| {
            let name = line.split_once(' ').map_or("", |(_, name)| name);
            push.fetched || !name.starts_with(FETCHED)
        };
        parts.extend(all.lines().filter(is_sent).map(str::to_string));
    }
    parts.push(push.remote.unwrap_or("").to_string());
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    Some(Sends::Known(digest(&parts)))
}

/// Whether Git says of every branch and tag that the other side did not take
/// it. These words are the same in every language.
pub(super) fn all_refused(output: &str) -> bool {
    let mut lines = (output.lines())
        .map(str::trim_start)
        .filter(|line| line.contains(" -> "))
        .peekable();
    lines.peek().is_some()
        && lines
            .all(|line| line.starts_with("! [rejected]") || line.starts_with("! [remote rejected]"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_push_that_can_be_done_again_uses_no_force() {
        let read = |text: &str| read(&text.split(' ').collect::<Vec<_>>()).is_some();
        for fine in [
            "push",
            "push origin main",
            "push -u origin HEAD",
            "push -uv --no-verify origin main:refs/heads/x",
            "-C shop -c a.b=c push --tags origin",
            "--no-pager push -- origin main",
        ] {
            assert!(read(fine), "{fine}");
        }
        for other in [
            "push -f origin main",
            "push -uf origin main",
            "push -fu origin main",
            "push --force origin main",
            "push --force-with-lease origin main",
            "push --force-with-lease=main:abc origin main",
            "push --force-if-includes origin main",
            "push --forc origin main",
            "push --mirror origin",
            "push --prune origin",
            "push -d origin main",
            "push --delete origin main",
            "push origin +main",
            "push origin :main",
            "push origin :",
            "push origin main -f",
            "push --recurse-submodules=on-demand origin main",
            "push --something-new origin main",
            "--git-dir=x push origin main",
            "status",
            "",
        ] {
            assert!(!read(other), "{other}");
        }
    }

    /// The new tag comes after the part of the list that Orchevia reads.
    #[test]
    fn a_list_that_was_cut_off_names_no_push() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().to_str().unwrap();
        let git = |args: &[&str]| crate::git::git(folder, args, 60).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "me@example.com"]);
        git(&["config", "user.name", "Me"]);
        git(&["commit", "-q", "--allow-empty", "-m", "first"]);
        let args = |text: &str| text.split(' ').map(str::to_string).collect::<Vec<_>>();
        let all = args("push --tags origin");
        let few = sends(folder, &all).unwrap();
        assert!(few.is(few.name()) && !few.name().is_empty());
        git(&["tag", "aa"]);
        assert!(!sends(folder, &all).unwrap().is(few.name()));

        let head = git(&["rev-parse", "HEAD"]);
        let long = "b".repeat(200);
        let lines = (0..1200).map(|n| format!("{} refs/tags/{long}-{n:04}\n", head.trim()));
        std::fs::write(
            home.path().join(".git/packed-refs"),
            lines.collect::<String>(),
        )
        .unwrap();
        for _ in 0..2 {
            let many = sends(folder, &all).unwrap();
            assert_eq!(many, Sends::TooMany);
            assert!(!many.is(many.name()), "it is never surely the same");
            git(&["tag", "--force", "zz"]);
        }
        // One branch by its name can still be compared.
        let one = args("push origin main");
        let first = sends(folder, &one).unwrap();
        assert!(sends(folder, &one).unwrap().is(first.name()));
    }

    /// A new commit under any name that a push sends makes it another push.
    #[test]
    fn a_push_is_compared_with_everything_that_it_sends() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().to_str().unwrap();
        let git = |args: &[&str]| crate::git::git(folder, args, 60).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "me@example.com"]);
        git(&["config", "user.name", "Me"]);
        git(&["commit", "-q", "--allow-empty", "-m", "first"]);
        let first = git(&["rev-parse", "HEAD"]).trim().to_string();
        let tree = "HEAD^{tree}";
        let second = git(&["commit-tree", "-p", "HEAD", "-m", "second", tree]);
        let second = second.trim();
        let all = [
            "refs/heads/other",
            "refs/tags/v1",
            "refs/remotes/origin/main",
            "refs/notes/commits",
            "refs/stash",
            "refs/other/x",
        ];
        for name in all {
            git(&["update-ref", name, &first]);
        }
        let everything = &all[..];
        for (push, sent) in [
            ("push backup refs/*:refs/*", everything),
            ("push backup *:*", everything),
            ("push backup refs/r*:refs/r*", &all[2..3]),
            ("push backup refs/remotes/*:refs/heads/*", &all[2..3]),
            ("push backup refs/remotes/origin/*:refs/heads/*", &all[2..3]),
            (
                "push --tags backup refs/remotes/origin/main:refs/heads/x",
                &all[1..3],
            ),
            ("push backup refs/notes/*:refs/notes/*", &all[3..4]),
            ("push backup refs/heads/*:refs/heads/*", &all[..1]),
            ("push --all backup", &all[..1]),
            ("push --branches backup", &all[..1]),
            ("push --tags backup", &all[1..2]),
            ("push --follow-tags backup main", &all[1..2]),
        ] {
            let args: Vec<String> = push.split(' ').map(str::to_string).collect();
            let before = sends(folder, &args).unwrap();
            assert!(sends(folder, &args).unwrap().is(before.name()), "{push}");
            for name in sent {
                git(&["update-ref", name, second]);
                let now = sends(folder, &args);
                let same = now.is_some_and(|now| now.is(before.name()));
                assert!(!same, "{push} sends {name}");
                git(&["update-ref", name, &first]);
            }
        }
        // What was fetched is no news for a push that does not send it.
        let args = ["push", "--all", "backup"].map(str::to_string);
        let before = sends(folder, &args).unwrap();
        git(&["update-ref", "refs/remotes/origin/main", second]);
        assert!(sends(folder, &args).unwrap().is(before.name()));
    }

    /// What the settings of a project send besides cannot be compared, also when
    /// a branch has a name that reads like a no.
    #[test]
    fn a_push_with_settings_of_its_own_is_not_done_again() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().to_str().unwrap();
        let git = |args: &[&str]| crate::git::git(folder, args, 60).unwrap();
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "me@example.com"]);
        git(&["config", "user.name", "Me"]);
        git(&["commit", "-q", "--allow-empty", "-m", "first"]);
        let args = ["push", "origin"].map(str::to_string);
        for (setting, value, is_free) in [
            ("remote.origin.push", "refs/*:refs/*", false),
            ("remote.origin.push", "no", false),
            ("remote.origin.push", "off", false),
            ("remote.origin.mirror", "true", false),
            ("remote.origin.mirror", "false", true),
            ("push.default", "matching", false),
        ] {
            assert!(sends(folder, &args).is_some());
            git(&["config", setting, value]);
            assert_eq!(sends(folder, &args).is_some(), is_free, "{setting} {value}");
            git(&["config", "--unset", setting]);
        }
        // Each tag that a commit has goes along, so all of them count.
        git(&["config", "push.followTags", "true"]);
        let before = sends(folder, &args).unwrap();
        git(&["tag", "-a", "-m", "One", "v1"]);
        assert!(!sends(folder, &args).unwrap().is(before.name()));
    }

    #[test]
    fn only_a_clear_no_for_everything_counts() {
        let no = "To there.git\n ! [rejected]        main -> main (fetch first)\n";
        assert!(all_refused(no));
        assert!(all_refused(
            " ! [remote rejected] main -> main (hook declined)"
        ));
        let other = format!("{no}   1234567..89abcde  x -> x\n");
        assert!(!all_refused(&other));
        assert!(!all_refused(
            " ! [remote failure] main -> main (failed to report)"
        ));
        assert!(!all_refused("fatal: the remote end hung up unexpectedly"));
        assert!(!all_refused(""));
    }
}
