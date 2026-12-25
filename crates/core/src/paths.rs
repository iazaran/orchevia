//! Paths and files where systems differ.
//!
//! Windows names one file in several ways: `\\?\C:\a` and `C:\a`, `a/b` and
//! `a\b`, `Name` and `name`, `file` and `file.`. Checks that a path stays in a
//! folder compare what [`real`] returns, which is always the same way.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

/// The path without links, as the system knows it. On Windows without the
/// `\\?\` prefix, which most programs do not understand.
pub fn real(path: impl AsRef<Path>) -> io::Result<PathBuf> {
    let path = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    let path = windows::plain(&path);
    Ok(path)
}

/// The person's own folder.
pub fn home() -> Option<PathBuf> {
    std::env::var_os(HOME)
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
}

/// The variable that names the person's own folder.
pub const HOME: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };

/// Open the file at `path` itself. A link there is refused, not followed.
pub(crate) fn open_itself(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        options.open(path)
    }
    #[cfg(windows)]
    {
        windows::open_itself(options, path)
    }
    #[cfg(not(any(unix, windows)))]
    {
        options.open(path)
    }
}

/// Write a file that may exist already. The new one is written beside it first,
/// so a full disk or a crash never leaves the old one half overwritten.
pub fn replace(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    // The file that a link leads to, not the link.
    let path = if path.is_symlink() {
        real(path)?
    } else {
        path.to_path_buf()
    };
    let name = uuid::Uuid::new_v4().simple().to_string();
    let new = path.with_file_name(format!(".orchevia-{}.tmp", &name[..12]));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&new)?;
    let written = write(&mut file)
        .and_then(|()| {
            // Who may read it stays as it was.
            #[cfg(unix)]
            if let Ok(before) = std::fs::metadata(&path) {
                file.set_permissions(before.permissions())?;
            }
            file.sync_all()
        })
        .and_then(|()| {
            drop(file);
            std::fs::rename(&new, &path)
        });
    written.inspect_err(|_| {
        let _ = std::fs::remove_file(&new);
    })
}

/// Give a file another name in one step, and never over something that has
/// this name already.
pub(crate) fn move_to_free(from: &Path, to: &Path) -> io::Result<()> {
    match move_exclusively(from, to) {
        // This disk or system cannot do it.
        Err(error) if error.kind() == io::ErrorKind::Unsupported => {}
        done => return done,
    }
    // A second name for the same file is refused when the name is taken.
    match std::fs::hard_link(from, to) {
        Ok(()) => return std::fs::remove_file(from),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => return Err(error),
        Err(_) => {}
    }
    // Neither can this disk, such as some USB sticks. An empty file takes the
    // name first, which fails when anything has it, and only that one is
    // replaced.
    let taken = OpenOptions::new().write(true).create_new(true).open(to)?;
    drop(taken);
    if std::fs::symlink_metadata(to).is_ok_and(|ours| ours.is_file() && ours.len() == 0) {
        return std::fs::rename(from, to).inspect_err(|_| {
            let _ = std::fs::remove_file(to);
        });
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

/// Whether the file at `to` has this very name, when `here` is the same name
/// in other letters.
pub(crate) fn is_spelled(here: &Path, to: &Path) -> bool {
    let low = |path: &Path| path.to_string_lossy().to_lowercase();
    if here == to || low(here) != low(to) {
        return true;
    }
    let names = to.parent().map(std::fs::read_dir);
    names.is_some_and(|names| {
        names.is_ok_and(|names| {
            let mut names = names.flatten();
            names.any(|name| Some(name.file_name().as_os_str()) == to.file_name())
        })
    })
}

/// Give folders on the way to a file the letters they have in `to`, where the
/// disk takes `Docs` and `docs` for one folder. Both files are in `folder`.
pub(crate) fn spell_folders(folder: &Path, here: &Path, to: &Path) -> io::Result<()> {
    let inside = |path: &Path| path.parent()?.strip_prefix(folder).ok().map(PathBuf::from);
    let (Some(here), Some(to)) = (inside(here), inside(to)) else {
        return Ok(());
    };
    let mut at = folder.to_path_buf();
    for (now, then) in here.components().zip(to.components()) {
        let (now, then) = (now.as_os_str(), then.as_os_str());
        let new = at.join(then);
        if now != then {
            let old = at.join(now);
            let one = now.to_string_lossy().to_lowercase() == then.to_string_lossy().to_lowercase()
                && matches!((real(&old), real(&new)), (Ok(a), Ok(b)) if a == b);
            if !one {
                return Ok(());
            }
            std::fs::rename(&old, &new)?;
        }
        at = new;
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_vendor = "apple"))]
fn move_exclusively(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let name = |path: &Path| {
        std::ffi::CString::new(path.as_os_str().as_bytes())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
    };
    let (from, to) = (name(from)?, name(to)?);
    // SAFETY: both names end with a zero and live longer than the call, which
    // keeps neither of them.
    #[cfg(target_os = "linux")]
    let done = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    // SAFETY: as above.
    #[cfg(target_vendor = "apple")]
    let done = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if done == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error() {
        Some(libc::EINVAL | libc::ENOSYS | libc::ENOTSUP) => Err(io::ErrorKind::Unsupported.into()),
        _ => Err(error),
    }
}

#[cfg(windows)]
fn move_exclusively(from: &Path, to: &Path) -> io::Result<()> {
    windows::move_exclusively(from, to)
}

#[cfg(not(any(target_os = "linux", target_vendor = "apple", windows)))]
fn move_exclusively(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

/// Where an open file really is, as the system reports it.
#[cfg(target_os = "linux")]
pub(crate) fn of_open_file(file: &File) -> Option<PathBuf> {
    use std::os::unix::io::AsRawFd;
    std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()
}

#[cfg(target_os = "macos")]
pub(crate) fn of_open_file(file: &File) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::io::AsRawFd;
    let mut buf = vec![0u8; libc::PATH_MAX as usize + 1];
    // SAFETY: F_GETPATH writes at most PATH_MAX bytes and a NUL into `buf`,
    // which outlives the call; the descriptor belongs to `file`.
    let rc = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) };
    if rc == -1 {
        return None;
    }
    let len = buf.iter().position(|&b| b == 0)?;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..len])))
}

#[cfg(windows)]
pub(crate) use windows::of_open_file;

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
pub(crate) fn of_open_file(_file: &File) -> Option<PathBuf> {
    None
}

/// Whether the path starts from the folder it is used in. On Windows `\work`
/// and `C:work` are not absolute, but do not start there either.
pub fn is_relative(path: &Path) -> bool {
    !matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(_) | std::path::Component::RootDir)
    )
}

/// Whether `dir` is a folder to work in. On Windows `\work` and `C:work` depend
/// on where the app itself is, so they are not. `/` alone is one: steps that need
/// no folder run there.
pub fn is_folder(dir: &str) -> bool {
    let dir = Path::new(dir);
    (dir.is_absolute() || is_relative(dir) || dir == Path::new("/")) && dir.is_dir()
}

/// Whether a look at this path would ask another computer or a device:
/// `\\server\share`, `\\.\COM1`. Windows signs the person in there on its own.
pub fn is_elsewhere(path: &str) -> bool {
    let slash = |c: char| matches!(c, '/' | '\\');
    let path = path.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '"' | '\''));
    cfg!(windows) && path.starts_with(slash) && path[1..].starts_with(slash)
}

/// Whether Windows itself hides the file or folder.
pub fn is_hidden_by_system(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
        std::fs::symlink_metadata(path)
            .is_ok_and(|found| found.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// The path with `/` between its parts, as shared files and the interface
/// write it on every system.
pub(crate) fn with_slashes(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.into_owned()
    }
}

/// A path that a program wrote. On Windows, the tools of Git for Windows write
/// `/c/work` for `C:\work`.
pub(crate) fn from_output(text: &str) -> PathBuf {
    if cfg!(windows) {
        if let Some(path) = drive_path(text) {
            return path.into();
        }
    }
    text.into()
}

fn drive_path(text: &str) -> Option<String> {
    let mut parts = text.strip_prefix('/')?.splitn(2, '/');
    let (drive, rest) = (parts.next()?, parts.next()?);
    let letter = drive.len() == 1 && drive.bytes().all(|b| b.is_ascii_alphabetic());
    letter.then(|| format!("{}:/{rest}", drive.to_ascii_uppercase()))
}

/// Whether two open files are one file.
#[cfg(unix)]
pub(crate) fn same_file(a: &File, b: &File) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let (a, b) = (a.metadata()?, b.metadata()?);
    Ok(a.dev() == b.dev() && a.ino() == b.ino())
}

#[cfg(windows)]
pub(crate) use windows::same_file;

/// How many names an open file has. A second one can be anywhere else.
#[cfg(unix)]
pub(crate) fn names_of(file: &File) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    Ok(file.metadata()?.nlink())
}

#[cfg(windows)]
pub(crate) use windows::names_of;

/// A name that Windows keeps for a device (`CON`, `nul.txt`) or changes when
/// it stores it (`report.`). A file with such a name cannot be made there, or
/// ends up somewhere else.
pub fn unusable_on_windows(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let stem = stem.to_ascii_uppercase();
    let numbered = |kind: &str| {
        stem.strip_prefix(kind).is_some_and(|number| {
            let mut digits = number.chars();
            matches!(digits.next(), Some('1'..='9' | '¹' | '²' | '³')) && digits.next().is_none()
        })
    };
    name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
        || matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        || numbered("COM")
        || numbered("LPT")
}

/// Whether Windows would look for a device, or for another file, instead of a
/// part of this path: `C:\work\NUL`. Nothing may look at such a path first.
pub fn names_a_device(path: &Path) -> bool {
    use std::path::Component;
    let unusable = |part: Component<'_>| {
        matches!(part, Component::Normal(name)
        if name.to_str().is_none_or(unusable_on_windows))
    };
    cfg!(windows) && path.components().any(unusable)
}

#[cfg(windows)]
mod windows {
    use super::unusable_on_windows;
    use std::ffi::OsString;
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Path, PathBuf, Prefix};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, GetFinalPathNameByHandleW, MoveFileExW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_NAME_NORMALIZED, VOLUME_NAME_DOS,
    };

    /// `\\?\C:\a` as `C:\a`, and `\\?\UNC\server\share` as `\\server\share`.
    /// Unchanged where the short form would mean something else.
    pub(super) fn plain(path: &Path) -> PathBuf {
        let mut parts = path.components();
        let Some(Component::Prefix(prefix)) = parts.next() else {
            return path.to_path_buf();
        };
        let mut plain = match prefix.kind() {
            Prefix::VerbatimDisk(drive) => OsString::from(format!("{}:", char::from(drive))),
            Prefix::VerbatimUNC(server, share) => {
                let mut start = OsString::from(r"\\");
                start.push(server);
                start.push(r"\");
                start.push(share);
                start
            }
            _ => return path.to_path_buf(),
        };
        plain.push(r"\");
        let mut plain = PathBuf::from(plain);
        for part in parts {
            match part {
                Component::RootDir => {}
                Component::Normal(name)
                    if name.to_str().is_some_and(|name| !unusable_on_windows(name)) =>
                {
                    plain.push(name);
                }
                _ => return path.to_path_buf(),
            }
        }
        plain
    }

    pub(super) fn open_itself(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
        let file = options
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let found = file.metadata()?;
        if found.file_type().is_symlink() {
            return Err(io::Error::other("This is a link, not a file."));
        }
        if found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
            return Ok(file);
        }
        // Not a link, but a file that a service such as OneDrive provides. Its
        // content comes through a normal open, which has to reach the same file.
        let content = options.custom_flags(0).open(path)?;
        if same_file(&file, &content)? {
            Ok(content)
        } else {
            Err(io::Error::other("The file changed while it was opened."))
        }
    }

    pub(super) fn move_exclusively(from: &Path, to: &Path) -> io::Result<()> {
        let name =
            |path: &Path| -> Vec<u16> { path.as_os_str().encode_wide().chain(Some(0)).collect() };
        let (from, to) = (name(from), name(to));
        // SAFETY: both names end with a zero and live longer than the call.
        // Without the flag to replace, a name that is taken is refused.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn about(file: &File) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: `file` keeps the handle open, and `info` is a valid place
        // for the structure that this call writes.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info)
    }

    pub(crate) fn names_of(file: &File) -> io::Result<u64> {
        Ok(u64::from(about(file)?.nNumberOfLinks))
    }

    pub(crate) fn same_file(a: &File, b: &File) -> io::Result<bool> {
        let id = |file: &File| {
            let info = about(file)?;
            Ok::<_, io::Error>((
                info.dwVolumeSerialNumber,
                info.nFileIndexHigh,
                info.nFileIndexLow,
            ))
        };
        Ok(id(a)? == id(b)?)
    }

    pub(crate) fn of_open_file(file: &File) -> Option<PathBuf> {
        // The longest path that Windows knows.
        let mut buffer = vec![0u16; 32_768];
        // SAFETY: `file` keeps the handle open, and the call writes at most
        // the given number of characters into `buffer`.
        let written = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                u32::try_from(buffer.len()).ok()?,
                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
            )
        };
        let name = buffer.get(..usize::try_from(written).ok()?)?;
        (!name.is_empty()).then(|| plain(Path::new(&OsString::from_wide(name))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_replaced_whole_or_not_at_all() {
        use std::io::Write;
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("orders.csv");
        replace(&path, |file| file.write_all(b"first")).unwrap();
        // The disk is full in the middle.
        let failed = replace(&path, |file| {
            file.write_all(b"sec")?;
            Err(io::ErrorKind::StorageFull.into())
        });
        assert_eq!(failed.unwrap_err().kind(), io::ErrorKind::StorageFull);
        assert_eq!(std::fs::read(&path).unwrap(), b"first");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let own = std::fs::Permissions::from_mode(0o600);
            std::fs::set_permissions(&path, own).unwrap();
            let link = folder.path().join("link.csv");
            std::os::unix::fs::symlink(&path, &link).unwrap();
            replace(&link, |file| file.write_all(b"second")).unwrap();
            assert!(link.is_symlink());
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        #[cfg(not(unix))]
        replace(&path, |file| file.write_all(b"second")).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"second");
    }

    #[test]
    fn names_that_windows_cannot_keep_are_known_everywhere() {
        for name in [
            "CON",
            "nul",
            "Aux.txt",
            "com1.tar.gz",
            "LPT9",
            "COM¹",
            "con .txt",
            "CONOUT$",
            "report.",
            "report ",
            "a:b",
            "what?.md",
            "tab\there",
        ] {
            assert!(unusable_on_windows(name), "{name}");
        }
        for name in ["console", "com0", "com10", "nulls.txt", ".env", "a.b", "é"] {
            assert!(!unusable_on_windows(name), "{name}");
        }
    }

    #[test]
    fn a_file_never_takes_the_name_of_another_one() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        std::fs::write(&a, "a").unwrap();
        move_to_free(&a, &b).unwrap();
        assert!(!a.exists());
        std::fs::write(&a, "new").unwrap();
        assert!(move_to_free(&a, &b).is_err());
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "new");
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "a");
    }

    #[test]
    fn a_drive_as_git_for_windows_writes_it_is_understood() {
        assert_eq!(drive_path("/c/work/a.md").as_deref(), Some("C:/work/a.md"));
        for other in ["/work/a.md", "/c", "c/work", "", "/1/a"] {
            assert_eq!(drive_path(other), None, "{other}");
        }
    }

    #[test]
    fn a_relative_path_names_no_root() {
        for relative in ["a/b", "../a", "./a", ""] {
            assert!(is_relative(Path::new(relative)), "{relative}");
        }
        assert!(!is_relative(Path::new("/a")));
        #[cfg(windows)]
        for rooted in ["\\a", "C:a", "C:\\a", "\\\\server\\a"] {
            assert!(!is_relative(Path::new(rooted)), "{rooted}");
        }
    }

    #[test]
    fn a_folder_to_work_in_does_not_depend_on_the_drive_of_the_app() {
        let dir = tempfile::tempdir().unwrap();
        assert!(is_folder(dir.path().to_str().unwrap()));
        assert!(is_folder(".") && is_folder("/"));
        assert!(!is_folder(dir.path().join("missing").to_str().unwrap()));
        #[cfg(windows)]
        {
            let here = std::env::current_dir().unwrap();
            let here = here.to_str().unwrap().split_once(':').unwrap().1;
            assert!(is_folder("\\"));
            for depends in [here, "C:", "C:."] {
                assert!(Path::new(depends).is_dir(), "{depends}");
                assert!(!is_folder(depends), "{depends}");
            }
        }
    }

    #[test]
    fn an_opened_file_is_the_file_itself() {
        let dir = tempfile::tempdir().unwrap();
        let root = real(dir.path()).unwrap();
        let path = root.join("note.txt");
        std::fs::write(&path, "one").unwrap();
        std::fs::write(root.join("other.txt"), "two").unwrap();
        let open = |path: &Path| open_itself(OpenOptions::new().read(true), path);
        let file = open(&path).unwrap();
        assert!(same_file(&file, &open(&path).unwrap()).unwrap());
        assert!(!same_file(&file, &open(&root.join("other.txt")).unwrap()).unwrap());
        if cfg!(any(target_os = "linux", target_os = "macos", windows)) {
            assert_eq!(of_open_file(&file), Some(path));
        }
        assert!(open(&root.join("missing.txt")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("secret.txt");
        std::fs::write(&target, "secret").unwrap();
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(open_itself(OpenOptions::new().read(true), &link).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_link_is_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("secret.txt");
        std::fs::write(&target, "secret").unwrap();
        let link = dir.path().join("link.txt");
        std::os::windows::fs::symlink_file(&target, &link).unwrap();
        assert!(open_itself(OpenOptions::new().read(true), &link).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn real_paths_have_the_usual_form_and_the_names_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("Mixed Case")).unwrap();
        let root = real(dir.path()).unwrap();
        assert!(!root.to_str().unwrap().starts_with(r"\\?\"), "{root:?}");
        let found = real(root.join("mixed CASE")).unwrap();
        assert_eq!(found, root.join("Mixed Case"));
        assert!(found.starts_with(&root));
        for (given, plain) in [
            (r"\\?\C:\a\b.txt", r"C:\a\b.txt"),
            (r"\\?\c:\", r"C:\"),
            (r"\\?\UNC\server\share\a", r"\\server\share\a"),
            // The short form of these is another file.
            (r"\\?\C:\a\nul", r"\\?\C:\a\nul"),
            (r"\\?\C:\a.\b", r"\\?\C:\a.\b"),
            (r"C:\a", r"C:\a"),
        ] {
            let result = windows::plain(Path::new(given));
            assert_eq!(result.as_os_str(), std::ffi::OsStr::new(plain), "{given}");
        }
    }
}
