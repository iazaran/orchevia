//! An invoice beside what a person expected: an order, a delivery, or the
//! earlier invoices of the same supplier. What differs is told with both
//! values. Which of them is right, a person decides.

use super::check::{line_place, total, Finding, Weight};
use super::given::{self, Row, Word};
use super::model::{plain_account, value, Figure, Invoice, Line, Party};
use crate::values::{alike, quoted, Decimal, Style};
use chrono::NaiveDate;

const ORDER: &str =
    "order ordernumber orderno ordernr orderid purchaseorder purchaseordernumber ponumber po";
const SUPPLIER: &str =
    "supplier suppliername seller sellername vendor vendorname company companyname";
const VAT_ID: &str = "suppliervat suppliervatnumber suppliervatid sellervat sellervatnumber sellervatid vendorvat vendorvatnumber vatnumber vatid";
const CURRENCY: &str = "currency currencycode";
const NET: &str = "net nettotal totalnet netamount subtotal totalwithoutvat amountwithoutvat totalexclvat totalexcludingvat";
const VAT: &str = "vat vatamount vattotal totalvat tax taxamount";
const GROSS: &str = "gross grosstotal totalgross grossamount totalwithvat amountwithvat totalinclvat totalincludingvat";
/// Nobody knows whether these are with or without VAT.
const TOTAL: &str = "total totalamount amount ordertotal orderamount sum";
const ACCOUNT: &str = "account accountnumber iban bankaccount bankaccountnumber supplieriban supplieraccount supplierbankaccount";
pub(super) const LINES: &str =
    "lines items positions products orderlines orderitems invoicelines deliverylines";

const ITEM: &str = "item itemnumber itemid itemcode article articlenumber articleid sku product productnumber productid productcode code sellernumber gtin ean";
const NAME: &str = "name itemname articlename productname description service";
const QUANTITY: &str = "quantity qty count pieces quantityordered orderedquantity quantitydelivered deliveredquantity quantityreceived receivedquantity";
const PRICE: &str = "price unitprice netprice priceperunit itemprice";
const PER: &str = "per priceper pricequantity";
const LINE_NET: &str =
    "net linetotal linenet lineamount nettotal netamount total amount totalamount subtotal sum";

/// In the row of a line too, these are no price and no rate of the line.
const NET_OF_ALL: &str = "totalnet totalwithoutvat amountwithoutvat totalexclvat totalexcludingvat";
const VAT_OF_ALL: &str = "vatamount vattotal totalvat taxamount";
const TOTAL_OF_ALL: &str = "ordertotal orderamount";

const DATE: &str = "date invoicedate issuedate issued";
const NUMBER: &str = "number invoicenumber invoiceno invoicenr invoice invoiceid";

const AMOUNTS: &[&str] = &[NET, VAT, GROSS, TOTAL, QUANTITY, PRICE, PER, LINE_NET];

/// What a person expected.
pub(super) struct Expected {
    orders: Vec<Order>,
    style: Style,
}

/// One order or delivery. A table can have a row for each of its lines.
struct Order {
    number: Option<Word>,
    rows: Vec<Row>,
}

/// Whether an entry is one line of an order, and not the order itself.
fn is_line(row: &Row) -> bool {
    (row.has(ITEM) || row.has(NAME)) && (row.has(QUANTITY) || row.has(PRICE))
}

impl Expected {
    /// `None`: nobody said what they expect.
    pub fn read(text: &str) -> Result<Option<Self>, String> {
        let rows = given::rows(text, LINES)?;
        if rows.is_empty() {
            return if text.trim().is_empty() || is_empty_list(text) {
                Ok(None)
            } else {
                Err("What you compare with holds no entries. It must be JSON, or a table whose first line has the names of the columns.".into())
            };
        }
        let known = |row: &Row| {
            [
                ORDER, SUPPLIER, VAT_ID, CURRENCY, NET, VAT, GROSS, TOTAL, ACCOUNT,
            ]
            .iter()
            .any(|names| row.has(names))
                || is_line(row)
                || !row.list(LINES).is_empty()
        };
        if !rows.iter().any(known) {
            return Err("What you compare with has no name that Orchevia knows. Use names such as order, supplier, currency, net, vat, gross, item, quantity and price.".into());
        }
        let style = given::style_of(&rows, AMOUNTS, &[DATE]);
        let mut orders: Vec<Order> = Vec::new();
        for row in rows {
            let number = row.get(ORDER)?.cloned();
            let key = |word: &Option<Word>| word.as_ref().map(|word| alike(&word.text));
            // Lines without a number are one order. Others stand for themselves.
            let joins = |order: &&mut Order| {
                key(&order.number) == key(&number) && (number.is_some() || is_line(&row))
            };
            match orders.iter_mut().find(joins) {
                Some(order) => order.rows.push(row),
                None => orders.push(Order {
                    number,
                    rows: vec![row],
                }),
            }
        }
        Ok(Some(Self { orders, style }))
    }

    /// Everything that differs from the order that the invoice is for.
    pub fn compare(&self, invoice: &Invoice) -> Vec<Finding> {
        let mut found = Differences::default();
        if invoice.is_credit() {
            found.look(
                "",
                "This is a credit note, so it was not compared with what you expected.",
            );
            return found.all;
        }
        match self.order_of(invoice) {
            Ok(order) => order.compare(invoice, self.style, &mut found),
            Err(why) => found.look("", why),
        }
        found.all
    }

    /// The one order that an invoice can be for. The error is a sentence that
    /// asks the person.
    fn order_of(&self, invoice: &Invoice) -> Result<&Order, String> {
        if let [one] = self.orders.as_slice() {
            return Ok(one);
        }
        if let Some(number) = &invoice.order {
            let same = |order: &&Order| {
                let own = order.number.as_ref();
                own.is_some_and(|own| alike(&own.text) == alike(number))
            };
            return self.orders.iter().find(same).ok_or_else(|| {
                format!(
                    "The invoice is for the order {}. There is no such order in what you compare with.",
                    quoted(number)
                )
            });
        }
        let seller = &invoice.seller;
        let called = seller.called().map_or("this supplier".into(), quoted);
        let own: Vec<&Order> = (self.orders.iter())
            .filter(|order| order.is_from(seller) == Some(true))
            .collect();
        let names: Vec<&str> = (own.iter())
            .filter_map(|order| order.number.as_ref())
            .map(|word| word.text.as_str())
            .collect();
        match (own.as_slice(), names.as_slice()) {
            ([], _) => Err(format!(
                "The invoice names no order, and what you compare with has nothing from {called}."
            )),
            // Such as the price that was agreed with each supplier.
            ([one], []) => Ok(one),
            (_, []) => Err(format!(
                "What you compare with has {} entries from {called}. Nothing says which one this invoice is for.",
                own.len()
            )),
            (_, [one]) => Err(format!(
                "The invoice names no order. Is it for {}, the only one from {called}?",
                quoted(one)
            )),
            (_, several) => {
                let some = several.iter().take(5).copied().collect::<Vec<_>>().join(", ");
                Err(match several.len().saturating_sub(5) {
                    0 => format!("The invoice names no order. From {called} there are {some}. Which one is it for?"),
                    more => format!("The invoice names no order. From {called} there are {some} and {more} more. Which one is it for?"),
                })
            }
        }
    }
}

fn is_empty_list(text: &str) -> bool {
    matches!(text.trim(), "[]" | "{}" | "null")
}

/// Whether two names or VAT numbers are of the same company. `None`: neither
/// is on both sides.
fn is_same_company(name: Option<&str>, vat: Option<&str>, seller: &Party) -> Option<bool> {
    if let (Some(vat), Some(own)) = (vat, &seller.vat_id) {
        return Some(plain_account(vat) == plain_account(own));
    }
    let name = alike(name?);
    let mut own = [&seller.name, &seller.trading_name]
        .into_iter()
        .flatten()
        .peekable();
    own.peek()?;
    Some(own.any(|own| alike(own) == name))
}

#[derive(Default)]
struct Differences {
    all: Vec<Finding>,
}

impl Differences {
    fn look(&mut self, place: &str, says: impl Into<String>) {
        let finding = Finding {
            rule: String::new(),
            weight: Weight::Look,
            place: place.to_string(),
            says: says.into(),
        };
        if !self.all.contains(&finding) {
            self.all.push(finding);
        }
    }
}

fn short(number: Decimal) -> String {
    let text = number.to_string();
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.').to_string()
    } else {
        text
    }
}

impl Order {
    /// The one value that all rows give. Two that differ are told.
    fn word(&self, names: &str) -> Result<Option<&Word>, String> {
        let mut found: Option<&Word> = None;
        for row in &self.rows {
            let Some(word) = row.get(names)? else {
                continue;
            };
            match found {
                Some(before) if alike(&before.text) != alike(&word.text) => {
                    return Err(given::two_values(before, word));
                }
                _ => found = Some(word),
            }
        }
        Ok(found)
    }

    fn is_from(&self, seller: &Party) -> Option<bool> {
        let of = |names: &str| self.word(names).ok().flatten().map(|word| &*word.text);
        is_same_company(of(SUPPLIER), of(VAT_ID), seller)
    }

    fn compare(&self, invoice: &Invoice, style: Style, found: &mut Differences) {
        let mut told = |word: Result<Option<&Word>, String>| match word {
            Ok(word) => word.cloned(),
            Err(why) => {
                found.look("", why);
                None
            }
        };
        let (order, supplier, vat_id, currency, account) = (
            told(self.word(ORDER)),
            told(self.word(SUPPLIER)),
            told(self.word(VAT_ID)),
            told(self.word(CURRENCY)),
            told(self.word(ACCOUNT)),
        );
        if let (Some(expected), Some(stated)) = (&order, &invoice.order) {
            if alike(&expected.text) != alike(stated) {
                found.look(
                    "",
                    format!(
                        "You expected the order {}, and the invoice is for {}.",
                        quoted(&expected.text),
                        quoted(stated)
                    ),
                );
            }
        } else if let Some(expected) = &order {
            found.look(
                "",
                format!(
                    "The invoice names no order. You expected {}.",
                    quoted(&expected.text)
                ),
            );
        }
        let text = |word: &Option<Word>| word.as_ref().map(|word| word.text.clone());
        let same = is_same_company(
            text(&supplier).as_deref(),
            text(&vat_id).as_deref(),
            &invoice.seller,
        );
        if same == Some(false) {
            let by_vat = vat_id.as_ref().zip(invoice.seller.vat_id.as_ref());
            let (expected, stated) = match by_vat {
                Some((expected, own)) => (expected.text.clone(), own.clone()),
                None => (
                    text(&supplier).unwrap_or_default(),
                    invoice.seller.called().unwrap_or("").to_string(),
                ),
            };
            found.look(
                "Supplier",
                format!(
                    "You expected {}, and the invoice is from {}.",
                    quoted(&expected),
                    quoted(&stated)
                ),
            );
        }
        if let (Some(expected), Some(stated)) = (&currency, &invoice.currency) {
            let is_same = crate::values::read(
                crate::values::Kind::Currency,
                &expected.text,
                Style::default(),
            )
            .ok()
            .flatten()
            .is_some_and(|value| value.to_string() == *stated);
            if !is_same {
                found.look(
                    "Currency",
                    format!(
                        "You expected {}, and the invoice is in {stated}.",
                        quoted(&expected.text)
                    ),
                );
            }
        }
        if let Some(expected) = &account {
            let own = invoice.accounts();
            if !own.is_empty() && !own.contains(&plain_account(&expected.text)) {
                found.look(
                    ACCOUNT_PLACE,
                    format!(
                        "You expected {}, and the invoice wants the money on {}. {CALL}",
                        quoted(&expected.text),
                        own.join(" or ")
                    ),
                );
            }
        }
        self.compare_sums(invoice, style, found);
        self.compare_lines(invoice, style, found);
    }

    /// The rows that say something about the whole order.
    fn heads(&self) -> Self {
        Self {
            number: None,
            rows: self
                .rows
                .iter()
                .filter(|row| !is_line(row))
                .cloned()
                .collect(),
        }
    }

    fn compare_sums(&self, invoice: &Invoice, style: Style, found: &mut Differences) {
        // In the row of a line, a name such as `total` is about the line.
        let heads = self.heads();
        let currency = invoice.currency.clone().unwrap_or_default();
        let net = value(&invoice.totals.net);
        let gross = value(&invoice.totals.gross);
        let amount = |word: &Word, found: &mut Differences| match word.money(style) {
            Ok(money) => {
                let money = money?;
                if !money.is_in(&currency) {
                    found.look("Currency", in_other(word, &currency));
                }
                Some(money.amount)
            }
            Err(why) => {
                found.look("", format!("What you compare with is not clear. {why}"));
                None
            }
        };
        let mut number = |names: &str, of_all: &str, stated: [Option<Decimal>; 2]| {
            match heads.word(names) {
                Ok(None) => {}
                Ok(Some(word)) => {
                    return amount(word, found).map(|sum| (word.name.clone(), sum));
                }
                Err(why) => {
                    found.look("", why);
                    return None;
                }
            }
            // A table with a row for each line has the sum in each of them, or
            // a part of it.
            let mut name = None;
            let mut sums: Vec<Decimal> = Vec::new();
            for row in self.rows.iter().filter(|row| is_line(row)) {
                match row.get(of_all) {
                    Ok(None) => {}
                    Ok(Some(word)) => {
                        name.get_or_insert(&word.name);
                        sums.extend(amount(word, found));
                    }
                    Err(why) => found.look("", why),
                }
            }
            let first = *sums.first()?;
            let all = total(sums.iter().copied().map(Some))?;
            let is_one = sums.iter().all(|sum| *sum == first);
            let sum = if is_one && !stated.contains(&Some(all)) {
                first
            } else {
                all
            };
            Some((name?.clone(), sum))
        };
        let tax = invoice.vat_total();
        let (expected_net, expected_vat, expected_gross, total) = (
            number(NET, NET_OF_ALL, [net, net]),
            number(VAT, VAT_OF_ALL, [tax, tax]),
            number(GROSS, GROSS, [gross, gross]),
            number(TOTAL, TOTAL_OF_ALL, [net, gross]),
        );
        let mut sum =
            |what: &str, expected: &Option<(String, Decimal)>, stated: Option<Decimal>| {
                if let (Some((_, expected)), Some(stated)) = (expected, stated) {
                    if *expected != stated {
                        found.look(
                            "Total",
                            format!(
                                "You expected {} {currency} {what}, and the invoice says {}.",
                                expected.as_money(),
                                stated.as_money()
                            ),
                        );
                    }
                }
            };
        sum("without VAT", &expected_net, net);
        sum("of VAT", &expected_vat, tax);
        sum("with VAT", &expected_gross, gross);
        let Some((name, total)) = total else {
            return;
        };
        // Beside a sum without VAT, the total is the one with VAT.
        if expected_net.is_some() && expected_gross.is_none() {
            sum("with VAT", &Some((name, total)), gross);
            return;
        }
        if expected_gross.is_some() || Some(total) == gross {
            return;
        }
        let (Some(net), Some(gross)) = (net, gross) else {
            return;
        };
        found.look(
            "Total",
            if total == net {
                format!(
                    "“{name}” is {}. That is the invoice without VAT, and with VAT it is {}. Call it “net” or “gross” where it comes from, then it is clear.",
                    total.as_money(),
                    gross.as_money()
                )
            } else {
                format!(
                    "You expected {} {currency}, and the invoice says {} without VAT and {} with VAT.",
                    total.as_money(),
                    net.as_money(),
                    gross.as_money()
                )
            },
        );
    }

    fn compare_lines(&self, invoice: &Invoice, style: Style, found: &mut Differences) {
        let rows: Vec<&Row> = (self.rows.iter())
            .flat_map(|row| {
                let own = is_line(row).then_some(row);
                own.into_iter().chain(row.list(LINES))
            })
            .collect();
        if rows.is_empty() || invoice.lines.is_empty() {
            return;
        }
        let mut wanted: Vec<Wanted> = Vec::new();
        for row in rows {
            match Wanted::of(row, style, invoice.currency.as_deref()) {
                Ok(Some(one)) => match wanted.iter_mut().find(|known| known.is_same(&one)) {
                    Some(known) => known.add(one),
                    None => wanted.push(one),
                },
                Ok(None) => {}
                Err(why) => found.look("", format!("What you compare with is not clear. {why}")),
            }
        }
        // Each line of the invoice beside the one that was ordered.
        let mut given: Vec<Vec<usize>> = vec![Vec::new(); wanted.len()];
        for (at, line) in invoice.lines.iter().enumerate() {
            let place = line_place(at, line);
            let fits: Vec<usize> = (0..wanted.len())
                .filter(|one| wanted[*one].is_for(line))
                .collect();
            match fits.as_slice() {
                [one] => given[*one].push(at),
                [] => found.look(&place, "You did not expect this on the invoice."),
                several => {
                    let names: Vec<String> = several
                        .iter()
                        .map(|one| quoted(wanted[*one].called()))
                        .collect();
                    found.look(
                        &place,
                        format!(
                            "This can be {}. Nothing says which one.",
                            names.join(" or ")
                        ),
                    );
                    // They are on the invoice, whichever they are.
                    for one in several {
                        wanted[*one].is_unsure = true;
                    }
                }
            }
        }
        for (one, lines) in wanted.iter().zip(&given) {
            let lines: Vec<(usize, &Line)> =
                lines.iter().map(|at| (*at, &invoice.lines[*at])).collect();
            one.compare(&lines, invoice, found);
        }
    }
}

/// One thing that was ordered.
struct Wanted {
    /// Everything that it is called: its number and its name.
    names: Vec<String>,
    quantity: Option<Decimal>,
    /// For one piece.
    prices: Vec<Decimal>,
    /// The price and the quantity of each line of the order.
    parts: Vec<(Option<Decimal>, Option<Decimal>)>,
    net: Option<Decimal>,
    /// Amounts in another currency than the invoice. Nobody can compare them.
    others: Vec<String>,
    is_unsure: bool,
}

fn in_other(word: &Word, currency: &str) -> String {
    format!(
        "You expected {}, and the invoice is in {currency}.",
        quoted(&word.text)
    )
}

/// The price of one, exact. A price can be for a hundred.
fn price_of_one(price: Decimal, per: Option<Decimal>) -> Option<Decimal> {
    match per {
        Some(per) if !per.is_zero() => price.over(per),
        _ => Some(price),
    }
}

impl Wanted {
    fn of(row: &Row, style: Style, currency: Option<&str>) -> Result<Option<Self>, String> {
        let number = |names: &str| match row.get(names)? {
            Some(word) => Ok(word.money(style)?.map(|money| money.amount)),
            None => Ok::<_, String>(None),
        };
        let mut others: Vec<String> = Vec::new();
        let mut amount = |names: &str| {
            let Some(word) = row.get(names)? else {
                return Ok(None);
            };
            let money = word.money(style)?;
            match (money, currency) {
                (Some(money), Some(own)) if !money.is_in(own) => {
                    others.push(in_other(word, own));
                    Ok(None)
                }
                (money, _) => Ok::<_, String>(money.map(|money| money.amount)),
            }
        };
        let mut names: Vec<String> = Vec::new();
        for one in [ITEM, NAME] {
            // A number and a name can stand in columns of both kinds.
            for part in one.split(' ') {
                if let Some(word) = row.get(part)? {
                    if !names.iter().any(|name| alike(name) == alike(&word.text)) {
                        names.push(word.text.clone());
                    }
                }
            }
        }
        if names.is_empty() {
            return Ok(None);
        }
        let (quantity, per) = (number(QUANTITY)?, number(PER)?);
        let price = amount(PRICE)?.and_then(|price| price_of_one(price, per));
        let net = amount(LINE_NET)?;
        Ok(Some(Self {
            names,
            quantity,
            prices: price.into_iter().collect(),
            parts: vec![(price, quantity)],
            net,
            others,
            is_unsure: false,
        }))
    }

    fn called(&self) -> &str {
        self.names.last().map_or("", String::as_str)
    }

    /// The same thing in two lines of an order.
    fn is_same(&self, other: &Self) -> bool {
        let keys = |one: &Self| one.names.iter().map(|name| alike(name)).collect::<Vec<_>>();
        keys(self) == keys(other)
    }

    fn add(&mut self, other: Self) {
        let both = |a: Option<Decimal>, b: Option<Decimal>| a?.plus(b?);
        self.quantity = both(self.quantity, other.quantity);
        self.net = both(self.net, other.net);
        self.parts.extend(other.parts);
        for says in other.others {
            if !self.others.contains(&says) {
                self.others.push(says);
            }
        }
        for price in other.prices {
            if !self.prices.contains(&price) {
                self.prices.push(price);
            }
        }
    }

    fn is_for(&self, line: &Line) -> bool {
        let standard = line.standard_id.as_ref().map(|id| &id.text);
        let all = [
            line.item_id.as_ref(),
            line.buyer_item_id.as_ref(),
            standard,
            line.name.as_ref(),
        ];
        (all.into_iter().flatten())
            .any(|own| self.names.iter().any(|name| alike(name) == alike(own)))
    }

    fn compare(&self, lines: &[(usize, &Line)], invoice: &Invoice, found: &mut Differences) {
        let called = quoted(self.called());
        let currency = invoice.currency.as_deref().unwrap_or("");
        let place = match lines {
            [] => {
                if !self.is_unsure {
                    found.look(
                        "",
                        format!("You expected {called}, and it is not on the invoice."),
                    );
                }
                return;
            }
            [(at, one)] => line_place(*at, one),
            several => {
                let id = |(at, one): &(usize, &Line)| {
                    (one.id.clone()).unwrap_or_else(|| (at + 1).to_string())
                };
                let ids: Vec<String> = several.iter().map(id).collect();
                format!("Lines {}", ids.join(", "))
            }
        };
        for says in &self.others {
            found.look(&place, says);
        }
        let sum = |of: &dyn Fn(&Line) -> &Option<Figure>| {
            total(lines.iter().map(|(_, line)| value(of(line))))
        };
        if let (Some(expected), Some(stated)) = (self.quantity, sum(&|line| &line.quantity)) {
            if expected != stated {
                found.look(
                    &place,
                    format!(
                        "You expected {} of {called}, and the invoice has {}.",
                        short(expected),
                        short(stated)
                    ),
                );
            }
        }
        if !self.prices.is_empty() {
            for (_, line) in lines {
                let Some(price) = price_in(line) else {
                    continue;
                };
                if !self.prices.contains(&price) {
                    let expected: Vec<String> =
                        self.prices.iter().map(|price| money(*price)).collect();
                    found.look(
                        &place,
                        format!(
                            "You expected a price of {} {currency} for one {called}, and the invoice says {}.",
                            expected.join(" or "),
                            money(price)
                        ),
                    );
                }
            }
        }
        self.compare_at_prices(lines, &place, currency, found);
        if let (Some(expected), Some(stated)) = (self.net, sum(&|line| &line.net)) {
            if expected != stated {
                found.look(
                    &place,
                    format!(
                        "You expected {} {currency} for {called}, and the invoice says {}.",
                        expected.as_money(),
                        stated.as_money()
                    ),
                );
            }
        }
    }
}

impl Wanted {
    /// The same thing was ordered at several prices: how many at each.
    fn compare_at_prices(
        &self,
        lines: &[(usize, &Line)],
        place: &str,
        currency: &str,
        found: &mut Differences,
    ) {
        if self.prices.len() < 2 || self.parts.iter().all(|(_, quantity)| quantity.is_none()) {
            return;
        }
        let called = quoted(self.called());
        let is_clear = (self.parts.iter()).all(|(price, many)| price.is_some() && many.is_some());
        let mut unclear: Vec<String> = Vec::new();
        for price in &self.prices {
            let own = lines
                .iter()
                .filter(|(_, line)| price_in(line) == Some(*price));
            let Some(stated) = total(own.map(|(_, line)| value(&line.quantity))) else {
                continue;
            };
            let at = format!("{} {currency}", money(*price));
            if !is_clear {
                if !stated.is_zero() {
                    unclear.push(format!("{} at {at}", short(stated)));
                }
                continue;
            }
            let ordered = (self.parts.iter())
                .filter(|(own, _)| own.as_ref() == Some(price))
                .map(|(_, quantity)| *quantity);
            if let Some(expected) = total(ordered).filter(|expected| *expected < stated) {
                found.look(
                    place,
                    format!(
                        "You expected {} of {called} at {at}, and the invoice has {} at this price.",
                        short(expected),
                        short(stated)
                    ),
                );
            }
        }
        if !unclear.is_empty() {
            found.look(
                place,
                format!(
                    "You expected {called} at several prices, and nothing says how many at each. Look whether {} is right.",
                    unclear.join(" and ")
                ),
            );
        }
    }
}

/// The price of one on the invoice.
fn price_in(line: &Line) -> Option<Decimal> {
    price_of_one(value(&line.price)?, value(&line.price_quantity))
}

/// A price without the zeros behind its cents.
fn money(price: Decimal) -> String {
    let mut short = price;
    while short.places() > 2 && short.rounded(short.places() - 1) == short {
        short = short.rounded(short.places() - 1);
    }
    short.as_money()
}

const ACCOUNT_PLACE: &str = "Bank account";
const CALL: &str = "Call the supplier under a number that you already know before you pay.";

/// The earlier invoices that a person keeps in a table, for the account of each
/// supplier.
#[derive(Default)]
pub(super) struct Before {
    known: Vec<Known>,
    /// A sentence when the table cannot tell.
    pub problem: Option<String>,
}

struct Known {
    name: Option<String>,
    vat: Option<String>,
    number: Option<String>,
    date: Option<NaiveDate>,
    /// An invoice can name several.
    accounts: Vec<String>,
}

impl Before {
    pub fn read(text: &str) -> Result<Self, String> {
        let rows = given::rows(text, LINES)?;
        let mut before = Self::default();
        if rows.is_empty() {
            return Ok(before);
        }
        let has = |names: &str| rows.iter().any(|row| row.has(names));
        if !has(ACCOUNT) || !(has(SUPPLIER) || has(VAT_ID)) {
            before.problem = Some("The table with your earlier invoices has no column for the supplier or for the bank account, so nobody can see whether the account changed. Name them “Supplier” and “Account”.".into());
            return Ok(before);
        }
        let style = given::style_of(&rows, &[], &[DATE]);
        for row in &rows {
            let text = |names: &str| {
                let word = row.get(names).ok().flatten();
                word.map(|word| word.text.trim_start_matches('\'').to_string())
            };
            let Some(account) = text(ACCOUNT) else {
                continue;
            };
            let day = row.get(DATE).ok().flatten();
            before.known.push(Known {
                name: text(SUPPLIER),
                vat: text(VAT_ID),
                number: text(NUMBER),
                date: day.and_then(|word| word.day(style).ok().flatten()),
                accounts: account.split([',', ';']).map(plain_account).collect(),
            });
        }
        Ok(before)
    }

    /// Whether the money goes where it went the last time.
    pub fn compare(&self, invoice: &Invoice) -> Vec<Finding> {
        let mut found = Differences::default();
        let seller = &invoice.seller;
        let same: Vec<&Known> = (self.known.iter())
            // One of both is enough: a forged invoice can have another number.
            .filter(|known| {
                let (name, vat) = (known.name.as_deref(), known.vat.as_deref());
                is_same_company(name, None, seller) == Some(true)
                    || is_same_company(None, vat, seller) == Some(true)
            })
            // The invoice itself can be in the table already.
            .filter(|known| {
                let number = known.number.as_deref().map(alike);
                number.is_none() || number != invoice.number.as_deref().map(alike)
            })
            .collect();
        let latest = same.iter().map(|known| known.date).max().flatten();
        // Without days, the last row is the latest.
        let Some(last) = same.iter().rfind(|known| known.date == latest) else {
            return found.all;
        };
        let called = seller.called().map_or("this supplier".into(), quoted);
        let which = (last.number.as_ref()).map_or("The last invoice".into(), |number| {
            format!("The last invoice ({number})")
        });
        if let (Some(before), Some(now)) = (&last.vat, &seller.vat_id) {
            if plain_account(before) != plain_account(now) {
                found.look(
                    "Supplier",
                    format!("{which} from {called} had the VAT number {before}, and this one has {now}."),
                );
            }
        }
        for account in invoice.accounts() {
            if last.accounts.contains(&account) {
                continue;
            }
            let had = last.accounts.join(" or ");
            let says = if same.iter().any(|known| known.accounts.contains(&account)) {
                format!(
                    "The money shall go to {account}. {which} from {called} had {had}, and an older one had this account."
                )
            } else {
                format!(
                    "The bank account is new. {which} from {called} had {had}, and now it is {account}. {CALL}"
                )
            };
            found.look(ACCOUNT_PLACE, says);
        }
        found.all
    }

    /// The next invoices are compared with this one too.
    pub fn add(&mut self, invoice: &Invoice) {
        let accounts = invoice.accounts();
        if !accounts.is_empty() {
            self.known.push(Known {
                name: invoice.seller.called().map(str::to_string),
                vat: invoice.seller.vat_id.clone(),
                number: invoice.number.clone(),
                date: invoice.date.as_ref().and_then(|day| day.value),
                accounts,
            });
        }
    }
}
