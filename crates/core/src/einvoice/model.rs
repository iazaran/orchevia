//! One shape for every e-invoice, whether it was written in UBL or in CII.
//!
//! A value stands here as the file writes it, beside what it means. Nothing is
//! filled in: what the invoice does not say is `None`. The numbers in the
//! comments are the business terms of EN 16931.

use super::codes::{known, CREDIT_KINDS};
use crate::values::Decimal;
use chrono::NaiveDate;
use std::fmt;

/// The language of the XML.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Syntax {
    #[default]
    Ubl,
    Cii,
}

impl fmt::Display for Syntax {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Ubl => "UBL",
            Self::Cii => "CII",
        })
    }
}

/// A number as the file writes it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Figure {
    pub text: String,
    /// `None`: the text is not a number.
    pub value: Option<Decimal>,
    /// The currency of an amount, or the unit of a quantity.
    pub unit: Option<String>,
}

impl Figure {
    pub fn of(text: &str, unit: Option<&str>) -> Self {
        let text = text.trim();
        // The rules of XML allow `+5`, `.5` and `5.`.
        let plain = text.strip_prefix('+').unwrap_or(text);
        let plain = plain.strip_suffix('.').unwrap_or(plain);
        let (sign, digits) = plain
            .strip_prefix('-')
            .map_or(("", plain), |rest| ("-", rest));
        let zero = if digits.starts_with('.') { "0" } else { "" };
        Self {
            text: text.to_string(),
            value: Decimal::plain(&format!("{sign}{zero}{digits}")),
            unit: unit.map(str::to_string),
        }
    }
}

/// The value of a number that is there and can be read.
pub(super) fn value(figure: &Option<Figure>) -> Option<Decimal> {
    figure.as_ref().and_then(|figure| figure.value)
}

/// A day as the file writes it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Day {
    pub text: String,
    pub value: Option<NaiveDate>,
}

/// An identifier with the list that it comes from.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Id {
    pub text: String,
    pub scheme: Option<String>,
}

impl fmt::Display for Id {
    /// As the Peppol network writes it: `0208:0123456789`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.scheme {
            Some(scheme) => write!(f, "{scheme}:{}", self.text),
            None => f.write_str(&self.text),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Address {
    pub lines: Vec<String>,
    pub city: Option<String>,
    pub postcode: Option<String>,
    pub region: Option<String>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Contact {
    pub name: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
}

/// Seller, buyer, payee and tax representative.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Party {
    /// The legal name, BT-27 and BT-44.
    pub name: Option<String>,
    /// The name that people know it by.
    pub trading_name: Option<String>,
    pub ids: Vec<Id>,
    /// The number in the company register, BT-30 and BT-47.
    pub legal_id: Option<Id>,
    pub vat_id: Option<String>,
    /// The number at the local tax office, BT-32.
    pub tax_id: Option<String>,
    /// Where it receives e-invoices, BT-34 and BT-49.
    pub endpoint: Option<Id>,
    pub address: Option<Address>,
    pub contact: Contact,
}

impl Party {
    /// The name for a sentence.
    pub fn called(&self) -> Option<&str> {
        self.name.as_deref().or(self.trading_name.as_deref())
    }

    pub(super) fn country(&self) -> Option<&str> {
        self.address.as_ref()?.country.as_deref()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Period {
    pub start: Option<Day>,
    pub end: Option<Day>,
}

/// Something that is taken off or added, for the whole invoice or a line.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Extra {
    /// `None`: the file does not say which of both it is.
    pub is_charge: Option<bool>,
    pub amount: Option<Figure>,
    pub base: Option<Figure>,
    pub percent: Option<Figure>,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
    pub category: Option<String>,
    pub rate: Option<Figure>,
}

/// One rate of VAT with everything that it applies to, BG-23.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct VatPart {
    pub base: Option<Figure>,
    pub tax: Option<Figure>,
    pub category: Option<String>,
    pub rate: Option<Figure>,
    pub reason: Option<String>,
    pub reason_code: Option<String>,
}

/// How the invoice is paid, BG-16.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Payment {
    pub code: Option<String>,
    /// What to write into the transfer, BT-83.
    pub reference: Option<String>,
    pub accounts: Vec<Account>,
    /// The last digits of a card.
    pub card: Option<String>,
    pub mandate: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Account {
    /// `None`: there is a place for an account, and nothing in it.
    pub id: Option<String>,
    pub name: Option<String>,
    pub bank: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Totals {
    /// The sum of the lines, BT-106.
    pub lines: Option<Figure>,
    pub allowances: Option<Figure>,
    pub charges: Option<Figure>,
    /// Without VAT, BT-109.
    pub net: Option<Figure>,
    /// BT-110, one for every time that the file gives it.
    pub vat: Vec<Figure>,
    /// BT-111, in the currency for the tax office.
    pub vat_accounting: Option<Figure>,
    /// With VAT, BT-112.
    pub gross: Option<Figure>,
    pub paid: Option<Figure>,
    pub rounding: Option<Figure>,
    /// What is still to pay, BT-115.
    pub due: Option<Figure>,
}

/// An earlier invoice that this one is about, BG-3.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Earlier {
    pub number: Option<String>,
    pub date: Option<Day>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Delivery {
    pub date: Option<Day>,
    pub address: Option<Address>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Line {
    pub id: Option<String>,
    pub quantity: Option<Figure>,
    pub net: Option<Figure>,
    /// The line of the order, BT-132.
    pub order_line: Option<String>,
    pub period: Option<Period>,
    pub extras: Vec<Extra>,
    pub name: Option<String>,
    pub description: Option<String>,
    /// The seller's number of the item, BT-155.
    pub item_id: Option<String>,
    /// The buyer's, BT-156.
    pub buyer_item_id: Option<String>,
    /// Such as a GTIN, BT-157.
    pub standard_id: Option<Id>,
    /// The codes of the item with the list of each, BT-158.
    pub classes: Vec<Id>,
    pub origin: Option<String>,
    /// Name and value, BG-32.
    pub attributes: Vec<(Option<String>, Option<String>)>,
    pub price: Option<Figure>,
    pub gross_price: Option<Figure>,
    pub price_discount: Option<Figure>,
    /// For how many the price is, BT-149.
    pub price_quantity: Option<Figure>,
    pub category: Option<String>,
    pub rate: Option<Figure>,
}

/// An electronic invoice or credit note.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Invoice {
    pub syntax: Syntax,
    /// The kind of rules that it follows, BT-24.
    pub specification: Option<String>,
    /// The business process, BT-23.
    pub process: Option<String>,
    pub number: Option<String>,
    pub date: Option<Day>,
    pub due: Option<Day>,
    /// 380 is an invoice, 381 a credit note, BT-3.
    pub kind: Option<String>,
    /// UBL has a document of its own for credit notes.
    pub is_credit_document: bool,
    pub currency: Option<String>,
    /// The currency for the tax office, BT-6.
    pub vat_currency: Option<String>,
    pub tax_point: Option<Day>,
    pub tax_point_code: Option<String>,
    pub notes: Vec<String>,
    pub buyer_reference: Option<String>,
    pub order: Option<String>,
    pub sales_order: Option<String>,
    pub contract: Option<String>,
    pub project: Option<String>,
    pub earlier: Vec<Earlier>,
    pub seller: Party,
    pub buyer: Party,
    pub payee: Option<Party>,
    pub representative: Option<Party>,
    pub delivery: Option<Delivery>,
    pub period: Option<Period>,
    pub payments: Vec<Payment>,
    pub terms: Option<String>,
    pub extras: Vec<Extra>,
    pub totals: Totals,
    pub vat: Vec<VatPart>,
    pub lines: Vec<Line>,
    /// How many other files are in it.
    pub documents: usize,
}

impl Invoice {
    pub fn is_credit(&self) -> bool {
        let kind = self.kind.as_deref().unwrap_or("");
        self.is_credit_document || known(CREDIT_KINDS, kind)
    }
    /// “2027-001 to Atelier Noord BV, 121.00 EUR”
    pub fn title(&self) -> String {
        let mut title = self.number.clone().unwrap_or_default();
        if let Some(buyer) = self.buyer.called() {
            title = format!("{title} to {buyer}");
        }
        match value(&self.totals.gross) {
            Some(sum) => {
                let currency = self.currency.as_deref().unwrap_or("");
                format!("{title}, {} {currency}", sum.as_money())
            }
            None => title,
        }
    }

    /// “invoice” or “credit note”, for a sentence.
    pub fn called(&self) -> &'static str {
        if self.is_credit() {
            "credit note"
        } else {
            "invoice"
        }
    }

    /// The accounts to which the money shall go, each once.
    pub fn accounts(&self) -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        let given = self.payments.iter().flat_map(|one| &one.accounts);
        for id in given.filter_map(|account| account.id.as_deref()) {
            let plain = plain_account(id);
            if !plain.is_empty() && !all.contains(&plain) {
                all.push(plain);
            }
        }
        all
    }

    /// The VAT of the invoice in its own currency, when it says one.
    pub fn vat_total(&self) -> Option<Decimal> {
        match self.totals.vat.as_slice() {
            [one] => one.value,
            _ => None,
        }
    }
}

/// An account number without the spaces that people put into it.
pub(crate) fn plain_account(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_uppercase()
}
