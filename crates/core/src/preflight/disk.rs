//! What a folder or file allows, asked without opening or making anything.

use std::path::{Path, PathBuf};

/// Below this a run can fail in the middle.
const NEARLY_FULL: u64 = 500 * 1024 * 1024;

#[derive(Clone, Copy)]
enum Wish {
    Read,
    Write,
}

pub(super) fn may_read(path: &Path) -> bool {
    may(path, Wish::Read)
}

pub(super) fn may_write(path: &Path) -> bool {
    may(path, Wish::Write)
}

#[cfg(unix)]
fn may(path: &Path, wish: Wish) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(name) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let enter = if path.is_dir() { libc::X_OK } else { 0 };
    let mode = match wish {
        Wish::Read => libc::R_OK,
        Wish::Write => libc::W_OK,
    };
    // SAFETY: the name ends with a zero and lives longer than the call, which
    // only answers and keeps nothing.
    unsafe { libc::access(name.as_ptr(), mode | enter) == 0 }
}

/// Windows tells only by trying whether a folder can be written, and a check
/// tries nothing. So only what is certain counts.
#[cfg(not(unix))]
fn may(path: &Path, wish: Wish) -> bool {
    match wish {
        Wish::Read if path.is_dir() => std::fs::read_dir(path).is_ok(),
        Wish::Read => std::fs::File::open(path).is_ok(),
        Wish::Write if path.is_dir() => true,
        Wish::Write => std::fs::metadata(path).is_ok_and(|meta| !meta.permissions().readonly()),
    }
}

/// The folder itself, or the nearest one above it that is there. What a run
/// saves makes the folders that are missing.
pub(super) fn nearest(path: &Path) -> Option<PathBuf> {
    path.ancestors()
        .find(|at| std::fs::symlink_metadata(at).is_ok())
        .map(Path::to_path_buf)
}

/// How much room is left where this folder is, when that is little.
pub(super) fn little_room(folder: &Path) -> Option<u64> {
    free(folder).filter(|left| *left < NEARLY_FULL)
}

/// The same disk gives the same answer.
#[cfg(unix)]
pub(super) fn disk_of(folder: &Path) -> String {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(folder).map_or_else(|_| String::new(), |meta| meta.dev().to_string())
}

#[cfg(not(unix))]
pub(super) fn disk_of(folder: &Path) -> String {
    let first = folder.components().next();
    first.map_or_else(String::new, |part| {
        part.as_os_str().to_string_lossy().to_uppercase()
    })
}

#[cfg(unix)]
#[allow(clippy::unnecessary_cast)] // The numbers have other sizes on macOS.
fn free(folder: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let name = std::ffi::CString::new(folder.as_os_str().as_bytes()).ok()?;
    // SAFETY: all fields are plain numbers, for which zero is a value.
    let mut about: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: the name ends with a zero, and both live longer than the call.
    let done = unsafe { libc::statvfs(name.as_ptr(), &raw mut about) };
    (done == 0).then(|| (about.f_bavail as u64).saturating_mul(about.f_frsize as u64))
}

#[cfg(windows)]
fn free(folder: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let name: Vec<u16> = folder.as_os_str().encode_wide().chain([0]).collect();
    let mut left = 0u64;
    // SAFETY: the name ends with a zero, and `left` outlives the call. The two
    // other answers are not wanted.
    let done = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            name.as_ptr(),
            &raw mut left,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (done != 0).then_some(left)
}

#[cfg(not(any(unix, windows)))]
fn free(_folder: &Path) -> Option<u64> {
    None
}

/// `120 MB`.
pub(super) fn megabytes(bytes: u64) -> String {
    format!("{} MB", bytes / (1024 * 1024))
}
