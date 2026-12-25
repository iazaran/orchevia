//! An e-invoice on its way out: read and checked first, and then in the forms
//! that the services of the Peppol network ask for.

use super::check::{Finding, Weight};
use super::model::Syntax;
use super::{open, Rules};

/// What a web request can say about the invoice that it sends, as
/// `{{invoice.xml}}`. Mirrored by `SEND_VALUES` in `src/lib/invoice-step.ts`.
pub const SEND_VALUES: &[&str] = &[
    "xml",
    "base64",
    "number",
    "sender",
    "receiver",
    "process",
    "documentType",
    "fingerprint",
];

/// How the names of the network begin.
const PROCESS: &str = "cenbii-procid-ubl::";
const DOCUMENT: &str = "busdox-docid-qns::";
const UBL: &str = "urn:oasis:names:specification:ubl:schema:xsd:";

/// An invoice that may go out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Letter {
    /// “2027-001 to Atelier Noord BV, 121.00 EUR”
    pub title: String,
    /// What a person should look at. Nothing of it forbids to send it.
    pub notes: Vec<String>,
    /// The same file has the same one, whoever sends it.
    pub fingerprint: String,
    values: [String; SEND_VALUES.len()],
}

impl Letter {
    /// The names and values of `SEND_VALUES`.
    pub fn values(&self) -> impl Iterator<Item = (&'static str, &str)> {
        let values = self.values.iter().map(String::as_str);
        SEND_VALUES.iter().copied().zip(values)
    }

    /// The letter for an example of past work, which outlives the file.
    pub(crate) fn kept(&self) -> serde_json::Value {
        let values: serde_json::Map<_, _> = self
            .values()
            // These two come from the text again.
            .filter(|(name, _)| !matches!(*name, "base64" | "fingerprint"))
            .map(|(name, value)| (name.to_string(), value.into()))
            .collect();
        serde_json::json!({ "title": self.title, "values": values })
    }

    /// What [`Self::kept`] gave.
    pub(crate) fn of_kept(kept: &serde_json::Value) -> Option<Self> {
        let xml = kept["values"]["xml"].as_str()?;
        let fingerprint = crate::actions::digest_bytes(xml.as_bytes());
        let mut values: [String; SEND_VALUES.len()] = std::array::from_fn(|_| String::new());
        for (value, name) in values.iter_mut().zip(SEND_VALUES) {
            *value = match *name {
                "base64" => crate::web_request::base64(xml.as_bytes()),
                "fingerprint" => fingerprint.clone(),
                name => kept["values"][name].as_str()?.to_string(),
            };
        }
        Some(Self {
            title: kept["title"].as_str()?.to_string(),
            notes: Vec::new(),
            fingerprint,
            values,
        })
    }
}

/// The text as UTF-8 says what it is. Everything else stays as it was written.
fn as_utf8(xml: &str) -> String {
    let xml = xml.trim_start_matches('\u{feff}');
    let head = xml
        .strip_prefix("<?xml")
        .and_then(|rest| rest.split_once("?>"));
    match head {
        Some((head, rest)) => {
            let lower = head.to_ascii_lowercase();
            if !lower.contains("encoding") || lower.contains("utf-8") {
                xml.to_string()
            } else {
                format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>{rest}")
            }
        }
        None => xml.to_string(),
    }
}

/// Reads the file and holds it against the rules of Peppol. The error says why
/// it must not go out.
pub fn to_send(bytes: &[u8]) -> Result<Letter, String> {
    let opened = open(bytes)?;
    let invoice = &opened.invoice;
    if invoice.syntax != Syntax::Ubl {
        return Err("This e-invoice is a CII file. Everybody in the Peppol network can read UBL, and not everybody can read CII, so nothing was sent. Make it as a UBL file.".into());
    }
    if opened.in_envelope {
        return Err("The file has the envelope of a message around the e-invoice. The service makes one of its own, so nothing was sent. Use the e-invoice alone.".into());
    }
    let findings = opened.check(Rules::Peppol);
    let (wrong, look): (Vec<&Finding>, Vec<&Finding>) =
        (findings.iter()).partition(|one| one.weight == Weight::Wrong);
    if !wrong.is_empty() {
        let lines: Vec<String> = (wrong.iter())
            .map(|one| format!("- {}", one.sentence()))
            .collect();
        return Err(format!(
            "The e-invoice breaks a rule, so nothing was sent:\n{}",
            lines.join("\n")
        ));
    }
    let address = |party: &super::model::Party, who: &str| {
        let known = party.endpoint.as_ref().filter(|one| one.scheme.is_some());
        known.map(ToString::to_string).ok_or_else(|| {
            format!("The e-invoice has no Peppol address of the {who}, so nothing was sent.")
        })
    };
    // Without them it had broken a rule.
    let process = invoice.process.as_deref().unwrap_or_default();
    let specification = invoice.specification.as_deref().unwrap_or_default();
    let kind = if invoice.is_credit_document {
        "CreditNote"
    } else {
        "Invoice"
    };
    let xml = as_utf8(&opened.xml);
    let fingerprint = crate::actions::digest_bytes(xml.as_bytes());
    Ok(Letter {
        title: invoice.title(),
        notes: look.iter().map(|one| one.sentence()).collect(),
        values: [
            xml.clone(),
            crate::web_request::base64(xml.as_bytes()),
            invoice.number.clone().unwrap_or_default(),
            address(&invoice.seller, "supplier")?,
            address(&invoice.buyer, "customer")?,
            format!("{PROCESS}{process}"),
            format!("{DOCUMENT}{UBL}{kind}-2::{kind}##{specification}::2.1"),
            fingerprint.clone(),
        ],
        fingerprint,
    })
}
