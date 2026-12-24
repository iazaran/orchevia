//! What Peppol BIS Billing 3.0 asks for beside EN 16931. The rules that single
//! countries added are not here.

use super::check::{line_place, total, Findings};
use super::codes::{self, known};
use super::model::{value, Day, Extra, Id, Invoice, Syntax};
use super::xml::Element;
use crate::values::{quoted, Decimal};

/// How the identifier of the specification begins.
pub(super) const SPECIFICATION: &str =
    "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0";
/// The usual business process.
pub(super) const PROCESS: &str = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";
const PROCESSES: &[&str] = &[
    PROCESS,
    "urn:peppol:france:billing:regulated",
    "urn:peppol:france:billing:non-regulated",
    "urn:peppol:bis:billing_with_response",
];

const INVOICE_KINDS: &str = "71 80 82 84 102 218 219 326 331 380 382 383 384 386 388 389 393 395 553 575 623 780 817 870 875 876 877";
const CREDIT_KINDS: &str = "381 396 81 83 532";

/// Whether the invoice says that it is made for the Peppol network.
pub(super) fn is_peppol(invoice: &Invoice) -> bool {
    let name = invoice.specification.as_deref().unwrap_or("");
    name.starts_with(SPECIFICATION)
}

pub(super) fn check(invoice: &Invoice, root: &Element, found: &mut Findings) {
    found.about("");
    head(invoice, found);
    for (party, called, rule) in [
        (&invoice.buyer, "buyer", "PEPPOL-EN16931-R010"),
        (&invoice.seller, "seller", "PEPPOL-EN16931-R020"),
    ] {
        match &party.endpoint {
            None => found.wrong(
                rule,
                format!("The Peppol address of the {called} is missing. Without it the invoice cannot be delivered."),
            ),
            Some(Id {
                scheme: Some(scheme),
                ..
            }) => found.need(
                known(codes::PEPPOL_ADDRESS_SCHEMES, scheme),
                "PEPPOL-EN16931-CL008",
                format!("The Peppol network does not know the list {} ({called}).", quoted(scheme)),
            ),
            Some(_) => {}
        }
        vat_number(party.vat_id.as_deref().unwrap_or(""), called, found);
        let ids = party
            .ids
            .iter()
            .chain(&party.legal_id)
            .chain(&party.endpoint);
        for id in ids {
            company_number(id, called, found);
        }
    }
    totals(invoice, found);
    for extra in &invoice.extras {
        share(extra, found);
    }
    lines(invoice, found);
    match invoice.syntax {
        Syntax::Ubl => file(invoice, root, found),
        Syntax::Cii => {
            found.need(
                invoice.totals.vat.len() == 1,
                "PEPPOL-EN16931-R053",
                format!(
                    "There must be one VAT total, and there are {}.",
                    invoice.totals.vat.len()
                ),
            );
            let is_named = invoice.vat_currency.is_some();
            found.need(
                is_named == invoice.totals.vat_accounting.is_some(),
                "PEPPOL-EN16931-R054",
                "The VAT for the tax office is needed once, and only when it is in another currency.",
            );
        }
    }
    found.about("");
}

fn head(invoice: &Invoice, found: &mut Findings) {
    match invoice.process.as_deref() {
        None => found.wrong(
            "PEPPOL-EN16931-R001",
            "The business process (ProfileID) is missing.",
        ),
        Some(process) => found.need(
            PROCESSES.contains(&process),
            "PEPPOL-EN16931-R007",
            format!("{} is not a business process of Peppol.", quoted(process)),
        ),
    }
    let specification = invoice.specification.as_deref().unwrap_or("");
    found.need(
        specification.starts_with(SPECIFICATION) && !specification.contains("::"),
        "PEPPOL-EN16931-R004",
        "The invoice does not say that it follows Peppol BIS Billing 3.0.",
    );
    let is_country = |code: &str| {
        let is_there = |country: Option<&str>| country.is_some_and(|one| one == code);
        is_there(invoice.seller.country()) && is_there(invoice.buyer.country())
    };
    found.need(
        invoice.notes.len() <= 1 || is_country("DE"),
        "PEPPOL-EN16931-R002",
        "There are several notes. Only one is allowed.",
    );
    found.need(
        invoice.buyer_reference.is_some() || invoice.order.is_some(),
        "PEPPOL-EN16931-R003",
        "The reference of the buyer or the number of the order is missing. One of them is needed.",
    );
    if let (Some(a), Some(b)) = (&invoice.currency, &invoice.vat_currency) {
        found.need(
            a != b,
            "PEPPOL-EN16931-R005",
            "The currency for the tax office is the same as that of the invoice. It must be left out then.",
        );
    }
    if let Some(kind) = &invoice.kind {
        let (list, rule) = if invoice.is_credit_document {
            (CREDIT_KINDS, "PEPPOL-EN16931-P0101")
        } else {
            (INVOICE_KINDS, "PEPPOL-EN16931-P0100")
        };
        let is_fine =
            known(list, kind) || (invoice.syntax == Syntax::Cii && known(CREDIT_KINDS, kind));
        found.need(
            is_fine,
            rule,
            format!(
                "Peppol does not take documents of the kind {}.",
                quoted(kind)
            ),
        );
        let is_german = is_country("DE");
        let is_allowed = match kind.as_str() {
            "326" | "389" => is_german,
            "384" => is_german || is_country("SK"),
            _ => true,
        };
        found.need(
            is_allowed,
            "PEPPOL-EN16931-P0112",
            format!("The kind {} is only for invoices within Germany, or for a correction within Slovakia.", quoted(kind)),
        );
    }
    for payment in &invoice.payments {
        found.need(
            !matches!(payment.code.as_deref(), Some("49" | "59")) || payment.mandate.is_some(),
            "PEPPOL-EN16931-R061",
            "The invoice is paid by direct debit, but the number of the mandate is missing.",
        );
    }
}

fn totals(invoice: &Invoice, found: &mut Findings) {
    let other = value(&invoice.totals.vat_accounting);
    if let (Some(own), Some(other)) = (invoice.vat_total(), other) {
        let is_mixed = (own.is_negative() && !other.is_negative() && !other.is_zero())
            || (other.is_negative() && !own.is_negative() && !own.is_zero());
        found.need(
            !is_mixed,
            "PEPPOL-EN16931-R055",
            "The VAT is below zero in one currency and above zero in the other.",
        );
    }
    for part in &invoice.vat {
        let reason = part.reason_code.as_deref().unwrap_or("").to_uppercase();
        let (wanted, rule) = match reason.as_str() {
            "VATEX-EU-G" => ("G", "PEPPOL-EN16931-P0104"),
            "VATEX-EU-O" => ("O", "PEPPOL-EN16931-P0105"),
            "VATEX-EU-IC" => ("K", "PEPPOL-EN16931-P0106"),
            "VATEX-EU-AE" => ("AE", "PEPPOL-EN16931-P0107"),
            "VATEX-EU-D" => ("E", "PEPPOL-EN16931-P0108"),
            "VATEX-EU-F" => ("E", "PEPPOL-EN16931-P0109"),
            "VATEX-EU-I" => ("E", "PEPPOL-EN16931-P0110"),
            "VATEX-EU-J" => ("E", "PEPPOL-EN16931-P0111"),
            _ => continue,
        };
        found.need(
            part.category.as_deref() == Some(wanted),
            rule,
            format!(
                "The reason {} belongs to the VAT category {wanted}.",
                quoted(&reason)
            ),
        );
    }
}

fn two_cents() -> Decimal {
    Decimal::whole_number(2)
        .over(Decimal::whole_number(100))
        .unwrap_or_else(Decimal::zero)
}

fn is_near(a: Decimal, b: Decimal) -> bool {
    a.minus(b).is_none_or(|off| off.abs() <= two_cents())
}

/// A discount or charge that is a share of an amount.
fn share(extra: &Extra, found: &mut Findings) {
    match (&extra.base, &extra.percent) {
        (None, Some(_)) => found.wrong(
            "PEPPOL-EN16931-R041",
            "A discount or charge has a percentage, but not the amount that it is a part of.",
        ),
        (Some(_), None) => found.wrong(
            "PEPPOL-EN16931-R042",
            "A discount or charge says what it is a part of, but not the percentage.",
        ),
        (Some(_), Some(_)) => {
            let numbers = (value(&extra.base), value(&extra.percent));
            let (Some(base), Some(percent)) = numbers else {
                return;
            };
            let right = (base.times(percent)).and_then(|all| all.over(Decimal::whole_number(100)));
            let stated = value(&extra.amount).unwrap_or_else(Decimal::zero);
            if let Some(right) = right.filter(|right| !is_near(*right, stated)) {
                found.wrong(
                    "PEPPOL-EN16931-R040",
                    format!(
                        "{percent}% of {} is {}, but the invoice says {}.",
                        base.as_money(),
                        right.rounded(2).as_money(),
                        stated.as_money()
                    ),
                );
            }
        }
        (None, None) => {}
    }
}

fn lines(invoice: &Invoice, found: &mut Findings) {
    let day = |day: &Option<Day>| day.as_ref().and_then(|day| day.value);
    let whole = invoice.period.as_ref();
    let (first, last) = (
        whole.and_then(|one| day(&one.start)),
        whole.and_then(|one| day(&one.end)),
    );
    for (at, line) in invoice.lines.iter().enumerate() {
        found.about(line_place(at, line));
        if let Some(period) = &line.period {
            if let (Some(first), Some(start)) = (first, day(&period.start)) {
                found.need(
                    start >= first,
                    "PEPPOL-EN16931-R110",
                    format!(
                        "The line begins on {start}, before the period of the invoice ({first})."
                    ),
                );
            }
            if let (Some(last), Some(end)) = (last, day(&period.end)) {
                found.need(
                    end <= last,
                    "PEPPOL-EN16931-R111",
                    format!("The line ends on {end}, after the period of the invoice ({last})."),
                );
            }
        }
        for extra in &line.extras {
            share(extra, found);
        }
        let per = value(&line.price_quantity);
        if per.is_some_and(|per| per.is_zero() || per.is_negative()) {
            found.wrong(
                "PEPPOL-EN16931-R121",
                "The price is for a quantity of zero or less.",
            );
        } else {
            line_sum(line, found);
        }
        let units = (
            line.quantity.as_ref().and_then(|one| one.unit.as_ref()),
            line.price_quantity
                .as_ref()
                .and_then(|one| one.unit.as_ref()),
        );
        if let (Some(a), Some(b)) = units {
            found.need(
                a == b,
                "PEPPOL-EN16931-R130",
                format!(
                    "The quantity is in {} and the price is for {}. Both need the same unit.",
                    quoted(a),
                    quoted(b)
                ),
            );
        }
        if let (Some(gross), Some(net)) = (value(&line.gross_price), value(&line.price)) {
            let off = value(&line.price_discount).unwrap_or_else(Decimal::zero);
            if let Some(right) = gross.minus(off).filter(|right| *right != net) {
                found.wrong(
                    "PEPPOL-EN16931-R046",
                    format!(
                        "The price {} less the discount {} is {}, but the invoice says {}.",
                        gross.as_money(),
                        off.as_money(),
                        right.as_money(),
                        net.as_money()
                    ),
                );
            }
        }
    }
    found.about("");
}

/// Quantity times price, with what is taken off and added.
fn line_sum(line: &super::model::Line, found: &mut Findings) {
    let right = (|| {
        let quantity = value(&line.quantity)?;
        let per = match &line.price_quantity {
            None => Decimal::whole_number(1),
            Some(figure) => figure.value?,
        };
        let sum = quantity.times(value(&line.price)?)?.over(per)?;
        let of = |charge: bool| {
            let extras = line.extras.iter();
            total(
                extras
                    .filter(move |one| one.is_charge == Some(charge))
                    .map(|one| value(&one.amount)),
            )
        };
        sum.plus(of(true)?)?.minus(of(false)?)
    })();
    if let (Some(right), Some(stated)) = (right, value(&line.net)) {
        if !is_near(right, stated) {
            found.wrong(
                "PEPPOL-EN16931-R120",
                format!(
                    "Quantity times price{} makes {}, but the line says {}.",
                    if line.extras.is_empty() {
                        ""
                    } else {
                        ", with its discounts and charges,"
                    },
                    right.rounded(2).as_money(),
                    stated.as_money()
                ),
            );
        }
    }
}

/// Elements of which a UBL file has exactly one, in the group that the path
/// leads to: the rule for an invoice, and for a credit note. A star says that
/// no other rule speaks up when the element is missing.
const ONLY_ONE: &[(&str, &str, u16, u16)] = &[
    ("", "CustomizationID", 273, 206),
    ("", "DocumentCurrencyCode", 274, 207),
    ("", "InvoiceTypeCode", 275, 0),
    ("", "CreditNoteTypeCode", 0, 205),
    ("", "ProfileID", 276, 208),
    ("AccountingCustomerParty", "Party", 210, 141),
    (
        "AccountingCustomerParty/Party",
        "PartyLegalEntity",
        211,
        142,
    ),
    ("AccountingCustomerParty/Party", "PostalAddress", 215, 146),
    ("AccountingCustomerParty/Party", "EndpointID", 219, 150),
    (
        "AccountingCustomerParty/Party/PartyLegalEntity",
        "RegistrationName",
        212,
        143,
    ),
    (
        "AccountingCustomerParty/Party/PartyTaxScheme",
        "CompanyID*",
        214,
        145,
    ),
    (
        "AccountingCustomerParty/Party/PartyTaxScheme/TaxScheme",
        "ID*",
        213,
        144,
    ),
    (
        "AccountingCustomerParty/Party/PostalAddress",
        "Country",
        217,
        148,
    ),
    (
        "AccountingCustomerParty/Party/PostalAddress/Country",
        "IdentificationCode",
        218,
        149,
    ),
    ("AccountingSupplierParty", "Party", 220, 151),
    (
        "AccountingSupplierParty/Party",
        "PartyLegalEntity",
        221,
        152,
    ),
    ("AccountingSupplierParty/Party", "PostalAddress", 225, 156),
    ("AccountingSupplierParty/Party", "EndpointID", 229, 160),
    (
        "AccountingSupplierParty/Party/PartyLegalEntity",
        "RegistrationName",
        222,
        153,
    ),
    (
        "AccountingSupplierParty/Party/PartyTaxScheme",
        "CompanyID*",
        224,
        155,
    ),
    (
        "AccountingSupplierParty/Party/PartyTaxScheme/TaxScheme",
        "ID*",
        223,
        154,
    ),
    (
        "AccountingSupplierParty/Party/PostalAddress",
        "Country",
        227,
        158,
    ),
    (
        "AccountingSupplierParty/Party/PostalAddress/Country",
        "IdentificationCode",
        228,
        159,
    ),
    (
        "AdditionalDocumentReference/Attachment/ExternalReference",
        "URI*",
        230,
        161,
    ),
    ("AllowanceCharge", "TaxCategory", 231, 162),
    ("AllowanceCharge/TaxCategory", "ID", 234, 165),
    ("AllowanceCharge/TaxCategory/TaxScheme", "ID", 233, 164),
    ("BillingReference", "InvoiceDocumentReference", 235, 166),
    ("Delivery/DeliveryLocation/Address", "Country", 237, 181),
    (
        "Delivery/DeliveryLocation/Address/Country",
        "IdentificationCode",
        238,
        182,
    ),
    ("Delivery/DeliveryParty", "PartyName*", 239, 183),
    ("LegalMonetaryTotal", "LineExtensionAmount", 252, 184),
    ("LegalMonetaryTotal", "TaxExclusiveAmount", 253, 185),
    ("LegalMonetaryTotal", "TaxInclusiveAmount", 254, 186),
    ("PayeeParty", "PartyName", 256, 188),
    ("PayeeParty/PartyLegalEntity", "CompanyID*", 255, 187),
    ("PaymentMeans/PayeeFinancialAccount", "ID", 258, 190),
    (
        "PaymentMeans/PayeeFinancialAccount/FinancialInstitutionBranch",
        "ID*",
        257,
        189,
    ),
    (
        "PaymentMeans/PaymentMandate/PayerFinancialAccount",
        "ID*",
        259,
        191,
    ),
    ("PaymentTerms", "Note*", 260, 192),
    ("TaxRepresentativeParty", "PartyName", 261, 193),
    ("TaxRepresentativeParty", "PartyTaxScheme", 262, 194),
    ("TaxRepresentativeParty", "PostalAddress", 265, 197),
    (
        "TaxRepresentativeParty/PartyTaxScheme",
        "CompanyID",
        264,
        196,
    ),
    (
        "TaxRepresentativeParty/PartyTaxScheme/TaxScheme",
        "ID",
        263,
        195,
    ),
    ("TaxRepresentativeParty/PostalAddress", "Country", 267, 199),
    (
        "TaxRepresentativeParty/PostalAddress/Country",
        "IdentificationCode",
        268,
        200,
    ),
    ("TaxTotal/TaxSubtotal", "TaxableAmount", 272, 204),
    ("TaxTotal/TaxSubtotal/TaxCategory", "ID", 271, 203),
    ("TaxTotal/TaxSubtotal/TaxCategory/TaxScheme", "ID", 270, 202),
    ("InvoiceLine", "Price", 249, 0),
    ("InvoiceLine", "InvoicedQuantity", 250, 0),
    ("InvoiceLine/DocumentReference", "DocumentTypeCode*", 240, 0),
    ("InvoiceLine/Item", "ClassifiedTaxCategory", 242, 0),
    ("InvoiceLine/Item", "Name", 248, 0),
    ("InvoiceLine/Item/AdditionalItemProperty", "Value", 241, 0),
    ("InvoiceLine/Item/ClassifiedTaxCategory", "ID", 245, 0),
    (
        "InvoiceLine/Item/ClassifiedTaxCategory/TaxScheme",
        "ID",
        244,
        0,
    ),
    (
        "InvoiceLine/Item/CommodityClassification",
        "ItemClassificationCode*",
        246,
        0,
    ),
    (
        "InvoiceLine/Item/OriginCountry",
        "IdentificationCode*",
        247,
        0,
    ),
    ("CreditNoteLine", "Item", 0, 168),
    ("CreditNoteLine", "Price", 0, 177),
    ("CreditNoteLine", "CreditedQuantity", 0, 178),
    ("CreditNoteLine", "LineExtensionAmount", 0, 179),
    (
        "CreditNoteLine/DocumentReference",
        "DocumentTypeCode*",
        0,
        167,
    ),
    ("CreditNoteLine/Item", "ClassifiedTaxCategory", 0, 170),
    ("CreditNoteLine/Item", "Name", 0, 176),
    (
        "CreditNoteLine/Item/AdditionalItemProperty",
        "Value",
        0,
        169,
    ),
    ("CreditNoteLine/Item/ClassifiedTaxCategory", "ID", 0, 173),
    (
        "CreditNoteLine/Item/ClassifiedTaxCategory/TaxScheme",
        "ID",
        0,
        172,
    ),
    (
        "CreditNoteLine/Item/CommodityClassification",
        "ItemClassificationCode*",
        0,
        174,
    ),
    (
        "CreditNoteLine/Item/OriginCountry",
        "IdentificationCode*",
        0,
        175,
    ),
];

/// Rules about the UBL file itself.
fn file(invoice: &Invoice, root: &Element, found: &mut Findings) {
    let mut empty = Vec::new();
    let mut other_currency = Vec::new();
    root.walk("", &mut |path, one| {
        if one.children.is_empty() && one.text.is_empty() {
            empty.push(one.name.clone());
        }
        // The VAT for the tax office stands in a sum without parts.
        let is_vat_total = path == "/TaxTotal/TaxAmount";
        if let Some(currency) = one.attribute("currencyID") {
            let is_fine = Some(currency) == invoice.currency.as_deref()
                || (is_vat_total && Some(currency) == invoice.vat_currency.as_deref());
            if !is_fine {
                other_currency.push((one.name.clone(), currency.to_string()));
            }
        }
        if one.name == "ChargeIndicator" {
            found.need(
                matches!(one.text.as_str(), "true" | "false"),
                "PEPPOL-EN16931-R043",
                format!(
                    "Whether an amount is taken off or added must be said with true or false, not {}.",
                    quoted(&one.text)
                ),
            );
        }
        let is_day = one.name.ends_with("Date") && one.children.is_empty();
        if is_day && one.text.len() > 10 {
            found.wrong(
                "PEPPOL-EN16931-F001",
                format!("{} must be only a day, such as 2026-12-24.", quoted(&one.text)),
            );
        }
        if one.name == "DocumentTypeCode" && path.ends_with("Line/DocumentReference/DocumentTypeCode") {
            found.need(
                one.text == "130",
                "PEPPOL-EN16931-R101",
                "A line refers to a document. Only the thing that the line is about can stand there.",
            );
        }
        if path.ends_with("/Price/AllowanceCharge/ChargeIndicator") {
            found.need(
                one.text == "false",
                "PEPPOL-EN16931-R044",
                "Something is added to a price. A price can only have a discount.",
            );
        }
    });
    empty.dedup();
    if !empty.is_empty() {
        empty.truncate(5);
        found.wrong(
            "PEPPOL-EN16931-R008",
            format!(
                "The file has places with nothing in them: {}.",
                empty.join(", ")
            ),
        );
    }
    if let Some((name, currency)) = other_currency.first() {
        found.wrong(
            "PEPPOL-EN16931-R051",
            format!(
                "An amount is in {}, but the invoice is in {} ({name}).",
                quoted(currency),
                quoted(invoice.currency.as_deref().unwrap_or(""))
            ),
        );
    }
    let (with_parts, without): (Vec<&Element>, Vec<&Element>) = root
        .all("TaxTotal")
        .partition(|one| one.first("TaxSubtotal").is_some());
    found.need(
        with_parts.len() == 1,
        "PEPPOL-EN16931-R053",
        format!(
            "There must be one VAT total with its rates, and there are {}.",
            with_parts.len()
        ),
    );
    let wanted = usize::from(invoice.vat_currency.is_some());
    found.need(
        without.len() == wanted,
        "PEPPOL-EN16931-R054",
        "A VAT total without rates is only for a second currency, and then it is needed once.",
    );
    for one in root
        .all_at("InvoiceLine")
        .into_iter()
        .chain(root.all_at("CreditNoteLine"))
    {
        found.need(
            one.all("DocumentReference").count() <= 1,
            "PEPPOL-EN16931-R100",
            "A line refers to several documents. Only one is allowed.",
        );
    }
    let projects = root
        .all("AdditionalDocumentReference")
        .filter(|one| one.text_at("DocumentTypeCode").as_deref() == Some("50"));
    if invoice.is_credit_document && projects.count() > 1 {
        found.wrong(
            "PEPPOL-EN16931-R080",
            "The credit note names several projects. Only one is allowed.",
        );
    }
    for (path, name, for_invoice, for_credit) in ONLY_ONE {
        let number = if invoice.is_credit_document {
            *for_credit
        } else {
            *for_invoice
        };
        if number == 0 {
            continue;
        }
        let (name, is_alone) = name
            .strip_suffix('*')
            .map_or((*name, false), |name| (name, true));
        let groups = if path.is_empty() {
            vec![root]
        } else {
            root.all_at(path)
        };
        for group in groups {
            let count = group.all(name).count();
            if count > 1 || (count == 0 && is_alone) {
                found.wrong(
                    &format!("PEPPOL-EN16931-R{number}"),
                    if count == 0 {
                        format!("In {} of the file, {name} is missing.", group.name)
                    } else {
                        format!(
                            "In {} of the file, {name} stands {count} times. Only one is allowed.",
                            group.name
                        )
                    },
                );
            }
        }
    }
}

// -- Company numbers -----------------------------------------------------------------

fn digits(text: &str, count: usize) -> Option<Vec<u32>> {
    let all: Option<Vec<u32>> = text.chars().map(|c| c.to_digit(10)).collect();
    all.filter(|all| all.len() == count)
}

fn is_gln(text: &str) -> bool {
    let Some(all) = digits(text, 13) else {
        return false;
    };
    let sum: u32 = all[..12]
        .iter()
        .enumerate()
        .map(|(at, digit)| if at % 2 == 1 { digit * 3 } else { *digit })
        .sum();
    (10 - sum % 10) % 10 == all[12]
}

/// Norway: weights 3 2 7 6 5 4 3 2, and what is left from 11.
fn is_norwegian(text: &str) -> bool {
    let Some(all) = digits(text, 9) else {
        return false;
    };
    let sum: u32 = all[..8]
        .iter()
        .zip([3, 2, 7, 6, 5, 4, 3, 2])
        .map(|(digit, weight)| digit * weight)
        .sum();
    (11 - sum % 11) % 11 == all[8]
}

/// Belgium: the last two digits are 97 less what is left of the others.
fn is_belgian(text: &str) -> bool {
    let Some(all) = digits(text, 10).filter(|all| all[0] <= 1) else {
        return false;
    };
    let number = all[..8].iter().fold(0, |sum, digit| sum * 10 + digit);
    97 - number % 97 == all[8] * 10 + all[9]
}

/// Sweden: every second digit counts double.
fn is_swedish(text: &str) -> bool {
    let Some(all) = digits(text, 10) else {
        return false;
    };
    let sum: u32 = all[..9]
        .iter()
        .enumerate()
        .map(|(at, digit)| {
            let twice = if at % 2 == 0 { digit * 2 } else { *digit };
            twice / 10 + twice % 10
        })
        .sum();
    (10 - sum % 10) % 10 == all[9]
}

/// Australia: weights, and nothing left from 89.
fn is_australian(text: &str) -> bool {
    let Some(mut all) = digits(text, 11).filter(|all| all[0] > 0) else {
        return false;
    };
    all[0] -= 1;
    let weights = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    let sum: u32 = all
        .iter()
        .zip(weights)
        .map(|(digit, weight)| digit * weight)
        .sum();
    sum.is_multiple_of(89)
}

fn is_danish(text: &str, needs_dk: bool) -> bool {
    match text.strip_prefix("DK") {
        Some(number) => digits(number, 8).is_some(),
        None => !needs_dk && digits(text, 8).is_some(),
    }
}

fn is_dutch_vat(text: &str) -> bool {
    text.strip_prefix("NL")
        .and_then(|rest| rest.split_once('B'))
        .is_some_and(|(a, b)| digits(a, 9).is_some() && digits(b, 2).is_some())
}

/// The numbers of companies that can be checked by themselves.
fn company_number(id: &Id, called: &str, found: &mut Findings) {
    let text = id.text.trim();
    let (is_fine, rule, name) = match id.scheme.as_deref().unwrap_or("") {
        "0088" => (is_gln(text), "R040", "GLN"),
        "0192" => (is_norwegian(text), "R041", "Norwegian company number"),
        "0184" => (
            is_danish(text, false),
            "R042",
            "Danish company number (CVR)",
        ),
        "0208" => (is_belgian(text), "R043", "Belgian company number"),
        "0007" => (is_swedish(text), "R049", "Swedish company number"),
        "0151" => (
            is_australian(text),
            "R050",
            "Australian company number (ABN)",
        ),
        "0096" => (digits(text, 10).is_some(), "R052", "Danish P number"),
        "0198" => (is_danish(text, true), "R053", "Danish SE number"),
        "0106" => (digits(text, 8).is_some(), "R054", "Dutch KVK number"),
        "0190" => (digits(text, 20).is_some(), "R055", "Dutch OIN"),
        "9944" => (is_dutch_vat(text), "R056-1", "Dutch VAT number"),
        "0217" => (digits(text, 12).is_some(), "R057", "Dutch KVK place number"),
        _ => return,
    };
    found.need(
        is_fine,
        &format!("PEPPOL-COMMON-{rule}"),
        format!(
            "{} of the {called} is not a {name}. A digit may be wrong.",
            quoted(text)
        ),
    );
}

/// VAT numbers of the countries for which Peppol checks them.
fn vat_number(vat: &str, called: &str, found: &mut Findings) {
    let text = vat.trim().to_uppercase();
    let says = |name: &str| {
        format!(
            "{} of the {called} is not a {name} VAT number. A digit may be wrong.",
            quoted(vat)
        )
    };
    let is_wrong = |country: &str, fits: fn(&str) -> bool| {
        text.strip_prefix(country).is_some_and(|rest| !fits(rest))
    };
    if text.starts_with("NL") && !is_dutch_vat(vat.trim()) {
        found.wrong("PEPPOL-COMMON-R056-2", says("Dutch"));
    } else if is_wrong("BE", is_belgian) {
        found.look("PEPPOL-COMMON-R062", says("Belgian"));
    } else if is_wrong("LU", is_luxembourgish) {
        found.look("PEPPOL-COMMON-R058", says("Luxembourg"));
    }
}

/// Luxembourg: the last two digits are what is left of the others from 89.
fn is_luxembourgish(text: &str) -> bool {
    digits(text, 8).is_some_and(|all| {
        let number = all[..6].iter().fold(0, |sum, digit| sum * 10 + digit);
        number % 89 == all[6] * 10 + all[7]
    })
}
