//! What a File step is told about e-invoices.

use super::{Form, Rules, OWN};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

/// How a step reads and checks e-invoices, or makes one. Mirrored by
/// `InvoiceWork` in `src/lib/invoice-step.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceWork {
    /// Which rules count when it reads.
    #[serde(default, skip_serializing_if = "is_default")]
    pub rules: Rules,
    /// The table with the invoices of before, to notice a new bank account.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub earlier: String,
    /// The kind of file that it makes.
    #[serde(default, skip_serializing_if = "is_default")]
    pub form: Form,
    /// What is the same on each invoice that it makes (`OWN`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub own: BTreeMap<String, String>,
}

impl InvoiceWork {
    /// What is wrong with the values that are the same on each invoice.
    pub fn own_problems(&self) -> Vec<String> {
        let mut found = Vec::new();
        for (name, value) in &self.own {
            if !OWN.contains(&name.as_str()) {
                found.push(format!(
                    "“{name}” cannot stand in the step. Put it into the data of the invoice."
                ));
            } else if value.contains("{{") {
                found.push(format!(
                    "Write “{name}” as it stands on your invoices. A value of the run belongs into the data."
                ));
            }
        }
        found
    }
}
