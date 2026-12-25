//! The arguments of `orchevia`.

use std::time::Duration;

use crate::login_start::BACKGROUND_ARG;

pub const HELP: &str = "\
Orchevia runs your workflows on this computer.

Usage:
  orchevia                          Open the app
  orchevia run <workflow>           Run a saved workflow, by name or id
  orchevia run --file <path>        Run a workflow file without importing it
  orchevia list                     List your workflows
  orchevia status <run id>          Show how a run is doing
  orchevia mcp                      Let another AI use the workflows that you switched
                                    on for it, in Settings, Apps. The other app starts
                                    this command, and you find what to enter there too

Options for run:
  --input <name>=<value>            Set an input of the workflow. Repeat it for more
  --wait                            Wait until the run ends (this is the default)
  --no-wait                         Only start it. Orchevia has to be open
  --timeout <minutes>               Cancel the run when it takes longer
  --json                            Print the result as JSON (also for list and status)
  --trust=<code>                    With --file: trust the version with this code, which
                                    Orchevia shows together with what the file does
  --trust                           With --file: trust whatever is in the file now

Other options:
  -h, --help                        Show this help
  -V, --version                     Show the version

Exit codes of run:
  0    The run succeeded
  1    The run failed or was cancelled
  2    The command line is wrong
  3    The run waits for you: open Orchevia, then Runs
  4    The run could not start
  124  The time from --timeout is over; the run was cancelled
  130  You pressed Ctrl+C. The open app continues its run; without the app
       the run was cancelled
";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Invocation {
    /// The app itself, with a window or in the background.
    Open,
    Help,
    Version,
    List {
        json: bool,
    },
    Status {
        run_id: String,
        json: bool,
    },
    Run(RunArgs),
    /// Another AI talks to it.
    Mcp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    /// A saved workflow's name or id.
    Saved(String),
    /// The path of a workflow file.
    File(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunArgs {
    pub source: Source,
    pub trust: Trust,
    /// In the order given; each name once.
    pub inputs: Vec<(String, String)>,
    pub wait: bool,
    pub timeout: Option<Duration>,
    pub json: bool,
}

/// Which content of a file may run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Trust {
    /// Only what the person trusted before.
    No,
    /// Whatever is in the file now.
    Current,
    /// The version with this code (see `FileRun::code`).
    Code(String),
}

impl Invocation {
    /// Whether a script reads the answer.
    pub fn json(&self) -> bool {
        match self {
            Self::List { json } | Self::Status { json, .. } => *json,
            Self::Run(args) => args.json,
            Self::Open | Self::Help | Self::Version | Self::Mcp => false,
        }
    }
}

/// How many arguments a desktop passes on its own at the start of `args`.
fn from_the_desktop(args: &[String]) -> usize {
    let Some(first) = args.first() else {
        return 0;
    };
    // macOS adds the process number to apps started from Finder.
    if first == BACKGROUND_ARG || first.starts_with("-psn_") {
        return 1;
    }
    // User defaults for one start, as `-AppleLanguages (nl)`, and what a
    // desktop session adds when it starts its apps again.
    let with_value = ["-Apple", "-NS", "--sm-client-id", "--sm-client-state-file"]
        .iter()
        .any(|known| first.starts_with(known));
    match with_value {
        true if first.contains('=') => 1,
        true => 2.min(args.len()),
        false => 0,
    }
}

/// A file or an address that a desktop hands over. It opens the app, as before
/// 1.1.0, and never runs anything.
fn is_path_or_address(word: &str) -> bool {
    std::path::Path::new(word).is_absolute()
        || word.split_once("://").is_some_and(|(scheme, _)| {
            scheme.starts_with(|c: char| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        })
}

/// Options and plain words, in any order.
struct Words<'a> {
    rest: std::slice::Iter<'a, String>,
    /// The value in `--name=value`.
    attached: Option<&'a str>,
}

impl<'a> Words<'a> {
    fn next(&mut self) -> Option<&'a str> {
        let word = self.rest.next()?.as_str();
        self.attached = None;
        if word.starts_with("--") {
            if let Some((name, value)) = word.split_once('=') {
                self.attached = Some(value);
                return Some(name);
            }
        }
        Some(word)
    }
    fn value(&mut self, option: &str) -> Result<&'a str, String> {
        self.attached
            .take()
            .or_else(|| self.rest.next().map(String::as_str))
            .ok_or_else(|| format!("{option} needs a value."))
    }
}

/// Read the arguments after the program name. The error is one short sentence.
pub fn parse(args: &[String]) -> Result<Invocation, String> {
    let mut args = args;
    loop {
        match from_the_desktop(args) {
            0 => break,
            skip => args = &args[skip..],
        }
    }
    let Some((command, rest)) = args.split_first() else {
        return Ok(Invocation::Open);
    };
    if is_path_or_address(command) {
        return Ok(Invocation::Open);
    }
    if rest.iter().any(|arg| arg == "--help" || arg == "-h") {
        return Ok(Invocation::Help);
    }
    let mut words = Words {
        rest: rest.iter(),
        attached: None,
    };
    let invocation = match command.as_str() {
        "help" | "--help" | "-h" => return Ok(Invocation::Help),
        "--version" | "-V" => Invocation::Version,
        "mcp" => Invocation::Mcp,
        "list" => Invocation::List {
            json: only_json(&mut words, None)?.1,
        },
        "status" => {
            let (run_id, json) = only_json(&mut words, Some("a run id"))?;
            Invocation::Status { run_id, json }
        }
        "run" => return run(&mut words).map(Invocation::Run),
        other if other.starts_with('-') => return Err(format!("Unknown option {other}.")),
        other => return Err(format!("Unknown command '{other}'.")),
    };
    match words.next() {
        Some(extra) => Err(format!("{command} does not take '{extra}'.")),
        None => Ok(invocation),
    }
}

/// At most one plain word, and `--json`.
fn only_json(words: &mut Words<'_>, wanted: Option<&str>) -> Result<(String, bool), String> {
    let mut found = None;
    let mut json = false;
    while let Some(word) = words.next() {
        match word {
            "--json" if words.attached.is_none() => json = true,
            other if other.starts_with('-') => return Err(format!("Unknown option {other}.")),
            other if wanted.is_some() && found.is_none() => found = Some(other.to_string()),
            other => return Err(format!("There is one word too many: '{other}'.")),
        }
    }
    match (wanted, found) {
        (Some(what), None) => Err(format!("Give {what}.")),
        (_, found) => Ok((found.unwrap_or_default(), json)),
    }
}

fn run(words: &mut Words<'_>) -> Result<RunArgs, String> {
    let mut workflow: Option<String> = None;
    let mut inputs: Vec<(String, String)> = Vec::new();
    let mut wait: Option<bool> = None;
    let mut file: Option<String> = None;
    let mut trust = Trust::No;
    let mut timeout = None;
    let mut json = false;
    while let Some(word) = words.next() {
        match word {
            "--input" => {
                let (name, value) = words
                    .value(word)?
                    .split_once('=')
                    .filter(|(name, _)| !name.trim().is_empty())
                    .ok_or("Write an input as --input name=value.")?;
                // Only an input for several files may come more than once.
                inputs.push((name.trim().to_string(), value.to_string()));
            }
            "--file" => {
                if file.replace(words.value(word)?.to_string()).is_some() {
                    return Err("Give one --file.".into());
                }
            }
            "--timeout" => {
                let minutes = words
                    .value(word)?
                    .parse::<f64>()
                    .ok()
                    .filter(|minutes| *minutes > 0.0 && *minutes <= 10_080.0)
                    .ok_or("--timeout takes minutes, at most 10080 (a week).")?;
                timeout = Some(Duration::from_secs_f64(minutes * 60.0));
            }
            "--trust" => {
                trust = match words.attached.map(str::trim) {
                    None => Trust::Current,
                    Some("") => return Err("--trust= needs the code of the file.".into()),
                    Some(code) => Trust::Code(code.to_string()),
                }
            }
            _ if words.attached.is_some() => return Err(format!("{word} takes no value.")),
            "--wait" | "--no-wait" => {
                if wait.replace(word == "--wait") == Some(word != "--wait") {
                    return Err("Use --wait or --no-wait, not both.".into());
                }
            }
            "--json" => json = true,
            other if other.starts_with('-') => return Err(format!("Unknown option {other}.")),
            other if workflow.is_none() => workflow = Some(other.to_string()),
            _ => return Err("Put a workflow name with spaces in quotes.".into()),
        }
    }
    let wait = wait.unwrap_or(true);
    if !wait && timeout.is_some() {
        return Err("--timeout needs --wait.".into());
    }
    if trust != Trust::No && file.is_none() {
        return Err("--trust needs --file.".into());
    }
    let source = match (workflow, file) {
        (Some(_), Some(_)) => return Err("Give a workflow or --file, not both.".into()),
        (Some(workflow), None) => Source::Saved(workflow),
        (None, Some(file)) => Source::File(file),
        (None, None) => return Err("Give the name or id of a workflow. See orchevia list.".into()),
    };
    Ok(RunArgs {
        source,
        trust,
        inputs,
        wait,
        timeout,
        json,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(line: &[&str]) -> Result<Invocation, String> {
        parse(&line.iter().map(|word| word.to_string()).collect::<Vec<_>>())
    }

    fn run(line: &[&str]) -> Result<RunArgs, String> {
        match read(&[&["run"], line].concat())? {
            Invocation::Run(args) => Ok(args),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn what_desktops_pass_still_opens_the_app() {
        for line in [
            vec![],
            vec!["--background"],
            vec!["-psn_0_774272"],
            vec!["-psn_0_774272", "--background"],
            vec!["-NSDocumentRevisionsDebugMode", "YES"],
            vec!["-AppleLanguages", "(nl)", "--background"],
            vec!["--sm-client-id", "10c0"],
            vec!["--sm-client-id=10c0"],
            vec![crate::process::test_support::full("/home/me/notes.json").as_str()],
            vec!["file:///home/me/notes.json", "run", "w"],
            vec!["orchevia://open", "--help"],
            vec![
                "--background",
                &crate::process::test_support::full("/home/me"),
            ],
        ] {
            assert_eq!(read(&line), Ok(Invocation::Open), "{line:?}");
        }
    }

    #[test]
    fn anything_unknown_is_an_error_and_never_a_window() {
        for (line, message) in [
            (vec!["--verison"], "Unknown option --verison."),
            (vec!["start"], "Unknown command 'start'."),
            (vec!["--background", "x"], "Unknown command 'x'."),
            (vec!["list", "x"], "There is one word too many: 'x'."),
            (vec!["list", "--all"], "Unknown option --all."),
            (vec!["--version", "x"], "--version does not take 'x'."),
            (vec!["mcp", "--port=80"], "mcp does not take '--port'."),
            (vec!["status"], "Give a run id."),
            (vec!["status", "a", "b"], "There is one word too many: 'b'."),
            (vec![""], "Unknown command ''."),
            (vec!["notes.json"], "Unknown command 'notes.json'."),
            (vec!["://x"], "Unknown command '://x'."),
        ] {
            assert_eq!(read(&line), Err(message.into()), "{line:?}");
        }
    }

    #[test]
    fn help_and_version_are_found_where_people_look() {
        for line in [
            vec!["--help"],
            vec!["-h"],
            vec!["help"],
            vec!["run", "--help"],
            vec!["status", "-h"],
        ] {
            assert_eq!(read(&line), Ok(Invocation::Help), "{line:?}");
        }
        assert_eq!(read(&["--version"]), Ok(Invocation::Version));
        assert_eq!(read(&["-V"]), Ok(Invocation::Version));
        assert_eq!(read(&["mcp"]), Ok(Invocation::Mcp));
        assert!(!Invocation::Mcp.json());
    }

    #[test]
    fn a_run_takes_its_options_in_any_order() {
        assert_eq!(
            run(&[
                "--input",
                "topic=a=b",
                "Weekly notes",
                "--json",
                "--input=empty=",
                "--timeout",
                "1.5",
            ]),
            Ok(RunArgs {
                source: Source::Saved("Weekly notes".into()),
                trust: Trust::No,
                inputs: vec![("topic".into(), "a=b".into()), ("empty".into(), "".into())],
                wait: true,
                timeout: Some(Duration::from_secs(90)),
                json: true,
            })
        );
        assert!(!run(&["w", "--no-wait"]).unwrap().wait);
        let file = run(&["--file", "a b.json", "--trust"]).unwrap();
        assert_eq!(
            (file.source, file.trust),
            (Source::File("a b.json".into()), Trust::Current)
        );
        assert_eq!(
            run(&["--trust=1f2e", "--file=a.json"]).unwrap().trust,
            Trust::Code("1f2e".into())
        );
        // A value may look like an option.
        assert_eq!(
            run(&["w", "--input", "--x=--y"]).unwrap().inputs,
            [("--x".to_string(), "--y".to_string())]
        );
    }

    #[test]
    fn a_wrong_run_says_what_to_change() {
        for (line, part) in [
            (vec![], "Give the name or id"),
            (vec!["Weekly", "notes"], "in quotes"),
            (vec!["w", "--input"], "--input needs a value"),
            (vec!["w", "--input", "topic"], "name=value"),
            (vec!["w", "--input", "=x"], "name=value"),
            (vec!["w", "--wait", "--no-wait"], "not both"),
            (vec!["w", "--no-wait", "--timeout", "5"], "needs --wait"),
            (vec!["w", "--trust"], "needs --file"),
            (vec!["--file", "a.json", "--trust="], "needs the code"),
            (vec!["w", "--file", "a.json"], "not both"),
            (vec!["--file"], "--file needs a value"),
            (vec!["w", "--timeout", "0"], "minutes"),
            (vec!["w", "--timeout", "NaN"], "minutes"),
            (vec!["w", "--timeout", "inf"], "minutes"),
            (vec!["w", "--json=1"], "takes no value"),
            (vec!["w", "--quiet"], "Unknown option --quiet"),
        ] {
            let error = run(&line).unwrap_err();
            assert!(error.contains(part), "{line:?}: {error}");
        }
    }
}
