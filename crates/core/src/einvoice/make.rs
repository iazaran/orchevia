//! A new invoice from the data that somebody has. The sums are worked out, and
//! the result goes through the same checks as an invoice from others. What is
//! missing is said, never made up.

use super::check::{line_place, total, Weight};
use super::codes::{self, known};
use super::given::{self, Names, Row, Word, CURRENCY};
use super::model::{
    plain_account, Account, Address, Contact, Day, Delivery, Earlier, Extra, Figure, Id, Invoice,
    Line, Party, Payment, Syntax, Totals, VatPart,
};
use super::write::cents;
use super::{open, peppol, Rules};
use crate::values::{alike, quoted, Decimal, Style};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The kind of file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Form {
    /// UBL as the Peppol network takes it.
    #[default]
    Peppol,
    /// CII with the European rules.
    Cii,
}

/// A new invoice.
#[derive(Debug)]
pub struct Made {
    pub xml: String,
    /// Read from the new file, not from the data.
    pub invoice: Invoice,
    /// What a person should look at.
    pub notes: Vec<String>,
}

/// What a person can write down once, because it is the same on each of their
/// invoices. Mirrored by `OWN_FIELDS` in `src/lib/invoice-step.ts`.
pub const OWN: &[&str] = &[
    "supplier",
    "supplierVat",
    "supplierCompanyNumber",
    "supplierStreet",
    "supplierPostcode",
    "supplierCity",
    "supplierCountry",
    "supplierPeppol",
    "supplierContact",
    "supplierEmail",
    "supplierPhone",
    "account",
    "currency",
    "terms",
];

const NUMBER: &str = "number invoicenumber invoiceno invoicenr invoice invoiceid";
const DATE: &str = "date invoicedate issuedate issued";
const DUE: &str = "due duedate paymentdue payby";
const KIND: &str = "kind type documenttype";
const ORDER: &str =
    "order ordernumber orderno ordernr orderid purchaseorder purchaseordernumber ponumber po";
const REFERENCE: &str = "customerreference buyerreference yourreference";
const PAYMENT_REFERENCE: &str = "paymentreference reference";
const NOTE: &str = "note notes remark";
const TERMS: &str = "terms paymentterms";
const DELIVERED: &str = "deliverydate delivered deliveredon";
const CORRECTS: &str = "corrects correctedinvoice creditedinvoice originalinvoice";
const CORRECTS_DATE: &str = "correctsdate correctedinvoicedate creditedinvoicedate";
const PAID: &str = "paid prepaid alreadypaid prepayment deposit paidamount paidvalue";
const ACCOUNT: &str = "account accountnumber iban bankaccount bankaccountnumber supplieriban supplieraccount supplierbankaccount";
const ACCOUNT_NAME: &str = "accountname accountholder";
const BANK: &str = "bic swift bankcode";
const SHIPPING: &str = "shipping shippingcosts freight deliverycosts shippingamount shippingvalue freightamount freightvalue";
const DISCOUNT: &str = "discount discountamount discountvalue";
const DISCOUNTS: &str = "discounts allowances";
const CHARGES: &str = "charges extras costs";

const NET: &str =
    "net nettotal totalnet netamount subtotal totalwithoutvat amountwithoutvat totalexclvat totalexcludingvat";
const VAT_SUM: &str = "vat vatamount vattotal totalvat tax taxamount";
const GROSS: &str =
    "gross grosstotal totalgross grossamount totalwithvat amountwithvat totalinclvat totalincludingvat";
const TOTAL: &str = "total totalamount amount invoicetotal";
const TO_PAY: &str = "topay amountdue payable";
/// In the row of a line too, these are no price and no rate of the line.
const NET_OF_ALL: &str = "totalnet totalwithoutvat amountwithoutvat totalexclvat totalexcludingvat";
const VAT_OF_ALL: &str = "vatamount vattotal totalvat taxamount";
const GROSS_OF_ALL: &str = "invoicetotal";

const LINES: &str = "lines items positions products invoicelines";
const ITEM: &str = "item itemnumber itemid itemcode article articlenumber articleid sku productnumber productid productcode";
const NAME: &str = "name itemname articlename productname title product service";
const DESCRIPTION: &str = "description details";
const QUANTITY: &str = "quantity qty count pieces";
const UNIT: &str = "unit unitcode uom unitofmeasure";
const PRICE: &str = "price unitprice netprice priceperunit itemprice priceamount pricevalue unitpriceamount unitpricevalue";
const PER: &str = "per priceper pricequantity";
const RATE: &str = "vatrate vat vatpercent vatpercentage taxrate tax";
/// Nobody can tell from these names alone which one it is.
const RATE_OR_AMOUNT: &str = "vat tax";
const HEAD_RATE: &str = "vatrate vatpercent vatpercentage taxrate";
const VAT_KIND: &str = "vatkind vatcategory vatcode taxcategory";
const VAT_REASON: &str = "vatreason exemptionreason";
const LINE_DISCOUNT: &str = "discount linediscount discountamount discountvalue";
const LINE_NET: &str =
    "net linetotal linenet lineamount nettotal netamount total amount totalamount subtotal";
const AMOUNT: &str = "amount value total net";
const REASON: &str = "reason name description";

/// The end of a name for a company, behind `supplier` or `customer`.
const PARTY: &[(&str, &str)] = &[
    ("name", " name companyname"),
    ("vat", "vat vatnumber vatid vatno"),
    (
        "company",
        "companynumber registrationnumber legalid companyid",
    ),
    ("street", "street streetname addressline1 line1"),
    ("street2", "street2 addressline2 line2"),
    ("postcode", "postcode postalcode zip zipcode"),
    ("city", "city town"),
    ("region", "region state province"),
    ("country", "country countrycode"),
    (
        "peppol",
        "peppol peppolid peppoladdress einvoiceaddress endpoint",
    ),
    ("contact", "contact contactname contactperson"),
    ("email", "email mail emailaddress"),
    ("phone", "phone telephone phonenumber"),
];
const SELLER: &str = "supplier seller vendor";
const BUYER: &str = "customer buyer client";
const SHIP_TO: &str = "delivery deliverto shipto";

const AMOUNTS: &[&str] = &[
    PAID,
    SHIPPING,
    NET,
    VAT_SUM,
    GROSS,
    TOTAL,
    TO_PAY,
    QUANTITY,
    PRICE,
    PER,
    RATE,
    LINE_DISCOUNT,
    AMOUNT,
];
const DAYS: &[&str] = &[DATE, DUE, DELIVERED, CORRECTS_DATE];

/// Units as people write them, with the code of the official list.
const UNITS: &[(&str, &str)] = &[
    ("", "C62"),
    ("one", "C62"),
    ("unit", "C62"),
    ("units", "C62"),
    ("piece", "H87"),
    ("pieces", "H87"),
    ("pcs", "H87"),
    ("pc", "H87"),
    ("hour", "HUR"),
    ("hours", "HUR"),
    ("h", "HUR"),
    ("day", "DAY"),
    ("days", "DAY"),
    ("week", "WEE"),
    ("weeks", "WEE"),
    ("month", "MON"),
    ("months", "MON"),
    ("year", "ANN"),
    ("years", "ANN"),
    ("minute", "MIN"),
    ("minutes", "MIN"),
    ("kg", "KGM"),
    ("kilogram", "KGM"),
    ("g", "GRM"),
    ("gram", "GRM"),
    ("ton", "TNE"),
    ("tonne", "TNE"),
    ("m", "MTR"),
    ("metre", "MTR"),
    ("meter", "MTR"),
    ("km", "KMT"),
    ("m2", "MTK"),
    ("m²", "MTK"),
    ("m3", "MTQ"),
    ("m³", "MTQ"),
    ("l", "LTR"),
    ("litre", "LTR"),
    ("liter", "LTR"),
    ("kwh", "KWH"),
    ("set", "SET"),
    ("lump sum", "LS"),
];

/// Kinds of VAT in words, the code, and the reason that the rules ask for.
const VAT_KINDS: &[(&str, &str, &str, &str)] = &[
    ("s standard normal", "S", "", ""),
    ("z zero zerorate zerorated", "Z", "", ""),
    ("e exempt exemption", "E", "", ""),
    (
        "ae reversecharge reverse",
        "AE",
        "Reverse charge",
        "VATEX-EU-AE",
    ),
    (
        "k eu eusale intracommunity intracommunitysupply",
        "K",
        "Intra-community supply",
        "VATEX-EU-IC",
    ),
    ("g export", "G", "Export outside the EU", "VATEX-EU-G"),
    (
        "o outside outofscope notsubject",
        "O",
        "Not subject to VAT",
        "VATEX-EU-O",
    ),
];
const KINDS_IN_WORDS: &str = "zero rate, exempt, reverse charge, EU sale, export or outside";

/// Which value the data must have when a rule fails, for a hint.
const HINTS: &[(&str, &str)] = &[
    ("BR-02", "number"),
    ("BR-03", "date"),
    ("BR-05", "currency"),
    ("BR-06", "supplier"),
    ("BR-07", "customer"),
    ("BR-08", "supplierCountry"),
    ("BR-09", "supplierCountry"),
    ("BR-10", "customerCountry"),
    ("BR-11", "customerCountry"),
    ("BR-CO-26", "supplierVat"),
    ("BR-S-02", "supplierVat"),
    ("BR-AE-02", "customerVat"),
    ("BR-IC-02", "customerVat"),
    ("BR-IC-11", "deliveryDate"),
    ("BR-IC-12", "deliveryCountry"),
    ("BR-E-10", "vatReason"),
    ("PEPPOL-EN16931-R003", "order"),
    ("PEPPOL-EN16931-R010", "customerPeppol"),
    ("PEPPOL-EN16931-R020", "supplierPeppol"),
];

/// Every problem at once, so that a person can mend them together.
#[derive(Default)]
struct Problems(Vec<String>);

impl Problems {
    fn add(&mut self, why: impl Into<String>) {
        let why = why.into();
        if !self.0.contains(&why) {
            self.0.push(why);
        }
    }

    fn take<T>(&mut self, found: Result<Option<T>, String>) -> Option<T> {
        match found {
            Ok(found) => found,
            Err(why) => {
                self.add(why);
                None
            }
        }
    }

    fn all(self) -> String {
        format!(
            "The invoice was not made:\n{}",
            self.0
                .iter()
                .map(|why| format!("- {why}"))
                .collect::<Vec<_>>()
                .join("\n")
        )
    }
}

/// The data of one invoice. A table has a row for each of its lines.
struct Data {
    rows: Vec<Row>,
    /// What the step itself says.
    own: Row,
    style: Style,
    /// Which names of columns, kinds and units it can have.
    names: Names,
    /// The currency of the invoice, once it is read.
    currency: Option<String>,
}

impl Data {
    /// The one value for the whole invoice.
    fn word(&self, names: &str) -> Result<Option<Word>, String> {
        let mut found: Option<&Word> = None;
        for row in self.rows.iter().chain([&self.own]) {
            let Some(word) = row.get(names)? else {
                continue;
            };
            match found {
                Some(before) if !before.is_same(word) => {
                    let own = self.own.get(names)?.is_some_and(|own| own == word);
                    return Err(if own {
                        format!(
                            "The data has {} as “{}”, and this step has {}. Take one of them away.",
                            quoted(&before.text),
                            before.name,
                            quoted(&word.text)
                        )
                    } else {
                        given::two_values(before, word)
                    });
                }
                Some(_) => {}
                None => found = Some(word),
            }
        }
        Ok(found.cloned())
    }

    /// The same, without the rows that are about one line. What one line says is
    /// not taken for another.
    fn heads(&self) -> Self {
        let heads = self.rows.iter().filter(|row| !is_line(row));
        Self {
            rows: heads.cloned().collect(),
            own: Row::default(),
            style: self.style,
            names: self.names,
            currency: self.currency.clone(),
        }
    }

    fn text(&self, names: &str, problems: &mut Problems) -> Option<String> {
        problems.take(self.word(names)).map(|word| word.text)
    }

    fn day(&self, names: &str, problems: &mut Problems) -> Option<Day> {
        let word = problems.take(self.word(names))?;
        let value = problems.take(word.day(self.style))?;
        Some(Day {
            text: value.format("%Y-%m-%d").to_string(),
            value: Some(value),
        })
    }

    /// An amount in the currency of the invoice.
    fn money(&self, word: &Word) -> Result<Option<Decimal>, String> {
        word.money_in(self.currency.as_deref(), self.style)
    }

    fn lists(&self, names: &str) -> impl Iterator<Item = &Row> {
        let names = names.to_string();
        self.rows
            .iter()
            .flat_map(move |row| row.list(&names).iter())
    }
}

/// The names of one value of a company: `customervat customervatnumber …`.
fn names_of(who: &str, what: &str) -> String {
    let ends = PARTY
        .iter()
        .find(|(name, _)| *name == what)
        .map_or("", |(_, ends)| ends);
    let mut all = Vec::new();
    for who in who.split(' ') {
        for end in ends.split(' ') {
            all.push(format!("{who}{end}"));
        }
    }
    all.join(" ")
}

/// Whether the name says that it is a rate.
fn row_says_rate(row: &Row) -> bool {
    !row.has(RATE_OR_AMOUNT)
}

/// Whether a row is about one thing that is sold.
fn is_line(row: &Row) -> bool {
    [ITEM, NAME, DESCRIPTION].iter().any(|names| row.has(names))
        && (row.has(QUANTITY) || row.has(PRICE))
}

/// One kind of VAT: its category with the rate and the reason.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Vat {
    category: String,
    rate: Option<Decimal>,
    reason: Option<String>,
}

impl Vat {
    fn figure(&self) -> Option<Figure> {
        self.rate.map(|rate| Figure::of(&short(rate), None))
    }
}

/// Something that is taken off or added, as the data says it.
struct Change {
    word: Word,
    is_charge: bool,
    reason: String,
    code: Option<&'static str>,
}

impl Change {
    fn discount(word: Word) -> Self {
        Self {
            word,
            is_charge: false,
            reason: "Discount".into(),
            code: Some("95"),
        }
    }
}

/// `21.00` is `21`.
fn short(number: Decimal) -> String {
    let text = number.to_string();
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        text
    }
}

fn plain_figure(number: Decimal, unit: Option<&str>) -> Figure {
    Figure::of(&number.to_string(), unit)
}

/// What a sum in the row of a line can be about.
enum LineSum {
    Net,
    Vat,
    Gross,
}

impl LineSum {
    fn value(&self, line: &Line) -> Option<Decimal> {
        let net = super::model::value(&line.net)?;
        let rate = super::model::value(&line.rate).unwrap_or(Decimal::zero());
        let vat = net
            .times(rate)?
            .over(Decimal::whole_number(100))?
            .rounded(2);
        match self {
            Self::Net => Some(net),
            Self::Vat => Some(vat),
            Self::Gross => net.plus(vat),
        }
    }
}

struct Maker {
    data: Data,
    problems: Problems,
}

pub fn make(
    form: Form,
    text: &str,
    own: &BTreeMap<String, String>,
    names: Names,
) -> Result<Made, String> {
    let rows = given::rows(text, LINES, names)?;
    for row in &rows {
        row.one_list(DISCOUNTS)?;
        row.one_list(CHARGES)?;
    }
    if rows.is_empty() {
        return Err("There is no data for the invoice. Give it as JSON, or as a table whose first line has the names of the columns.".into());
    }
    let own = serde_json::to_string(own).unwrap_or_default();
    let own = given::rows(&own, "", Names::English)?
        .pop()
        .unwrap_or_default();
    let mut numbers: Vec<String> = Vec::new();
    for row in &rows {
        if let Some(word) = row.get(NUMBER)? {
            if !numbers.iter().any(|one| alike(one) == alike(&word.text)) {
                numbers.push(word.text.clone());
            }
        }
    }
    let heads = rows.iter().filter(|row| !is_line(row)).count();
    if numbers.len() > 1 || heads > 1 {
        return Err(format!(
            "The data is for {} invoices, and a step makes one. Let a step repeat this for each of them.",
            numbers.len().max(heads)
        ));
    }
    let style = given::style_of(&rows, AMOUNTS, DAYS);
    let mut maker = Maker {
        data: Data {
            rows,
            own,
            style,
            names,
            currency: None,
        },
        problems: Problems::default(),
    };
    let unused = maker.unused();
    let invoice = maker.invoice(form);
    let mut problems = maker.problems;
    if !problems.0.is_empty() {
        return Err(problems.all());
    }
    let xml = super::write::write(&invoice);
    // The file is what counts, so it is read again and checked.
    let opened = open(xml.as_bytes())?;
    let rules = match form {
        Form::Peppol => Rules::Peppol,
        Form::Cii => Rules::Auto,
    };
    let mut notes = Vec::new();
    for mut finding in opened.check(rules) {
        if let Some((_, name)) = HINTS.iter().find(|(rule, _)| *rule == finding.rule) {
            let hint = format!(" The data can give it as “{name}”.");
            finding.says.push_str(&hint);
        }
        let says = finding.sentence();
        match finding.weight {
            Weight::Wrong => problems.add(says),
            Weight::Look => notes.push(says),
        }
    }
    if !problems.0.is_empty() {
        return Err(problems.all());
    }
    let is_owed = super::model::value(&opened.invoice.totals.due)
        .is_some_and(|due| !due.is_zero() && !due.is_negative());
    if is_owed && opened.invoice.due.is_none() && opened.invoice.terms.is_none() {
        notes.push("Nothing says until when it is to be paid. The data can give a day as “due”, or words as “terms”.".into());
    }
    if !unused.is_empty() {
        notes.push(format!(
            "Not used, because an invoice has no place for it here: {}.",
            unused.join(", ")
        ));
    }
    Ok(Made {
        xml,
        invoice: opened.invoice,
        notes,
    })
}

impl Maker {
    /// The names in the data that nothing reads.
    fn unused(&self) -> Vec<String> {
        let mut names: Vec<String> = [
            NUMBER,
            DATE,
            DUE,
            KIND,
            CURRENCY,
            ORDER,
            REFERENCE,
            PAYMENT_REFERENCE,
            NOTE,
            TERMS,
            DELIVERED,
            CORRECTS,
            CORRECTS_DATE,
            PAID,
            ACCOUNT,
            ACCOUNT_NAME,
            BANK,
            SHIPPING,
            DISCOUNT,
            NET,
            VAT_SUM,
            GROSS,
            TOTAL,
            TO_PAY,
            HEAD_RATE,
            VAT_KIND,
            VAT_REASON,
        ]
        .iter()
        .map(ToString::to_string)
        .collect();
        for who in [SELLER, BUYER, SHIP_TO] {
            names.extend(PARTY.iter().map(|(what, _)| names_of(who, what)));
        }
        let lines = [
            ITEM,
            NAME,
            DESCRIPTION,
            QUANTITY,
            UNIT,
            PRICE,
            PER,
            RATE,
            VAT_KIND,
            VAT_REASON,
            LINE_DISCOUNT,
            LINE_NET,
            CURRENCY,
            VAT_OF_ALL,
            "line",
        ];
        let mut found: Vec<String> = Vec::new();
        let mut put = |row: &Row, known: &[&str]| {
            for name in row.unknown(known) {
                let name = quoted(name);
                if !found.contains(&name) && found.len() < 12 {
                    found.push(name);
                }
            }
        };
        let head: Vec<&str> = names.iter().map(String::as_str).collect();
        let both: Vec<&str> = head.iter().copied().chain(lines).collect();
        for row in &self.data.rows {
            put(row, if is_line(row) { &both } else { &head });
            for line in row.list(LINES) {
                put(line, &lines);
            }
        }
        found
    }

    fn invoice(&mut self, form: Form) -> Invoice {
        let (kind, is_credit) = self.kind();
        let word = self.problems.take(self.data.word(CURRENCY));
        self.data.currency = word.map(|word| {
            let found = crate::values::currency(&word.text);
            let read = self
                .problems
                .take(found.map_err(|unclear| format!("“currency”: {}", unclear.why)));
            read.unwrap_or(word.text)
        });
        let (data, problems) = (&self.data, &mut self.problems);
        let number = data.text(NUMBER, problems);
        let earlier = data.text(CORRECTS, problems).map(|number| Earlier {
            number: Some(number),
            date: data.day(CORRECTS_DATE, problems),
        });
        let ship_to = Self::address(data, SHIP_TO, problems);
        let delivered = data.day(DELIVERED, problems);
        let account = data.text(ACCOUNT, problems);
        let reference = data
            .text(PAYMENT_REFERENCE, problems)
            .or_else(|| number.clone());
        let payments = account.map(|account| Payment {
            // A transfer.
            code: Some("30".into()),
            reference,
            accounts: vec![Account {
                id: Some(plain_account(&account)),
                name: data.text(ACCOUNT_NAME, problems),
                bank: data.text(BANK, problems).map(|bic| plain_account(&bic)),
            }],
            ..Payment::default()
        });
        let mut invoice = Invoice {
            syntax: match form {
                Form::Peppol => Syntax::Ubl,
                Form::Cii => Syntax::Cii,
            },
            specification: Some(match form {
                Form::Peppol => peppol::SPECIFICATION.into(),
                Form::Cii => "urn:cen.eu:en16931:2017".into(),
            }),
            process: (form == Form::Peppol).then(|| peppol::PROCESS.into()),
            number,
            date: data.day(DATE, problems),
            due: data.day(DUE, problems),
            kind: Some(kind),
            is_credit_document: is_credit && form == Form::Peppol,
            currency: data.currency.clone(),
            notes: data.text(NOTE, problems).into_iter().collect(),
            buyer_reference: data.text(REFERENCE, problems),
            order: data.text(ORDER, problems),
            earlier: earlier.into_iter().collect(),
            seller: Self::party(data, SELLER, problems),
            buyer: Self::party(data, BUYER, problems),
            delivery: (ship_to.is_some() || delivered.is_some()).then_some(Delivery {
                date: delivered,
                address: ship_to,
            }),
            payments: payments.into_iter().collect(),
            terms: data.text(TERMS, problems),
            ..Invoice::default()
        };
        self.lines(&mut invoice);
        invoice
    }

    /// The code of the kind, and whether it is a credit note.
    fn kind(&mut self) -> (String, bool) {
        let Some(text) = self.data.text(KIND, &mut self.problems) else {
            return ("380".into(), false);
        };
        let key = self.data.names.english(crate::data::column_key(&text));
        match key.as_str() {
            "invoice" => ("380".into(), false),
            "creditnote" | "credit" => ("381".into(), true),
            code if known(codes::CREDIT_KINDS, code) => (key, true),
            code if known(codes::INVOICE_KINDS, code) => (key, false),
            _ => {
                self.problems.add(format!(
                    "“kind” is {}. It can be “invoice” or “credit note”.",
                    quoted(&text)
                ));
                ("380".into(), false)
            }
        }
    }

    fn address(data: &Data, who: &str, problems: &mut Problems) -> Option<Address> {
        let mut of = |what: &str| data.text(&names_of(who, what), problems);
        let lines: Vec<String> = [of("street"), of("street2")]
            .into_iter()
            .flatten()
            .collect();
        let address = Address {
            lines,
            postcode: of("postcode"),
            city: of("city"),
            region: of("region"),
            country: of("country").map(|country| country.to_uppercase()),
        };
        if let Some(country) = &address.country {
            if !known(codes::COUNTRIES, country) {
                problems.add(format!(
                    "{} is not the short name of a country. Write two letters, such as BE or FR.",
                    quoted(country)
                ));
            }
        }
        (address != Address::default()).then_some(address)
    }

    fn party(data: &Data, who: &str, problems: &mut Problems) -> Party {
        let address = Self::address(data, who, problems);
        let mut of = |what: &str| data.text(&names_of(who, what), problems);
        let numbered = |id: String| match id.split_once(':') {
            Some((scheme, text)) if scheme.len() == 4 => Id {
                text: text.trim().to_string(),
                scheme: Some(scheme.to_string()),
            },
            _ => Id {
                text: id,
                scheme: None,
            },
        };
        let party = Party {
            name: of("name"),
            vat_id: of("vat").map(|id| plain_account(&id)),
            legal_id: of("company").map(numbered),
            contact: Contact {
                name: of("contact"),
                phone: of("phone"),
                email: of("email"),
            },
            endpoint: of("peppol").map(numbered),
            address,
            ..Party::default()
        };
        if let Some(Id { text, scheme: None }) = &party.endpoint {
            problems.add(format!(
                "{} is not an address in the Peppol network. It begins with the number of a list, such as 0208:0123456749.",
                quoted(text)
            ));
        }
        party
    }

    fn lines(&mut self, invoice: &mut Invoice) {
        // With whether its sums can only be about itself.
        let rows: Vec<(Row, bool)> = (self.data.rows.iter())
            .flat_map(|row| {
                let own = is_line(row).then_some((row, false));
                let inside = row.list(LINES).iter().map(|row| (row, true));
                own.into_iter().chain(inside)
            })
            .map(|(row, is_inside)| (row.clone(), is_inside))
            .collect();
        if rows.is_empty() {
            self.problems.add("There are no lines. Give a list called “lines”, each with a name, a quantity, a price and a VAT rate.");
            return;
        }
        let mut vats: Vec<Vat> = Vec::new();
        for (at, (row, is_inside)) in rows.iter().enumerate() {
            let before = self.problems.0.len();
            let (line, vat) = self.line(at, row);
            if *is_inside {
                self.compare_vat(row, &line);
            }
            // Say where it is.
            let place = line_place(at, &line);
            for why in &mut self.problems.0[before..] {
                *why = format!("{place}: {why}");
            }
            vats.push(vat);
            invoice.lines.push(line);
        }
        if !self.problems.0.is_empty() {
            return;
        }
        let first = vats
            .first()
            .filter(|vat| vats.iter().all(|one| one == *vat));
        let only = first.cloned();
        self.extras(invoice, only.as_ref(), &mut vats);
        if !self.problems.0.is_empty() {
            return;
        }
        self.sums(invoice, &vats);
    }

    fn line(&mut self, at: usize, row: &Row) -> (Line, Vat) {
        let style = self.data.style;
        let problems = &mut self.problems;
        let mut text = |names: &str| problems.take(row.get(names)).map(|word| word.text.clone());
        let (item, name, description) = (text(ITEM), text(NAME), text(DESCRIPTION));
        let unit = text(UNIT);
        // With only one of them, that is its name.
        let (item_id, name, description) = match (item, name, description) {
            (item, Some(name), description) => (item, Some(name), description),
            (Some(item), None, description) => (None, Some(item), description),
            (None, None, description) => (None, description, None),
        };
        // The value, and whether something is wrong with it.
        let mut number = |names: &str, is_money: bool| {
            let before = problems.0.len();
            let value = problems.take(row.get(names)).and_then(|word| {
                problems.take(if is_money {
                    self.data.money(word)
                } else {
                    word.number(style)
                })
            });
            (value, problems.0.len() > before)
        };
        let (quantity, price) = (number(QUANTITY, false), number(PRICE, true));
        let ((per, _), (stated, _)) = (number(PER, false), number(LINE_NET, true));
        let code = self.data.names.unit(unit.as_deref().unwrap_or(""));
        let code = (UNITS.iter())
            .find(|(name, _)| alike(name) == alike(code))
            .map(|(_, code)| (*code).to_string())
            .or_else(|| {
                let upper = code.to_uppercase();
                known(codes::UNITS, &upper).then_some(upper)
            });
        if code.is_none() {
            problems.add(format!(
                "{} is not a unit that Orchevia knows. Write a word such as piece, hour, day or kg, or a code of the official list.",
                quoted(unit.as_deref().unwrap_or(""))
            ));
        }
        for ((value, is_wrong), what) in [(quantity, "quantity"), (price, "price")] {
            if value.is_none() && !is_wrong {
                problems.add(format!(
                    "The {what} is missing. The data can give it as “{what}”."
                ));
            }
        }
        let (quantity, price) = (quantity.0, price.0);
        let gross = quantity.zip(price).and_then(|(quantity, price)| {
            let sum = quantity.times(price)?;
            match per.filter(|per| !per.is_zero()) {
                Some(per) => sum.over(per),
                None => Some(sum),
            }
        });
        let gross = gross.map(|sum| sum.rounded(2));
        let discount = problems.take(row.get(LINE_DISCOUNT)).cloned();
        let extra = discount
            .and_then(|word| Self::extra(&self.data, &Change::discount(word), gross, problems));
        let net = match &extra {
            Some(extra) => gross
                .zip(extra.amount.as_ref().and_then(|one| one.value))
                .and_then(|(gross, off)| gross.minus(off)),
            None => gross,
        };
        if let (Some(stated), Some(net)) = (stated, net) {
            if stated != net {
                problems.add(format!(
                    "The data says {}, and quantity and price give {}.",
                    stated.as_money(),
                    net.as_money()
                ));
            }
        }
        let vat = self.vat(row);
        let line = Line {
            id: Some((at + 1).to_string()),
            quantity: quantity.map(|one| plain_figure(one, code.as_deref())),
            net: net.map(cents),
            extras: extra.into_iter().collect(),
            name,
            description,
            item_id,
            price: price.map(|price| {
                let places = price.places().max(2);
                plain_figure(price.with_places(places), None)
            }),
            price_quantity: per.map(|per| plain_figure(per, code.as_deref())),
            category: Some(vat.category.clone()),
            rate: vat.figure(),
            ..Line::default()
        };
        (line, vat)
    }

    /// The amount of VAT that a line of a list says beside its rate.
    fn compare_vat(&mut self, row: &Row, line: &Line) {
        let problems = &mut self.problems;
        let Some(word) = problems.take(row.get(VAT_OF_ALL)) else {
            return;
        };
        let stated = problems.take(self.data.money(word));
        let right = (line.rate.as_ref()).and_then(|_| LineSum::Vat.value(line));
        if let (Some(stated), Some(right)) = (stated, right) {
            if stated != right {
                problems.add(format!(
                    "“{}” is {} in the data, and the rate gives {}.",
                    word.name,
                    stated.as_money(),
                    right.as_money()
                ));
            }
        }
    }

    /// The VAT of a line, or what the data says for all of them.
    fn vat(&mut self, row: &Row) -> Vat {
        let style = self.data.style;
        let heads = self.data.heads();
        let problems = &mut self.problems;
        let own = problems.take(row.get(RATE)).cloned();
        let word = own.or_else(|| problems.take(heads.word(HEAD_RATE)));
        let mut rate = None;
        if let Some(word) = word {
            rate = problems.take(word.without_percent().number(style));
            // No country has such a rate, so it is the amount.
            let is_much = rate.is_some_and(|rate| rate > Decimal::whole_number(30));
            let is_much = is_much && !word.is_percent() && !row_says_rate(row);
            // A rate has no currency.
            let amount = word.in_own_currency();
            if let Some(amount) = amount.or_else(|| is_much.then(|| word.text.clone())) {
                problems.add(format!(
                    "“{}” is {}. That looks like an amount of VAT. Call it “vatAmount”, and give the rate as “vatRate”.",
                    word.name,
                    quoted(&amount)
                ));
            }
        }
        let kind = problems.take(row.get(VAT_KIND)).cloned();
        let kind = kind.or_else(|| problems.take(heads.word(VAT_KIND)));
        let reason = problems.take(row.get(VAT_REASON)).cloned();
        let reason = reason.or_else(|| problems.take(heads.word(VAT_REASON)));
        let reason = reason.map(|word| word.text);
        let is_zero = rate.is_none_or(Decimal::is_zero);
        let category = match &kind {
            None if rate.is_none() => {
                problems.add("The VAT rate is missing. The data can give it as “vatRate”.");
                "S"
            }
            None if is_zero => {
                problems.add(format!(
                    "The VAT is 0%, and the invoice must say why. Give “vatKind”: {KINDS_IN_WORDS}."
                ));
                "S"
            }
            None => "S",
            Some(word) => {
                let key = crate::data::column_key(&word.text);
                let found =
                    (VAT_KINDS.iter()).find(|(names, ..)| names.split(' ').any(|name| name == key));
                match found {
                    Some((_, code, ..)) => code,
                    None => {
                        problems.add(format!(
                            "“{}” is {}. It can be normal, {KINDS_IN_WORDS}.",
                            word.name,
                            quoted(&word.text)
                        ));
                        "S"
                    }
                }
            }
        };
        if category == "S" && kind.is_some() && is_zero {
            problems.add("Normal VAT needs a rate above 0%. The data can give it as “vatRate”.");
        }
        if category != "S" && !is_zero {
            problems.add(format!(
                "The VAT rate is {}%, and “vatKind” says that there is no VAT.",
                rate.map(short).unwrap_or_default()
            ));
        }
        Vat {
            category: category.to_string(),
            rate: match category {
                "S" => rate,
                "O" => None,
                _ => Some(Decimal::zero()),
            },
            reason,
        }
    }

    /// Something that is taken off or added: an amount, or a part in percent.
    fn extra(
        data: &Data,
        change: &Change,
        base: Option<Decimal>,
        problems: &mut Problems,
    ) -> Option<Extra> {
        let word = &change.word;
        let mut extra = Extra {
            is_charge: Some(change.is_charge),
            reason: Some(change.reason.clone()),
            reason_code: change.code.map(str::to_string),
            ..Extra::default()
        };
        let amount = if word.is_percent() {
            let percent = problems.take(word.without_percent().number(data.style))?;
            let base = base?;
            extra.percent = Some(Figure::of(&short(percent), None));
            extra.base = Some(cents(base));
            base.times(percent)?.over(Decimal::whole_number(100))?
        } else {
            problems.take(data.money(word))?
        };
        if amount.is_zero() {
            return None;
        }
        if amount.is_negative() {
            problems.add(format!(
                "“{}” is {}. Write it without a minus sign.",
                word.name,
                quoted(&word.text)
            ));
        }
        extra.amount = Some(cents(amount));
        Some(extra)
    }

    /// What is taken off or added for the whole invoice.
    fn extras(&mut self, invoice: &mut Invoice, only: Option<&Vat>, vats: &mut Vec<Vat>) {
        let base = total(
            invoice
                .lines
                .iter()
                .map(|line| super::model::value(&line.net)),
        );
        let mut wanted: Vec<(Change, Option<Row>)> = Vec::new();
        // In the row of a line, a discount is about the line.
        let word = self.problems.take(self.data.heads().word(DISCOUNT));
        wanted.extend(word.map(|word| (Change::discount(word), None)));
        let word = self.problems.take(self.data.word(SHIPPING));
        let shipping = |word| Change {
            word,
            is_charge: true,
            reason: "Shipping".into(),
            code: Some("FC"),
        };
        wanted.extend(word.map(|word| (shipping(word), None)));
        for (names, is_charge) in [(DISCOUNTS, false), (CHARGES, true)] {
            for row in self.data.lists(names) {
                let Some(word) = self.problems.take(row.get(AMOUNT)).cloned() else {
                    self.problems
                        .add("A discount or an extra charge has no amount.");
                    continue;
                };
                let reason = self
                    .problems
                    .take(row.get(REASON))
                    .map(|word| word.text.clone());
                let Some(reason) = reason else {
                    self.problems.add(format!(
                        "The {} of {} has no reason. The data can give it as “reason”.",
                        if is_charge {
                            "extra charge"
                        } else {
                            "discount"
                        },
                        word.text
                    ));
                    continue;
                };
                let change = Change {
                    word,
                    is_charge,
                    reason,
                    code: None,
                };
                wanted.push((change, Some(row.clone())));
            }
        }
        for (change, row) in wanted {
            let is_listed = row.is_some();
            let own = row.filter(|row| row.has(RATE) || row.has(VAT_KIND));
            let vat = match (own, only) {
                (Some(row), _) => self.vat(&row),
                (None, Some(vat)) => vat.clone(),
                (None, None) => {
                    self.problems.add(format!(
                        "The lines have several VAT rates, and nothing says which one “{}” has. Give it in a list “{}” with “amount”, “reason” and “vatRate”.",
                        change.reason,
                        if change.is_charge { "charges" } else { "discounts" }
                    ));
                    continue;
                }
            };
            let before = self.problems.0.len();
            let made = Self::extra(&self.data, &change, base, &mut self.problems);
            if is_listed {
                // Say which one it is.
                for why in &mut self.problems.0[before..] {
                    *why = format!("{}: {why}", change.reason);
                }
            }
            if let Some(mut extra) = made {
                extra.category = Some(vat.category.clone());
                extra.rate = vat.figure();
                invoice.extras.push(extra);
                vats.push(vat);
            }
        }
    }

    fn sums(&mut self, invoice: &mut Invoice, vats: &[Vat]) {
        let worked_out = self.work_out(invoice, vats);
        if worked_out.is_none() {
            self.problems.add("The amounts are too large to work with.");
            return;
        }
        let totals = &invoice.totals;
        let of = |figure: &Option<Figure>| super::model::value(figure);
        let (net, gross, vat, due) = (
            of(&totals.net),
            of(&totals.gross),
            invoice.vat_total(),
            of(&totals.due),
        );
        // In the row of a line, `total` is about the line.
        let heads = self.data.heads();
        for (names, right, hint) in [
            (NET, vec![net], ""),
            (VAT_SUM, vec![vat], " For the rate, call it “vatRate”."),
            (GROSS, vec![gross], ""),
            (TOTAL, vec![gross, net], ""),
            (TO_PAY, vec![due], ""),
        ] {
            let Some(word) = self.problems.take(heads.word(names)) else {
                continue;
            };
            let Some(stated) = self.problems.take(self.data.money(&word.without_percent())) else {
                continue;
            };
            if !right.contains(&Some(stated)) {
                let first = right.first().copied().flatten();
                self.problems.add(format!(
                    "“{}” is {} in the data, and the lines give {}.{hint}",
                    word.name,
                    stated.as_money(),
                    first.map_or("something else".into(), Decimal::as_money)
                ));
            }
        }
        for (names, right, is_of) in [
            (NET_OF_ALL, net, Some(LineSum::Net)),
            (VAT_OF_ALL, vat, Some(LineSum::Vat)),
            (GROSS, gross, Some(LineSum::Gross)),
            (GROSS_OF_ALL, gross, None),
            (TO_PAY, due, None),
        ] {
            self.sum_in_lines(invoice, names, right, is_of);
        }
    }

    /// A sum in the rows of a table that has a row for each line. It is there
    /// for the whole invoice, or in each row for its own line.
    fn sum_in_lines(
        &mut self,
        invoice: &Invoice,
        names: &str,
        right: Option<Decimal>,
        is_of: Option<LineSum>,
    ) {
        let mut stated: Vec<(Decimal, Option<Decimal>)> = Vec::new();
        let mut called = None;
        let mut at = 0;
        for row in &self.data.rows {
            let line = is_line(row).then(|| invoice.lines.get(at)).flatten();
            at += usize::from(is_line(row)) + row.list(LINES).len();
            let Some(line) = line else { continue };
            let Some(word) = self.problems.take(row.get(names)) else {
                continue;
            };
            let Some(amount) = self.problems.take(self.data.money(word)) else {
                continue;
            };
            called.get_or_insert(&word.name);
            stated.push((amount, is_of.as_ref().and_then(|of| of.value(line))));
        }
        let Some(name) = called else { return };
        let of_all = stated.iter().all(|(amount, _)| Some(*amount) == right);
        let of_each = stated.iter().all(|(amount, own)| Some(*amount) == *own);
        if of_all || of_each {
            return;
        }
        let mut amounts: Vec<String> = Vec::new();
        for (amount, _) in &stated {
            let amount = amount.as_money();
            if !amounts.contains(&amount) {
                amounts.push(amount);
            }
        }
        self.problems.add(format!(
            "“{name}” is {} in the data, and the lines give {}.",
            amounts.join(" and "),
            right.map_or("something else".into(), Decimal::as_money)
        ));
    }

    /// All sums, as the rules want them. `None`: they are too large.
    fn work_out(&mut self, invoice: &mut Invoice, vats: &[Vat]) -> Option<()> {
        let of = |figure: &Option<Figure>| super::model::value(figure);
        let lines = total(invoice.lines.iter().map(|line| of(&line.net)))?;
        let sum = |charge: bool| {
            let mut all = invoice
                .extras
                .iter()
                .filter(|one| one.is_charge == Some(charge))
                .peekable();
            let has_any = all.peek().is_some();
            total(all.map(|one| of(&one.amount))).map(|sum| (has_any, sum))
        };
        let ((has_off, off), (has_more, more)) = (sum(false)?, sum(true)?);
        let net = lines.minus(off)?.plus(more)?;
        // What each kind of VAT applies to, in the order of the lines.
        let mut parts: Vec<(Vat, Decimal)> = Vec::new();
        let nets = invoice.lines.iter().map(|line| of(&line.net));
        let extras = invoice.extras.iter().map(|one| {
            let amount = of(&one.amount)?;
            if one.is_charge == Some(true) {
                Some(amount)
            } else {
                Decimal::zero().minus(amount)
            }
        });
        for (vat, amount) in vats.iter().zip(nets.chain(extras)) {
            let amount = amount?;
            let same = |(one, _): &&mut (Vat, Decimal)| {
                one.category == vat.category && one.rate == vat.rate
            };
            match parts.iter_mut().find(same) {
                Some((one, sum)) => {
                    *sum = sum.plus(amount)?;
                    if one.reason.is_none() {
                        one.reason.clone_from(&vat.reason);
                    }
                }
                None => parts.push((vat.clone(), amount)),
            }
        }
        let mut tax = Decimal::zero();
        for (vat, base) in parts {
            let rate = vat.rate.unwrap_or(Decimal::zero());
            let own = base
                .times(rate)?
                .over(Decimal::whole_number(100))?
                .rounded(2);
            tax = tax.plus(own)?;
            let known = VAT_KINDS.iter().find(|(_, code, ..)| *code == vat.category);
            let (reason, code) = known.map_or(("", ""), |(.., reason, code)| (reason, code));
            let given = |text: &str| (!text.is_empty()).then(|| text.to_string());
            invoice.vat.push(VatPart {
                base: Some(cents(base)),
                tax: Some(cents(own)),
                rate: vat.figure(),
                category: Some(vat.category),
                reason: vat.reason.or_else(|| given(reason)),
                reason_code: given(code),
            });
        }
        let gross = net.plus(tax)?;
        let paid = self.problems.take(self.data.word(PAID));
        let paid = paid.and_then(|word| self.problems.take(self.data.money(&word)));
        let due = gross.minus(paid.unwrap_or(Decimal::zero()))?;
        invoice.totals = Totals {
            lines: Some(cents(lines)),
            allowances: has_off.then(|| cents(off)),
            charges: has_more.then(|| cents(more)),
            net: Some(cents(net)),
            vat: vec![cents(tax)],
            gross: Some(cents(gross)),
            paid: paid.filter(|paid| !paid.is_zero()).map(cents),
            due: Some(cents(due)),
            ..Totals::default()
        };
        Some(())
    }
}
