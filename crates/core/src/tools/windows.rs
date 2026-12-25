//! Finding programs on Windows.
//!
//! A name such as `codex` means `codex.exe` or the `codex.cmd` that npm makes,
//! before the script without an extension that npm puts beside it for Unix.
//! `bash`, `sh` and other Unix tools come from Git for Windows, so a workflow
//! means the same here as on Linux and macOS.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// What a plain start can run, in the usual order of `PATHEXT`. Its other
/// entries (`.js`, `.vbs`) are documents for a script host.
const EXTENSIONS: [&str; 4] = ["com", "exe", "bat", "cmd"];

/// Windows has a program with this name that does something else: its `bash`
/// starts Linux, its `convert` changes a disk.
const OTHER_MEANING: [&str; 7] = ["bash", "convert", "expand", "find", "sh", "sort", "timeout"];

/// Unix tools that workflows call, all part of Git for Windows.
const UNIX_TOOLS: [&str; 32] = [
    "awk", "basename", "bash", "cat", "chmod", "cp", "cut", "date", "dirname", "echo", "env",
    "false", "find", "grep", "head", "ls", "mkdir", "mv", "printf", "rm", "sed", "sh", "sleep",
    "sort", "tail", "tee", "test", "timeout", "touch", "tr", "true", "uname",
];

fn stem(name: &str) -> String {
    let name = name.to_ascii_lowercase();
    name.strip_suffix(".exe").unwrap_or(&name).to_string()
}

pub(crate) fn has_program_extension(path: &Path) -> bool {
    path.extension().is_some_and(|ext| {
        EXTENSIONS
            .iter()
            .any(|known| ext.eq_ignore_ascii_case(known))
    })
}

/// Whether the file starts with `#!`. Orchevia starts its interpreter.
pub(super) fn is_script(path: &Path) -> bool {
    use std::io::Read;
    let mut start = [0u8; 2];
    std::fs::File::open(path).is_ok_and(|mut file| file.read_exact(&mut start).is_ok())
        && start == *b"#!"
}

/// Windows without Python has links with its name that only open the Store.
/// The Python of the Store adds one for its version, such as `python3.12`.
fn opens_the_store(dir: &Path, name: &str) -> bool {
    let folder = dir.to_string_lossy().to_lowercase().replace('/', "\\");
    if !matches!(name, "python" | "python3")
        || !folder
            .trim_end_matches('\\')
            .ends_with(r"\microsoft\windowsapps")
    {
        return false;
    }
    let of_a_version = |entry: std::io::Result<std::fs::DirEntry>| {
        entry.is_ok_and(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            name.strip_prefix("python3.")
                .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_digit()))
        })
    };
    !std::fs::read_dir(dir).is_ok_and(|mut links| links.any(of_a_version))
}

/// `name` in `dir`, with the extension that makes it a program.
pub(super) fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    if OTHER_MEANING.contains(&stem(name).as_str()) && in_windows_folder(dir) {
        return None;
    }
    if opens_the_store(dir, &stem(name)) {
        return None;
    }
    let found = |name: &str| with_extension(&dir.join(name));
    // The installer from python.org has no `python3`.
    found(name).or_else(|| (stem(name) == "python3").then(|| found("python"))?)
}

/// The program that `path` means: with its own extension, with one that
/// makes it a program, or a script.
fn with_extension(path: &Path) -> Option<PathBuf> {
    let program = || {
        EXTENSIONS.iter().find_map(|extension| {
            // `python3.12` is a whole name.
            let mut name = path.as_os_str().to_os_string();
            name.push(".");
            name.push(extension);
            Some(PathBuf::from(name)).filter(|path| path.is_file())
        })
    };
    let itself = || Some(path.to_path_buf()).filter(|path| super::is_executable_file(path));
    if has_program_extension(path) {
        itself()
    } else {
        program().or_else(itself)
    }
}

fn in_windows_folder(dir: &Path) -> bool {
    let lower = |path: &OsStr| path.to_string_lossy().to_lowercase().replace('/', "\\");
    std::env::var_os("SystemRoot").is_some_and(|root| {
        let (dir, root) = (lower(dir.as_os_str()), lower(&root));
        Path::new(&dir).starts_with(root)
    })
}

pub(super) fn is_shell(name: &str) -> bool {
    matches!(stem(name).as_str(), "bash" | "sh")
}

/// A full path as a person or a workflow gives it: without the extension, or
/// from Linux, where every system has `/bin/sh`. `None` for one that starts
/// at the root of whatever drive Orchevia is on: `/bin/sh` without Git for
/// Windows would be `C:\bin\sh.exe`, which anybody on this computer can put there.
pub(super) fn given_program(path: &str) -> Option<PathBuf> {
    let unix = ["/usr/bin/", "/bin/"]
        .iter()
        .find_map(|folder| path.strip_prefix(folder))
        .filter(|name| !name.contains(['/', '\\']));
    if let Some(name) = unix {
        return unix_tool(super::search_environment().dirs(), name);
    }
    let path = Path::new(path);
    if path.has_root() && !path.is_absolute() {
        return None;
    }
    Some(with_extension(path).unwrap_or_else(|| path.to_path_buf()))
}

/// `name` from Git for Windows.
pub(super) fn unix_tool(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    with_extension(&git_for_windows(dirs)?.join(r"usr\bin").join(name))
}

/// Where Git for Windows is installed.
fn git_for_windows(dirs: &[PathBuf]) -> Option<PathBuf> {
    // `Git\cmd` or `Git\bin` is on the `PATH`, or `Git\mingw64\bin`.
    let on_path = dirs
        .iter()
        .filter(|dir| dir.join("git.exe").is_file())
        .flat_map(|dir| dir.ancestors().skip(1).take(2).map(Path::to_path_buf));
    on_path
        .chain(git_folders())
        .find(|root| root.join(r"usr\bin\bash.exe").is_file())
}

fn folder(variable: &str) -> Option<PathBuf> {
    std::env::var_os(variable)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

fn git_folders() -> Vec<PathBuf> {
    let known = [
        ("ProgramFiles", "Git"),
        ("ProgramW6432", "Git"),
        ("LOCALAPPDATA", r"Programs\Git"),
        ("USERPROFILE", r"scoop\apps\git\current"),
        ("ProgramFiles(x86)", "Git"),
    ];
    known
        .iter()
        .filter_map(|(variable, path)| Some(folder(variable)?.join(path)))
        .collect()
}

/// Folders used beyond `PATH` (existence unchecked): npm, pnpm, Volta, Bun,
/// Cargo, scoop, winget, Chocolatey, the installers of the AI CLIs, Node, the
/// GitHub CLI and Git for Windows with its Unix tools last, so they never hide
/// another program. Nothing is executed.
pub fn well_known_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = home {
        dirs.extend(
            [
                r".local\bin",
                r"AppData\Roaming\npm",
                r".volta\bin",
                r".bun\bin",
                r".cargo\bin",
                r".claude\local",
                r".opencode\bin",
                r"scoop\shims",
            ]
            .map(|sub| home.join(sub)),
        );
    }
    let known = [
        ("APPDATA", "npm"),
        ("PNPM_HOME", ""),
        ("LOCALAPPDATA", "pnpm"),
        ("LOCALAPPDATA", r"Volta\bin"),
        ("LOCALAPPDATA", r"Programs\OpenAI\Codex\bin"),
        ("LOCALAPPDATA", r"Programs\muse"),
        ("LOCALAPPDATA", r"agy\bin"),
        ("LOCALAPPDATA", r"Python\bin"),
        ("LOCALAPPDATA", r"Microsoft\WinGet\Links"),
        ("ProgramFiles", r"WinGet\Links"),
        ("ProgramData", r"chocolatey\bin"),
        ("NVM_SYMLINK", ""),
        ("APPDATA", r"fnm\aliases\default"),
        ("ProgramFiles", "nodejs"),
        ("ProgramFiles", "GitHub CLI"),
    ];
    dirs.extend(
        known
            .iter()
            .filter_map(|(variable, path)| Some(folder(variable)?.join(path))),
    );
    for git in git_folders() {
        dirs.push(git.join("cmd"));
        dirs.push(git.join(r"usr\bin"));
    }
    dirs
}

/// What to say when a workflow needs a Unix tool that is not here.
pub(super) fn missing_unix_tool(exe: &str) -> Option<String> {
    let name = exe.trim().rsplit(['/', '\\']).next()?;
    let name = stem(name);
    UNIX_TOOLS.contains(&name.as_str()).then(|| {
        format!(
            "'{name}' is part of Git for Windows, which was not found. Install it from \
             https://gitforwindows.org, then choose Look again in Settings → Tools & folders."
        )
    })
}

/// The `PATH` that Windows gives to newly started programs: the computer's
/// part, then the person's.
pub(super) fn registered_path() -> Option<OsString> {
    use crate::registry::{text, Of};
    const COMPUTER: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    let computer = text(Of::Computer, COMPUTER, "Path");
    let person = text(Of::Person, "Environment", "Path");
    let parts: Vec<String> = [computer, person].into_iter().flatten().collect();
    (!parts.is_empty()).then(|| parts.join(";").into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_means_the_program_that_windows_can_start() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, text: &str| {
            let path = dir.path().join(name);
            std::fs::write(&path, text).unwrap();
            path
        };
        // What npm leaves behind for one command.
        let script = file("tool", "#!/bin/sh\n");
        file("tool.ps1", "");
        assert_eq!(program_in(dir.path(), "tool"), Some(script));
        let batch = file("tool.cmd", "@echo off\r\n");
        assert_eq!(program_in(dir.path(), "tool"), Some(batch.clone()));
        let program = file("tool.exe", "");
        assert_eq!(program_in(dir.path(), "tool"), Some(program));
        assert_eq!(program_in(dir.path(), "tool.cmd"), Some(batch));
        let versioned = file("python3.12.exe", "");
        assert_eq!(program_in(dir.path(), "python3.12"), Some(versioned));
        let python = file("python.exe", "");
        assert_eq!(program_in(dir.path(), "python3"), Some(python));
        // A document is no program, with or without an extension.
        file("notes", "text");
        file("page.js", "");
        assert_eq!(program_in(dir.path(), "notes"), None);
        assert_eq!(program_in(dir.path(), "page"), None);
        // Without Python, these links open the Store. Its real apps count.
        let links = dir.path().join(r"Microsoft\WindowsApps");
        std::fs::create_dir_all(&links).unwrap();
        for name in ["python.exe", "python3.exe", "winget.exe"] {
            std::fs::write(links.join(name), "").unwrap();
        }
        for name in ["python", "python3", "python3.exe"] {
            assert_eq!(program_in(&links, name), None, "{name}");
        }
        assert!(program_in(&links, "winget").is_some());
        std::fs::write(links.join("python3.12.exe"), "").unwrap();
        assert!(program_in(&links, "python").is_some());
    }

    #[test]
    fn the_shell_is_the_one_of_git_for_windows() {
        for name in ["bash", "sh", "/bin/sh", "/usr/bin/bash"] {
            let found = crate::tools::find_executable(name).expect(name);
            assert!(!in_windows_folder(&found), "{found:?}");
            let args = ["-c".to_string(), "uname -s".to_string()];
            let output = crate::process::command(found.to_str().unwrap(), &args)
                .output()
                .unwrap();
            let system = String::from_utf8_lossy(&output.stdout).into_owned();
            assert!(system.starts_with("M"), "{found:?} {system}");
        }
        let windows = Path::new(&std::env::var_os("SystemRoot").unwrap()).join("System32");
        assert_eq!(program_in(&windows, "sort"), None);
        assert!(program_in(&windows, "where").is_some());
    }

    #[test]
    fn a_missing_shell_names_git_for_windows() {
        assert_eq!(unix_tool(&[], "no-such-tool"), None);
        let message = missing_unix_tool("/bin/bash").unwrap();
        assert!(message.contains("https://gitforwindows.org"), "{message}");
        assert_eq!(missing_unix_tool("codex"), None);
        // Never a program at the root of a drive.
        assert_eq!(given_program("/bin/no-such-tool"), None);
        assert_eq!(given_program(r"\tools\codex.exe"), None);
        assert!(given_program(r"C:\tools\codex.exe").is_some());
    }

    #[test]
    fn programs_are_looked_for_where_their_installers_put_them() {
        let home = tempfile::tempdir().unwrap();
        let dirs = well_known_dirs(Some(home.path()));
        for expected in [r".local\bin", r"AppData\Roaming\npm", r"scoop\shims"] {
            assert!(dirs.contains(&home.path().join(expected)), "{expected}");
        }
        assert!(dirs.iter().all(|dir| dir.is_absolute()));
    }
}
