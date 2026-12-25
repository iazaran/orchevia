//! What the editor of a step shows at once, before anything runs: a file or a
//! pasted text that is read, and data that becomes an invoice.

use super::report::{check_all, told, Source, Task, Told};
use super::step::InvoiceWork;
use super::{make, Names, Rules};
use serde::Serialize;

/// The invoice that comes with the app. Everything in it is invented.
const SAMPLE: &str = include_str!("samples/ubl-invoice.xml");
const SAMPLE_NAME: &str = "example.xml";
/// The largest file that an editor hands over.
const MAX_BYTES: usize = 5_000_000;

/// Mirrored by `TriedInvoice` in `src/lib/invoice-step.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriedInvoice {
    /// What the step would give on, as JSON.
    pub result: String,
    pub told: Told,
}

/// Mirrored by `TriedNew` in `src/lib/invoice-step.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriedNew {
    pub title: String,
    pub xml: String,
    pub notes: Vec<String>,
}

/// Reads one invoice: a pasted text, or a file in base64. Without either, the
/// sample of the app.
pub fn try_reading(
    name: &str,
    text: &str,
    file: Option<&str>,
    rules: Rules,
) -> Result<TriedInvoice, String> {
    let too_big = "To try it, the file must be smaller than 5 MB. A run reads larger ones too.";
    let (name, bytes) = match file {
        Some(file) if file.len() > MAX_BYTES * 4 / 3 + 4 => return Err(too_big.into()),
        Some(file) => {
            let bytes = crate::web_request::from_base64(file);
            (
                name,
                bytes.ok_or("The file did not arrive whole. Try again.")?,
            )
        }
        None if text.len() > MAX_BYTES => return Err(too_big.into()),
        None if text.trim().is_empty() => (SAMPLE_NAME, SAMPLE.as_bytes().to_vec()),
        None => (name, text.trim().as_bytes().to_vec()),
    };
    let task = Task {
        rules,
        ..Task::default()
    };
    let result = check_all([(Source::from(name), Ok(bytes))], &task)?.json()?;
    Ok(TriedInvoice {
        told: told(&result),
        result,
    })
}

/// Makes an invoice and saves nothing.
pub fn try_making(text: &str, work: &InvoiceWork, names: Names) -> Result<TriedNew, String> {
    if let Some(problem) = work.own_problems().into_iter().next() {
        return Err(problem);
    }
    let made = make(work.form, text, &work.own, names)?;
    Ok(TriedNew {
        title: made.invoice.title(),
        xml: made.xml,
        notes: made.notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The browser preview shows what the app says about the two examples.
    /// `ORCHEVIA_WRITE=1 cargo test the_preview` writes the file again.
    #[test]
    fn the_preview_shows_the_same_invoices() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/lib/");
        let read = |name: &str| std::fs::read_to_string(format!("{folder}{name}")).unwrap();
        let example: serde_json::Value =
            serde_json::from_str(&read("invoice-example.json")).unwrap();
        let work = InvoiceWork {
            own: serde_json::from_value(example["own"].clone()).unwrap(),
            ..InvoiceWork::default()
        };
        let made = try_making(&example["data"].to_string(), &work, Names::English).unwrap();
        assert_eq!(made.notes, Vec::<String>::new());
        let sample = try_reading("", " ", None, Rules::Peppol).unwrap();
        assert_eq!(sample.told.problems, 0, "{:?}", sample.told);
        let letter = crate::einvoice::to_send(made.xml.as_bytes()).unwrap();
        let mut sent = serde_json::json!({ "title": letter.title });
        for (name, value) in letter.values() {
            // The file itself is there already.
            if !matches!(name, "xml" | "base64") {
                sent[name] = value.into();
            }
        }
        let all = serde_json::json!({ "read": sample, "made": made, "sent": sent });
        if std::env::var("ORCHEVIA_WRITE").is_ok() {
            let text = serde_json::to_string_pretty(&all).unwrap() + "\n";
            std::fs::write(format!("{folder}mock-invoices.json"), text).unwrap();
        }
        let kept: serde_json::Value = serde_json::from_str(&read("mock-invoices.json")).unwrap();
        assert_eq!(kept, all);
    }

    #[test]
    fn a_pasted_text_and_a_file_are_read_alike() {
        let coded = crate::web_request::base64(SAMPLE.as_bytes());
        let pasted = try_reading("a.xml", &format!("  {SAMPLE}\n"), None, Rules::Auto).unwrap();
        let chosen = try_reading("a.xml", "", Some(&coded), Rules::Auto).unwrap();
        assert_eq!(pasted, chosen);
        assert!(pasted.result.contains("a.xml"));
        let other = try_reading("notes.txt", "Hello", None, Rules::Auto).unwrap();
        assert!(other.told.details.contains("not an e-invoice"), "{other:?}");
        let error = try_reading("a.xml", "", Some("%%%"), Rules::Auto).unwrap_err();
        assert!(error.contains("did not arrive whole"), "{error}");
        let long = "x".repeat(MAX_BYTES + 1);
        assert!(try_reading("a.xml", &long, None, Rules::Auto).is_err());
        assert!(try_reading("a.xml", "", Some(&"A".repeat(MAX_BYTES * 2)), Rules::Auto).is_err());
    }

    #[test]
    fn data_with_a_mistake_makes_nothing() {
        let error =
            try_making("{\"number\": 1}", &InvoiceWork::default(), Names::English).unwrap_err();
        assert!(error.starts_with("The invoice was not made:"), "{error}");
        let own = [("color".to_string(), "red".to_string())];
        let work = InvoiceWork {
            own: own.into(),
            ..InvoiceWork::default()
        };
        assert!(try_making("{}", &work, Names::English)
            .unwrap_err()
            .contains("color"));
    }
}
