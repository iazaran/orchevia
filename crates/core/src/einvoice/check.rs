//! The rules of EN 16931 that can be worked out, each with a plain sentence
//! about what does not fit. The names of the rules are the official ones; the
//! words are Orchevia's own.
//!
//! Small differences that come from rounding pass where the official checks let
//! them pass.

use super::codes::{self, known};
use super::model::{value, Day, Extra, Figure, Id, Invoice, Line, Party, Period, Syntax, VatPart};
use super::xml::Element;
use crate::values::{quoted, Decimal};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// How much a finding weighs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Weight {
    /// The invoice breaks a rule, and a receiver may send it back.
    Wrong,
    /// Nothing is broken, but a person should look at it.
    Look,
}

/// One thing that does not fit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    /// The official name, such as `BR-CO-15`. Empty for what Orchevia checks
    /// beside the official rules.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub rule: String,
    pub weight: Weight,
    /// Where in the invoice, such as `Line 3`. Empty: the whole invoice.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub place: String,
    pub says: String,
}

impl Finding {
    /// One line for a table, a message or the Inbox.
    pub fn sentence(&self) -> String {
        let place = if self.place.is_empty() {
            String::new()
        } else {
            format!("{}: ", self.place)
        };
        let rule = if self.rule.is_empty() {
            String::new()
        } else {
            format!(" ({})", self.rule)
        };
        format!("{place}{}{rule}", self.says)
    }
}

/// How much of an invoice the file holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Extent {
    Whole,
    /// Factur-X MINIMUM: a few sums, no lines and no rates.
    Sums,
    /// Factur-X BASIC WL: everything but the lines.
    NoLines,
    /// Factur-X EXTENDED and others that allow more than the European rules.
    More,
}

pub(super) fn extent(invoice: &Invoice) -> Extent {
    let name = invoice.specification.as_deref().unwrap_or("");
    let name = name.to_ascii_lowercase();
    if name.ends_with(":minimum") {
        Extent::Sums
    } else if name.ends_with(":basicwl") {
        Extent::NoLines
    } else if name.contains("#conformant#") {
        Extent::More
    } else {
        Extent::Whole
    }
}

pub(super) struct Findings {
    pub all: Vec<Finding>,
    place: String,
}

impl Findings {
    pub fn new() -> Self {
        Self {
            all: Vec::new(),
            place: String::new(),
        }
    }

    /// Everything that is said from here on is about this place.
    pub fn about(&mut self, place: impl Into<String>) {
        self.place = place.into();
    }

    pub fn add(&mut self, weight: Weight, rule: &str, says: impl Into<String>) {
        let finding = Finding {
            rule: rule.to_string(),
            weight,
            place: self.place.clone(),
            says: says.into(),
        };
        if !self.all.contains(&finding) {
            self.all.push(finding);
        }
    }

    pub fn wrong(&mut self, rule: &str, says: impl Into<String>) {
        self.add(Weight::Wrong, rule, says);
    }

    pub fn look(&mut self, rule: &str, says: impl Into<String>) {
        self.add(Weight::Look, rule, says);
    }

    pub fn need(&mut self, is_fine: bool, rule: &str, says: impl Into<String>) {
        if !is_fine {
            self.wrong(rule, says);
        }
    }

    /// A sum that the invoice states beside the one that follows from it.
    fn sum(&mut self, rule: &str, stated: Option<Decimal>, right: Option<Decimal>, says: Says<'_>) {
        if let (Some(stated), Some(right)) = (stated, right.map(|sum| sum.rounded(2))) {
            if stated != right {
                self.wrong(rule, says(right.as_money(), stated.as_money()));
            }
        }
    }
}

type Says<'a> = &'a dyn Fn(String, String) -> String;

pub(super) fn total(numbers: impl Iterator<Item = Option<Decimal>>) -> Option<Decimal> {
    let mut sum = Decimal::zero();
    for number in numbers {
        sum = sum.plus(number?)?;
    }
    Some(sum)
}

/// A number that is missing counts as nothing. One that cannot be read does not.
fn or_zero(figure: &Option<Figure>) -> Option<Decimal> {
    match figure {
        None => Some(Decimal::zero()),
        Some(figure) => figure.value,
    }
}

fn percent(rate: Decimal) -> String {
    let text = rate.to_string();
    if text.contains('.') {
        let short = text.trim_end_matches('0').trim_end_matches('.');
        format!("{short}%")
    } else {
        format!("{text}%")
    }
}

/// What can stand only once in each group, for the values that Orchevia reads.
/// With two of them, nothing says which one counts.
const ONCE: &[(&str, &[&str])] = &[
    (
        "Invoice CreditNote",
        &[
            "ID",
            "IssueDate",
            "DueDate",
            "InvoiceTypeCode",
            "CreditNoteTypeCode",
            "DocumentCurrencyCode",
            "TaxCurrencyCode",
            "BuyerReference",
            "OrderReference",
            "AccountingSupplierParty",
            "AccountingCustomerParty",
            "PayeeParty",
            "LegalMonetaryTotal",
        ],
    ),
    (
        "AccountingSupplierParty AccountingCustomerParty",
        &["Party"],
    ),
    (
        "Party",
        &["PartyLegalEntity", "PostalAddress", "EndpointID"],
    ),
    ("OrderReference", &["ID"]),
    (
        "LegalMonetaryTotal",
        &[
            "LineExtensionAmount",
            "AllowanceTotalAmount",
            "ChargeTotalAmount",
            "TaxExclusiveAmount",
            "TaxInclusiveAmount",
            "PrepaidAmount",
            "PayableRoundingAmount",
            "PayableAmount",
        ],
    ),
    (
        "TaxSubtotal",
        &["TaxableAmount", "TaxAmount", "TaxCategory"],
    ),
    ("TaxTotal", &["TaxAmount"]),
    ("PayeeFinancialAccount", &["ID"]),
    (
        "InvoiceLine CreditNoteLine",
        &[
            "ID",
            "InvoicedQuantity",
            "CreditedQuantity",
            "LineExtensionAmount",
            "Item",
            "Price",
        ],
    ),
    ("Item", &["Name", "ClassifiedTaxCategory"]),
    ("Price", &["PriceAmount", "BaseQuantity", "AllowanceCharge"]),
    (
        "CrossIndustryInvoice",
        &["ExchangedDocument", "SupplyChainTradeTransaction"],
    ),
    ("ExchangedDocument", &["ID", "TypeCode", "IssueDateTime"]),
    (
        "SupplyChainTradeTransaction",
        &[
            "ApplicableHeaderTradeAgreement",
            "ApplicableHeaderTradeDelivery",
            "ApplicableHeaderTradeSettlement",
        ],
    ),
    (
        "ApplicableHeaderTradeAgreement",
        &[
            "BuyerReference",
            "SellerTradeParty",
            "BuyerTradeParty",
            "BuyerOrderReferencedDocument",
        ],
    ),
    (
        "ApplicableHeaderTradeSettlement",
        &[
            "InvoiceCurrencyCode",
            "TaxCurrencyCode",
            "PayeeTradeParty",
            "SpecifiedTradeSettlementHeaderMonetarySummation",
        ],
    ),
    (
        "SpecifiedTradeSettlementHeaderMonetarySummation",
        &[
            "LineTotalAmount",
            "ChargeTotalAmount",
            "AllowanceTotalAmount",
            "TaxBasisTotalAmount",
            "GrandTotalAmount",
            "RoundingAmount",
            "TotalPrepaidAmount",
            "DuePayableAmount",
        ],
    ),
    (
        "SellerTradeParty BuyerTradeParty",
        &["Name", "PostalTradeAddress"],
    ),
    (
        "PayeePartyCreditorFinancialAccount",
        &["IBANID", "ProprietaryID"],
    ),
    (
        "IncludedSupplyChainTradeLineItem",
        &[
            "AssociatedDocumentLineDocument",
            "SpecifiedTradeProduct",
            "SpecifiedLineTradeAgreement",
            "SpecifiedLineTradeDelivery",
            "SpecifiedLineTradeSettlement",
        ],
    ),
    (
        "SpecifiedLineTradeAgreement",
        &["NetPriceProductTradePrice"],
    ),
    (
        "NetPriceProductTradePrice",
        &["ChargeAmount", "BasisQuantity"],
    ),
    ("SpecifiedLineTradeDelivery", &["BilledQuantity"]),
    (
        "SpecifiedTradeSettlementLineMonetarySummation",
        &["LineTotalAmount"],
    ),
];

/// What a VAT category means, for a sentence.
fn category_name(code: &str) -> String {
    let words = match code {
        "S" => "normal VAT",
        "Z" => "VAT of 0%",
        "E" => "free of VAT",
        "AE" => "reverse charge",
        "K" => "sale to another EU country",
        "G" => "export",
        "O" => "outside of VAT",
        "L" => "tax of the Canary Islands",
        "M" => "tax of Ceuta and Melilla",
        "B" => "split payment",
        _ => return quoted(code),
    };
    format!("{code} ({words})")
}

/// The part of the rule names for each VAT category.
const CATEGORY_RULES: &[(&str, &str)] = &[
    ("S", "S"),
    ("Z", "Z"),
    ("E", "E"),
    ("AE", "AE"),
    ("K", "IC"),
    ("G", "G"),
    ("O", "O"),
    ("L", "IG"),
    ("M", "IP"),
];

pub(super) fn line_place(at: usize, line: &Line) -> String {
    let id = line.id.clone().unwrap_or_else(|| (at + 1).to_string());
    match &line.name {
        Some(name) => {
            let short: String = name.chars().take(40).collect();
            let more = if short.len() < name.len() { "…" } else { "" };
            format!("Line {id}, {short}{more}")
        }
        None => format!("Line {id}"),
    }
}

/// Everything that EN 16931 says about this invoice.
pub(super) fn check(invoice: &Invoice, root: &Element, found: &mut Findings) {
    let extent = extent(invoice);
    let mut rules = Rules {
        invoice,
        extent,
        found,
    };
    rules.readable();
    rules.head();
    rules.parties();
    rules.payments();
    if extent != Extent::Sums {
        rules.extras();
    }
    if !matches!(extent, Extent::Sums | Extent::NoLines) {
        rules.lines();
    }
    rules.totals();
    if extent != Extent::Sums {
        rules.vat();
        rules.categories();
    }
    rules.other_codes(root);
    rules.doubles(root);
    rules.found.about("");
}

struct Rules<'a> {
    invoice: &'a Invoice,
    extent: Extent,
    found: &'a mut Findings,
}

impl Rules<'_> {
    /// Numbers and days that are not what they should be. No rule can work with
    /// them, so they come first.
    fn readable(&mut self) {
        let invoice = self.invoice;
        let totals = &invoice.totals;
        let mut numbers: Vec<(String, &Option<Figure>)> = Vec::new();
        for (name, figure) in [
            ("the sum of the lines", &totals.lines),
            ("the sum of the discounts", &totals.allowances),
            ("the sum of the extra charges", &totals.charges),
            ("the total without VAT", &totals.net),
            ("the total with VAT", &totals.gross),
            ("what is paid already", &totals.paid),
            ("the rounding", &totals.rounding),
            ("the amount to pay", &totals.due),
            ("the VAT in the other currency", &totals.vat_accounting),
        ] {
            numbers.push((name.to_string(), figure));
        }
        for extra in &invoice.extras {
            numbers.extend(extra_numbers("a discount or charge", extra));
        }
        for part in &invoice.vat {
            for (name, figure) in [
                ("an amount before VAT", &part.base),
                ("a VAT amount", &part.tax),
                ("a VAT rate", &part.rate),
            ] {
                numbers.push((name.to_string(), figure));
            }
        }
        self.found.about("");
        for (name, figure) in numbers {
            self.is_number(&name, figure);
        }
        for figure in &totals.vat {
            self.is_number("the VAT", &Some(figure.clone()));
        }
        for (at, line) in invoice.lines.iter().enumerate() {
            self.found.about(line_place(at, line));
            for (name, figure) in [
                ("the quantity", &line.quantity),
                ("the amount", &line.net),
                ("the price", &line.price),
                ("the price before the discount", &line.gross_price),
                ("the discount of the price", &line.price_discount),
                ("the quantity of the price", &line.price_quantity),
                ("the VAT rate", &line.rate),
            ] {
                self.is_number(name, figure);
            }
            for extra in &line.extras {
                for (name, figure) in extra_numbers("a discount or charge", extra) {
                    self.is_number(&name, figure);
                }
            }
        }
        self.found.about("");
        let mut days: Vec<(&str, Option<&Day>)> = vec![
            ("the date of the invoice", invoice.date.as_ref()),
            ("the due date", invoice.due.as_ref()),
            ("the VAT date", invoice.tax_point.as_ref()),
        ];
        let delivered = invoice.delivery.as_ref().and_then(|one| one.date.as_ref());
        days.push(("the day of the delivery", delivered));
        let line_periods = invoice.lines.iter().filter_map(|line| line.period.as_ref());
        for period in invoice.period.iter().chain(line_periods) {
            days.push(("the start of a period", period.start.as_ref()));
            days.push(("the end of a period", period.end.as_ref()));
        }
        for (name, day) in days {
            if let Some(day) = day.filter(|day| day.value.is_none()) {
                let says = format!(
                    "{} is not a day, but it stands there as {name}.",
                    quoted(&day.text)
                );
                self.found.wrong("", says);
            }
        }
    }

    fn is_number(&mut self, name: &str, figure: &Option<Figure>) {
        let Some(figure) = figure else { return };
        if figure.value.is_none() {
            let says = if figure.text.is_empty() {
                format!("There is a place for {name}, but nothing in it.")
            } else {
                format!(
                    "{} is not a number, but it stands there as {name}.",
                    quoted(&figure.text)
                )
            };
            self.found.wrong("", says);
        }
    }

    fn head(&mut self) {
        let invoice = self.invoice;
        let name = invoice.called();
        let found = &mut *self.found;
        found.need(
            invoice.specification.is_some(),
            "BR-01",
            "The file does not say which rules it follows.",
        );
        found.need(
            invoice.number.is_some(),
            "BR-02",
            format!("The {name} has no number."),
        );
        found.need(
            invoice.date.is_some(),
            "BR-03",
            format!("The {name} has no date."),
        );
        match &invoice.kind {
            None => found.wrong("BR-04", "The file does not say what kind of invoice it is."),
            Some(kind) => {
                let list = match (invoice.syntax, invoice.is_credit_document) {
                    (Syntax::Ubl, true) => codes::CREDIT_KINDS.to_string(),
                    (Syntax::Ubl, false) => codes::INVOICE_KINDS.to_string(),
                    (Syntax::Cii, _) => {
                        format!("{} {}", codes::INVOICE_KINDS, codes::CREDIT_KINDS)
                    }
                };
                found.need(
                    known(&list, kind),
                    "BR-CL-01",
                    format!("{} is not a kind of {name} that exists.", quoted(kind)),
                );
            }
        }
        match &invoice.currency {
            None => found.wrong("BR-05", "The currency is missing."),
            Some(currency) => found.need(
                known(codes::CURRENCIES, currency),
                "BR-CL-04",
                format!("{} is not a currency.", quoted(currency)),
            ),
        }
        if let Some(currency) = &invoice.vat_currency {
            found.need(
                known(codes::CURRENCIES, currency),
                "BR-CL-05",
                format!("{} is not a currency for the VAT.", quoted(currency)),
            );
            found.need(
                invoice.totals.vat_accounting.is_some(),
                "BR-53",
                format!("The VAT must also stand there in {currency}, and it does not."),
            );
        }
        found.need(
            invoice.tax_point.is_none() || invoice.tax_point_code.is_none(),
            "BR-CO-03",
            "The day on which the VAT is due stands there as a date and as a code. Only one of them is allowed.",
        );
        if let Some(code) = &invoice.tax_point_code {
            let list = match invoice.syntax {
                Syntax::Ubl => "3 35 432",
                Syntax::Cii => "5 29 72",
            };
            found.need(
                known(list, code),
                "BR-CL-06",
                format!(
                    "{} is not a code for the day on which the VAT is due.",
                    quoted(code)
                ),
            );
        }
        if let Some(period) = &invoice.period {
            check_period(found, period, "BR-29", "The period of the invoice");
            let is_named = period.start.is_some() || period.end.is_some();
            found.need(
                is_named || (invoice.syntax == Syntax::Ubl && invoice.tax_point_code.is_some()),
                "BR-CO-19",
                "The period of the invoice has neither a start nor an end.",
            );
        }
        for earlier in &invoice.earlier {
            found.need(
                earlier.number.is_some(),
                "BR-55",
                "The invoice refers to an earlier one without its number.",
            );
        }
        let day = |day: &Option<Day>| day.as_ref().and_then(|day| day.value);
        if let (Some(date), Some(due)) = (day(&invoice.date), day(&invoice.due)) {
            if due < date {
                let says = format!("It had to be paid by {due}, before its own date, {date}.");
                found.look("", says);
            }
        }
    }

    fn parties(&mut self) {
        let invoice = self.invoice;
        let has_little = self.extent == Extent::Sums;
        for (party, called, name, address, country, scheme) in [
            (
                &invoice.seller,
                "Seller",
                "BR-06",
                "BR-08",
                "BR-09",
                "BR-62",
            ),
            (&invoice.buyer, "Buyer", "BR-07", "BR-10", "BR-11", "BR-63"),
        ] {
            let found = &mut *self.found;
            found.about(called);
            found.need(party.name.is_some(), name, "The name is missing.");
            let is_optional = has_little && called == "Buyer";
            if party.address.is_none() && !is_optional {
                found.wrong(address, "The address is missing.");
            } else if party.country().is_none() && !is_optional {
                found.wrong(country, "The country is missing.");
            }
            if let Some(endpoint) = &party.endpoint {
                found.need(
                    endpoint.scheme.is_some(),
                    scheme,
                    format!(
                        "The electronic address {} does not say from which list it is.",
                        quoted(&endpoint.text)
                    ),
                );
            }
            self.party_codes(party);
        }
        self.found.about("");
        let seller = &invoice.seller;
        self.found.need(
            !seller.ids.is_empty() || seller.legal_id.is_some() || seller.vat_id.is_some(),
            "BR-CO-26",
            "The seller cannot be recognized: a VAT number, a company number or another number is missing.",
        );
        if let Some(payee) = &invoice.payee {
            let name = payee.name.as_ref().or(payee.trading_name.as_ref());
            let same_id = payee.ids.iter().any(|id| {
                let same = |one: &Id| one.text == id.text;
                seller.ids.iter().any(same)
            });
            self.found.need(
                name.is_some(),
                "BR-17",
                "Somebody else than the seller gets the money, and the name is missing.",
            );
            let is_seller = name.is_some()
                && (name == seller.trading_name.as_ref()
                    || (invoice.syntax == Syntax::Cii && name == seller.name.as_ref()));
            if is_seller || (name.is_some() && same_id) {
                self.found.wrong(
                    "BR-17",
                    "The seller stands there a second time, as somebody else who gets the money.",
                );
            }
            self.found.about("Who gets the money");
            self.party_codes(payee);
            self.found.about("");
        }
        if let Some(agent) = &invoice.representative {
            let found = &mut *self.found;
            found.about("Tax representative");
            let name = agent.name.as_ref().or(agent.trading_name.as_ref());
            found.need(name.is_some(), "BR-18", "The name is missing.");
            if agent.address.is_none() {
                found.wrong("BR-19", "The address is missing.");
            } else if agent.country().is_none() {
                found.wrong("BR-20", "The country is missing.");
            }
            found.need(
                agent.vat_id.is_some(),
                "BR-56",
                "The VAT number is missing.",
            );
            self.party_codes(agent);
            self.found.about("");
        }
        if let Some(address) = invoice
            .delivery
            .as_ref()
            .and_then(|one| one.address.as_ref())
        {
            self.found.about("Place of delivery");
            match &address.country {
                None => self.found.wrong("BR-57", "The country is missing."),
                Some(code) => self.country(code),
            }
            self.found.about("");
        }
    }

    fn country(&mut self, code: &str) {
        self.found.need(
            known(codes::COUNTRIES, code),
            "BR-CL-14",
            format!("{} is not the code of a country.", quoted(code)),
        );
    }

    fn party_codes(&mut self, party: &Party) {
        if let Some(code) = party.country() {
            self.country(code);
        }
        let found = &mut *self.found;
        if let Some(vat) = &party.vat_id {
            let prefix: String = vat.trim().chars().take(2).collect();
            found.need(
                prefix == "EL" || known(codes::COUNTRIES, &prefix),
                "BR-CO-09",
                format!(
                    "The VAT number {} does not begin with a country, such as BE or DE.",
                    quoted(vat)
                ),
            );
        }
        let schemes = |id: &Id| id.scheme.clone();
        for scheme in party.ids.iter().filter_map(schemes) {
            found.need(
                known(codes::ID_SCHEMES, &scheme),
                "BR-CL-10",
                format!("{} is not a list of numbers that exists.", quoted(&scheme)),
            );
        }
        if let Some(scheme) = party.legal_id.as_ref().and_then(schemes) {
            found.need(
                known(codes::ID_SCHEMES, &scheme),
                "BR-CL-11",
                format!("{} is not a company register that exists.", quoted(&scheme)),
            );
        }
        if let Some(scheme) = party.endpoint.as_ref().and_then(schemes) {
            found.need(
                known(codes::ADDRESS_SCHEMES, &scheme),
                "BR-CL-25",
                format!(
                    "{} is not a list of electronic addresses that exists.",
                    quoted(&scheme)
                ),
            );
        }
    }

    fn payments(&mut self) {
        let found = &mut *self.found;
        for payment in &self.invoice.payments {
            match &payment.code {
                None => found.wrong("BR-49", "The file does not say how the invoice is paid."),
                Some(code) => found.need(
                    known(codes::PAYMENTS, code),
                    "BR-CL-16",
                    format!("{} is not a way to pay that exists.", quoted(code)),
                ),
            }
            let is_transfer = matches!(payment.code.as_deref(), Some("30" | "58"));
            if payment.accounts.iter().any(|one| one.id.is_none()) {
                found.wrong("BR-50", "The number of the account to pay to is missing.");
            } else if is_transfer && payment.accounts.is_empty() {
                found.wrong(
                    "BR-61",
                    "The invoice is paid by transfer, but the account is missing.",
                );
            }
            let digits = payment.card.as_deref().unwrap_or("").chars().count();
            if digits > 10 {
                found.look(
                    "BR-51",
                    "The whole number of a payment card stands there. Only its last digits belong into an invoice.",
                );
            }
            for id in payment.accounts.iter().filter_map(|one| one.id.as_deref()) {
                if is_broken_iban(id) {
                    let says = format!(
                        "The account {} cannot exist: its check digits do not fit. Ask the seller before you pay.",
                        quoted(id)
                    );
                    found.look("", says);
                }
            }
        }
    }

    fn extras(&mut self) {
        for extra in &self.invoice.extras {
            let Some(is_charge) = extra.is_charge else {
                self.found.wrong(
                    "",
                    "The file does not say whether an amount is taken off or added.",
                );
                continue;
            };
            let (called, amount, category, reason) = if is_charge {
                ("extra charge", "BR-36", "BR-37", "BR-38")
            } else {
                ("discount", "BR-31", "BR-32", "BR-33")
            };
            let found = &mut *self.found;
            found.about(place_of(called, extra));
            found.need(extra.amount.is_some(), amount, "The amount is missing.");
            found.need(
                extra.category.is_some(),
                category,
                "It is not said which VAT belongs to it.",
            );
            found.need(
                extra.reason.is_some() || extra.reason_code.is_some(),
                // The same as BR-CO-21 and BR-CO-22.
                reason,
                "The reason is missing.",
            );
            let places = if is_charge {
                ("BR-DEC-05", "BR-DEC-06")
            } else {
                ("BR-DEC-01", "BR-DEC-02")
            };
            cents(found, places.0, "The amount", &extra.amount);
            cents(
                found,
                places.1,
                "The amount that it is a part of",
                &extra.base,
            );
            self.extra_codes(extra, is_charge);
            if let Some(code) = &extra.category {
                self.category_code("BR-CL-17", code);
            }
        }
        self.found.about("");
    }

    fn extra_codes(&mut self, extra: &Extra, is_charge: bool) {
        let Some(code) = &extra.reason_code else {
            return;
        };
        let (list, rule) = if is_charge {
            (codes::CHARGES, "BR-CL-20")
        } else {
            (codes::ALLOWANCES, "BR-CL-19")
        };
        self.found.need(
            known(list, code),
            rule,
            format!("{} is not the code of a reason.", quoted(code)),
        );
    }

    fn category_code(&mut self, rule: &str, code: &str) {
        self.found.need(
            known(codes::CATEGORIES, code),
            rule,
            format!("{} is not a VAT category.", quoted(code)),
        );
    }

    fn lines(&mut self) {
        let invoice = self.invoice;
        self.found.need(
            !invoice.lines.is_empty(),
            "BR-16",
            format!("The {} has no lines.", invoice.called()),
        );
        for (at, line) in invoice.lines.iter().enumerate() {
            self.found.about(line_place(at, line));
            self.line(line);
        }
        self.found.about("");
    }

    fn line(&mut self, line: &Line) {
        let found = &mut *self.found;
        found.need(
            line.id.is_some(),
            "BR-21",
            "The number of the line is missing.",
        );
        match &line.quantity {
            None => found.wrong("BR-22", "The quantity is missing."),
            Some(quantity) => match &quantity.unit {
                None => found.wrong("BR-23", "The unit of the quantity is missing."),
                Some(unit) => found.need(
                    known(codes::UNITS, unit),
                    "BR-CL-23",
                    format!("{} is not a unit that exists.", quoted(unit)),
                ),
            },
        }
        let price_unit = line
            .price_quantity
            .as_ref()
            .and_then(|one| one.unit.clone());
        if let Some(unit) = price_unit {
            found.need(
                known(codes::UNITS, &unit),
                "BR-CL-23",
                format!("{} is not a unit that exists.", quoted(&unit)),
            );
        }
        found.need(line.net.is_some(), "BR-24", "The amount is missing.");
        cents(found, "BR-DEC-23", "The amount", &line.net);
        found.need(
            line.name.is_some(),
            "BR-25",
            "The name of the item is missing.",
        );
        found.need(line.price.is_some(), "BR-26", "The price is missing.");
        if value(&line.price).is_some_and(Decimal::is_negative) {
            found.wrong("BR-27", "The price is less than zero.");
        }
        if value(&line.gross_price).is_some_and(Decimal::is_negative) {
            found.wrong("BR-28", "The price before the discount is less than zero.");
        }
        if let Some(period) = &line.period {
            check_period(found, period, "BR-30", "The period of the line");
            found.need(
                period.start.is_some() || period.end.is_some(),
                "BR-CO-20",
                "The period of the line has neither a start nor an end.",
            );
        }
        for (name, text) in &line.attributes {
            found.need(
                name.is_some() && text.is_some(),
                "BR-54",
                "A detail of the item needs a name and a value.",
            );
        }
        if let Some(id) = &line.standard_id {
            match &id.scheme {
                None => found.wrong(
                    "BR-64",
                    format!(
                        "The item number {} does not say from which list it is.",
                        quoted(&id.text)
                    ),
                ),
                Some(scheme) => found.need(
                    known(codes::ID_SCHEMES, scheme),
                    "BR-CL-21",
                    format!(
                        "{} is not a list of item numbers that exists.",
                        quoted(scheme)
                    ),
                ),
            }
        }
        for class in &line.classes {
            match &class.scheme {
                None => found.wrong(
                    "BR-65",
                    format!(
                        "The class {} does not say from which list it is.",
                        quoted(&class.text)
                    ),
                ),
                Some(scheme) => found.need(
                    known(codes::ITEM_LISTS, scheme),
                    "BR-CL-13",
                    format!("{} is not a list of classes that exists.", quoted(scheme)),
                ),
            }
        }
        if let Some(code) = &line.origin {
            found.need(
                known(codes::COUNTRIES, code),
                "BR-CL-15",
                format!("{} is not the code of a country.", quoted(code)),
            );
        }
        match &line.category {
            None => found.wrong("BR-CO-04", "It is not said which VAT belongs to the line."),
            Some(code) => self.category_code("BR-CL-18", code),
        }
        for extra in &line.extras {
            let Some(is_charge) = extra.is_charge else {
                self.found.wrong(
                    "",
                    "The file does not say whether an amount is taken off or added.",
                );
                continue;
            };
            let (no_amount, no_reason, amount, reason, places) = if is_charge {
                (
                    "The amount of an extra charge is missing.",
                    "The reason of an extra charge is missing.",
                    "BR-43",
                    "BR-44",
                    ("BR-DEC-27", "BR-DEC-28"),
                )
            } else {
                (
                    "The amount of a discount is missing.",
                    "The reason of a discount is missing.",
                    "BR-41",
                    "BR-42",
                    ("BR-DEC-24", "BR-DEC-25"),
                )
            };
            let found = &mut *self.found;
            found.need(extra.amount.is_some(), amount, no_amount);
            found.need(
                extra.reason.is_some() || extra.reason_code.is_some(),
                reason,
                no_reason,
            );
            cents(
                found,
                places.0,
                "The amount that is taken off or added",
                &extra.amount,
            );
            cents(
                found,
                places.1,
                "The amount that it is a part of",
                &extra.base,
            );
            self.extra_codes(extra, is_charge);
        }
    }

    fn totals(&mut self) {
        let invoice = self.invoice;
        let totals = &invoice.totals;
        let (extent, found) = (self.extent, &mut *self.found);
        found.need(
            totals.lines.is_some() || extent == Extent::Sums,
            "BR-12",
            "The sum of the lines is missing.",
        );
        found.need(
            totals.net.is_some(),
            "BR-13",
            "The total without VAT is missing.",
        );
        found.need(
            totals.gross.is_some(),
            "BR-14",
            "The total with VAT is missing.",
        );
        found.need(
            totals.due.is_some(),
            "BR-15",
            "The amount to pay is missing.",
        );
        for (rule, name, figure) in [
            ("BR-DEC-09", "The sum of the lines", &totals.lines),
            ("BR-DEC-10", "The sum of the discounts", &totals.allowances),
            ("BR-DEC-11", "The sum of the extra charges", &totals.charges),
            ("BR-DEC-12", "The total without VAT", &totals.net),
            ("BR-DEC-14", "The total with VAT", &totals.gross),
            (
                "BR-DEC-15",
                "The VAT in the other currency",
                &totals.vat_accounting,
            ),
            ("BR-DEC-16", "What is paid already", &totals.paid),
            ("BR-DEC-17", "The rounding", &totals.rounding),
            ("BR-DEC-18", "The amount to pay", &totals.due),
        ] {
            cents(found, rule, name, figure);
        }
        for figure in &totals.vat {
            cents(found, "BR-DEC-13", "The VAT", &Some(figure.clone()));
        }

        if !matches!(extent, Extent::Sums | Extent::NoLines) {
            found.sum(
                "BR-CO-10",
                value(&totals.lines),
                total(invoice.lines.iter().map(|line| value(&line.net))),
                &|right, stated| {
                    format!("The lines add up to {right}, but the invoice says {stated}.")
                },
            );
        }
        if extent != Extent::Sums {
            for (is_charge, rule, stated) in [
                (false, "BR-CO-11", &totals.allowances),
                (true, "BR-CO-12", &totals.charges),
            ] {
                let mut extras = invoice
                    .extras
                    .iter()
                    .filter(|one| one.is_charge == Some(is_charge))
                    .peekable();
                if extras.peek().is_none() && stated.is_none() {
                    continue;
                }
                let sum = total(extras.map(|one| value(&one.amount)));
                match stated {
                    None => found.wrong(
                        rule,
                        if is_charge {
                            "There are extra charges, but their sum is missing."
                        } else {
                            "There are discounts, but their sum is missing."
                        },
                    ),
                    Some(_) => found.sum(rule, value(stated), sum, &|right, stated| {
                        if is_charge {
                            format!("The extra charges add up to {right}, but the invoice says {stated}.")
                        } else {
                            format!("The discounts add up to {right}, but the invoice says {stated}.")
                        }
                    }),
                }
            }
        }
        let net = (|| {
            value(&totals.lines)?
                .minus(or_zero(&totals.allowances)?)?
                .plus(or_zero(&totals.charges)?)
        })();
        if extent != Extent::Sums {
            found.sum("BR-CO-13", value(&totals.net), net, &|right, stated| {
                format!("The lines, less the discounts and with the extra charges, make {right} without VAT, but the invoice says {stated}.")
            });
        }

        let currency = invoice.currency.as_deref().unwrap_or("its currency");
        let vat = invoice.vat_total();
        // CII may leave the total out when there is no VAT at all.
        let is_without = invoice.syntax == Syntax::Cii
            && totals.vat.is_empty()
            && value(&totals.net).is_some()
            && value(&totals.net) == value(&totals.gross);
        if totals.vat.len() != 1 && invoice.currency.is_some() && !is_without {
            let says = if totals.vat.is_empty() {
                format!("The total VAT in {currency} is missing.")
            } else {
                format!(
                    "The total VAT in {currency} stands there {} times.",
                    totals.vat.len()
                )
            };
            found.wrong("BR-CO-15", says);
        }
        if extent != Extent::Sums && !invoice.vat.is_empty() {
            let parts = total(invoice.vat.iter().map(|part| value(&part.tax)));
            found.sum("BR-CO-14", vat, parts, &|right, stated| {
                format!("The VAT of all rates makes {right}, but the invoice says {stated}.")
            });
        }
        if let (Some(net), Some(vat)) = (value(&totals.net), vat) {
            let words = (net.as_money(), vat.as_money());
            found.sum(
                "BR-CO-15",
                value(&totals.gross),
                net.plus(vat),
                &|right, stated| {
                    format!(
                        "{} without VAT and {} VAT make {right}, but the invoice says {stated}.",
                        words.0, words.1
                    )
                },
            );
        }
        let due = (|| {
            value(&totals.gross)?
                .minus(or_zero(&totals.paid)?)?
                .plus(or_zero(&totals.rounding)?)
        })();
        let is_simple = totals.paid.is_none() && totals.rounding.is_none();
        // The smallest form has no place for what is paid already.
        let is_paid_in_part =
            extent == Extent::Sums && is_simple && value(&totals.due) < value(&totals.gross);
        let due = due.filter(|_| !is_paid_in_part);
        found.sum("BR-CO-16", value(&totals.due), due, &|right, stated| {
            if is_simple {
                format!("The total is {right}, but the invoice asks for {stated}.")
            } else {
                format!("The total, less what is paid already and with the rounding, makes {right}, but the invoice asks for {stated}.")
            }
        });
    }

    fn vat(&mut self) {
        let invoice = self.invoice;
        self.found.need(
            !invoice.vat.is_empty(),
            "BR-CO-18",
            "The invoice does not say which VAT it has.",
        );
        for part in &invoice.vat {
            self.found.about(vat_place(part));
            self.vat_part(part);
        }
        self.found.about("");
    }

    fn vat_part(&mut self, part: &VatPart) {
        let syntax = self.invoice.syntax;
        let found = &mut *self.found;
        found.need(
            part.base.is_some(),
            "BR-45",
            "The amount before VAT is missing.",
        );
        found.need(part.tax.is_some(), "BR-46", "The VAT amount is missing.");
        cents(found, "BR-DEC-19", "The amount before VAT", &part.base);
        cents(found, "BR-DEC-20", "The VAT amount", &part.tax);
        let sums = (value(&part.base), value(&part.tax), value(&part.rate));
        if let (Some(base), Some(tax), Some(rate)) = sums {
            let right = (base.abs().times(rate))
                .and_then(|all| all.over(Decimal::whole_number(100)))
                .map(|all| all.rounded(2));
            if let Some(right) = right {
                let one = Decimal::whole_number(1);
                let off = tax.abs().minus(right).map(Decimal::abs);
                let is_close =
                    off.is_some_and(|off| off < one || (syntax == Syntax::Cii && off == one));
                let is_nothing = rate.rounded(0).is_zero() && tax.rounded(0).is_zero();
                let has_rate = !rate.rounded(0).is_zero();
                if !(is_nothing || (has_rate && is_close)) {
                    found.wrong(
                        "BR-CO-17",
                        format!(
                            "{} of {} is {}, but the invoice says {}.",
                            percent(rate),
                            base.as_money(),
                            right.as_money(),
                            tax.as_money()
                        ),
                    );
                }
            }
        }
        let Some(code) = &part.category else {
            found.wrong("BR-47", "The VAT category is missing.");
            return;
        };
        found.need(
            part.rate.is_some() || code == "O",
            "BR-48",
            "The VAT rate is missing.",
        );
        if let Some(reason) = &part.reason_code {
            found.need(
                known(codes::EXEMPTIONS, &reason.to_uppercase()),
                "BR-CL-22",
                format!("{} is not the code of a reason for no VAT.", quoted(reason)),
            );
        }
        self.category_code("BR-CL-17", code);
    }

    /// The rules that each VAT category has of its own.
    fn categories(&mut self) {
        let invoice = self.invoice;
        let of_lines = invoice
            .lines
            .iter()
            .filter_map(|one| one.category.as_deref());
        let of_extras = invoice
            .extras
            .iter()
            .filter_map(|one| one.category.as_deref());
        let used: BTreeSet<&str> = of_lines.chain(of_extras).collect();
        let parts: BTreeSet<&str> = invoice
            .vat
            .iter()
            .filter_map(|one| one.category.as_deref())
            .collect();
        for (code, short) in CATEGORY_RULES {
            if used.contains(code) || parts.contains(code) {
                self.category(code, short, used.contains(code));
            }
        }
        if parts.contains("O") {
            let is_other = |code: &Option<String>| code.as_deref().is_some_and(|one| one != "O");
            let is_extra = |charge: bool| {
                let mut all = invoice.extras.iter();
                all.any(|one| one.is_charge == Some(charge) && is_other(&one.category))
            };
            let rule = if parts.len() > 1 {
                "BR-O-11"
            } else if invoice.lines.iter().any(|one| is_other(&one.category)) {
                "BR-O-12"
            } else if is_extra(false) {
                "BR-O-13"
            } else if is_extra(true) {
                "BR-O-14"
            } else {
                ""
            };
            if !rule.is_empty() {
                self.found.wrong(
                    rule,
                    "What is outside of VAT cannot stand in one invoice with other VAT.",
                );
            }
        }
        if used.contains("B") || parts.contains("B") {
            let mut countries = [&invoice.seller, &invoice.buyer]
                .into_iter()
                .filter_map(|party| party.country());
            self.found.need(
                countries.all(|country| country == "IT"),
                "BR-B-01",
                "Split payment exists only within Italy.",
            );
            self.found.need(
                !used.contains("S") && !parts.contains("S"),
                "BR-B-02",
                "Split payment cannot stand in one invoice with normal VAT.",
            );
        }
    }

    fn category(&mut self, code: &str, short: &str, is_used: bool) {
        let invoice = self.invoice;
        let rule = |number: &str| format!("BR-{short}-{number}");
        let name = category_name(code);
        let parts: Vec<&VatPart> = invoice
            .vat
            .iter()
            .filter(|one| one.category.as_deref() == Some(code))
            .collect();
        // Only these can have several rates.
        let has_rates = matches!(code, "S" | "L" | "M");
        if parts.is_empty() {
            self.found.wrong(
                &rule("01"),
                format!("There are lines with {name}, but no VAT sum for them."),
            );
        } else if !has_rates && parts.len() > 1 {
            self.found.wrong(
                &rule("01"),
                format!(
                    "There are {} VAT sums for {name}. Only one is allowed.",
                    parts.len()
                ),
            );
        }
        if is_used {
            self.category_numbers(code, &name, &rule);
        }
        for (at, line) in invoice.lines.iter().enumerate() {
            if line.category.as_deref() == Some(code) {
                self.found.about(line_place(at, line));
                self.category_rate(code, &name, &rule("05"), &line.rate, invoice.syntax);
            }
        }
        for extra in &invoice.extras {
            if extra.category.as_deref() == Some(code) {
                let is_charge = extra.is_charge == Some(true);
                let number = if is_charge { "07" } else { "06" };
                let called = if is_charge {
                    "extra charge"
                } else {
                    "discount"
                };
                self.found.about(place_of(called, extra));
                self.category_rate(code, &name, &rule(number), &extra.rate, invoice.syntax);
            }
        }
        for part in parts {
            self.found.about(vat_place(part));
            self.category_sum(code, part, &rule);
        }
        self.found.about("");
    }

    /// Which numbers of the seller and the buyer a category needs.
    fn category_numbers(&mut self, code: &str, name: &str, rule: &dyn Fn(&str) -> String) {
        let invoice = self.invoice;
        let is_there = |charge: bool| {
            let mut all = invoice.extras.iter();
            all.any(|one| one.category.as_deref() == Some(code) && one.is_charge == Some(charge))
        };
        let is_line = invoice
            .lines
            .iter()
            .any(|one| one.category.as_deref() == Some(code));
        // One finding is enough: the same number is missing for all of them.
        let number = if is_line {
            "02"
        } else if is_there(false) {
            "03"
        } else {
            "04"
        };
        let agent = invoice.representative.as_ref();
        let agent_vat = agent.is_some_and(|one| one.vat_id.is_some());
        let (seller, buyer) = (&invoice.seller, &invoice.buyer);
        let found = &mut *self.found;
        if code == "O" {
            let has_vat = seller.vat_id.is_some() || agent_vat || buyer.vat_id.is_some();
            found.need(
                !has_vat,
                &rule(number),
                format!("With {name}, no VAT number may stand in the invoice."),
            );
            return;
        }
        let only_vat = matches!(code, "K" | "G");
        let has_seller =
            seller.vat_id.is_some() || agent_vat || (!only_vat && seller.tax_id.is_some());
        found.need(
            has_seller,
            &rule(number),
            if only_vat {
                format!("With {name}, the VAT number of the seller is needed, and it is missing.")
            } else {
                format!("With {name}, the VAT number or tax number of the seller is needed, and it is missing.")
            },
        );
        let has_buyer = match code {
            "K" => buyer.vat_id.is_some(),
            "AE" => buyer.vat_id.is_some() || buyer.legal_id.is_some(),
            _ => true,
        };
        found.need(
            has_buyer,
            &rule(number),
            format!("With {name}, the VAT number of the buyer is needed, and it is missing."),
        );
    }

    fn category_rate(
        &mut self,
        code: &str,
        name: &str,
        rule: &str,
        rate: &Option<Figure>,
        syntax: Syntax,
    ) {
        let Some(figure) = rate else {
            let is_fine = code == "O";
            self.found.need(
                is_fine,
                rule,
                format!("The VAT rate for {name} is missing."),
            );
            return;
        };
        let Some(rate) = figure.value else { return };
        let shown = percent(rate);
        let is_above = !rate.is_zero() && !rate.is_negative();
        let says = match code {
            "O" => format!("With {name}, no VAT rate may stand there, but it says {shown}."),
            "S" if !is_above => {
                format!("With {name}, the rate must be more than 0%, but it says {shown}.")
            }
            "M" if syntax == Syntax::Cii && !is_above => {
                format!("With {name}, the rate must be more than 0%, but it says {shown}.")
            }
            "L" | "M" if rate.is_negative() => {
                format!("The VAT rate cannot be less than zero, but it says {shown}.")
            }
            "S" | "L" | "M" => return,
            _ if rate.is_zero() => return,
            _ => format!("With {name}, the rate must be 0%, but it says {shown}."),
        };
        self.found.wrong(rule, says);
    }

    /// One VAT sum beside the lines, discounts and charges that belong to it.
    fn category_sum(&mut self, code: &str, part: &VatPart, rule: &dyn Fn(&str) -> String) {
        let invoice = self.invoice;
        let has_rates = matches!(code, "S" | "L" | "M");
        let rate = value(&part.rate);
        let is_part = |category: &Option<String>, other: &Option<Figure>| {
            category.as_deref() == Some(code) && (!has_rates || value(other) == rate)
        };
        if self.extent == Extent::Whole || self.extent == Extent::More {
            let lines = invoice
                .lines
                .iter()
                .filter(|one| is_part(&one.category, &one.rate));
            let mut extras = invoice
                .extras
                .iter()
                .filter(|one| is_part(&one.category, &one.rate));
            let right = total(lines.map(|one| value(&one.net))).and_then(|sum| {
                extras.try_fold(sum, |sum, one| {
                    let amount = value(&one.amount)?;
                    if one.is_charge == Some(true) {
                        sum.plus(amount)
                    } else {
                        sum.minus(amount)
                    }
                })
            });
            if let (Some(stated), Some(right)) = (value(&part.base), right) {
                let right = right.rounded(2);
                let off = stated.minus(right).map(Decimal::abs);
                // The official checks let less than 1 pass here.
                let is_lenient = has_rates == (invoice.syntax == Syntax::Ubl) && code != "O";
                let is_close = is_lenient && off.is_some_and(|off| off < Decimal::whole_number(1));
                if stated != right && !is_close {
                    let says = format!(
                        "What belongs to this VAT adds up to {}, but the invoice says {}.",
                        right.as_money(),
                        stated.as_money()
                    );
                    self.found.wrong(&rule("08"), says);
                }
            }
        }
        if !has_rates {
            if let Some(tax) = value(&part.tax).filter(|tax| !tax.is_zero()) {
                self.found.wrong(
                    &rule("09"),
                    format!(
                        "Here no VAT is due, but the invoice says {}.",
                        tax.as_money()
                    ),
                );
            }
        }
        let has_reason = part.reason.is_some() || part.reason_code.is_some();
        if matches!(code, "S" | "Z" | "L" | "M") {
            self.found.need(
                !has_reason,
                &rule("10"),
                "There is a reason for no VAT, but this VAT needs none.",
            );
        } else {
            self.found.need(
                has_reason,
                &rule("10"),
                "The reason why there is no VAT is missing.",
            );
        }
        if code == "K" {
            let delivery = invoice.delivery.as_ref();
            let period = invoice.period.as_ref();
            let has_day = delivery.is_some_and(|one| one.date.is_some())
                || period.is_some_and(|one| one.start.is_some() || one.end.is_some());
            self.found.need(
                has_day,
                &rule("11"),
                "For a sale to another EU country, the day of the delivery or the period is needed.",
            );
            let country = delivery
                .and_then(|one| one.address.as_ref())
                .and_then(|one| one.country.as_ref());
            self.found.need(
                country.is_some(),
                &rule("12"),
                "For a sale to another EU country, the country of the delivery is needed.",
            );
        }
    }

    /// Codes that only the file itself has.
    fn other_codes(&mut self, root: &Element) {
        let found = &mut *self.found;
        found.about("");
        root.walk("", &mut |_, one| {
            if let Some(currency) = one.attribute("currencyID") {
                found.need(
                    known(codes::CURRENCIES, currency),
                    "BR-CL-03",
                    format!("{} is not a currency.", quoted(currency)),
                );
            }
            if let Some(kind) = one.attribute("mimeCode") {
                found.need(
                    codes::FILES.contains(&kind),
                    "BR-CL-24",
                    format!("A file of the kind {} cannot be attached.", quoted(kind)),
                );
            }
            let number = match one.name.as_str() {
                "AdditionalDocumentReference" => "ID",
                "AdditionalReferencedDocument" => "IssuerAssignedID",
                _ => return,
            };
            found.need(
                one.text_at(number).is_some(),
                "BR-52",
                "A document that belongs to the invoice has no number.",
            );
        });
    }
}

impl Rules<'_> {
    /// Values of which Orchevia read one, although there are several.
    fn doubles(&mut self, root: &Element) {
        let found = &mut *self.found;
        root.walk("", &mut |_, one| {
            let is_parent = |names: &str| names.split(' ').any(|name| name == one.name);
            let names = ONCE.iter().filter(|(parents, _)| is_parent(parents));
            for name in names.flat_map(|(_, names)| *names) {
                let count = one.all(name).count();
                if count > 1 {
                    let says = format!("{name} stands {count} times in {} of the file, and nothing says which one counts.", one.name);
                    found.wrong("", says);
                }
            }
            let (is_seller, rule) = match one.name.as_str() {
                "AccountingSupplierParty" => (true, "UBL-SR-12"),
                "AccountingCustomerParty" => (false, "UBL-SR-18"),
                "SellerTradeParty" => (true, ""),
                "BuyerTradeParty" => (false, ""),
                _ => return,
            };
            let ubl = one.all_at("Party/PartyTaxScheme");
            let cii = one.all_at("SpecifiedTaxRegistration/ID");
            let is_vat_id = |id: &&&Element| id.attribute("schemeID") == Some("VA");
            let count = ubl.iter().filter(|tax| super::ubl::is_vat(tax)).count()
                + cii.iter().filter(is_vat_id).count();
            if count > 1 {
                let says = if is_seller {
                    format!("The seller has {count} VAT numbers. Only one is allowed.")
                } else {
                    format!("The buyer has {count} VAT numbers. Only one is allowed.")
                };
                found.wrong(rule, says);
            }
        });
        let payments = &self.invoice.payments;
        let of = |part: &dyn Fn(&super::model::Payment) -> Option<String>| {
            payments.iter().filter_map(part).collect::<BTreeSet<_>>()
        };
        let references = of(&|one| one.reference.clone());
        if references.len() > 1 {
            let all: Vec<String> = references.iter().map(|one| quoted(one)).collect();
            self.found.wrong(
                "UBL-SR-44",
                format!(
                    "There are several texts for the payment: {}.",
                    all.join(", ")
                ),
            );
        }
        if of(&|one| one.code.clone()).len() > 1 {
            self.found.wrong(
                "UBL-SR-47",
                "There are several ways to pay. Only one is allowed.",
            );
        }
    }
}

fn extra_numbers<'a>(name: &str, extra: &'a Extra) -> Vec<(String, &'a Option<Figure>)> {
    vec![
        (format!("the amount of {name}"), &extra.amount),
        (format!("the base of {name}"), &extra.base),
        (format!("the percentage of {name}"), &extra.percent),
        (format!("the VAT rate of {name}"), &extra.rate),
    ]
}

fn place_of(called: &str, extra: &Extra) -> String {
    let name = if called == "discount" {
        "Discount"
    } else {
        "Extra charge"
    };
    match extra.reason.as_deref().or(extra.reason_code.as_deref()) {
        Some(reason) => format!("{name}, {reason}"),
        None => name.to_string(),
    }
}

fn vat_place(part: &VatPart) -> String {
    let rate = value(&part.rate).map(percent).unwrap_or_default();
    match part.category.as_deref() {
        Some(code) if rate.is_empty() => format!("VAT {}", category_name(code)),
        Some("S") => format!("VAT {rate}"),
        Some(code) => format!("VAT {rate}, {}", category_name(code)),
        None => "VAT".to_string(),
    }
}

fn check_period(found: &mut Findings, period: &Period, rule: &str, name: &str) {
    let day = |day: &Option<Day>| day.as_ref().and_then(|day| day.value);
    if let (Some(start), Some(end)) = (day(&period.start), day(&period.end)) {
        if end < start {
            found.wrong(
                rule,
                format!("{name} ends on {end}, before it starts on {start}."),
            );
        }
    }
}

/// Amounts have at most two decimals.
fn cents(found: &mut Findings, rule: &str, name: &str, figure: &Option<Figure>) {
    if let Some(number) = value(figure).filter(|number| number.places() > 2) {
        found.wrong(
            rule,
            format!("{name} has more than two decimals: {number}."),
        );
    }
}

/// Whether this is written as an IBAN and its check digits do not fit
/// (ISO 13616). A number of another kind is none of these.
pub(crate) fn is_broken_iban(id: &str) -> bool {
    let plain = super::model::plain_account(id);
    let bytes = plain.as_bytes();
    let is_iban = (15..=34).contains(&bytes.len())
        && plain.is_ascii()
        && bytes[..2].iter().all(u8::is_ascii_uppercase)
        && bytes[2..4].iter().all(u8::is_ascii_digit);
    if !is_iban {
        return false;
    }
    let rest = bytes[4..].iter().chain(&bytes[..4]);
    let left = rest.fold(0_u32, |sum, byte| {
        let digit = char::from(*byte).to_digit(36).unwrap_or(0);
        let shift = if digit > 9 { 100 } else { 10 };
        (sum * shift + digit) % 97
    });
    left != 1
}
