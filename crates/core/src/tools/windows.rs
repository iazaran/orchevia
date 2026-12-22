//! Finding programs on Windows.
//!
//! A name such as `codex` means `codex.exe` or the `codex.cmd` that npm makes,
//! before the script without an extension that npm puts beside it for Unix.
//! `bash`, `sh` and other Unix tools come from Git for Windows, so a workflow
//! means the same here as on Linux and macOS.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};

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

pub(super) fn has_program_extension(path: &Path) -> bool {
    path.extension().is_some_and(|ext| {
        EXTENSIONS
            .iter()
            .any(|known| ext.eq_ignore_ascii_case(known))
    })
}

/// `name` in `dir`, with the extension that makes it a program.
pub(super) fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    if OTHER_MEANING.contains(&stem(name).as_str()) && in_windows_folder(dir) {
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
/// from Linux, where every system has `/bin/sh`.
pub(super) fn given_program(path: &str) -> PathBuf {
    let unix = ["/usr/bin/", "/bin/"]
        .iter()
        .find_map(|folder| path.strip_prefix(folder))
        .filter(|name| !name.contains(['/', '\\']));
    unix.and_then(|name| unix_tool(super::search_environment().dirs(), name))
        .or_else(|| with_extension(Path::new(path)))
        .unwrap_or_else(|| PathBuf::from(path))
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
             https://gitforwindows.org, then choose Re-detect in Settings → Tools & folders."
        )
    })
}

/// The `PATH` that Windows gives to newly started programs: the computer's
/// part, then the person's.
pub(super) fn registered_path() -> Option<OsString> {
    let computer = registry_text(
        HKEY_LOCAL_MACHINE,
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        "Path",
    );
    let person = registry_text(HKEY_CURRENT_USER, "Environment", "Path");
    let parts: Vec<String> = [computer, person].into_iter().flatten().collect();
    (!parts.is_empty()).then(|| parts.join(";").into())
}

/// A text value of the registry, with `%NAMES%` filled in.
pub(crate) fn registry_text(root: HKEY, key: &str, value: &str) -> Option<String> {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let (key, value) = (wide(key), wide(value));
    let mut text = vec![0u16; 1024];
    // The value may grow between two calls, but not for ever.
    for _ in 0..4 {
        let mut bytes = u32::try_from(text.len() * 2).ok()?;
        // SAFETY: both names end in zero, `bytes` is the size of `text`, and all
        // of them live during the call. The type of the value is not asked for.
        let result = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
                std::ptr::null_mut(),
                text.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        let length = usize::try_from(bytes).ok()? / 2;
        if result == ERROR_SUCCESS {
            let text = text.get(..length)?;
            return String::from_utf16(text)
                .ok()
                .map(|text| text.trim_end_matches('\0').to_string());
        }
        if result != windows_sys::Win32::Foundation::ERROR_MORE_DATA {
            return None;
        }
        text.resize(length.max(text.len()) * 2, 0);
    }
    None
}
