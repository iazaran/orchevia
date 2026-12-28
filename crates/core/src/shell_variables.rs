//! The variables of the computer that a script needs (v1.3.0).
//!
//! `bash -c` gets them from the process of Orchevia. Without one, the step
//! fails in the middle of its work, so this finds the names before. It asks
//! only whether a variable is there. A value never leaves [`is_set`].
//!
//! A missing hint is better than a wrong one. Nothing is said about a name that
//! the script may set itself or can do without, nor about any name of a script
//! that reads other files into itself or that this cannot follow.

use crate::workflow::{NodeConfig, NodeKind, Workflow};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variable {
    pub name: String,
    /// `${NAME:?}` also stops with an empty one.
    may_be_empty: bool,
}

/// A script that is longer or deeper than this is not read.
const LONGEST: usize = 200_000;
const DEEPEST: usize = 40;

/// The shell sets these itself, or every session of a computer has them.
const ALWAYS_THERE: &[&str] = &[
    "COLUMNS",
    "COMP_LINE",
    "COMP_POINT",
    "COPROC",
    "DIRSTACK",
    "EPOCHREALTIME",
    "EPOCHSECONDS",
    "EUID",
    "FUNCNAME",
    "GROUPS",
    "HOME",
    "HOSTNAME",
    "HOSTTYPE",
    "IFS",
    "LANG",
    "LINENO",
    "LINES",
    "LOGNAME",
    "MACHTYPE",
    "MAPFILE",
    "OLDPWD",
    "OPTARG",
    "OPTERR",
    "OPTIND",
    "OSTYPE",
    "PATH",
    "PIPESTATUS",
    "PPID",
    "PS4",
    "PWD",
    "RANDOM",
    "REPLY",
    "SECONDS",
    "SHELL",
    "SHELLOPTS",
    "SHLVL",
    "SRANDOM",
    "TERM",
    "TMPDIR",
    "UID",
    "USER",
];

/// The variables without which this step cannot work.
pub fn needed(config: &NodeConfig) -> Vec<Variable> {
    let program = config.executable.as_deref().unwrap_or("").trim();
    let program = program.rsplit(['/', '\\']).next().unwrap_or(program);
    // zsh reads a file of the person first, which can set anything.
    if !matches!(program.trim_end_matches(".exe"), "bash" | "sh" | "dash") {
        return Vec::new();
    }
    script_of(&config.args)
        .and_then(|(script, strict)| read(script, strict))
        .unwrap_or_default()
}

/// The names of those that are not there.
pub fn missing(config: &NodeConfig) -> Vec<String> {
    // The shell reads the file in it before the script.
    if std::env::var_os("BASH_ENV").is_some() {
        return Vec::new();
    }
    let missing = needed(config).into_iter().filter(|one| !is_set(one));
    missing.map(|one| one.name).collect()
}

/// The step inherits what this process has.
fn is_set(variable: &Variable) -> bool {
    std::env::var_os(&variable.name).is_some_and(|value| variable.may_be_empty || !value.is_empty())
}

pub fn problem(name: &str) -> String {
    format!("A script needs the environment variable “{name}”, and Orchevia does not see it.")
}

/// An app that is opened from a menu does not read what a terminal reads. The
/// same ways as `mcpEnvSnippet` in `src/lib/integrations.ts`.
pub fn fix(name: &str) -> String {
    how_to_set(name, std::env::consts::OS)
}

fn how_to_set(name: &str, system: &str) -> String {
    match system {
        "windows" => format!(
            "Run setx {name} \"…\" with its value in PowerShell, then quit Orchevia and open it again."
        ),
        "macos" => format!(
            "Run launchctl setenv {name} \"…\" with its value in Terminal, then quit Orchevia and open it again. Do this again after each restart of the Mac."
        ),
        _ => format!(
            "Add the line export {name}=\"…\" with its value to the file ~/.profile, then sign out of your computer and in again."
        ),
    }
}

/// What a new workflow still needs, with one line for each variable.
pub fn setup_lines(workflow: &Workflow) -> Vec<String> {
    lines(workflow, missing)
}

fn lines(workflow: &Workflow, missing: impl Fn(&NodeConfig) -> Vec<String>) -> Vec<String> {
    let mut steps: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for node in &workflow.nodes {
        if node.kind == NodeKind::Command {
            let label = node.label.as_deref().unwrap_or(&node.id);
            for name in missing(&node.config) {
                steps.entry(name).or_default().push(label);
            }
        }
    }
    let mut lines = Vec::new();
    for (name, labels) in steps {
        if name == "JIRA_BASE_URL" || name == "JIRA_EMAIL" {
            for label in &labels {
                lines.push(format!(
                    "{label} uses {name}, which differs from the Jira MCP guide (JIRA_URL and JIRA_USERNAME). Replace this shell step with your configured Jira MCP tool or edit its variables before Run.",
                ));
            }
        }
        let labels = labels.join(", ");
        lines.push(format!("{labels}: {} {}", problem(&name), fix(&name)));
    }
    lines
}

/// The text after `-c`, and whether a name without a value stops it.
fn script_of(args: &[String]) -> Option<(&str, bool)> {
    let mut strict = false;
    let mut is_text = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if matches!(arg.as_str(), "--norc" | "--noprofile" | "--posix") {
            continue;
        }
        let Some(letters) = arg.strip_prefix('-') else {
            return is_text.then_some((arg.as_str(), strict));
        };
        // A shell for a person reads files of its own first.
        if letters.is_empty() || letters.contains(['-', 'l', 'i']) {
            return None;
        }
        is_text |= letters.contains('c');
        strict |= letters.contains('u');
        if letters.contains(['o', 'O']) {
            strict |= args.next()? == "nounset";
        }
    }
    None
}

/// How a script uses a name.
#[derive(Debug, Default)]
struct Used {
    /// Read as it is, at a place where a name without a value stops the script.
    strict: bool,
    /// `${NAME?}` or `${NAME:?}`.
    must: bool,
    not_empty: bool,
    /// It has another value for when it is not there, or asks whether it is.
    optional: bool,
}

/// Stands in the text of the commands where a value comes in.
const VALUE: char = '\u{2}';
/// Stands for text in quotes.
const TEXT: char = '\u{1}';

fn is_name(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// The program of a command and what follows it.
fn words_of(command: &str) -> (&str, Vec<&str>) {
    let mut words = command.split_whitespace().skip_while(|word| {
        matches!(
            *word,
            "if" | "then"
                | "else"
                | "elif"
                | "do"
                | "while"
                | "until"
                | "!"
                | "time"
                | "builtin"
                | "command"
        )
    });
    (words.next().unwrap_or(""), words.collect())
}

/// What `set -u`, `set +o nounset` and the like say, or `None`.
fn says_strict(command: &str) -> Option<bool> {
    let ("set", words) = words_of(command) else {
        return None;
    };
    let mut said = None;
    for (at, word) in words.iter().enumerate() {
        let on = word.starts_with('-');
        let letters = word.strip_prefix(['-', '+']).unwrap_or("");
        let named = letters.ends_with('o') && words.get(at + 1) == Some(&"nounset");
        if letters.contains('u') || named {
            said = Some(on);
        }
    }
    said
}

/// `None` when it cannot be followed.
fn read(script: &str, strict: bool) -> Option<Vec<Variable>> {
    if script.len() > LONGEST {
        return None;
    }
    let mut reader = Reader {
        text: script.chars().collect(),
        strict,
        ..Reader::default()
    };
    reader.commands(None)?;
    let mut parts = std::mem::take(&mut reader.parts);
    parts.push(std::mem::take(&mut reader.code));

    let mut own: HashSet<&str> = HashSet::new();
    for part in &parts {
        own.extend(part.split(|c| !is_name(c)));
        for command in part.split([';', '|', '&', '\n', '(', ')', '{', '}']) {
            let (first, words) = words_of(command);
            let adds = match first {
                "." | "source" | "eval" => return None,
                "export" | "declare" | "typeset" | "readonly" | "local" | "read" => true,
                "printf" => words.contains(&"-v"),
                _ => false,
            };
            // `export "$line"` can set any name.
            if adds
                && words
                    .iter()
                    .any(|one| one.trim_start_matches('"').starts_with(VALUE))
            {
                return None;
            }
        }
    }
    // `export "NAME=$value"`
    for (at, _) in reader.quoted.match_indices('=') {
        let before = reader.quoted[..at].trim_end_matches('+');
        own.extend(before.rsplit(|c| !is_name(c)).next());
    }
    let found = reader.used.iter().filter(|(name, used)| {
        let large = !name.contains(|c: char| c.is_ascii_lowercase());
        !used.optional
            && (used.must || (used.strict && large))
            && !own.contains(name.as_str())
            && !ALWAYS_THERE.contains(&name.as_str())
            && !name.starts_with("BASH")
            && !name.starts_with("ORCHEVIA_")
    });
    let variable = |(name, used): (&String, &Used)| Variable {
        name: name.clone(),
        may_be_empty: !used.not_empty,
    };
    Some(found.map(variable).collect())
}

/// Tells the text of commands from quotes, remarks and values.
#[derive(Default)]
struct Reader {
    text: Vec<char>,
    at: usize,
    depth: usize,
    /// In the other value of `${NAME:-…}`, which may never be read.
    aside: usize,
    /// The commands without what is in quotes and remarks.
    code: String,
    /// Whether a name without a value stops the script here, up to where in
    /// `code` that is known, and what it was before each open `(`.
    strict: bool,
    known: usize,
    outer: Vec<bool>,
    /// The same of finished `$(…)`.
    parts: Vec<String>,
    quoted: String,
    used: BTreeMap<String, Used>,
    /// The end words of texts that begin on the next line.
    here: Vec<Here>,
}

struct Here {
    end: String,
    tabs: bool,
    plain: bool,
}

impl Reader {
    fn next(&self) -> Option<char> {
        self.text.get(self.at).copied()
    }

    fn is(&self, what: &str) -> bool {
        let there = self.text.get(self.at..).unwrap_or_default();
        what.chars()
            .enumerate()
            .all(|(at, c)| there.get(at) == Some(&c))
    }

    fn name(&mut self) -> String {
        let from = self.at;
        while self.next().is_some_and(is_name) {
            self.at += 1;
        }
        self.text[from..self.at].iter().collect()
    }

    /// The next part, one level deeper.
    fn deeper(&mut self, read: impl FnOnce(&mut Self) -> Option<()>) -> Option<()> {
        self.depth += 1;
        if self.depth > DEEPEST {
            return None;
        }
        read(self)?;
        self.depth -= 1;
        Some(())
    }

    /// The commands of `$(…)` and of backticks. What they set ends with them.
    fn inner(&mut self, end: char) -> Option<()> {
        let strict = self.is_strict();
        let code = std::mem::take(&mut self.code);
        let known = std::mem::take(&mut self.known);
        let outer = std::mem::take(&mut self.outer);
        self.deeper(|reader| reader.commands(Some(end)))?;
        let inner = std::mem::replace(&mut self.code, code);
        self.parts.push(inner);
        (self.strict, self.known, self.outer) = (strict, known, outer);
        Some(())
    }

    /// After all commands that ended before this place.
    fn is_strict(&mut self) -> bool {
        let new = &self.code[self.known..];
        let mut from = 0;
        for (at, c) in new.char_indices() {
            if !";|&\n(){}".contains(c) {
                continue;
            }
            self.strict = says_strict(&new[from..at]).unwrap_or(self.strict);
            match c {
                '(' => self.outer.push(self.strict),
                ')' => self.strict = self.outer.pop().unwrap_or(self.strict),
                _ => {}
            }
            from = at + c.len_utf8();
        }
        self.known += from;
        self.strict
    }

    fn commands(&mut self, end: Option<char>) -> Option<()> {
        let mut open = 0;
        loop {
            let Some(c) = self.next() else {
                return (end.is_none() && self.here.is_empty()).then_some(());
            };
            if end == Some(c) && open == 0 {
                self.at += 1;
                return Some(());
            }
            let fresh = self.code.chars().next_back();
            let fresh = fresh.is_none_or(|c| c.is_whitespace() || ";|&()".contains(c));
            match c {
                '\\' => {
                    if self.text.get(self.at + 1) != Some(&'\n') {
                        self.code.push(TEXT);
                    }
                    self.at += 2;
                }
                '\'' => {
                    self.at += 1;
                    self.literal(false)?;
                    self.code.push(TEXT);
                }
                '"' => {
                    self.at += 1;
                    self.code.push('"');
                    self.deeper(|reader| reader.words(Some('"')))?;
                    self.code.push('"');
                }
                '#' if fresh => {
                    while self.next().is_some_and(|c| c != '\n') {
                        self.at += 1;
                    }
                }
                '`' => {
                    self.at += 1;
                    self.inner('`')?;
                    self.code.push(VALUE);
                }
                '$' if self.is("$'") => {
                    self.at += 2;
                    self.literal(true)?;
                    self.code.push(TEXT);
                }
                '$' => self.value(false)?,
                '(' if self.is("((") => {
                    self.at += 2;
                    self.deeper(Self::sum)?;
                }
                '<' if self.is("<<<") => self.at += 3,
                '<' if self.is("<<") => {
                    self.at += 2;
                    self.end_word()?;
                }
                '\n' => {
                    self.at += 1;
                    self.code.push('\n');
                    self.longer_texts()?;
                }
                _ => {
                    match c {
                        '(' => open += 1,
                        ')' if open > 0 => open -= 1,
                        // The `a)` of a choice looks like the end of `$(…)`.
                        'c' if end.is_some() && fresh && self.is("case") => return None,
                        _ => {}
                    }
                    self.code.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// Up to the next `'`.
    fn literal(&mut self, escapes: bool) -> Option<()> {
        loop {
            let c = self.next()?;
            self.at += if escapes && c == '\\' { 2 } else { 1 };
            if c == '\'' {
                return Some(());
            }
        }
    }

    /// A text with values in it: between `"`, or after `<<EOF`.
    fn words(&mut self, end: Option<char>) -> Option<()> {
        loop {
            let Some(c) = self.next() else {
                return end.is_none().then_some(());
            };
            if end == Some(c) {
                self.at += 1;
                self.quoted.push('\n');
                return Some(());
            }
            match c {
                '\\' => self.at += 2,
                '`' => {
                    self.at += 1;
                    self.inner('`')?;
                    self.code.push(VALUE);
                }
                '$' => self.value(true)?,
                _ => {
                    self.quoted.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// Up to `))`. The names in there can get a value.
    fn sum(&mut self) -> Option<()> {
        let mut open = 0;
        loop {
            match self.next()? {
                ')' if open == 0 => {
                    let ends = self.is("))");
                    self.at += 2;
                    return ends.then_some(());
                }
                '$' => self.value(false)?,
                '\'' | '"' | '`' | '\\' => return None,
                c => {
                    match c {
                        '(' => open += 1,
                        ')' => open -= 1,
                        _ => {}
                    }
                    self.code.push(c);
                    self.at += 1;
                }
            }
        }
    }

    /// At a `$`.
    fn value(&mut self, in_quotes: bool) -> Option<()> {
        self.at += 1;
        match self.next() {
            Some('(') if self.is("((") => {
                self.at += 2;
                self.deeper(Self::sum)?;
            }
            Some('(') => {
                self.at += 1;
                self.inner(')')?;
            }
            Some('{') => {
                self.at += 1;
                self.deeper(|reader| reader.braces(in_quotes))?;
            }
            Some(c) if c == '_' || c.is_ascii_alphabetic() => {
                let name = self.name();
                let strict = self.is_strict();
                self.uses(name, |used| used.strict |= strict);
            }
            // `$#`, `$1`
            Some(c) if c.is_ascii_digit() || "#?!$*@-".contains(c) => self.at += 1,
            _ => return Some(()),
        }
        self.code.push(VALUE);
        Some(())
    }

    /// After `${`.
    fn braces(&mut self, in_quotes: bool) -> Option<()> {
        if self.is("#") && !self.is("#}") {
            self.at += 1;
        }
        let name = self.name();
        let full = self.is(":");
        let sign = self.text.get(self.at + usize::from(full)).copied()?;
        let default = "-=+".contains(sign);
        let must = sign == '?';
        if !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) {
            // The parts of a list are never a variable of the computer.
            if self.is("[") || default {
                self.used.entry(name).or_default().optional = true;
            } else {
                let strict = self.is_strict();
                self.uses(name, |used| {
                    used.strict |= strict && !must;
                    used.must |= must;
                    used.not_empty |= must && full;
                });
            }
        }
        self.aside += 1;
        loop {
            match self.next()? {
                '}' => {
                    self.at += 1;
                    self.aside -= 1;
                    return Some(());
                }
                '\\' => self.at += 2,
                '\'' if !in_quotes => {
                    self.at += 1;
                    self.literal(false)?;
                }
                '"' => {
                    self.at += 1;
                    self.deeper(|reader| reader.words(Some('"')))?;
                }
                '`' => {
                    self.at += 1;
                    self.inner('`')?;
                }
                '$' => self.value(in_quotes)?,
                _ => self.at += 1,
            }
        }
    }

    fn uses(&mut self, name: String, how: impl FnOnce(&mut Used)) {
        if self.aside > 0 {
            return;
        }
        // `NAME="${NAME:?}"` gives it no other value.
        let before = self.code.strip_suffix('"').unwrap_or(&self.code);
        let before = before
            .strip_suffix('=')
            .and_then(|one| one.strip_suffix(&*name));
        if let Some(before) = before.filter(|one| !one.ends_with(is_name)) {
            self.code.truncate(before.len());
            self.code.push(TEXT);
        }
        how(self.used.entry(name).or_default());
    }

    /// The word after `<<`.
    fn end_word(&mut self) -> Option<()> {
        let tabs = self.is("-");
        self.at += usize::from(tabs);
        while self.is(" ") || self.is("\t") {
            self.at += 1;
        }
        let mut end = String::new();
        let mut plain = false;
        while let Some(c) = self.next() {
            match c {
                '\'' | '"' => {
                    plain = true;
                    self.at += 1;
                    while self.next()? != c {
                        end.push(self.next()?);
                        self.at += 1;
                    }
                }
                '\\' => plain = true,
                _ if c.is_whitespace() || ";|&()<>".contains(c) => break,
                _ => end.push(c),
            }
            self.at += 1;
        }
        self.here.push(Here { end, tabs, plain });
        Some(())
    }

    /// The texts that `<<` promised, at the start of a line.
    fn longer_texts(&mut self) -> Option<()> {
        for Here { end, tabs, plain } in std::mem::take(&mut self.here) {
            let mut text: Vec<char> = Vec::new();
            loop {
                self.next()?;
                let rest = &self.text[self.at..];
                let line = rest.iter().position(|c| *c == '\n').unwrap_or(rest.len());
                let own: String = rest[..line].iter().collect();
                let own = own.strip_suffix('\r').unwrap_or(&own);
                let own = if tabs {
                    own.trim_start_matches('\t')
                } else {
                    own
                };
                self.at = (self.at + line + 1).min(self.text.len());
                if own == end {
                    break;
                }
                text.extend(own.chars());
                text.push('\n');
            }
            if !plain {
                let after = std::mem::replace(&mut self.text, text);
                let at = std::mem::take(&mut self.at);
                self.deeper(|reader| reader.words(None))?;
                self.text = after;
                self.at = at;
            }
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn names(executable: &str, args: &[&str]) -> Vec<String> {
        let config: NodeConfig =
            serde_json::from_value(json!({"executable": executable, "args": args})).unwrap();
        needed(&config).into_iter().map(|one| one.name).collect()
    }

    fn of(script: &str) -> Vec<String> {
        names("bash", &["-c", script])
    }

    #[test]
    fn a_name_that_a_script_asks_for_is_needed() {
        for script in [
            ": \"${SHOP_URL:?Set SHOP_URL}\"",
            ": ${SHOP_URL:?\"it's not there\"}",
            "echo \"${SHOP_URL?it's not there}\"",
            "set -u\ncurl $SHOP_URL",
            "set -euo pipefail; curl \"$SHOP_URL/a\"",
            "set -o nounset\ncurl \"${SHOP_URL%/}/a\"",
            "set -eu\nSHOP_URL=\"${SHOP_URL%/}\"\nexport SHOP_URL=$SHOP_URL; curl \"$SHOP_URL\"",
            "set -u\nx=\"$(curl \"$(echo \"$SHOP_URL\")\")\"",
            "set -u\nx=`curl $SHOP_URL`",
            "set -u\ncat <<EOF | jq .\n  it's $SHOP_URL\nEOF",
            "set -u\n# SHOP_URL=1\necho 'SHOP_URL=1' ${#SHOP_URL}",
            "set -u\ncase $1 in\n  a) echo \"$SHOP_URL\" ;;\nesac",
            "set -u\nfor n in 1 2; do echo $((n << 2)) \"$SHOP_URL\"; done",
            "set -u; echo \"$SHOP_URL\"; set +u; echo $SHOP_KEY",
            "echo $SHOP_KEY; set -o nounset; (set +u; echo $SHOP_KEY); echo $SHOP_URL",
            "x=$(set -u; echo $SHOP_URL); echo $SHOP_KEY",
        ] {
            assert_eq!(of(script), ["SHOP_URL"], "{script}");
        }
        assert_eq!(names("/bin/sh", &["-euc", "echo $A_KEY"]), ["A_KEY"]);
        assert_eq!(
            names(
                "bash",
                &["--norc", "-o", "nounset", "-c", "echo $A_KEY $B_KEY"]
            ),
            ["A_KEY", "B_KEY"]
        );
    }

    #[test]
    fn a_name_that_the_script_sets_or_does_not_need_is_not() {
        for script in [
            "echo $SHOP_URL",
            "set -u; set +u; echo $SHOP_URL",
            "echo \"$SHOP_URL\"; set -u",
            "(set -u; ls); echo $SHOP_URL",
            "set -u\necho ${SHOP_URL:-x} $SHOP_URL",
            "set -u\necho ${SHOP_URL-x} ${SHOP_KEY:=y} ${SHOP_NAME:+z}",
            "[ -n \"${SHOP_URL:-}\" ] && echo ${SHOP_URL:?}",
            "set -u\necho ${A:-${SHOP_URL:?}}",
            "set -u\nSHOP_URL=$(cat url)\necho $SHOP_URL",
            "set -u\nshow() { echo $SHOP_URL; }\nSHOP_URL=a; show",
            "set -u\nread -r SHOP_URL <url; echo $SHOP_URL",
            "set -u\nfor SHOP_URL in a b; do echo $SHOP_URL; done",
            "set -u\nexport \"SHOP_URL=$1\"; echo $SHOP_URL",
            "set -u\nmapfile -t SHOPS <a; echo ${SHOPS[0]} $SHOPS",
            "set -u\nprintf -v SHOP_URL a; echo $SHOP_URL",
            "set -u\n((COUNT = 1)); echo $COUNT $((COUNT + 1))",
            "set -u\necho '$SHOP_URL' \\$SHOP_URL $'\\'$SHOP_URL' # $SHOP_URL",
            "set -u\ncat <<'EOF'\n$SHOP_URL\nEOF",
            "set -u\necho $HOME $PATH $RANDOM $BASH_VERSION $1 $# $? ${@} ${2:-} $url",
            // Any name can come from there.
            "set -u\nsource .env\necho $SHOP_URL",
            "set -u\n. ./.env && echo $SHOP_URL",
            "set -u\neval \"$(cat a)\"; echo $SHOP_URL",
            "set -u\nexport $(cat .env | xargs); echo $SHOP_URL",
            "set -u\nwhile read -r line; do export \"$line\"; done <.env\necho $SHOP_URL",
            // It cannot be followed.
            "set -u\necho $SHOP_URL 'a",
            "set -u\necho $SHOP_URL \"$(case a in a) echo \"b\" ;; esac)\"",
            "set -u\ncat <<EOF\n$SHOP_URL",
        ] {
            assert_eq!(of(script), [""; 0], "{script}");
        }
        let deep = format!("set -u; echo $SHOP_URL {}", "$(".repeat(100_000));
        assert_eq!(of(&deep), [""; 0]);
    }

    #[test]
    fn only_a_shell_that_reads_nothing_else_first_is_looked_at() {
        let script = "echo ${SHOP_URL:?}";
        for (program, args) in [
            ("zsh", vec!["-c", script]),
            ("python3", vec!["-c", script]),
            ("bash", vec!["-lc", script]),
            ("bash", vec!["-i", "-c", script]),
            ("bash", vec!["--login", "-c", script]),
            ("bash", vec!["run.sh", script]),
            ("bash", vec!["-c"]),
        ] {
            assert_eq!(names(program, &args), [""; 0], "{program} {args:?}");
        }
    }

    #[test]
    fn only_a_variable_that_is_not_there_is_named_without_its_value() {
        // Cargo sets the first one for each test.
        let script = "set -u; : ${CARGO_MANIFEST_DIR:?} ${ORDER_TEST_KEY_THAT_IS_NOT_SET:?}";
        let step = json!({"executable": "bash", "args": ["-c", script]});
        let mut workflow = Workflow::new("w", "Orders");
        workflow.nodes = serde_json::from_value(json!([
            {"id": "a", "type": "command", "label": "Read", "config": step,
             "position": {"x": 0, "y": 0}},
            {"id": "b", "type": "command", "label": "Send", "config": step,
             "position": {"x": 0, "y": 0}},
        ]))
        .unwrap();
        let config = &workflow.nodes[0].config;
        assert_eq!(missing(config), ["ORDER_TEST_KEY_THAT_IS_NOT_SET"]);
        let lines = setup_lines(&workflow);
        let [line] = &lines[..] else {
            panic!("{lines:?}");
        };
        assert!(line.starts_with("Read, Send: A script needs the environment variable “ORDER_TEST_KEY_THAT_IS_NOT_SET”, and Orchevia does not see it. "), "{line}");
        assert!(!line.contains(env!("CARGO_MANIFEST_DIR")), "{line}");
    }

    #[test]
    fn other_names_than_those_of_the_jira_app_are_said() {
        let mut workflow = Workflow::new("w", "Tickets");
        let script = ": ${JIRA_EMAIL:?} ${JIRA_URL:?}";
        workflow.nodes = serde_json::from_value(json!([
            {"id": "a", "type": "command", "label": "Read", "position": {"x": 0, "y": 0},
             "config": {"executable": "bash", "args": ["-c", script]}},
        ]))
        .unwrap();
        let all = |config: &NodeConfig| needed(config).into_iter().map(|one| one.name).collect();
        let lines = lines(&workflow, all);
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert!(lines[0].starts_with(
            "Read uses JIRA_EMAIL, which differs from the Jira MCP guide (JIRA_URL and JIRA_USERNAME)."
        ));
        assert!(super::lines(&workflow, |_| Vec::new()).is_empty());
    }

    #[test]
    fn each_system_has_its_own_way_to_set_one() {
        assert!(how_to_set("A", "linux")
            .contains("export A=\"…\" with its value to the file ~/.profile"));
        assert!(how_to_set("A", "macos").contains("launchctl setenv A \"…\""));
        assert!(how_to_set("A", "windows").contains("setx A \"…\""));
    }
}
