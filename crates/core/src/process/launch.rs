//! How Windows starts programs that are more than one `.exe` file.
//!
//! - npm installs a CLI as a `.cmd` file. Windows starts those through its own
//!   shell, which cannot take every argument (no line breaks, for example), so
//!   the program that the file names is started directly.
//! - A script names its interpreter in its first line (`#!/bin/sh`), which
//!   Windows does not read.
//! - The programs of Git for Windows, `bash` first of all, read their command
//!   line in their own way: they expand `*` and change backslashes.
//!
//! The parts that only read text are tested on every system.

#![cfg_attr(not(windows), allow(dead_code))]

/// `text` for the command line of a program that Git for Windows brings.
///
/// In double quotes nothing is expanded, and a backslash makes `\` and `"`
/// plain. An argument that starts with a drive (`C:`) would keep its
/// backslashes as they are, so an empty pair of quotes comes first.
fn unix_argument(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 4);
    out.push_str("''\"");
    for c in text.chars() {
        if matches!(c, '\\' | '"') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// What a `.cmd` file made by npm starts.
#[derive(Debug, PartialEq, Eq)]
struct NpmTarget {
    /// Options for Node, for a script. `None` for a program of its own.
    node: Option<Vec<String>>,
    /// From the folder of the `.cmd` file.
    path: String,
}

/// What npm writes before the call: it finds its own folder.
const NPM_FOLDER: &[&str] = &[
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
];

/// Then it takes the Node beside the file, or the one on the search path.
const NPM_NODE: &[&str] = &[
    r#"IF EXIST "%dp0%\node.exe" ("#,
    r#"SET "_prog=%dp0%\node.exe""#,
    ") ELSE (",
    r#"SET "_prog=node""#,
    "SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
];

/// Read a `.cmd` file made by npm. `None` for any other file, also for one that
/// does more than npm's: that one has to run as it is.
fn npm_target(text: &str) -> Option<NpmTarget> {
    let lines = text.lines().map(str::trim);
    let lines: Vec<&str> = lines.filter(|line| !line.is_empty()).collect();
    if let Some(body) = lines.strip_prefix(NPM_FOLDER) {
        if let [call] = body {
            return npm_call(call, None, "%dp0%\\");
        }
        let [call] = body.strip_prefix(NPM_NODE)? else {
            return None;
        };
        // Keeps Windows from asking "Terminate batch job (Y/N)?".
        let quiet = "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ";
        let call = call.strip_prefix(quiet).unwrap_or(call);
        return npm_call(call, Some("\"%_prog%\""), "%dp0%\\");
    }
    // As npm 6 and earlier wrote it.
    match lines.as_slice() {
        [call] => npm_call(call.strip_prefix('@')?, None, "%~dp0\\"),
        [r#"@IF EXIST "%~dp0\node.exe" ("#, own, ") ELSE (", "@SETLOCAL", "@SET PATHEXT=%PATHEXT:;.JS;=;%", other, ")"] =>
        {
            let own = npm_call(own, Some(r#""%~dp0\node.exe""#), "%~dp0\\")?;
            let other = npm_call(other, Some("node"), "%~dp0\\")?;
            (own == other).then_some(own)
        }
        _ => None,
    }
}

/// Read `node options "here\path" %*`, or `"here\path" %*` for a program of its
/// own.
fn npm_call(line: &str, node: Option<&str>, here: &str) -> Option<NpmTarget> {
    let call = line.strip_suffix("%*")?.trim();
    let call = call.strip_prefix(node.unwrap_or_default())?;
    let (options, path) = call.strip_suffix('"')?.split_once('"')?;
    let path = path.strip_prefix(here)?;
    if path.contains(['%', '"']) {
        return None;
    }
    let options: Vec<String> = options.split_whitespace().map(str::to_string).collect();
    let plain = |option: &String| {
        option.starts_with('-')
            && option
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_=.,".contains(c))
    };
    let extension = path.rsplit('.').next()?.to_ascii_lowercase();
    let node = match extension.as_str() {
        "exe" if node.is_none() && options.is_empty() => None,
        "js" | "cjs" | "mjs" if node.is_some() && options.iter().all(plain) => Some(options),
        _ => return None,
    };
    Some(NpmTarget {
        node,
        path: path.to_string(),
    })
}

/// The interpreter that the first line of a script names, with its options:
/// `#!/usr/bin/env python3` means `python3`, wherever that is here.
fn interpreter(first_line: &str) -> Option<(String, Vec<String>)> {
    let line = first_line.strip_prefix("#!")?.trim();
    let (program, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
    let name = |path: &str| path.rsplit(['/', '\\']).next().unwrap_or(path).to_string();
    let rest = rest.trim();
    if name(program) != "env" {
        // One argument at most, as on Linux.
        let options = Some(rest).filter(|rest| !rest.is_empty());
        return Some((
            name(program),
            options.map(str::to_string).into_iter().collect(),
        ))
        .filter(|(name, _)| !name.is_empty());
    }
    let mut words = rest.strip_prefix("-S").unwrap_or(rest).split_whitespace();
    let program = words
        .next()
        .filter(|word| !word.starts_with('-') && !word.contains('='))?;
    Some((name(program), words.map(str::to_string).collect()))
}

#[cfg(windows)]
pub(super) use on_windows::{command, explain, trust_own_folder};

#[cfg(windows)]
mod on_windows {
    use super::{interpreter, npm_target, unix_argument};
    use std::ffi::{OsStr, OsString};
    use std::io::{self, BufRead, Read};
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use windows_sys::Win32::Foundation::{ERROR_BAD_EXE_FORMAT, ERROR_FILENAME_EXCED_RANGE};

    fn is_batch(path: &Path) -> bool {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
    }

    /// The program itself when `path` belongs to Git for Windows, MSYS2 or
    /// Cygwin, whose programs read their command line in the Unix way.
    fn unix_program(path: &Path) -> Option<PathBuf> {
        let folder = path.parent()?;
        let name = path.file_name()?;
        // Git's `bin` folder has starters for the shells in `usr\bin`.
        if ["bash.exe", "sh.exe"]
            .iter()
            .any(|shell| name.eq_ignore_ascii_case(shell))
        {
            let shell = folder.parent()?.join(r"usr\bin").join(name);
            if shell.is_file() {
                return Some(shell);
            }
        }
        ["msys-2.0.dll", "cygwin1.dll"]
            .iter()
            .any(|library| folder.join(library).is_file())
            .then(|| path.to_path_buf())
    }

    /// A shell and what it starts find the Unix `find` and `sort` before the
    /// Windows programs with the same names.
    fn unix_path(program: &Path) -> OsString {
        let mut dirs = Vec::new();
        if let Some(folder) = program.parent() {
            if folder.ends_with(r"usr\bin") {
                let root = folder.parent().and_then(Path::parent);
                dirs.extend(
                    root.map(|root| root.join(r"mingw64\bin"))
                        .filter(|dir| dir.is_dir()),
                );
            }
            dirs.push(folder.to_path_buf());
        }
        dirs.extend(crate::tools::search_environment().dirs().iter().cloned());
        std::env::join_paths(dirs).unwrap_or_else(|_| crate::tools::child_path())
    }

    /// The program behind a `.cmd` file made by npm.
    fn npm_command(shim: &Path) -> Option<Command> {
        if std::fs::metadata(shim).ok()?.len() > 16 * 1024 {
            return None;
        }
        let target = npm_target(&std::fs::read_to_string(shim).ok()?)?;
        let folder = shim.parent()?;
        let path = folder.join(target.path);
        if !path.is_file() {
            return None;
        }
        let Some(options) = target.node else {
            return Some(Command::new(path));
        };
        let own = folder.join("node.exe");
        let node = if own.is_file() {
            own
        } else {
            crate::tools::find_executable("node").filter(|node| !is_batch(node))?
        };
        let mut command = Command::new(node);
        command.args(options).arg(path);
        Some(command)
    }

    /// The interpreter of the script at `path`, with the arguments that make it
    /// run the script.
    fn script(path: &Path) -> Option<(String, Vec<String>)> {
        let mut line = Vec::new();
        let file = std::fs::File::open(path).ok()?;
        io::BufReader::new(file.take(512))
            .read_until(b'\n', &mut line)
            .ok()?;
        let (name, mut args) = interpreter(std::str::from_utf8(&line).ok()?)?;
        let program = crate::tools::find_executable(&name)?;
        // Without this, PowerShell reads the path and the arguments as commands.
        let powershell =
            ["powershell", "pwsh"].contains(&crate::workflow::program_name(&name).as_str());
        if powershell && !args.iter().any(|arg| arg.eq_ignore_ascii_case("-file")) {
            args.push("-File".to_string());
        }
        // A Unix shell looks for the folder of the script with `dirname "$0"`.
        args.push(path.to_str()?.replace('\\', "/"));
        Some((program.to_str()?.to_string(), args))
    }

    /// With this set, a batch file starts no program from the folder it runs in
    /// unless it asks for that folder (`.\tool`), as in PowerShell.
    const ONLY_THE_SEARCH_PATH: &str = "NoDefaultCurrentDirectoryInExePath";

    /// A batch file that belongs to the project may start what is beside it. One
    /// from elsewhere must not pick up a program that a project put there.
    pub(crate) fn trust_own_folder(command: &mut Command, dir: &Path) {
        let batch = Path::new(command.get_program());
        let own = is_batch(batch)
            && crate::paths::real(batch)
                .and_then(|batch| Ok(batch.starts_with(crate::paths::real(dir)?)))
                .unwrap_or(false);
        if own && std::env::var_os(ONLY_THE_SEARCH_PATH).is_none() {
            command.env_remove(ONLY_THE_SEARCH_PATH);
        }
    }

    pub(crate) fn command(exe: &str, args: &[String]) -> Command {
        // The interpreter of a script may be a script. Linux follows four.
        let (mut exe, mut args) = (exe.to_string(), args.to_vec());
        for _ in 0..4 {
            let path = Path::new(&exe);
            if crate::tools::has_program_extension(path) {
                break;
            }
            let Some((program, mut all)) = script(path) else {
                break;
            };
            all.append(&mut args);
            (exe, args) = (program, all);
        }
        let path = Path::new(&exe);
        if let Some(program) = unix_program(path) {
            let mut command = Command::new(&program);
            for arg in &args {
                command.raw_arg(unix_argument(arg));
            }
            command.env("PATH", unix_path(&program));
            // A login shell stays in the folder of the step.
            command.env("CHERE_INVOKING", "1");
            if std::env::var_os("MSYSTEM").is_none() {
                command.env("MSYSTEM", "MINGW64");
            }
            return command;
        }
        let from_npm = is_batch(path).then(|| npm_command(path)).flatten();
        let mut command = from_npm.unwrap_or_else(|| {
            let mut command = Command::new(path);
            if is_batch(path) {
                command.env(ONLY_THE_SEARCH_PATH, "1");
            }
            command
        });
        command.args(args);
        command.env("PATH", crate::tools::child_path());
        command
    }

    /// Say what a person can do about a start that Windows refused.
    pub(crate) fn explain(program: &OsStr, error: io::Error) -> io::Error {
        let exe = program.to_string_lossy();
        let batch = is_batch(Path::new(program));
        let message = if error.kind() == io::ErrorKind::InvalidInput && batch {
            format!(
                "{exe} is a Windows batch file, which cannot take an argument with a line break. \
                 Send the text through standard input or a file, or choose the .exe of this program."
            )
        } else if error.raw_os_error() == Some(ERROR_FILENAME_EXCED_RANGE as i32) {
            "The command is longer than the 32,767 characters that Windows allows. \
             Send long text through standard input or a file."
                .to_string()
        } else if error.raw_os_error() == Some(ERROR_BAD_EXE_FORMAT as i32) {
            format!(
                "{exe} is not a Windows program. To run a script, choose its interpreter \
                 (such as bash or python) as the program and give the script as an argument."
            )
        } else {
            return error;
        };
        io::Error::new(error.kind(), message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_for_unix_programs_are_quoted_as_they_read_them() {
        assert_eq!(unix_argument(""), "''\"\"");
        assert_eq!(unix_argument("*.txt"), "''\"*.txt\"");
        assert_eq!(unix_argument(r#"C:\a "b""#), r#"''"C:\\a \"b\"""#);
    }

    #[test]
    fn reads_what_npm_wrote() {
        let now = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\" --no-warnings=DEP0040 \"%dp0%\\node_modules\\@google\\gemini-cli\\dist\\index.js\" %*\r\n";
        assert_eq!(
            npm_target(now),
            Some(NpmTarget {
                node: Some(vec!["--no-warnings=DEP0040".into()]),
                path: r"node_modules\@google\gemini-cli\dist\index.js".into(),
            })
        );
        let before = "@IF EXIST \"%~dp0\\node.exe\" (\n  \"%~dp0\\node.exe\"  \"%~dp0\\node_modules\\x\\cli.js\" %*\n) ELSE (\n  @SETLOCAL\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\n  node  \"%~dp0\\node_modules\\x\\cli.js\" %*\n)";
        assert_eq!(
            npm_target(before),
            Some(NpmTarget {
                node: Some(vec![]),
                path: r"node_modules\x\cli.js".into(),
            })
        );
        let program = "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\"   %*\r\n";
        for changed in [
            now.replace("SETLOCAL\r\n", "SETLOCAL\r\nSET API=test\r\n"),
            now.replace("%*\r\n", "%*\r\ndel /q cache\r\n"),
            now.replace("\"_prog=node\"", "\"_prog=bun\""),
            now.replace("endLocal &", "check.exe &"),
            before.replacen("cli.js", "other.js", 1),
            program.replace("EXIT /b\r\n", ""),
        ] {
            assert_eq!(npm_target(&changed), None, "{changed}");
        }
        assert_eq!(
            npm_target(program),
            Some(NpmTarget {
                node: None,
                path: r"node_modules\@anthropic-ai\claude-code\bin\claude.exe".into(),
            })
        );
    }

    #[test]
    fn a_script_names_its_interpreter() {
        for (line, name, options) in [
            ("#!/bin/sh\n", "sh", vec![]),
            ("#! /bin/bash -eu\r\n", "bash", vec!["-eu"]),
            ("#!/usr/bin/env python3\n", "python3", vec![]),
            (
                "#!/usr/bin/env -S node --no-warnings\n",
                "node",
                vec!["--no-warnings"],
            ),
        ] {
            let (found, args) = interpreter(line).unwrap();
            assert_eq!(
                (found.as_str(), args),
                (name, options.iter().map(|o| (*o).to_string()).collect())
            );
        }
        for line in [
            "",
            "echo hi",
            "#!",
            "#!/usr/bin/env",
            "#!/usr/bin/env -i sh",
        ] {
            assert!(interpreter(line).is_none(), "{line}");
        }
    }

    #[test]
    fn any_other_batch_file_runs_as_it_is() {
        for text in [
            "",
            "@echo off\necho %*",
            "python \"%~dp0\\tool.py\" %*",
            "\"%_prog%\" \"%dp0%\\x.js\" %*",
            "SET \"_prog=node\"\n\"%_prog%\" -e \"%FOO%\" \"%dp0%\\x.js\" %*",
            "node & del x \"%dp0%\\x.js\" %*",
            "@SET NODE_PATH=x\nnode \"%~dp0\\x.js\" %*",
            "\"%NODE_EXE%\" \"%NPM_CLI_JS%\" %*",
            "node \"%~dp0\\x.js\" --extra %*",
            "node \"%~dp0\\%NAME%.js\" %*",
            "node \"%~dp0\\cli.js\" %*",
            "@echo off\nset API=1\nnode \"%~dp0\\cli.js\" %*",
        ] {
            assert_eq!(npm_target(text), None, "{text}");
        }
    }
}

#[cfg(all(test, windows))]
mod start_tests {
    use crate::process::test_support::program;
    use crate::process::{run_command, CommandSpec};
    use std::path::Path;
    use std::time::Duration;

    const ARGUMENTS: [&str; 14] = [
        "",
        "two words",
        "*",
        "?.txt",
        "~",
        "C:\\a\\b\\",
        "a\\\\\"b",
        "it's \"quoted\"",
        "first line\nsecond line",
        "%PATH% ^& $HOME `x` $(y)",
        "@file",
        "/c/work",
        "{a,b}",
        "é 👍",
    ];

    fn run(exe: &Path, args: &[&str]) -> Result<String, String> {
        let spec = CommandSpec {
            executable: exe.to_string_lossy().into_owned(),
            args: args.iter().map(|arg| (*arg).to_string()).collect(),
            working_dir: None,
            stdin: None,
        };
        let result =
            run_command(&spec, Some(Duration::from_secs(20))).map_err(|e| e.to_string())?;
        assert_eq!(result.exit_code, Some(0), "{}", result.stderr);
        Ok(result.stdout)
    }

    #[test]
    fn a_shell_gets_each_argument_as_it_is() {
        let mut args = vec!["-c", "printf '[%s]' \"$@\"", "sh"];
        args.extend(ARGUMENTS);
        let expected: String = ARGUMENTS.iter().map(|arg| format!("[{arg}]")).collect();
        for shell in ["bash", "sh"] {
            let output = program(shell, &args).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&output.stdout), expected);
        }
    }

    /// As npm installs Codex and Gemini CLI. Windows would refuse the line break.
    #[test]
    fn a_program_from_npm_gets_each_argument_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("node_modules/x")).unwrap();
        std::fs::write(
            dir.path().join("node_modules/x/cli.js"),
            "process.stdout.write(JSON.stringify(process.argv.slice(2)))",
        )
        .unwrap();
        let shim = dir.path().join("x.cmd");
        std::fs::write(
            &shim,
            "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\n\
             SETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  \
             SET \"_prog=%dp0%\\node.exe\"\r\n) ELSE (\r\n  SET \"_prog=node\"\r\n  \
             SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL \
             || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\x\\cli.js\" %*\r\n",
        )
        .unwrap();
        let printed = run(&shim, &ARGUMENTS).unwrap();
        assert_eq!(
            serde_json::from_str::<Vec<String>>(&printed).unwrap(),
            ARGUMENTS
        );
    }

    #[test]
    fn a_batch_file_never_runs_its_arguments_and_says_what_it_cannot_take() {
        let dir = tempfile::tempdir().unwrap();
        let batch = dir.path().join("say.cmd");
        std::fs::write(&batch, "@echo off\r\necho [%1]\r\n").unwrap();
        let printed = run(&batch, &["x & echo injected"]).unwrap();
        assert_eq!(printed.trim(), "[\"x & echo injected\"]");
        let error = run(&batch, &["two\nlines"]).unwrap_err();
        assert!(error.contains("batch file"), "{error}");
        assert!(error.contains("line break"), "{error}");
    }

    /// A wrapper from the search path must not run what a project calls `node`.
    #[test]
    fn a_batch_file_from_elsewhere_ignores_programs_of_the_project() {
        let tools = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        std::fs::write(project.path().join("helper-x.cmd"), "@echo project\r\n").unwrap();
        let wrapper = "@SET NODE_PATH=x\r\n@helper-x.cmd %*\r\n";
        let say = |folder: &Path| {
            let batch = folder.join("wrapper.cmd");
            std::fs::write(&batch, wrapper).unwrap();
            let spec = CommandSpec {
                executable: batch.to_string_lossy().into_owned(),
                args: vec!["one".into()],
                working_dir: Some(project.path().to_string_lossy().into_owned()),
                stdin: None,
            };
            let result = run_command(&spec, Some(Duration::from_secs(20))).unwrap();
            (result.exit_code, result.stdout.trim().to_string())
        };
        let (code, printed) = say(tools.path());
        assert_ne!(code, Some(0));
        assert_eq!(printed, "");
        // A batch file of the project itself keeps its usual way.
        assert_eq!(say(project.path()), (Some(0), "project".into()));
    }

    #[test]
    fn a_command_that_is_too_long_says_so() {
        let error = run(Path::new("sh"), &["-c", &"x".repeat(40_000)]).unwrap_err();
        assert!(error.contains("32,767"), "{error}");
    }
}
