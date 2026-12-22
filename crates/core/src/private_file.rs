//! New files that only the person who runs Orchevia can read: backups, and
//! copies of results.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::Path;

/// Create `path`, which must not exist yet. Nobody else can open it at any
/// time, also in a folder that is open to others. Where that is not possible
/// there is no file.
pub(crate) fn create(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        windows::create(&mut options, path)
    }
    #[cfg(not(windows))]
    {
        options.open(path)
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::mem::{size_of, size_of_val};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{LocalFree, GENERIC_READ, GENERIC_WRITE};
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{GetVolumeInformationByHandleW, WRITE_DAC};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// From `winnt.h`: the drive keeps who may open a file.
    const FILE_PERSISTENT_ACLS: u32 = 8;

    pub(super) fn create(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
        // A new file starts with the permissions of its folder. Nobody can share
        // it until it has its own, and it is empty until then.
        let file = options
            .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
            .share_mode(0)
            .open(path)?;
        if let Err(error) = protect(&file) {
            drop(file);
            let _ = std::fs::remove_file(path);
            let error = match error.kind() {
                io::ErrorKind::Unsupported => error,
                kind => io::Error::new(
                    kind,
                    format!("Windows could not make the file private to you: {error}"),
                ),
            };
            return Err(error);
        }
        Ok(file)
    }

    fn check(result: i32) -> io::Result<()> {
        if result == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    /// Memory that Windows made for an answer.
    struct Answer(*mut c_void);

    impl Drop for Answer {
        fn drop(&mut self) {
            // SAFETY: the calls below hand over this memory, to be freed this way.
            unsafe { LocalFree(self.0) };
        }
    }

    /// Only this person and the system itself, whatever the folder allows.
    fn protect(file: &File) -> io::Result<()> {
        let mut features = 0u32;
        // SAFETY: `file` keeps the handle open, `features` is a valid place for
        // the answer, and what is null is not asked for.
        check(unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut features,
                null_mut(),
                0,
            )
        })?;
        if features & FILE_PERSISTENT_ACLS == 0 {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "This drive cannot keep a file private to you. Save it in one of your own folders first, then copy it to the drive.",
            ));
        }
        let rules: Vec<u16> = format!("D:P(A;;FA;;;{})(A;;FA;;;SY)\0", person()?)
            .encode_utf16()
            .collect();
        let mut descriptor = Answer(null_mut());
        // SAFETY: `rules` ends with a zero, and `descriptor` takes the answer.
        check(unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                rules.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor.0,
                null_mut(),
            )
        })?;
        let (mut present, mut list, mut default) = (0, null_mut(), 0);
        // SAFETY: `descriptor` is valid, and the others are places for the answer.
        check(unsafe {
            GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut list, &mut default)
        })?;
        // No list would mean that everybody may open the file.
        if present == 0 || list.is_null() {
            return Err(io::Error::other("Windows gave no list of permissions."));
        }
        // SAFETY: `file` keeps the handle open, `list` is a part of `descriptor`,
        // which lives until the end, and what is null is not changed.
        let failed = unsafe {
            SetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                list,
                null(),
            )
        };
        if failed == 0 {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(failed as i32))
        }
    }

    /// The account that runs this program, as Windows writes it (`S-1-5-…`).
    fn person() -> io::Result<String> {
        let mut token = null_mut();
        // SAFETY: the handle of this process is always valid, and `token` takes
        // the answer.
        check(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) })?;
        // SAFETY: the call above just made this handle for us.
        let token = unsafe { OwnedHandle::from_raw_handle(token) };
        // The structure and the longest id after it, aligned for its pointer.
        let mut user = [0u64; 16];
        const _: () = assert!(size_of::<TOKEN_USER>() + 68 <= 128);
        let mut length = 0u32;
        // SAFETY: `token` is open, and `user` is as long as the call is told.
        check(unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                user.as_mut_ptr().cast(),
                size_of_val(&user) as u32,
                &mut length,
            )
        })?;
        // SAFETY: the call above filled `user` with this structure.
        let id = unsafe { (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid };
        let mut text = null_mut::<u16>();
        // SAFETY: `id` points into `user`, and `text` takes the answer.
        check(unsafe { ConvertSidToStringSidW(id, &mut text) })?;
        let memory = Answer(text.cast());
        // SAFETY: the answer ends with a zero, and `memory` keeps it that long.
        let text = unsafe {
            let length = (0..).take_while(|at| *text.add(*at) != 0).count();
            String::from_utf16_lossy(std::slice::from_raw_parts(text, length))
        };
        drop(memory);
        Ok(text)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A folder whose new files everybody may read.
    pub(crate) fn open_folder() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(windows)]
        {
            let everybody = std::process::Command::new("icacls")
                .arg(dir.path())
                .args(["/grant", "*S-1-1-0:(OI)(CI)R"])
                .output()
                .unwrap();
            assert!(everybody.status.success(), "{everybody:?}");
        }
        dir
    }

    /// Fails when anybody but this person (and the system) may read the file.
    pub(crate) fn assert_private(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        #[cfg(windows)]
        {
            let shown = std::process::Command::new("icacls")
                .arg(path)
                .output()
                .unwrap();
            let shown = String::from_utf8_lossy(&shown.stdout).into_owned();
            // One line for each entry, `NAME:(F)`. `(I)` marks one of the folder.
            assert_eq!(shown.matches(":(").count(), 2, "{shown}");
            assert_eq!(shown.matches(":(F)").count(), 2, "{shown}");
        }
    }

    #[test]
    fn a_new_file_is_private_in_an_open_folder() {
        use std::io::Write;
        let dir = open_folder();
        let path = dir.path().join("a.txt");
        let mut file = create(&path).unwrap();
        file.write_all(b"secret").unwrap();
        drop(file);
        assert_private(&path);
        assert_eq!(std::fs::read(&path).unwrap(), b"secret");
        assert!(create(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"secret");
        // It keeps its permissions when it takes the place of another file.
        let other = dir.path().join("b.txt");
        std::fs::write(&other, "open").unwrap();
        std::fs::rename(&path, &other).unwrap();
        assert_private(&other);
    }
}
