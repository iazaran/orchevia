//! Start Orchevia when the person signs in to the computer.
//!
//! One file in the person's own autostart folder does this: a desktop entry
//! on Linux, a launch agent on macOS. It exists only while the switch is on.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// Marks a start at sign-in. With background mode on, no window opens then.
pub const BACKGROUND_ARG: &str = "--background";

/// Set before a restart that the person waits for. A restart keeps the
/// arguments of the first start, which may ask for no window.
pub const SHOW_WINDOW_ONCE: &str = "window.showOnce";
const AGENT: &str = "dev.orchevia.app.login";

/// The file that starts this copy at sign-in, and its content.
struct Entry {
    path: PathBuf,
    text: String,
}

/// Quote an `Exec` argument. The desktop entry format has two levels: quotes
/// inside the argument, then backslashes in any value.
fn exec_argument(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '`' | '$' => {
                out.push_str("\\\\");
                out.push(c);
            }
            '\\' => out.push_str("\\\\\\\\"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn desktop_entry(exe: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Orchevia\nComment=Keeps your schedules and watchers running\nExec={} {BACKGROUND_ARG}\nIcon=orchevia\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
        exec_argument(exe)
    )
}

fn launch_agent(exe: &str) -> String {
    let exe = exe
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{AGENT}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{exe}</string>
    <string>{BACKGROUND_ARG}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
"#
    )
}

/// The file for `exe` on this platform. `None` where Orchevia cannot do this.
fn entry(platform: &str, home: Option<&Path>, config: Option<&OsStr>, exe: &Path) -> Option<Entry> {
    // The formats are text. A path that is not would start something else.
    let exe = exe.to_str().filter(|exe| !exe.contains(['\n', '\r']))?;
    match platform {
        // Desktops look for a file with the escaped `%%` in its name.
        "linux" if exe.contains('%') => None,
        "linux" => {
            let config = config
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .or_else(|| Some(home?.join(".config")))?;
            Some(Entry {
                path: config.join("autostart/orchevia.desktop"),
                text: desktop_entry(exe),
            })
        }
        "macos" => Some(Entry {
            path: home?.join(format!("Library/LaunchAgents/{AGENT}.plist")),
            text: launch_agent(exe),
        }),
        _ => None,
    }
}

/// The file to start: the AppImage itself, not the copy it mounts, and the
/// new program after a package update replaced the running one.
fn own_program() -> Option<PathBuf> {
    if let Some(image) = std::env::var_os("APPIMAGE") {
        return Some(PathBuf::from(image));
    }
    let exe = std::env::current_exe().ok()?;
    Some(replaced(&exe).unwrap_or(exe))
}

fn replaced(exe: &Path) -> Option<PathBuf> {
    let path = PathBuf::from(exe.to_str()?.strip_suffix(" (deleted)")?);
    path.exists().then_some(path)
}

fn own_entry() -> Option<Entry> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    entry(
        crate::desktop::platform(),
        home.as_deref(),
        std::env::var_os("XDG_CONFIG_HOME").as_deref(),
        &own_program()?,
    )
}

/// The desktop's own settings can switch an entry off without deleting it.
fn is_on(entry: &Entry) -> bool {
    std::fs::read_to_string(&entry.path).is_ok_and(|text| {
        !text.lines().any(|line| {
            let line = line.replace(' ', "").to_ascii_lowercase();
            line == "hidden=true" || line == "x-gnome-autostart-enabled=false"
        })
    })
}

fn write(entry: &Entry) -> Result<(), String> {
    let failed = |e: std::io::Error| {
        format!(
            "Could not write {}: {e}. Check that you can change this folder.",
            entry.path.display()
        )
    };
    if let Some(folder) = entry.path.parent() {
        std::fs::create_dir_all(folder).map_err(failed)?;
    }
    std::fs::write(&entry.path, &entry.text).map_err(failed)
}

fn switch(entry: &Entry, on: bool) -> Result<(), String> {
    if on {
        return write(entry);
    }
    match std::fs::remove_file(&entry.path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!(
            "Could not remove {}: {e}. Delete this file to stop starting Orchevia.",
            entry.path.display()
        )),
        _ => Ok(()),
    }
}

/// Follow this copy when it moved, for example to a new AppImage file.
fn follow(entry: &Entry) {
    if is_on(entry) && std::fs::read_to_string(&entry.path).is_ok_and(|text| text != entry.text) {
        let _ = write(entry);
    }
}

/// Whether Orchevia starts at sign-in. `None` where it cannot.
pub fn enabled() -> Option<bool> {
    own_entry().map(|entry| is_on(&entry))
}

pub fn set_enabled(on: bool) -> Result<(), String> {
    let entry = own_entry().ok_or("Orchevia cannot start by itself on this system.".to_string())?;
    switch(&entry, on)
}

/// Call once at startup.
pub fn refresh() {
    if let Some(entry) = own_entry() {
        follow(&entry);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("orchevia-login-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_one_entry_and_removes_it_again() {
        let home = scratch();
        let exe = Path::new("/opt/My Apps/Orchevia 1.1.AppImage");
        for (platform, file) in [
            ("linux", ".config/autostart/orchevia.desktop"),
            ("macos", "Library/LaunchAgents/dev.orchevia.app.login.plist"),
        ] {
            let entry = entry(platform, Some(&home), None, exe).unwrap();
            assert_eq!(entry.path, home.join(file));
            assert!(!is_on(&entry));
            switch(&entry, false).unwrap();
            switch(&entry, true).unwrap();
            assert!(is_on(&entry));
            let text = std::fs::read_to_string(&entry.path).unwrap();
            assert!(text.contains("/opt/My Apps/Orchevia 1.1.AppImage"));
            assert!(text.contains(BACKGROUND_ARG));
            switch(&entry, false).unwrap();
            assert!(!entry.path.exists());
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn follows_a_moved_copy_but_never_turns_itself_on() {
        let home = scratch();
        let at = |exe| entry("linux", Some(&home), None, Path::new(exe)).unwrap();
        follow(&at("/apps/one"));
        assert!(!is_on(&at("/apps/one")));
        switch(&at("/apps/one"), true).unwrap();
        follow(&at("/apps/two"));
        let path = at("/apps/two").path;
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("/apps/two"));
        // Switched off in the desktop's own settings.
        for line in ["X-GNOME-Autostart-enabled=false", "Hidden = true"] {
            std::fs::write(&path, format!("[Desktop Entry]\n{line}\n")).unwrap();
            assert!(!is_on(&at("/apps/two")));
            follow(&at("/apps/two"));
            assert!(std::fs::read_to_string(&path).unwrap().contains(line));
        }
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn paths_keep_their_meaning_in_both_formats() {
        assert_eq!(exec_argument("/a b/c"), "\"/a b/c\"");
        assert_eq!(exec_argument(r#"/a"$`\"#), "\"/a\\\\\"\\\\$\\\\`\\\\\\\\\"");
        assert!(launch_agent("/A & B/<x>").contains("<string>/A &amp; B/&lt;x&gt;</string>"));
        let config = OsStr::new("/etc/me");
        let custom = entry("linux", None, Some(config), Path::new("/x")).unwrap();
        assert_eq!(custom.path, Path::new("/etc/me/autostart/orchevia.desktop"));
        let home = Path::new("/home/me");
        let relative = OsStr::new("config");
        let ignored = entry("linux", Some(home), Some(relative), Path::new("/x")).unwrap();
        assert!(ignored.path.starts_with("/home/me/.config"));
        assert!(entry("linux", Some(home), None, Path::new("/a\nExec=b")).is_none());
        assert!(entry("linux", Some(home), None, Path::new("/50%/x")).is_none());
        assert!(entry("linux", None, None, Path::new("/x")).is_none());
        assert!(entry("windows", Some(home), None, Path::new("/x")).is_none());
        assert_eq!(replaced(Path::new("/bin/sh")), None);
        assert_eq!(
            replaced(Path::new("/bin/sh (deleted)")),
            Some(PathBuf::from("/bin/sh"))
        );
    }
}
