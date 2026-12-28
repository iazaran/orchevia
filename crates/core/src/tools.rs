//! Generic local CLI discovery and the search `PATH` shared by every child.
//!
//! A `ToolDefinition` describes an optional external executable; discovery
//! finds it on the search `PATH` and probes `--version` safely (no shell,
//! short timeout). The UI renders whatever definitions are registered, so
//! adding a new tool does not require UI or engine changes.
//!
//! Apps launched from a desktop menu do not inherit the `PATH` configured in
//! shell rc files (nvm, fnm, Homebrew, …). [`refresh_search_environment`]
//! asks the user's login shell for its `PATH` once, off the main thread and
//! with a hard timeout, then combines it with Orchevia's own `PATH` and
//! well-known install directories. The result drives executable lookup and
//! becomes the `PATH` of every spawned child ([`child_path`]), so a CLI found
//! here can also find its own interpreter (`#!/usr/bin/env node`). Only
//! `PATH` is imported; no other shell variable is read.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::process::{run_command, CommandSpec};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(crate) use windows::has_program_extension;

/// Built-in tool identifiers for Milestone 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KnownTool {
    Git,
    Gh,
    Claude,
    Codex,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub id: String,
    pub display_name: String,
    pub executables: Vec<String>,
    pub version_args: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub id: String,
    pub display_name: String,
    pub installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<crate::agent_speed::ModelCatalog>,
}

/// Media and document tools that Command steps and agents use for content,
/// image, audio and video work (v0.4.0). Detected so templates and the
/// Environment page can say what is missing; none is required.
pub const MEDIA_TOOL_IDS: [&str; 4] = ["ffmpeg", "imagemagick", "pandoc", "python"];

fn media_tools() -> Vec<ToolDefinition> {
    let tool = |id: &str, name: &str, executables: &[&str], version: &str| ToolDefinition {
        id: id.into(),
        display_name: name.into(),
        executables: executables.iter().map(|e| (*e).to_string()).collect(),
        version_args: vec![version.into()],
    };
    vec![
        // ffmpeg and ImageMagick print their version with a single dash.
        tool("ffmpeg", "FFmpeg", &["ffmpeg"], "-version"),
        // ImageMagick 7 is `magick`; distributions with version 6 ship `convert`.
        tool(
            "imagemagick",
            "ImageMagick",
            &["magick", "convert"],
            "-version",
        ),
        tool("pandoc", "Pandoc", &["pandoc"], "--version"),
        tool("python", "Python", &["python3", "python"], "--version"),
    ]
}

/// The "More AI CLIs" presets, shared with the UI (`src/lib/cli-presets.json`).
const CLI_PRESETS_JSON: &str = include_str!("../../../src/lib/cli-presets.json");

/// Detected-tool ids of the presets start with this (`cli-copilot`).
pub const CLI_PRESET_PREFIX: &str = "cli-";

#[derive(Clone, Deserialize)]
pub(crate) struct CliPresetEntry {
    id: String,
    name: String,
    executable: String,
    #[serde(default)]
    alternatives: Vec<String>,
    #[serde(default, rename = "textOnly")]
    pub(crate) text_only: bool,
}

impl CliPresetEntry {
    pub(crate) fn matches(&self, exe: &str) -> bool {
        let name = exe
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let program = [".exe", ".cmd", ".bat"]
            .into_iter()
            .find_map(|suffix| name.strip_suffix(suffix))
            .unwrap_or(&name);
        self.executable == program || self.alternatives.iter().any(|alt| alt == program)
    }
    pub(crate) fn label(&self) -> &str {
        &self.name
    }
}

pub(crate) fn cli_presets() -> Vec<CliPresetEntry> {
    serde_json::from_str(CLI_PRESETS_JSON).unwrap_or_default()
}

/// The preset CLIs, looked up on `PATH` so Agents offers only the ones
/// installed here (v0.5.3). They are never started to read a version: some
/// update themselves or open a session when run.
pub(crate) fn cli_preset_tools() -> Vec<ToolDefinition> {
    cli_presets()
        .into_iter()
        .map(|preset| ToolDefinition {
            id: format!("{CLI_PRESET_PREFIX}{}", preset.id),
            display_name: preset.name,
            executables: std::iter::once(preset.executable)
                .chain(preset.alternatives)
                .collect(),
            version_args: Vec::new(),
        })
        .collect()
}

/// Default registry: Git, GitHub CLI, the built-in agent adapters, the
/// media and document tools, then the preset AI CLIs.
pub fn default_tools() -> Vec<ToolDefinition> {
    let developer_tools = [
        ToolDefinition {
            id: "git".into(),
            display_name: "Git".into(),
            executables: vec!["git".into()],
            version_args: vec!["--version".into()],
        },
        ToolDefinition {
            id: "gh".into(),
            display_name: "GitHub CLI".into(),
            executables: vec!["gh".into()],
            version_args: vec!["--version".into()],
        },
    ];
    developer_tools
        .into_iter()
        .chain(
            crate::agents::AdapterKind::BUILTIN
                .into_iter()
                .map(|id| ToolDefinition {
                    id: id.as_str().into(),
                    display_name: id.display_name().into(),
                    executables: vec![id.default_executable().into()],
                    version_args: vec!["--version".into()],
                }),
        )
        .chain(media_tools())
        .chain(cli_preset_tools())
        .collect()
}

/// Discover all registered tools. Probes are independent and individually
/// bounded, so they run concurrently.
pub fn discover_tools(definitions: &[ToolDefinition]) -> Vec<ToolStatus> {
    let found: Vec<ToolStatus> = std::thread::scope(|scope| {
        let handles: Vec<_> = definitions
            .iter()
            .map(|def| std::thread::Builder::new().spawn_scoped(scope, move || discover_one(def)))
            .collect();
        handles
            .into_iter()
            .zip(definitions)
            .map(|(handle, def)| match handle {
                Ok(handle) => handle.join().unwrap_or_else(|_| missing_tool(def)),
                Err(_) => discover_one(def),
            })
            .collect()
    });
    // One program can be linked under names that belong to two CLIs: Grok
    // Build also installs itself as `agent`, an older name of Cursor's CLI.
    // It counts only for the CLI whose own name leads to it.
    let shares = |tool: &ToolStatus, def: &ToolDefinition| {
        def.executables.len() > 1 && tool.id.starts_with(CLI_PRESET_PREFIX)
    };
    let own: Vec<PathBuf> = found
        .iter()
        .zip(definitions)
        .filter(|(tool, def)| !shares(tool, def))
        .filter_map(|(tool, _)| real_path(tool))
        .collect();
    found
        .into_iter()
        .zip(definitions)
        .map(|(tool, def)| {
            let borrowed = shares(&tool, def)
                && real_path(&tool)
                    .is_some_and(|path| own.iter().any(|other| same_program(other, &path)));
            if borrowed {
                missing_tool(def)
            } else {
                tool
            }
        })
        .collect()
}

/// The program is here, and it is the one the profile means.
pub fn profile_program_found(exe: &str) -> bool {
    find_executable(exe).is_some() && wrong_program(exe).is_none()
}

/// Why a profile must not start this program: it asks for a preset CLI by one
/// of its other names, and here that name is the program of another CLI. An
/// AI step would send its work to a tool that nobody chose.
pub(crate) fn wrong_program(exe: &str) -> Option<String> {
    wrong_program_with(exe, find_executable)
}

fn wrong_program_with(exe: &str, find: impl Fn(&str) -> Option<PathBuf>) -> Option<String> {
    let exe = exe.trim();
    let presets = cli_presets();
    let preset = presets
        .iter()
        .find(|preset| !preset.alternatives.is_empty() && preset.matches(exe))?;
    let own = CliPresetEntry {
        alternatives: Vec::new(),
        ..preset.clone()
    };
    if own.matches(exe) {
        return None;
    }
    let real = |name: &str| find(name)?.canonicalize().ok();
    let path = real(exe)?;
    let other = presets.iter().find(|other| {
        other.id != preset.id
            && other.alternatives.is_empty()
            && real(&other.executable).is_some_and(|other| same_program(&other, &path))
    })?;
    Some(format!(
        "'{exe}' starts {} on this computer, not {}. Write '{}' or '{}' as the executable of this profile in Settings → AI agents, for the one you want.",
        other.name, preset.name, other.executable, preset.executable
    ))
}

/// Version managers link every tool to one starter, which goes by the name it
/// was started with.
const SHARED_STARTERS: [&str; 6] = ["mise", "rtx", "asdf", "volta-shim", "proto-shim", "shim"];

const STARTER: u64 = 64 * 1024;

/// Two real paths of one program: the same file, or two small starters with the
/// same text. That is also what npm writes on Windows for two names of one file:
/// its `.cmd` files name only that file. A Windows program can be a whole copy,
/// as Grok's installer makes `agent.exe`.
fn same_program(one: &Path, two: &Path) -> bool {
    if one == two {
        let name = one.file_stem().map(|name| name.to_string_lossy());
        return !name.is_some_and(|name| SHARED_STARTERS.contains(&name.as_ref()));
    }
    let size = |path: &Path| path.metadata().map(|m| m.len()).ok();
    let (Some(a), Some(b)) = (size(one), size(two)) else {
        return false;
    };
    let programs = [one, two].map(|path| {
        path.extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
    });
    if a != b || a == 0 || (a > STARTER && programs != [true, true]) {
        return false;
    }
    if programs[0] && (copies_starters(one) || copies_starters(two)) {
        return false;
    }
    let (Ok(one), Ok(two)) = (both_ends(one, a), both_ends(two, b)) else {
        return false;
    };
    // The same text can still go by its own name.
    let text = String::from_utf8_lossy(&one);
    one == two
        && !["basename \"$0\"", "${0##", "%~n0"]
            .iter()
            .any(|own| text.contains(own))
}

/// The folders where Scoop, mise, proto and Volta copy one starter for each tool.
fn copies_starters(program: &Path) -> bool {
    program.components().any(|part| {
        let name = part.as_os_str();
        name.eq_ignore_ascii_case("shims") || name.eq_ignore_ascii_case("volta")
    })
}

/// Whether this only starts the program that a version manager chose. That can
/// be another one tomorrow, or in another folder.
pub(crate) fn is_starter(program: &Path) -> bool {
    let real = crate::paths::real(program).unwrap_or_else(|_| program.to_path_buf());
    copies_starters(program)
        || (real.file_stem().and_then(OsStr::to_str))
            .is_some_and(|name| SHARED_STARTERS.contains(&name))
}

/// A small file, or the start and the end of a program. The end of a signed one
/// has its signature, so this tells two programs of one length apart.
fn both_ends(path: &Path, length: u64) -> std::io::Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.by_ref().take(STARTER).read_to_end(&mut bytes)?;
    if length > STARTER {
        file.seek(SeekFrom::Start(length - STARTER))?;
        file.take(STARTER).read_to_end(&mut bytes)?;
    }
    Ok(bytes)
}

fn real_path(tool: &ToolStatus) -> Option<PathBuf> {
    Path::new(tool.path.as_ref()?).canonicalize().ok()
}

// Keep PATH order for tied versions and shims. A failing or unrelated program
// cannot displace a working CLI. Compare numeric components, not display text.
fn version_key(line: &str) -> Option<([u64; 3], bool)> {
    let token = line.split_whitespace().find_map(|s| {
        let v = s.trim_start_matches('v');
        (v.starts_with(|c: char| c.is_ascii_digit()) && v.contains('.')).then_some(v)
    })?;
    let mut parts = token.split(['-', '+']).next()?.split('.');
    let key = [
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next().unwrap_or("0").parse().ok()?,
    ];
    Some((key, !token.contains('-')))
}

/// Where the desktop apps of OpenAI keep their own Codex. Only on the system
/// that has these folders: elsewhere anybody could make them. A test must not
/// find the program, and the account, of whoever runs it.
const BUNDLED_CODEX: &[&str] = if cfg!(test) {
    &[]
} else if cfg!(target_os = "macos") {
    &[
        "/Applications/ChatGPT.app/Contents/Resources",
        "/Applications/Codex.app/Contents/Resources",
    ]
} else if cfg!(target_os = "linux") {
    &["/usr/lib/chatgpt/resources"]
} else {
    &[]
};

fn agent_candidates(env: &SearchEnvironment, name: &str) -> Vec<PathBuf> {
    let mut seen = std::collections::HashSet::new();
    let mut paths = Vec::new();
    let extra = BUNDLED_CODEX
        .iter()
        .filter(|_| name == "codex")
        .map(Path::new);
    for dir in env.dirs().iter().map(PathBuf::as_path).chain(extra) {
        let Some(path) = program_in(dir, name) else {
            continue;
        };
        if seen.insert(crate::paths::real(&path).unwrap_or_else(|_| path.clone())) {
            paths.push(path);
        }
    }
    paths
}

fn supports_invocation(path: &Path, adapter: crate::agents::AdapterKind) -> bool {
    use crate::agents::AdapterKind;
    let marker = match adapter {
        AdapterKind::Codex | AdapterKind::Muse => "exec",
        AdapterKind::Claude | AdapterKind::Antigravity => "--print",
        AdapterKind::Gemini => "--prompt",
        AdapterKind::OpenCode => "run",
        AdapterKind::Custom | AdapterKind::Direct => return false,
    };
    let spec = CommandSpec {
        executable: path.to_string_lossy().into_owned(),
        args: vec!["--help".into()],
        working_dir: None,
        stdin: None,
    };
    run_command(&spec, Some(VERSION_PROBE_TIMEOUT)).is_ok_and(|result| {
        result.exit_code == Some(0)
            && !result.timed_out
            && [&result.stdout, &result.stderr].iter().any(|text| {
                text.split_whitespace()
                    .any(|word| word.trim_end_matches(',') == marker)
            })
    })
}

fn best_agent(
    paths: &[PathBuf],
    args: &[String],
    adapter: crate::agents::AdapterKind,
) -> Option<(PathBuf, Option<String>)> {
    let first = paths.first()?;
    if paths.len() == 1 {
        return Some((first.clone(), probe_version(first, args)));
    }
    // A second binary must support the adapter's actual entry point. Bound
    // duplicate probes, and never hold the shared search lock during I/O.
    let mut candidates = std::thread::scope(|scope| {
        let handles: Vec<_> = paths
            .iter()
            .take(12)
            .map(|p| {
                std::thread::Builder::new().spawn_scoped(scope, move || {
                    let version = probe_version(p, args);
                    let key = version.as_deref().and_then(version_key);
                    (p.clone(), version, key, supports_invocation(p, adapter))
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.ok()?.join().ok())
            .collect::<Vec<_>>()
    });
    candidates.sort_by_key(|c| std::cmp::Reverse((c.3, c.2)));
    match candidates.into_iter().next() {
        Some((path, version, _, true)) => Some((path, version)),
        // Old wrappers may not report help. Preserve the original PATH
        // choice instead of switching to an unverified binary.
        _ => Some((first.clone(), None)),
    }
}

/// Resolve competing installations before the scheduler can dispatch a run
/// at startup, even when the desktop starts hidden.
pub fn prefer_installed_agents() {
    let env = search_environment();
    let definitions = default_tools()
        .into_iter()
        .filter(|tool| {
            crate::agents::AdapterKind::parse(&tool.id).is_some_and(|adapter| {
                let paths = agent_candidates(&env, adapter.default_executable());
                paths.len() > 1 || paths.first() != env.find(adapter.default_executable()).as_ref()
            })
        })
        .collect::<Vec<_>>();
    discover_tools(&definitions);
}

fn discover_one(def: &ToolDefinition) -> ToolStatus {
    if let Some(adapter) = crate::agents::AdapterKind::BUILTIN.into_iter().find(|a| {
        a.as_str() == def.id
            && def.executables == [a.default_executable()]
            && def.version_args == ["--version"]
    }) {
        let env = search_environment();
        let exe = adapter.default_executable();
        if let Some((path, version)) =
            best_agent(&agent_candidates(&env, exe), &def.version_args, adapter)
        {
            // Publish the choice to the same lookup used by setup, generation,
            // managed sessions and normal runs. Never change the process PATH.
            if let Ok(mut state) = search_state().0.lock() {
                if state
                    .env
                    .as_ref()
                    .is_some_and(|current| Arc::ptr_eq(current, &env))
                {
                    state.cache.insert(exe.into(), path.clone());
                }
            }
            return ToolStatus {
                id: def.id.clone(),
                display_name: def.display_name.clone(),
                installed: true,
                version,
                path: Some(path.to_string_lossy().into_owned()),
                catalog: None,
            };
        }
        return missing_tool(def);
    }
    for exe in &def.executables {
        if let Some(path) = find_executable(exe) {
            // No version arguments: found is enough, never run it.
            let version = if def.version_args.is_empty() {
                None
            } else {
                probe_version(&path, &def.version_args)
            };
            return ToolStatus {
                id: def.id.clone(),
                display_name: def.display_name.clone(),
                installed: true,
                version,
                path: Some(path.to_string_lossy().into_owned()),
                catalog: None,
            };
        }
    }
    missing_tool(def)
}

fn missing_tool(def: &ToolDefinition) -> ToolStatus {
    ToolStatus {
        id: def.id.clone(),
        display_name: def.display_name.clone(),
        installed: false,
        version: None,
        path: None,
        catalog: None,
    }
}

/// Upper bound for asking the login shell for its `PATH`.
pub const SHELL_RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);
/// A refresh this soon after a completed resolution reuses it: startup
/// resolution and the first Environment detection arrive together.
const REFRESH_COALESCE: Duration = Duration::from_secs(3);
/// Login-shell output kept while looking for the `PATH` markers.
const MAX_SHELL_OUTPUT: usize = 256 * 1024;

/// Where the effective search `PATH` came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchPathSource {
    /// The user's login shell reported its `PATH`.
    LoginShell,
    /// Orchevia was started from a terminal and already has that shell's
    /// `PATH` (including per-terminal changes such as `nvm use`).
    Terminal,
    /// Orchevia's own `PATH` plus well-known install directories.
    Fallback,
}

/// Ordered directories used for executable lookup and as children's `PATH`.
#[derive(Debug, Clone)]
pub struct SearchEnvironment {
    dirs: Vec<PathBuf>,
    source: SearchPathSource,
    note: Option<String>,
}

impl SearchEnvironment {
    /// Login-shell `PATH` first, then Orchevia's `PATH`, then existing
    /// well-known directories. Empty and relative entries are dropped.
    pub fn from_login(login: &OsStr, current: Option<&OsStr>, home: Option<&Path>) -> Self {
        let mut dirs = absolute_entries(Some(login));
        dirs.extend(absolute_entries(current));
        dirs.extend(well_known_dirs(home).into_iter().filter(|d| d.is_dir()));
        Self {
            dirs: dedup(dirs),
            source: SearchPathSource::LoginShell,
            note: None,
        }
    }

    /// Safe fallback without a shell: Orchevia's `PATH` plus existing
    /// well-known directories.
    pub fn fallback(current: Option<&OsStr>, home: Option<&Path>, note: Option<String>) -> Self {
        let mut dirs = absolute_entries(current);
        dirs.extend(well_known_dirs(home).into_iter().filter(|d| d.is_dir()));
        Self {
            dirs: dedup(dirs),
            source: SearchPathSource::Fallback,
            note,
        }
    }

    pub fn source(&self) -> SearchPathSource {
        self.source
    }

    /// Why the fallback was used, when it was.
    pub fn note(&self) -> Option<&str> {
        self.note.as_deref()
    }

    pub fn dirs(&self) -> &[PathBuf] {
        &self.dirs
    }

    /// The joined `PATH` value given to children.
    pub fn path(&self) -> OsString {
        std::env::join_paths(&self.dirs).unwrap_or_else(|_| {
            // A directory containing the separator cannot be joined; skip it.
            std::env::join_paths(
                self.dirs
                    .iter()
                    .filter(|d| std::env::join_paths([d.as_path()]).is_ok()),
            )
            .unwrap_or_default()
        })
    }

    /// First executable file named `exe` in the search directories.
    pub fn find(&self, exe: &str) -> Option<PathBuf> {
        #[cfg(windows)]
        if windows::is_shell(exe) {
            return windows::unix_tool(&self.dirs, exe);
        }
        self.dirs.iter().find_map(|dir| program_in(dir, exe))
    }
}

/// The program that `name` means in `dir`.
fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        windows::program_in(dir, name)
    }
    #[cfg(not(windows))]
    {
        Some(dir.join(name)).filter(|path| is_executable_file(path))
    }
}

fn absolute_entries(path: Option<&OsStr>) -> Vec<PathBuf> {
    path.map(|p| {
        std::env::split_paths(p)
            .filter(|dir| dir.is_absolute())
            .collect()
    })
    .unwrap_or_default()
}

fn dedup(dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = std::collections::HashSet::new();
    dirs.into_iter()
        .filter(|dir| seen.insert(dir.clone()))
        .collect()
}

/// A regular file that the current user may execute: the exec bit on Unix, a
/// program's extension or a script's `#!` on Windows.
pub fn is_executable_file(path: &Path) -> bool {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o111 != 0
            }
            #[cfg(windows)]
            {
                has_program_extension(path) || windows::is_script(path)
            }
            #[cfg(not(any(unix, windows)))]
            {
                true
            }
        }
        _ => false,
    }
}

/// Well-known install directories used beyond `PATH` (existence unchecked).
///
/// Covers the installers and version managers developers actually use:
/// user bins, npm/volta/asdf/mise shims, the default (or newest) nvm Node,
/// fnm's default alias, bun, cargo, pnpm home, Claude's local install,
/// Homebrew/Linuxbrew and common system directories. Nothing is executed.
#[cfg(windows)]
pub use windows::well_known_dirs;

#[cfg(not(windows))]
pub fn well_known_dirs(home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(h) = home {
        for sub in [
            ".local/bin",
            ".npm-global/bin",
            ".volta/bin",
            ".asdf/shims",
            ".local/share/mise/shims",
            ".bun/bin",
            ".cargo/bin",
            ".claude/local",
            ".opencode/bin",
        ] {
            dirs.push(h.join(sub));
        }
        dirs.extend(nvm_bin(h));
        let fnm_roots = [
            std::env::var_os("FNM_DIR").map(PathBuf::from),
            Some(h.join(".local/share/fnm")),
            Some(h.join("Library/Application Support/fnm")),
            Some(h.join(".fnm")),
        ];
        dirs.extend(
            fnm_roots
                .into_iter()
                .flatten()
                .map(|root| root.join("aliases/default/bin")),
        );
        let pnpm_homes = [
            std::env::var_os("PNPM_HOME").map(PathBuf::from),
            Some(h.join(".local/share/pnpm")),
            Some(h.join("Library/pnpm")),
        ];
        dirs.extend(pnpm_homes.into_iter().flatten());
        dirs.push(h.join(".linuxbrew/bin"));
    }
    for fixed in [
        "/usr/local/bin",
        "/usr/bin",
        "/opt/homebrew/bin",
        "/opt/local/bin",
        "/snap/bin",
        "/home/linuxbrew/.linuxbrew/bin",
    ] {
        dirs.push(PathBuf::from(fixed));
    }
    dirs
}

/// nvm's default Node `bin`: the `alias/default` version (or prefix) when
/// installed, otherwise the newest installed version.
#[cfg(not(windows))]
fn nvm_bin(home: &Path) -> Option<PathBuf> {
    let root = std::env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".nvm"));
    nvm_default_bin(&root)
}

#[cfg(not(windows))]
fn nvm_default_bin(root: &Path) -> Option<PathBuf> {
    let mut versions: Vec<(Vec<u64>, PathBuf)> = std::fs::read_dir(root.join("versions/node"))
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let version = name
                .strip_prefix('v')?
                .split('.')
                .map(|part| part.parse().ok())
                .collect::<Option<Vec<u64>>>()?;
            Some((version, entry.path().join("bin")))
        })
        .collect();
    versions.sort();
    let alias = std::fs::read_to_string(root.join("alias/default")).unwrap_or_default();
    let wanted: Option<Vec<u64>> = alias
        .trim()
        .trim_start_matches('v')
        .split('.')
        .map(|part| part.parse().ok())
        .collect();
    let chosen = wanted
        .filter(|w| !w.is_empty())
        .and_then(|w| versions.iter().rev().find(|(v, _)| v.starts_with(&w)))
        .or_else(|| versions.last());
    chosen.map(|(_, bin)| bin.clone())
}

/// Existing executable candidates named `exe` in [`well_known_dirs`].
pub fn fallback_candidates(exe: &str, home: Option<&Path>) -> Vec<PathBuf> {
    well_known_dirs(home)
        .into_iter()
        .filter_map(|dir| program_in(&dir, exe))
        .collect()
}

/// The real home folder, also in tests.
fn home_dir() -> Option<PathBuf> {
    crate::paths::home()
}

/// The user's login shell: `$SHELL` when it is an executable absolute path,
/// otherwise the platform default.
fn login_shell() -> Option<PathBuf> {
    std::env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|shell| shell.is_absolute() && is_executable_file(shell))
        .or_else(|| {
            let defaults: &[&str] = if cfg!(target_os = "macos") {
                &["/bin/zsh", "/bin/bash", "/bin/sh"]
            } else {
                &["/bin/bash", "/bin/sh"]
            };
            defaults
                .iter()
                .map(PathBuf::from)
                .find(|shell| is_executable_file(shell))
        })
}

/// Ask `shell` (interactive login mode, so rc files load) for its `PATH`.
///
/// Runs with null stdin, in a new session without a controlling terminal,
/// with `ORCHEVIA_RESOLVING_ENVIRONMENT=1` so rc files can skip slow work.
/// The value is read between unique marker lines, so banners and other rc
/// output are ignored. Exceeding `timeout` stops the shell's process group.
pub fn login_shell_path(shell: &Path, timeout: Duration) -> Result<OsString, String> {
    let marker = format!("__ORCHEVIA_PATH_{}__", uuid::Uuid::new_v4().simple());
    let script = format!("echo {marker}; printenv PATH; echo {marker}");
    let mut cmd = std::process::Command::new(shell);
    cmd.args(["-i", "-l", "-c", &script])
        .env("ORCHEVIA_RESOLVING_ENVIRONMENT", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: the closure runs in the forked child before exec and only
        // calls setsid, which is async-signal-safe and touches no shared memory.
        // A new session keeps an interactive shell from claiming a terminal.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let mut child = crate::process::spawn_retrying(|| cmd.spawn())
        .map_err(|e| format!("Could not start login shell {}: {e}", shell.display()))?;
    // Dropping the group stops whatever the probe shell left running.
    let group = crate::process::ProcessGroup::of(&mut child)
        .map_err(|e| format!("Could not start login shell {}: {e}", shell.display()))?;
    let (sender, receiver) = std::sync::mpsc::channel::<Vec<u8>>();
    // Detached and never joined. If an rc file starts a daemon that leaves this
    // session yet keeps stdout open, the reader stays parked on `read` (one idle
    // thread per refresh, no locks held) instead of delaying the result.
    let reader = child.stdout.take().map(|mut stdout| {
        std::thread::Builder::new()
            .name("orchevia-shell-path".into())
            .spawn(move || {
                let mut chunk = [0u8; 8192];
                loop {
                    match stdout.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            if sender.send(chunk[..n].to_vec()).is_err() {
                                break;
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            })
    });
    if !matches!(reader, Some(Ok(_))) {
        drop(group);
        let _ = child.kill();
        let _ = child.wait();
        return Err("Could not read the login shell output.".into());
    }
    let deadline = Instant::now() + timeout;
    let mut output = Vec::new();
    // Stop as soon as both markers arrived: an rc file may leave a background
    // job holding stdout open after the shell itself has finished.
    let parsed = loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match receiver.recv_timeout(left.min(Duration::from_millis(50))) {
            Ok(chunk) => {
                let keep = chunk
                    .len()
                    .min(MAX_SHELL_OUTPUT.saturating_sub(output.len()));
                output.extend_from_slice(&chunk[..keep]);
                if let Some(value) = parse_login_path(&String::from_utf8_lossy(&output), &marker) {
                    break Ok(value);
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                break parse_login_path(&String::from_utf8_lossy(&output), &marker)
                    .ok_or_else(|| "Login shell output did not contain a PATH value.".to_string());
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) if left.is_zero() => {
                break Err(format!(
                    "Login shell did not report PATH within {}s.",
                    timeout.as_secs()
                ));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
    };
    drop(receiver);
    // Let a shell that answered exit on its own; then stop anything it left.
    let exit_deadline = Instant::now() + Duration::from_millis(500);
    while parsed.is_ok() && matches!(child.try_wait(), Ok(None)) && Instant::now() < exit_deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(group);
    let _ = child.kill();
    let _ = child.wait();
    parsed.map(OsString::from)
}

/// The value printed between the first two `marker` lines, ignoring rc noise.
fn parse_login_path(output: &str, marker: &str) -> Option<String> {
    let mut lines = output.lines().map(|line| line.trim_end_matches('\r'));
    lines.find(|line| line.trim() == marker)?;
    let mut value: Option<&str> = None;
    for line in lines {
        if line.trim() == marker {
            return value
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string);
        }
        if value.is_none() && !line.trim().is_empty() {
            value = Some(line);
        }
    }
    None
}

/// Resolve the search environment through `shell`, falling back safely.
pub fn resolve_search_environment(
    shell: Option<&Path>,
    home: Option<&Path>,
    timeout: Duration,
) -> SearchEnvironment {
    let current = std::env::var_os("PATH");
    // Windows keeps the `PATH` of new programs in the registry, so a tool that
    // was just installed is found without a new start of Orchevia.
    #[cfg(windows)]
    let result = {
        let _ = (shell, timeout);
        windows::registered_path().ok_or_else(|| "The PATH setting could not be read.".to_string())
    };
    #[cfg(not(windows))]
    let result = match shell {
        Some(shell) => login_shell_path(shell, timeout),
        None => Err("No login shell found.".to_string()),
    };
    match result {
        Ok(login) if !absolute_entries(Some(&login)).is_empty() => {
            SearchEnvironment::from_login(&login, current.as_deref(), home)
        }
        Ok(_) => SearchEnvironment::fallback(
            current.as_deref(),
            home,
            Some("Login shell PATH had no absolute directories.".into()),
        ),
        Err(note) => SearchEnvironment::fallback(current.as_deref(), home, Some(note)),
    }
}

struct SearchState {
    env: Option<Arc<SearchEnvironment>>,
    resolving: bool,
    resolved_at: Option<Instant>,
    /// Bare executable name → resolved path for the current environment.
    cache: HashMap<String, PathBuf>,
    catalogs: HashMap<(String, PathBuf), crate::agent_speed::ModelCatalog>,
}

fn search_state() -> &'static (Mutex<SearchState>, Condvar) {
    static STATE: OnceLock<(Mutex<SearchState>, Condvar)> = OnceLock::new();
    STATE.get_or_init(|| {
        (
            Mutex::new(SearchState {
                env: None,
                resolving: false,
                resolved_at: None,
                cache: HashMap::new(),
                catalogs: HashMap::new(),
            }),
            Condvar::new(),
        )
    })
}

fn process_fallback() -> SearchEnvironment {
    SearchEnvironment::fallback(
        std::env::var_os("PATH").as_deref(),
        home_dir().as_deref(),
        None,
    )
}

/// The current search environment, without waiting: the last resolved
/// environment, or the safe fallback before the first resolution finishes.
/// Synchronous UI commands and spawns therefore never block on a login shell,
/// and library users and tests never spawn a shell implicitly.
pub fn search_environment() -> Arc<SearchEnvironment> {
    let (lock, _) = search_state();
    let Ok(mut guard) = lock.lock() else {
        return Arc::new(process_fallback());
    };
    Arc::clone(
        guard
            .env
            .get_or_insert_with(|| Arc::new(process_fallback())),
    )
}

/// Wait (bounded) for an in-flight resolution, then return the environment.
/// Only the blocking refresh path uses this.
fn resolved_search_environment() -> Arc<SearchEnvironment> {
    let (lock, changed) = search_state();
    let Ok(mut guard) = lock.lock() else {
        return Arc::new(process_fallback());
    };
    let deadline = Instant::now() + SHELL_RESOLVE_TIMEOUT + Duration::from_secs(1);
    while guard.resolving {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        guard = match changed.wait_timeout(guard, left) {
            Ok((guard, _)) => guard,
            Err(_) => return Arc::new(process_fallback()),
        };
    }
    drop(guard);
    search_environment()
}

/// Whether a person typed the command in a terminal. Windows answers this
/// only when nobody reads from the input at that moment, so a program that
/// listens there asks once before it begins.
pub fn in_terminal() -> bool {
    use std::io::IsTerminal;
    static SAID: OnceLock<bool> = OnceLock::new();
    *SAID.get_or_init(|| std::io::stdin().is_terminal())
}

/// Resolve the login shell `PATH` again and drop cached lookups. Blocking
/// (up to [`SHELL_RESOLVE_TIMEOUT`]); call it off the UI thread. Concurrent
/// or just-completed resolutions are reused instead of starting another shell.
pub fn refresh_search_environment() -> Arc<SearchEnvironment> {
    let (lock, _) = search_state();
    if let Ok(guard) = lock.lock() {
        if guard.resolving
            || guard
                .resolved_at
                .is_some_and(|at| at.elapsed() < REFRESH_COALESCE)
        {
            drop(guard);
            return resolved_search_environment();
        }
    }
    install_search_environment(|| {
        if in_terminal() {
            let mut env = process_fallback();
            env.source = SearchPathSource::Terminal;
            return env;
        }
        resolve_search_environment(
            login_shell().as_deref(),
            home_dir().as_deref(),
            SHELL_RESOLVE_TIMEOUT,
        )
    })
}

fn install_search_environment(
    resolve: impl FnOnce() -> SearchEnvironment,
) -> Arc<SearchEnvironment> {
    let (lock, _) = search_state();
    match lock.lock() {
        Ok(mut guard) if !guard.resolving => guard.resolving = true,
        Ok(guard) => {
            drop(guard);
            return resolved_search_environment();
        }
        Err(_) => return Arc::new(resolve()),
    }
    /// Clears `resolving` even if `resolve` unwinds, so lookups never wait on
    /// a resolution that can no longer finish.
    struct Resolving<'a>(&'a (Mutex<SearchState>, Condvar));
    impl Drop for Resolving<'_> {
        fn drop(&mut self) {
            let (lock, changed) = self.0;
            if let Ok(mut guard) = lock.lock() {
                guard.resolving = false;
            }
            changed.notify_all();
        }
    }
    let resolving = Resolving(search_state());
    let env = Arc::new(resolve());
    if let Ok(mut guard) = lock.lock() {
        guard.env = Some(Arc::clone(&env));
        guard.resolved_at = Some(Instant::now());
        guard.cache.clear();
        guard.catalogs.clear();
    }
    drop(resolving);
    env
}

pub(crate) fn remember_catalog(env: &Arc<SearchEnvironment>, tool: &ToolStatus) {
    if let (Ok(mut state), Some(path), Some(catalog)) =
        (search_state().0.lock(), &tool.path, &tool.catalog)
    {
        if state.env.as_ref().is_some_and(|e| Arc::ptr_eq(e, env)) {
            state
                .catalogs
                .insert((tool.id.clone(), PathBuf::from(path)), catalog.clone());
        }
    }
}

pub(crate) fn profile_catalog(
    profile: &crate::agents::AgentProfile,
) -> Option<crate::agent_speed::ModelCatalog> {
    let path = find_executable(&profile.effective_executable())?;
    search_state()
        .0
        .lock()
        .ok()?
        .catalogs
        .get(&(profile.adapter.as_str().into(), path))
        .cloned()
}

/// The `PATH` value for every spawned child.
pub fn child_path() -> OsString {
    search_environment().path()
}

fn cached_lookup(
    env: &SearchEnvironment,
    cache: &mut HashMap<String, PathBuf>,
    exe: &str,
) -> Option<PathBuf> {
    if let Some(hit) = cache.get(exe) {
        // One stat keeps uninstalls and version switches from using a stale path.
        if is_executable_file(hit) {
            return Some(hit.clone());
        }
        cache.remove(exe);
    }
    let found = env.find(exe)?;
    cache.insert(exe.to_string(), found.clone());
    Some(found)
}

/// Find an executable on the search `PATH` (login shell, Orchevia's own
/// `PATH`, well-known install locations). A value containing a path
/// separator is checked as given. Pure lookup: never executes anything.
pub fn find_executable(exe: &str) -> Option<PathBuf> {
    let exe = exe.trim();
    if exe.is_empty() {
        return None;
    }
    // Orchevia does this work itself, so it is always there.
    if exe == crate::direct::PROGRAM {
        return Some(PathBuf::from(exe));
    }
    if exe.contains('/') || exe.contains('\\') {
        #[cfg(windows)]
        let path = windows::given_program(exe)?;
        #[cfg(not(windows))]
        let path = PathBuf::from(exe);
        return is_executable_file(&path).then_some(path);
    }
    let env = search_environment();
    let (lock, _) = search_state();
    match lock.lock() {
        Ok(mut guard) if guard.env.as_ref().is_some_and(|e| Arc::ptr_eq(e, &env)) => {
            cached_lookup(&env, &mut guard.cache, exe)
        }
        _ => env.find(exe),
    }
}

/// Resolve a bare executable name to an absolute path (see
/// [`find_executable`]). Pass-through when `exe` already contains a path
/// separator: explicit paths in profiles and nodes always win.
pub fn resolve_executable(exe: &str) -> Option<String> {
    let trimmed = exe.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        #[cfg(windows)]
        return windows::given_program(trimmed).map(|path| path.to_string_lossy().into_owned());
        #[cfg(not(windows))]
        return Some(trimmed.to_string());
    }
    find_executable(trimmed).map(|p| p.to_string_lossy().into_owned())
}

/// [`resolve_executable`], with a user-facing error explaining how to fix it.
pub fn require_executable(exe: &str) -> Result<String, String> {
    resolve_executable(exe).ok_or_else(|| {
        #[cfg(windows)]
        if let Some(message) = windows::missing_unix_tool(exe) {
            return message;
        }
        format!(
            "'{exe}' was not found on PATH (your login shell PATH and common install \
             locations were checked). Install it, or enter its full path in the AI or the \
             step. Then choose Look again in Settings → AI agents, or for other tools in \
             Settings → Tools & folders."
        )
    })
}

/// How long a `<exe> --version` probe may take before the tool is reported
/// without a version.
pub(crate) const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(5);

/// Run `<exe> <version_args>` with a short timeout; return the first line.
pub(crate) fn probe_version(exe: &std::path::Path, version_args: &[String]) -> Option<String> {
    let exe_str = exe.to_string_lossy().into_owned();
    let spec = CommandSpec {
        executable: exe_str,
        args: version_args.to_vec(),
        working_dir: None,
        stdin: None,
    };
    let result = run_command(&spec, Some(VERSION_PROBE_TIMEOUT)).ok()?;
    version_line(&result)
}

/// The version shown for a probe: the first non-empty output line (stdout
/// before stderr) of a run that exited successfully, at most 120 characters.
pub(crate) fn version_line(result: &crate::process::ProcessResult) -> Option<String> {
    if result.exit_code != Some(0) {
        return None;
    }
    let combined = format!("{}\n{}", result.stdout, result.stderr);
    combined
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(120).collect())
}

/// Test hook: put `dir` in front of the current search environment, as if the
/// login shell had reported it. Other directories stay, so concurrent tests
/// keep finding their tools.
#[cfg(test)]
pub(crate) fn prepend_search_dir_for_tests(dir: &Path) {
    let (lock, _) = search_state();
    let mut guard = lock.lock().expect("search state");
    let mut dirs = vec![dir.to_path_buf()];
    if let Some(current) = &guard.env {
        dirs.extend(current.dirs.iter().cloned());
    } else {
        dirs.extend(process_fallback().dirs);
    }
    // Installed directly under the lock: concurrent hooks or resolutions
    // cannot drop this directory.
    guard.env = Some(Arc::new(SearchEnvironment {
        dirs: dedup(dirs),
        source: SearchPathSource::LoginShell,
        note: None,
    }));
    guard.cache.clear();
    guard.catalogs.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(unix, windows))]
    #[test]
    fn newest_agent_wins_without_changing_explicit_paths_or_other_commands() {
        use crate::process::test_support::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let paths = [
            "0.9.9",
            "0.177.4",
            "0.166.0",
            "0.177.4-beta",
            "not-a-version",
            "99.0.0",
        ]
        .map(|v| {
            let path = dir.path().join(v);
            std::fs::write(&path, format!("#!/bin/sh\nif [ \"$1\" = --help ] && [ '{v}' != 99.0.0 ]; then echo 'exec [prompt]'; else echo codex-cli {v}; fi\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        });
        assert_eq!(
            best_agent(
                &paths,
                &["--version".into()],
                crate::agents::AdapterKind::Codex
            )
            .unwrap()
            .0,
            paths[1]
        );
        assert_eq!(
            find_executable(paths[2].to_str().unwrap()),
            Some(paths[2].clone())
        );
        assert_eq!(version_key("codex-cli 0.177.4"), Some(([0, 177, 4], true)));
    }

    /// Serializes tests that replace the process-wide search environment.
    static GLOBAL_ENV: Mutex<()> = Mutex::new(());

    #[test]
    fn missing_tool_reports_not_found() {
        let defs = vec![ToolDefinition {
            id: "nope".into(),
            display_name: "Nope".into(),
            executables: vec!["orchevia-definitely-missing-binary-xyz".into()],
            version_args: vec!["--version".into()],
        }];
        let statuses = discover_tools(&defs);
        assert_eq!(statuses.len(), 1);
        assert!(!statuses[0].installed);
        assert!(statuses[0].version.is_none());
    }

    #[test]
    fn echo_based_tool_is_discovered() {
        // `sh` should exist on every Unix dev machine; use it as a stand-in.
        let defs = vec![ToolDefinition {
            id: "sh".into(),
            display_name: "Shell".into(),
            executables: vec!["sh".into()],
            version_args: vec!["--version".into()],
        }];
        let statuses = discover_tools(&defs);
        assert!(statuses[0].installed);
        assert!(statuses[0].path.is_some());
    }

    #[test]
    fn preset_clis_are_registered_and_never_run_for_a_version() {
        let presets = cli_preset_tools();
        assert!(presets.len() >= 14, "every shared preset parses");
        let cursor = presets
            .iter()
            .find(|t| t.id == "cli-cursor")
            .expect("cursor preset");
        assert_eq!(cursor.executables, ["cursor-agent", "agent"]);
        assert!(presets.iter().all(|t| t.version_args.is_empty()));
        assert!(default_tools().iter().any(|t| t.id == "cli-ollama"));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn a_tool_without_version_arguments_is_found_without_running_it() {
        let dir = tempfile::tempdir().expect("tempdir");
        let marker = dir.path().join("ran");
        let exe = dir.path().join("orchevia-preset-probe-xyz");
        write_executable(
            &exe,
            &format!("#!/bin/sh\ntouch '{}'\necho 1.0\n", marker.display()),
        );
        let statuses = discover_tools(&[ToolDefinition {
            id: "cli-probe".into(),
            display_name: "Probe".into(),
            executables: vec![exe.to_string_lossy().into_owned()],
            version_args: Vec::new(),
        }]);
        assert!(statuses[0].installed);
        assert!(statuses[0].version.is_none());
        assert!(!marker.exists(), "found, never started");
    }

    #[cfg(unix)]
    #[test]
    fn a_program_linked_under_the_name_of_another_cli_counts_once() {
        let dir = tempfile::tempdir().expect("tempdir");
        let at = |name: &str| dir.path().join(name);
        write_executable(&at("grok"), "#!/bin/sh\n");
        std::os::unix::fs::symlink(at("grok"), at("agent")).expect("link");
        let tool = |id: &str, names: &[&str]| ToolDefinition {
            id: format!("{CLI_PRESET_PREFIX}{id}"),
            display_name: id.into(),
            executables: names
                .iter()
                .map(|name| at(name).to_string_lossy().into_owned())
                .collect(),
            version_args: Vec::new(),
        };
        let definitions = [
            tool("cursor", &["cursor-agent", "agent"]),
            tool("grok", &["grok"]),
        ];
        let installed = || -> Vec<bool> {
            discover_tools(&definitions)
                .iter()
                .map(|tool| tool.installed)
                .collect()
        };
        assert_eq!(installed(), [false, true]);
        // Cursor's own program is here too.
        write_executable(&at("cursor-agent"), "#!/bin/sh\nexec cursor\n");
        assert_eq!(installed(), [true, true]);
        // An older install of Cursor alone, under the name `agent`.
        std::fs::remove_file(at("grok")).expect("remove");
        std::fs::remove_file(at("agent")).expect("remove");
        std::fs::remove_file(at("cursor-agent")).expect("remove");
        write_executable(&at("agent"), "#!/bin/sh\n");
        assert_eq!(installed(), [true, false]);
    }

    #[cfg(unix)]
    #[test]
    fn a_saved_profile_never_starts_the_program_of_another_cli() {
        let dir = tempfile::tempdir().expect("tempdir");
        let at = |name: &str| dir.path().join(name);
        let find = |name: &str| Some(at(name)).filter(|path| path.exists());
        write_executable(&at("grok"), "#!/bin/sh\nexec grok-build\n");
        // Cursor's own older program.
        write_executable(&at("agent"), "#!/bin/sh\nexec cursor\n");
        assert_eq!(wrong_program_with("agent", find), None);
        // A copy of the script that starts Grok, and spaces in the profile.
        write_executable(&at("agent"), "#!/bin/sh\nexec grok-build\n");
        assert!(wrong_program_with(" agent ", find).is_some());
        std::fs::remove_file(at("agent")).expect("remove");
        std::os::unix::fs::symlink(at("grok"), at("agent")).expect("link");
        let problem = wrong_program_with("agent", find).expect("found");
        assert!(
            problem.contains("starts Grok") && problem.contains("'cursor-agent'"),
            "{problem}"
        );
        for own in ["grok", "cursor-agent", "claude"] {
            assert_eq!(wrong_program_with(own, find), None);
        }
        // A version manager starts the right one by its name.
        write_executable(&at("mise"), "#!/bin/sh\n");
        for name in ["grok", "agent"] {
            std::fs::remove_file(at(name)).expect("remove");
            std::os::unix::fs::symlink(at("mise"), at(name)).expect("link");
        }
        assert_eq!(wrong_program_with("agent", find), None);
    }

    /// Grok's installer for Windows makes `agent.exe` a copy of `grok.exe`.
    #[test]
    fn a_copy_of_a_windows_program_is_the_same_program() {
        let dir = tempfile::tempdir().expect("tempdir");
        let programs = |folder: &str, agent: &[u8]| {
            let folder = dir.path().join(folder);
            std::fs::create_dir_all(&folder).expect("folder");
            std::fs::write(folder.join("grok.exe"), [7; 200_000]).expect("grok");
            std::fs::write(folder.join("agent.exe"), agent).expect("agent");
            wrong_program_with("agent", |name| {
                Some(folder.join(format!("{name}.exe"))).filter(|path| path.exists())
            })
        };
        assert!(programs("bin", &[7; 200_000]).is_some());
        let mut other = [7; 200_000];
        other[199_999] = 8;
        assert_eq!(programs("bin", &other), None);
        // Scoop and others copy one starter, which goes by its own name.
        assert_eq!(programs("shims", &[7; 200_000]), None);
    }

    #[cfg(any(unix, windows))]
    fn write_executable(path: &Path, body: &str) {
        use crate::process::test_support::PermissionsExt;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, body).expect("write");
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn fallback_candidates_find_home_binaries() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bin_dir = dir.path().join(".local").join("bin");
        let exe = bin_dir.join("orchevia-fake-claude-xyz");
        write_executable(&exe, "#!/bin/sh\nexit 0\n");
        let found = fallback_candidates("orchevia-fake-claude-xyz", Some(dir.path()));
        assert_eq!(found, vec![exe]);
        assert!(
            fallback_candidates("orchevia-definitely-missing-xyz", Some(dir.path())).is_empty()
        );
    }

    #[test]
    fn fallback_candidates_reject_non_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        // A directory with the exe name must not match.
        std::fs::create_dir_all(dir.path().join(".local").join("bin").join("mydir"))
            .expect("mkdir");
        assert!(fallback_candidates("mydir", Some(dir.path())).is_empty());
    }

    #[test]
    fn resolve_executable_prefers_absolute_paths() {
        let dir = tempfile::tempdir().expect("tempdir");
        let exe = dir.path().join("my-tool");
        std::fs::write(&exe, "#!/bin/sh\nexit 0\n").expect("write");
        let abs = exe.to_string_lossy().into_owned();
        assert_eq!(resolve_executable(&abs).as_deref(), Some(abs.as_str()));
        assert!(resolve_executable("   ").is_none());
        assert!(require_executable("orchevia-definitely-missing-xyz").is_err());
    }

    #[test]
    fn default_registry_has_developer_tools_and_each_builtin_agent() {
        let tools = default_tools();
        assert_eq!(
            tools.len(),
            2 + crate::agents::AdapterKind::BUILTIN.len()
                + MEDIA_TOOL_IDS.len()
                + cli_preset_tools().len()
        );
        let ids: Vec<&str> = tools.iter().map(|t| t.id.as_str()).collect();
        assert!(ids.contains(&"git"));
        assert!(ids.contains(&"gh"));
        for media in MEDIA_TOOL_IDS {
            assert!(ids.contains(&media), "{media}");
        }
        let magick = tools.iter().find(|t| t.id == "imagemagick").unwrap();
        assert_eq!(magick.executables, ["magick", "convert"]);
        assert_eq!(magick.version_args, ["-version"]);
        for adapter in crate::agents::AdapterKind::BUILTIN {
            assert!(ids.contains(&adapter.as_str()));
        }
    }

    #[cfg(unix)]
    #[test]
    fn executables_need_the_exec_bit_and_cached_hits_are_revalidated() {
        use crate::process::test_support::PermissionsExt;
        let dir = tempfile::tempdir().expect("tempdir");
        let exe = dir.path().join("orchevia-exec-bit-xyz");
        std::fs::write(&exe, "#!/bin/sh\nexit 0\n").expect("write");
        let env = SearchEnvironment::fallback(Some(dir.path().as_os_str()), None, None);
        assert!(env.find("orchevia-exec-bit-xyz").is_none(), "no exec bit");
        assert!(!is_executable_file(&exe));
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        let mut cache = HashMap::new();
        assert_eq!(
            cached_lookup(&env, &mut cache, "orchevia-exec-bit-xyz"),
            Some(exe.clone())
        );
        assert_eq!(cache.get("orchevia-exec-bit-xyz"), Some(&exe));
        // A cached path that stops being executable is dropped, not reused.
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        assert_eq!(
            cached_lookup(&env, &mut cache, "orchevia-exec-bit-xyz"),
            None
        );
        assert!(cache.is_empty());
    }

    #[test]
    fn login_path_parsing_ignores_rc_noise() {
        let output =
            "Last login: Thu\n__M__ banner\n\n__M__\n\n/home/u/.nvm/bin:/usr/bin\n__M__\nbye\n";
        assert_eq!(
            parse_login_path(output, "__M__").as_deref(),
            Some("/home/u/.nvm/bin:/usr/bin")
        );
        assert_eq!(parse_login_path("no markers here", "__M__"), None);
        assert_eq!(parse_login_path("__M__\n\n__M__\n", "__M__"), None);
        assert_eq!(
            parse_login_path("__M__\r\n/bin\r\n__M__\r\n", "__M__").as_deref(),
            Some("/bin")
        );
    }

    #[cfg(unix)]
    #[test]
    fn login_path_comes_first_and_relative_entries_are_dropped() {
        let env = SearchEnvironment::from_login(
            OsStr::new("/login/bin:relative/bin::/usr/bin"),
            Some(OsStr::new("/usr/bin:/gui/bin:.")),
            None,
        );
        assert_eq!(env.source(), SearchPathSource::LoginShell);
        let dirs: Vec<_> = env.dirs().iter().take(3).cloned().collect();
        assert_eq!(
            dirs,
            [
                PathBuf::from("/login/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/gui/bin")
            ]
        );
        assert!(env.dirs().iter().all(|d| d.is_absolute()));
    }

    #[cfg(unix)]
    #[test]
    fn noisy_login_shell_reports_path_promptly_and_its_jobs_are_stopped() {
        let dir = tempfile::tempdir().expect("tempdir");
        let shell = dir.path().join("fake-shell");
        let job = dir.path().join("job.pid");
        let sleeper_file = dir.path().join("sleeper.pid");
        write_executable(
            &shell,
            &format!(
                "#!/bin/sh\necho 'Last login: today'\necho 'rc warning' >&2\nsleep 30 &\necho $! > {}\necho $$ > {}\nfor script; do :; done\nPATH=\"/orchevia-login-test/bin:$PATH\" /bin/sh -c \"$script\"\necho 'bye from zlogout'\n",
                shell_escape::unix::escape(sleeper_file.to_string_lossy()),
                shell_escape::unix::escape(job.to_string_lossy())
            ),
        );
        let started = Instant::now();
        let env = resolve_search_environment(Some(&shell), None, Duration::from_secs(5));
        // The rc job keeps stdout open; parsing stops at the markers instead.
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(
            env.source(),
            SearchPathSource::LoginShell,
            "{:?}",
            env.note()
        );
        assert_eq!(env.dirs()[0], PathBuf::from("/orchevia-login-test/bin"));
        let group: u32 = std::fs::read_to_string(&job)
            .expect("pid")
            .trim()
            .parse()
            .expect("number");
        let deadline = Instant::now() + Duration::from_secs(3);
        while crate::process::process_group_alive(group) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            !crate::process::process_group_alive(group),
            "rc job survived"
        );
        let sleeper = crate::process::test_support::recorded_pid(&sleeper_file);
        assert!(
            crate::process::test_support::stops(sleeper),
            "rc job survived"
        );
    }

    #[cfg(unix)]
    #[test]
    fn hung_login_shell_times_out_to_the_safe_fallback() {
        let dir = tempfile::tempdir().expect("tempdir");
        let shell = dir.path().join("hung-shell");
        write_executable(&shell, "#!/bin/sh\necho 'starting'\nsleep 30\n");
        let started = Instant::now();
        let env = resolve_search_environment(Some(&shell), None, Duration::from_millis(300));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
        assert_eq!(env.source(), SearchPathSource::Fallback);
        assert!(env.note().unwrap_or("").contains("did not report PATH"));
        // The fallback still carries Orchevia's own PATH.
        assert!(env.find("sh").is_some());
        let missing = resolve_search_environment(None, None, Duration::from_millis(300));
        assert_eq!(missing.source(), SearchPathSource::Fallback);
    }

    #[cfg(unix)]
    #[test]
    fn nvm_default_alias_or_newest_version_is_used() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join(".nvm");
        for version in ["v20.1.0", "v22.3.0", "v9.0.0"] {
            std::fs::create_dir_all(root.join("versions/node").join(version).join("bin"))
                .expect("mkdir");
        }
        let newest = root.join("versions/node/v22.3.0/bin");
        assert_eq!(nvm_default_bin(&root), Some(newest.clone()));
        std::fs::create_dir_all(root.join("alias")).expect("alias dir");
        std::fs::write(root.join("alias/default"), "20\n").expect("alias");
        assert_eq!(
            nvm_default_bin(&root),
            Some(root.join("versions/node/v20.1.0/bin"))
        );
        std::fs::write(root.join("alias/default"), "lts/*").expect("alias");
        assert_eq!(nvm_default_bin(&root), Some(newest));
        let dirs = well_known_dirs(Some(dir.path()));
        for expected in [
            ".bun/bin",
            ".cargo/bin",
            ".claude/local",
            ".opencode/bin",
            ".local/share/pnpm",
        ] {
            assert!(dirs.contains(&dir.path().join(expected)), "{expected}");
        }
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn children_get_the_resolved_path_for_env_shebangs() {
        let dir = tempfile::tempdir().expect("tempdir");
        let interpreters = dir.path().join("interpreters");
        write_executable(
            &interpreters.join("orchevia-fake-node-xyz"),
            "#!/bin/sh\nprintf 'fake-node ran %s' \"$(basename \"$1\")\"\n",
        );
        let cli = dir.path().join("cli").join("fake-claude");
        write_executable(&cli, "#!/usr/bin/env orchevia-fake-node-xyz\n");
        // Orchevia's own PATH cannot find the interpreter…
        let own = SearchEnvironment::fallback(std::env::var_os("PATH").as_deref(), None, None);
        assert!(own.find("orchevia-fake-node-xyz").is_none());
        // …but once the login shell reports it, the CLI's children can.
        let _global = GLOBAL_ENV.lock().unwrap_or_else(|e| e.into_inner());
        prepend_search_dir_for_tests(&interpreters);
        assert_eq!(
            find_executable("orchevia-fake-node-xyz"),
            Some(interpreters.join("orchevia-fake-node-xyz"))
        );
        let result = run_command(
            &CommandSpec {
                executable: cli.to_string_lossy().into_owned(),
                args: vec![],
                working_dir: None,
                stdin: None,
            },
            Some(Duration::from_secs(10)),
        )
        .expect("run");
        assert_eq!(result.exit_code, Some(0), "{}", result.stderr);
        assert_eq!(result.stdout, "fake-node ran fake-claude");
    }

    #[test]
    fn lookups_never_wait_for_an_in_flight_resolution_but_refresh_does() {
        let _global = GLOBAL_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let resolver = std::thread::spawn(move || {
            install_search_environment(|| {
                let _ = wait.recv_timeout(Duration::from_secs(3));
                (*search_environment()).clone()
            });
        });
        let deadline = Instant::now() + Duration::from_secs(2);
        while !search_state().0.lock().expect("state").resolving && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let started = Instant::now();
        let _ = search_environment();
        let _ = find_executable("sh");
        let _ = child_path();
        assert!(started.elapsed() < Duration::from_millis(500));
        let refresher = std::thread::spawn(|| {
            let started = Instant::now();
            let _ = refresh_search_environment();
            started.elapsed()
        });
        std::thread::sleep(Duration::from_millis(200));
        release.send(()).expect("release");
        resolver.join().expect("resolver");
        let waited = refresher.join().expect("refresher");
        // The refresh reused the in-flight resolution instead of starting a shell.
        assert!(waited >= Duration::from_millis(150), "{waited:?}");
        assert!(waited < Duration::from_secs(2), "{waited:?}");
    }

    #[test]
    fn a_failed_resolution_never_leaves_lookups_waiting() {
        let _global = GLOBAL_ENV.lock().unwrap_or_else(|e| e.into_inner());
        let result = std::panic::catch_unwind(|| {
            install_search_environment(|| panic!("resolver failed"));
        });
        assert!(result.is_err());
        let started = Instant::now();
        let _ = search_environment();
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(!search_state().0.lock().expect("state").resolving);
    }
}
