//! A secret of any length in a credential store that takes only short ones.
//!
//! Windows keeps at most 2560 bytes in one credential, and the list of browsers
//! that may use this computer can be longer. A long secret goes in pieces, under
//! names that the secret before it does not use, and the entry itself says which
//! ones. A write that stops halfway leaves the secret before it as it was.

use keyring::{Error, Result};

pub(super) trait Entries {
    fn read(&self, name: &str) -> Result<Vec<u8>>;
    fn write(&self, name: &str, value: &[u8]) -> Result<()>;
    fn delete(&self, name: &str) -> Result<()>;
}

const LIMIT: usize = 2560;
/// The first byte of an entry: the secret follows, or it is in this set of
/// pieces and their number follows.
const HERE: u8 = 0;
const SETS: [u8; 2] = [1, 2];

fn piece(name: &str, set: u8, number: usize) -> String {
    format!("{name}.{set}.{number}")
}

pub(super) fn get(entries: &impl Entries, name: &str) -> Result<String> {
    let entry = entries.read(name)?;
    let secret = match entry.as_slice() {
        [HERE, secret @ ..] => secret.to_vec(),
        [set, count] if SETS.contains(set) => {
            let mut secret = Vec::new();
            for number in 0..usize::from(*count) {
                secret.extend(entries.read(&piece(name, *set, number))?);
            }
            secret
        }
        _ => return Err(Error::BadEncoding(entry)),
    };
    String::from_utf8(secret).map_err(|error| Error::BadEncoding(error.into_bytes()))
}

pub(super) fn put(entries: &impl Entries, name: &str, secret: &str) -> Result<()> {
    let used = match entries.read(name) {
        Ok(entry) => entry.first().copied().unwrap_or(HERE),
        Err(Error::NoEntry) => HERE,
        Err(error) => return Err(error),
    };
    if secret.len() < LIMIT {
        let mut entry = vec![HERE];
        entry.extend(secret.as_bytes());
        entries.write(name, &entry)?;
        for set in SETS {
            tidy(entries, name, set);
        }
        return Ok(());
    }
    let pieces = secret.as_bytes().chunks(LIMIT);
    let count = u8::try_from(pieces.len())
        .map_err(|_| Error::TooLong("secret".into(), u32::from(u8::MAX) * LIMIT as u32))?;
    let [first, second] = SETS;
    let set = if used == first { second } else { first };
    // What an earlier try may have left.
    tidy(entries, name, set);
    let mut parts = pieces.enumerate();
    let written = parts.try_for_each(|(at, part)| entries.write(&piece(name, set, at), part));
    if written.is_err() {
        tidy(entries, name, set);
        return written;
    }
    if let Err(error) = entries.write(name, &[set, count]) {
        // A store can report a failure after it kept the entry. Then the new
        // pieces are the secret.
        let unused = match entries.read(name) {
            Ok(entry) => entry.first() != Some(&set),
            Err(Error::NoEntry) => true,
            Err(_) => false,
        };
        if unused {
            tidy(entries, name, set);
        }
        return Err(error);
    }
    tidy(entries, name, if set == first { second } else { first });
    Ok(())
}

/// Also finishes a deletion that stopped halfway, so a missing entry is fine.
pub(super) fn delete(entries: &impl Entries, name: &str) -> Result<()> {
    let entry = gone(entries.delete(name));
    let pieces = SETS.map(|set| clear(entries, name, set));
    pieces.into_iter().fold(entry, Result::and)
}

fn gone(deleted: Result<()>) -> Result<()> {
    match deleted {
        Err(Error::NoEntry) => Ok(()),
        other => other,
    }
}

/// Remove a set of pieces. It can have gaps, and one that stays does not keep the
/// others.
fn clear(entries: &impl Entries, name: &str, set: u8) -> Result<()> {
    (0..usize::from(u8::MAX))
        .map(|number| gone(entries.delete(&piece(name, set, number))))
        .fold(Ok(()), Result::and)
}

/// Remove pieces that no entry names. The secret is right without this, so a
/// failure is no failure of the write: the next write or deletion tries again.
fn tidy(entries: &impl Entries, name: &str, set: u8) {
    let _ = clear(entries, name, set);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Memory {
        entries: RefCell<BTreeMap<String, Vec<u8>>>,
        /// Writes that still work.
        writes: Cell<Option<usize>>,
        /// An entry with this in its name cannot be deleted.
        kept: Cell<Option<&'static str>>,
    }

    impl Entries for Memory {
        fn read(&self, name: &str) -> Result<Vec<u8>> {
            let found = self.entries.borrow().get(name).cloned();
            found.ok_or(Error::NoEntry)
        }
        fn write(&self, name: &str, value: &[u8]) -> Result<()> {
            assert!(value.len() <= LIMIT);
            if let Some(left) = self.writes.get() {
                let left = left.checked_sub(1).ok_or(Error::NoEntry)?;
                self.writes.set(Some(left));
            }
            let mut entries = self.entries.borrow_mut();
            entries.insert(name.into(), value.to_vec());
            Ok(())
        }
        fn delete(&self, name: &str) -> Result<()> {
            if self.kept.get().is_some_and(|kept| name.contains(kept)) {
                return Err(Error::NoStorageAccess("busy".into()));
            }
            let gone = self.entries.borrow_mut().remove(name);
            gone.map(|_| ()).ok_or(Error::NoEntry)
        }
    }

    fn secret(length: usize) -> String {
        // Two bytes each, so a piece can end inside a letter.
        format!("x{}", "é".repeat(length / 2))
    }

    fn come_back(entries: &impl Entries, name: &str) {
        for length in [0, 40, 2558, 2560, 9000, 4000, 9000, 9000, 40] {
            put(entries, name, &secret(length)).unwrap();
            assert_eq!(get(entries, name).unwrap(), secret(length), "{length}");
        }
    }

    #[test]
    fn a_secret_of_any_length_comes_back_and_leaves_nothing_behind() {
        let memory = Memory::default();
        assert!(matches!(get(&memory, "a"), Err(Error::NoEntry)));
        come_back(&memory, "a");
        assert_eq!(memory.entries.borrow().len(), 1);
        put(&memory, "a", &secret(9000)).unwrap();
        delete(&memory, "a").unwrap();
        assert!(memory.entries.borrow().is_empty());
        delete(&memory, "a").unwrap();
        assert!(matches!(get(&memory, "a"), Err(Error::NoEntry)));
    }

    #[test]
    fn a_deletion_that_stops_halfway_can_be_finished() {
        for kept in ["a", "a.1.0", "a.1.2"] {
            let memory = Memory::default();
            put(&memory, "a", &secret(9000)).unwrap();
            memory.kept.set(Some(kept));
            assert!(matches!(
                delete(&memory, "a"),
                Err(Error::NoStorageAccess(_))
            ));
            assert!(get(&memory, "a").is_err() || kept == "a");
            memory.kept.set(None);
            delete(&memory, "a").unwrap();
            assert!(memory.entries.borrow().is_empty(), "{kept}");
        }
    }

    #[test]
    fn a_new_secret_counts_when_old_pieces_cannot_go_yet() {
        for length in [40, 8000] {
            let memory = Memory::default();
            put(&memory, "a", &secret(9000)).unwrap();
            memory.kept.set(Some("a.1."));
            put(&memory, "a", &secret(length)).unwrap();
            assert_eq!(get(&memory, "a").unwrap(), secret(length));
            // The next write takes the rest away.
            memory.kept.set(None);
            put(&memory, "a", &secret(40)).unwrap();
            assert_eq!(get(&memory, "a").unwrap(), secret(40));
            assert_eq!(memory.entries.borrow().len(), 1);
        }
    }

    #[test]
    fn a_write_that_stops_halfway_keeps_the_secret_before_it() {
        for before in [40, 9000] {
            for writes in 0..5 {
                let memory = Memory::default();
                put(&memory, "a", &secret(before)).unwrap();
                memory.writes.set(Some(writes));
                let entries = memory.entries.borrow().len();
                assert!(put(&memory, "a", &secret(8000)).is_err());
                assert_eq!(get(&memory, "a").unwrap(), secret(before));
                assert_eq!(memory.entries.borrow().len(), entries, "nothing left");
                memory.writes.set(None);
                delete(&memory, "a").unwrap();
                assert!(memory.entries.borrow().is_empty());
            }
        }
    }

    /// The workflow for Windows runs it on GitHub's computers.
    #[cfg(windows)]
    #[test]
    #[ignore = "writes to the credential store of this computer"]
    fn the_credential_store_of_windows_keeps_a_long_secret() {
        struct Real;
        impl Real {
            fn entry(name: &str) -> Result<keyring::Entry> {
                keyring::Entry::new("dev.orchevia.app.test", name)
            }
        }
        impl Entries for Real {
            fn read(&self, name: &str) -> Result<Vec<u8>> {
                Self::entry(name)?.get_secret()
            }
            fn write(&self, name: &str, value: &[u8]) -> Result<()> {
                Self::entry(name)?.set_secret(value)
            }
            fn delete(&self, name: &str) -> Result<()> {
                Self::entry(name)?.delete_credential()
            }
        }
        let name = uuid::Uuid::new_v4().to_string();
        come_back(&Real, &name);
        delete(&Real, &name).unwrap();
        assert!(matches!(get(&Real, &name), Err(Error::NoEntry)));
    }
}
