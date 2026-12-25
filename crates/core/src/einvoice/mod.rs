//! Electronic invoices: UBL, CII, and the PDF files of Factur-X and ZUGFeRD
//! that carry such an invoice in them.
//!
//! Everything here is exact. An invoice is read as it was written, the rules
//! are worked out with whole decimals, and what cannot be read is said instead
//! of guessed. No AI takes part.

mod attempt;
mod check;
mod cii;
mod codes;
mod compare;
mod given;
mod make;
pub mod model;
mod names;
mod pdf;
mod peppol;
mod report;
mod send;
mod step;
mod ubl;
mod write;
mod xml;

#[cfg(test)]
mod data_tests;
#[cfg(test)]
pub(crate) mod tests;

pub use attempt::{try_making, try_reading, TriedInvoice, TriedNew};
pub use check::{Finding, Weight};
pub(crate) use compare::{of_supplier, OfSupplier};
pub use given::Names;
pub use make::{make, Form, Made, OWN};
pub use model::{Invoice, Syntax};
pub use report::{check_all, told, Checked, Report, Source, Task, Told, Verdict};
pub use send::{to_send, Letter, SEND_VALUES};
pub use step::InvoiceWork;

use check::Extent;
use serde::{Deserialize, Serialize};
use xml::{Element, Space};

/// The largest file that is read.
pub const MAX_FILE: usize = pdf::MAX_FILE;

/// How a PDF file calls the invoice that it carries.
const NAMES_IN_PDF: &[&str] = &["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"];

/// Which rules an invoice is held against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Rules {
    /// The European ones, and those of Peppol when the invoice says that it
    /// follows them.
    #[default]
    Auto,
    /// Also those of Peppol, for an invoice that shall go through its network.
    Peppol,
}

/// An invoice that was read, with the file that it came from.
#[derive(Debug)]
pub struct Opened {
    pub invoice: Invoice,
    /// The XML itself: the whole file, or the one that a PDF carries.
    pub xml: String,
    /// The PDF called it so.
    pub inside: Option<String>,
    root: Element,
    /// It lay in an envelope of the Peppol network.
    in_envelope: bool,
}

/// Reads the bytes of a file. The error is a whole sentence for people.
pub fn open(bytes: &[u8]) -> Result<Opened, String> {
    if bytes.is_empty() {
        return Err("The file is empty.".into());
    }
    if bytes.len() > MAX_FILE {
        return Err(
            "The file is larger than 25 MB. No invoice needs that, so it was not read.".into(),
        );
    }
    if pdf::is_pdf(bytes) {
        let (name, xml) = in_pdf(bytes)?;
        let mut opened = open_xml(&xml)?;
        opened.inside = Some(name);
        return Ok(opened);
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return Err("This is a ZIP or an Office file, not an e-invoice. Unpack it first.".into());
    }
    if !xml::looks_like_xml(bytes) {
        return Err("This is not an e-invoice. Orchevia reads XML files in UBL or CII, and PDF files that carry one (Factur-X, ZUGFeRD).".into());
    }
    open_xml(bytes)
}

fn open_xml(bytes: &[u8]) -> Result<Opened, String> {
    let text = xml::text_of(bytes)?;
    let mut root = xml::parse(&text)?;
    let in_envelope = root.space == Space::Envelope && root.name == "StandardBusinessDocument";
    if in_envelope {
        root = out_of_envelope(root)?;
    }
    let invoice = match (root.space, root.name.as_str()) {
        (Space::UblInvoice, "Invoice") | (Space::UblCredit, "CreditNote") => ubl::invoice(&root),
        (Space::Cross, "CrossIndustryInvoice") => cii::invoice(&root),
        (Space::OldZugferd, _) => {
            return Err("This is ZUGFeRD 1, a form from before the European rules. Orchevia does not read it. Ask for ZUGFeRD 2, Factur-X or XRechnung.".into());
        }
        (_, name) => {
            return Err(format!(
                "This XML file is not an e-invoice that Orchevia knows. It begins with {}, and Orchevia reads UBL (Invoice, CreditNote) and CII (CrossIndustryInvoice).",
                crate::values::quoted(name)
            ));
        }
    };
    Ok(Opened {
        invoice,
        xml: text,
        inside: None,
        root,
        in_envelope,
    })
}

/// The Peppol network sends an invoice in an envelope.
fn out_of_envelope(envelope: Element) -> Result<Element, String> {
    let is_invoice = |one: &Element| {
        matches!(
            one.space,
            Space::UblInvoice | Space::UblCredit | Space::Cross
        )
    };
    let mut found = envelope.children.into_iter().filter(is_invoice);
    match (found.next(), found.next()) {
        (Some(one), None) => Ok(one),
        (None, _) => {
            Err("The file is an envelope of the Peppol network without an invoice.".into())
        }
        _ => Err("The envelope holds several invoices. Save each as a file of its own.".into()),
    }
}

fn in_pdf(bytes: &[u8]) -> Result<(String, Vec<u8>), String> {
    let all = pdf::attached(bytes)?;
    let is_xml = |name: &str| name.to_ascii_lowercase().ends_with(".xml");
    let known = |name: &str| {
        let name = name.to_ascii_lowercase();
        NAMES_IN_PDF.contains(&name.as_str())
    };
    // Some programs use names of their own. What is in it decides then.
    let is_there = all.iter().any(|one| known(&one.name));
    let mut named: Vec<_> = all
        .iter()
        .filter(|one| known(&one.name) || (!is_there && is_xml(&one.name)))
        .collect();
    // A file for older programs can stand beside the one that counts.
    let is_read = |one: &&pdf::Attached| open_xml(&one.bytes).is_ok();
    if named.len() > 1 || !is_there {
        let read: Vec<_> = named.iter().copied().filter(is_read).collect();
        if !read.is_empty() || !is_there {
            named = read;
        }
    }
    named.dedup_by(|a, b| a.bytes == b.bytes);
    match named.as_slice() {
        [one] => Ok((one.name.clone(), one.bytes.clone())),
        [] => Err("This is an ordinary PDF: it carries no e-invoice that a program can read exactly. An AI step can read it.".into()),
        several => {
            let names: Vec<&str> = several.iter().map(|one| one.name.as_str()).collect();
            Err(format!(
                "The PDF carries several e-invoices ({}), and nothing says which one counts.",
                names.join(", ")
            ))
        }
    }
}

impl Opened {
    /// What the form of the invoice is called.
    pub fn form(&self) -> String {
        let invoice = &self.invoice;
        let name = invoice.specification.as_deref().unwrap_or("");
        let name = name.to_ascii_lowercase();
        if peppol::is_peppol(invoice) {
            return "Peppol BIS Billing 3.0".into();
        }
        if name.contains(":xrechnung_") || name.contains(":xrechnung:") {
            return "XRechnung".into();
        }
        for (end, called) in [
            (":minimum", "Factur-X MINIMUM"),
            (":basicwl", "Factur-X BASIC WL"),
            (":basic", "Factur-X BASIC"),
            (":extended", "Factur-X EXTENDED"),
            (":extended-ctc-fr", "Factur-X EXTENDED for France"),
        ] {
            if name.ends_with(end) {
                return called.into();
            }
        }
        match (&self.inside, name.as_str()) {
            (Some(_), "urn:cen.eu:en16931:2017") => "Factur-X EN 16931".into(),
            _ => invoice.syntax.to_string(),
        }
    }

    /// Everything that does not fit, the wrong things first.
    pub fn check(&self, rules: Rules) -> Vec<Finding> {
        let invoice = &self.invoice;
        let mut found = check::Findings::new();
        check::check(invoice, &self.root, &mut found);
        if rules == Rules::Peppol || peppol::is_peppol(invoice) {
            peppol::check(invoice, &self.root, &mut found);
        }
        match check::extent(invoice) {
            Extent::Whole => {}
            Extent::Sums | Extent::NoLines => found.look(
                "",
                "This kind of invoice has no lines, so the sums cannot be compared with them.",
            ),
            // This form allows more than the European rules, so what does not
            // fit them can still be right. What every invoice needs stays.
            Extent::More => {
                let mut is_unsure = false;
                for one in &mut found.all {
                    let number = one.rule.strip_prefix("BR-").map(str::parse::<u32>);
                    let is_basic = matches!(number, Some(Ok(1..=16)));
                    if !is_basic && !one.rule.is_empty() && one.weight == Weight::Wrong {
                        one.weight = Weight::Look;
                        is_unsure = true;
                    }
                }
                if is_unsure {
                    found.look(
                        "",
                        "The invoice uses a form that allows more than the European rules. What does not fit them here can still be right.",
                    );
                }
            }
        }
        let mut all = found.all;
        all.sort_by_key(|one| one.weight);
        all
    }
}
