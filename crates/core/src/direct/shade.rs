//! The files of a person as an AI outside this computer may see them: with
//! "Person 1" in their texts and in their names (`private_mode.rs`).

use crate::private_mode::Veil;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

/// The names of files, as they are and as the AI sees them, with `/` between
/// their folders.
#[derive(Default)]
struct Names {
    real: HashMap<String, String>,
    shown: HashMap<String, String>,
}

#[derive(Clone)]
pub struct Shade {
    pub veil: Veil,
    names: Arc<Mutex<Names>>,
}

fn joined(folder: &str, name: &str) -> String {
    match folder.is_empty() {
        true => name.to_string(),
        false => format!("{folder}/{name}"),
    }
}

impl Shade {
    pub fn new(veil: Veil) -> Self {
        Self {
            veil,
            names: Arc::default(),
        }
    }

    /// The name of a file as the AI sees it. Two files never get the same one.
    pub fn name(&self, real: &str) -> Result<String, String> {
        let mut names = self.names.lock().unwrap_or_else(PoisonError::into_inner);
        let (mut at, mut shown) = (String::new(), String::new());
        for part in real.split('/') {
            let folder = std::mem::take(&mut shown);
            at = joined(&at, part);
            if let Some(known) = names.shown.get(&at) {
                shown.clone_from(known);
                continue;
            }
            let part = self.veil.preview(&self.veil.cover(part)?);
            shown = joined(&folder, &part);
            let mut number = 1;
            while names.real.get(&shown).is_some_and(|other| *other != at) {
                number += 1;
                shown = joined(&folder, &format!("{part} ({number})"));
            }
            names.real.insert(shown.clone(), at.clone());
            names.shown.insert(at.clone(), shown.clone());
        }
        Ok(shown)
    }

    /// The path of a file that the AI names. A new one can have stand-ins in
    /// its name too.
    pub fn path(&self, given: &str) -> String {
        let given = given.trim();
        let plain = given.strip_prefix("./").unwrap_or(given);
        let parts: Vec<&str> = plain.split('/').collect();
        let names = self.names.lock().unwrap_or_else(PoisonError::into_inner);
        let known = (1..=parts.len()).rev().find_map(|count| {
            let real = names.real.get(&parts[..count].join("/"))?;
            Some((real.clone(), count))
        });
        drop(names);
        let (mut path, count) = known.unwrap_or_default();
        for (index, part) in parts.iter().enumerate().skip(count) {
            // A value never adds a folder.
            let part = match self.veil.holds_stand_ins(part) {
                true => self.veil.restore(part).replace(['/', '\\', ':'], "-"),
                false => (*part).to_string(),
            };
            path = match index {
                0 => part,
                _ => format!("{path}/{part}"),
            };
        }
        path
    }
}
