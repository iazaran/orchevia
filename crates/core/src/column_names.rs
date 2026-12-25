//! A template names the columns of its table in English, such as `Customer`.
//! When a table has no such column, the same name in one of the languages of
//! the app counts: `Klant`, `Kunde`. Mirrored by `column-names.ts`.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

fn names() -> &'static HashMap<String, HashSet<String>> {
    static NAMES: OnceLock<HashMap<String, HashSet<String>>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let file: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/lib/assistants.json"))
                .unwrap_or_default();
        let columns = file["columns"].as_object().into_iter().flatten();
        columns
            .map(|(name, words)| {
                let words = words.as_str().unwrap_or_default();
                (
                    name.clone(),
                    words.split_whitespace().map(String::from).collect(),
                )
            })
            .collect()
    })
}

/// Without signs and accents, in small letters.
fn plain(name: &str) -> String {
    icu_normalizer::DecomposingNormalizerBorrowed::new_nfd()
        .normalize(name)
        .chars()
        .filter(|sign| sign.is_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

/// Whether a column of a table is the one that a template calls `wanted`.
/// More than one can be: then their values say whether it is clear.
pub fn is_same(wanted: &str, column: &str) -> bool {
    names()
        .get(wanted.trim())
        .is_some_and(|words| words.contains(&plain(column)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_counts_in_five_languages() {
        for column in ["Customer", "klant", "Nom du client", "KUNDE", "Cliente"] {
            assert!(is_same("Customer", column), "{column}");
        }
        for column in ["Échéance", "Vervaldatum", "Fällig am", "Vencimiento"] {
            assert!(is_same("Due", column), "{column}");
        }
        assert!(!is_same("Due", "Datum"));
        // Only what the templates name, not each field of a person.
        assert!(!is_same("customer", "Klant"));
        assert!(!is_same("Project", "Projekt"));
    }
}
