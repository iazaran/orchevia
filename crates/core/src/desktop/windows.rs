//! Open files, folders and links the way Explorer does.

use std::ffi::OsStr;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows_sys::Win32::UI::Shell::{
    ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems, ShellExecuteExW, SEE_MASK_NOASYNC,
    SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

/// Ask the shell on a thread of its own, set up as the shell wants it.
fn with_shell(
    what: &str,
    ask: impl FnOnce() -> io::Result<()> + Send + 'static,
) -> Result<(), String> {
    std::thread::spawn(move || {
        // SAFETY: this thread is new and ends right after, so nothing else on it
        // asked for another kind of set-up.
        let ready = unsafe {
            CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            )
        };
        let result = ask();
        if ready >= 0 {
            // SAFETY: it ends the set-up above, on the same thread.
            unsafe { CoUninitialize() };
        }
        result
    })
    .join()
    .unwrap_or_else(|_| Err(io::Error::other("the Windows shell did not answer")))
    .map_err(|e| format!("Could not open the {what}: {e}"))
}

/// Open a link, a file or a folder with the app that Windows has for it.
pub(super) fn open(target: &OsStr, what: &str) -> Result<(), String> {
    let mut target = target.to_os_string();
    // `report` may be a folder beside a program `report.exe`.
    if Path::new(&target).is_dir() {
        target.push(r"\");
    }
    let target = wide(&target);
    with_shell(what, move || {
        let mut info = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            // The thread ends right after the call.
            fMask: SEE_MASK_NOASYNC,
            lpFile: target.as_ptr(),
            nShow: SW_SHOWNORMAL,
            ..Default::default()
        };
        // SAFETY: `info` has its own size, and its text ends in zero and lives
        // during the call. Everything else is empty, which the shell allows.
        match unsafe { ShellExecuteExW(&mut info) } {
            0 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        }
    })
}

/// Show a file in its folder, selected.
pub(super) fn select(path: &Path) -> Result<(), String> {
    let path = wide(path.as_os_str());
    with_shell("folder", move || {
        // SAFETY: the path ends in zero and lives during the call.
        let item = unsafe { ILCreateFromPathW(path.as_ptr()) };
        if item.is_null() {
            return Err(io::ErrorKind::NotFound.into());
        }
        // SAFETY: `item` is the item that was just made. With no list of files
        // the shell selects it in its folder.
        let code = unsafe { SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0) };
        // SAFETY: made above, freed once and not used again.
        unsafe { ILFree(item) };
        if code < 0 {
            return Err(io::Error::from_raw_os_error(code));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_not_there_is_an_error_and_not_a_crash() {
        let missing = std::env::temp_dir().join("orchevia-not-there").join("a");
        let error = select(&missing).unwrap_err();
        assert!(error.starts_with("Could not open the folder"), "{error}");
    }
}
