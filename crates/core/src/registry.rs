//! Values in the registry of Windows.

use std::io;
use windows_sys::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS, WIN32_ERROR,
};
use windows_sys::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE,
    REG_ROUTINE_FLAGS, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};

/// Whose settings: everybody's on this computer, or this person's.
#[derive(Clone, Copy)]
pub(crate) enum Of {
    Computer,
    Person,
}

impl Of {
    fn key(self) -> HKEY {
        match self {
            Self::Computer => HKEY_LOCAL_MACHINE,
            Self::Person => HKEY_CURRENT_USER,
        }
    }
}

pub(crate) fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn result(code: WIN32_ERROR) -> io::Result<()> {
    if code == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}

/// A value as 16-bit units, which holds every kind of value read here.
fn units(of: Of, key: &str, value: &str, kinds: REG_ROUTINE_FLAGS) -> Option<Vec<u16>> {
    let (key, value) = (wide(key), wide(value));
    let mut data = vec![0u16; 1024];
    // The value may grow between two calls, but not for ever.
    for _ in 0..4 {
        let mut bytes = u32::try_from(data.len() * 2).ok()?;
        // SAFETY: both names end in zero, `bytes` is the size of `data`, and all
        // of them live during the call. The kind of the value is not asked for.
        let code = unsafe {
            RegGetValueW(
                of.key(),
                key.as_ptr(),
                value.as_ptr(),
                kinds,
                std::ptr::null_mut(),
                data.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        let length = usize::try_from(bytes).ok()?.div_ceil(2);
        match code {
            ERROR_SUCCESS => {
                data.truncate(length);
                return Some(data);
            }
            ERROR_MORE_DATA => data.resize(length.max(data.len()) * 2, 0),
            _ => return None,
        }
    }
    None
}

/// A text value, with `%NAMES%` filled in.
pub(crate) fn text(of: Of, key: &str, value: &str) -> Option<String> {
    let units = units(of, key, value, RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ)?;
    let text = String::from_utf16(&units).ok()?;
    Some(text.trim_end_matches('\0').to_string())
}

/// The first byte of a binary value of this person.
pub(crate) fn first_byte(key: &str, value: &str) -> Option<u8> {
    let units = units(Of::Person, key, value, RRF_RT_REG_BINARY)?;
    units.first().map(|unit| unit.to_le_bytes()[0])
}

/// Write a text value for this person. Missing keys are made.
pub(crate) fn set_text(key: &str, value: &str, text: &str) -> io::Result<()> {
    let (key, value, text) = (wide(key), wide(value), wide(text));
    let bytes = u32::try_from(text.len() * 2).map_err(io::Error::other)?;
    // SAFETY: the names and the text end in zero, `bytes` is the size of the
    // text, and all of them live during the call.
    result(unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            value.as_ptr(),
            REG_SZ,
            text.as_ptr().cast(),
            bytes,
        )
    })
}

/// Remove a value of this person. One that is not there is fine.
pub(crate) fn delete(key: &str, value: &str) -> io::Result<()> {
    let (key, value) = (wide(key), wide(value));
    // SAFETY: both names end in zero and live during the call.
    let code = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) };
    if code == ERROR_FILE_NOT_FOUND {
        return Ok(());
    }
    result(code)
}

/// A key of its own for one test, removed at the end.
#[cfg(test)]
pub(crate) struct Scratch(pub(crate) String);

#[cfg(test)]
impl Scratch {
    pub(crate) fn new() -> Self {
        Self(format!(r"Software\Orchevia-test-{}", uuid::Uuid::new_v4()))
    }

    pub(crate) fn set_binary(&self, key: &str, value: &str, data: &[u8]) {
        let (key, value) = (wide(key), wide(value));
        // SAFETY: the names end in zero, and the size is that of `data`.
        result(unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                value.as_ptr(),
                windows_sys::Win32::System::Registry::REG_BINARY,
                data.as_ptr().cast(),
                data.len() as u32,
            )
        })
        .expect("binary value");
    }
}

#[cfg(test)]
impl Drop for Scratch {
    fn drop(&mut self) {
        let key = wide(&self.0);
        // SAFETY: the name ends in zero and lives during the call.
        unsafe {
            windows_sys::Win32::System::Registry::RegDeleteTreeW(HKEY_CURRENT_USER, key.as_ptr())
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_comes_back_whole_and_goes_away() {
        let scratch = Scratch::new();
        let long = "é%PATH%\\ü".repeat(900);
        set_text(&scratch.0, "Long", &long).unwrap();
        assert_eq!(text(Of::Person, &scratch.0, "Long").as_ref(), Some(&long));
        delete(&scratch.0, "Long").unwrap();
        delete(&scratch.0, "Long").unwrap();
        assert_eq!(text(Of::Person, &scratch.0, "Long"), None);
        scratch.set_binary(&scratch.0, "Bytes", &[3, 0, 0]);
        assert_eq!(first_byte(&scratch.0, "Bytes"), Some(3));
        assert_eq!(first_byte(&scratch.0, "Long"), None);
    }
}
