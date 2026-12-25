//! Invoices beside orders and earlier invoices, and new invoices from data.

use super::tests::{changed, CII, CREDIT, FACTUR_X, UBL};
use super::*;
use std::collections::BTreeMap;

fn report(files: &[(&str, &str)], expected: &str, before: Option<&str>) -> Report {
    report_with(files, expected, before, Names::English)
}

fn report_with(
    files: &[(&str, &str)],
    expected: &str,
    before: Option<&str>,
    names: Names,
) -> Report {
    let files = files
        .iter()
        .map(|(name, xml)| (Source::from(*name), Ok(xml.as_bytes().to_vec())));
    let task = Task {
        rules: Rules::Auto,
        expected,
        before,
        names,
    };
    check_all(files, &task).unwrap()
}

fn says(report: &Report) -> Vec<String> {
    let all = report.all.iter().flat_map(|one| &one.findings);
    all.map(Finding::sentence).collect()
}

fn against(expected: &str) -> Vec<String> {
    says(&report(&[("a.xml", UBL)], expected, None))
}

const ORDER: &str = r#"{
  "order": "PO-2026-88", "supplier": "Molenbos Print BV", "currency": "EUR",
  "net": 836.25, "gross": 984.86, "account": "BE21 0012 3456 7803",
  "lines": [
    { "item": "FL-A5", "name": "Flyers A5", "quantity": 1000, "price": 0.45 },
    { "item": "PO-A2", "quantity": 20, "price": "12,50" },
    { "name": "printed  handbooks", "quantity": "10", "price": 18, "net": 180 }
  ]
}"#;

#[test]
fn an_invoice_that_fits_its_order_says_nothing() {
    assert_eq!(against(ORDER), Vec::<String>::new());
    // The same as a table, with a row for each line.
    let table = "Order number;Supplier;Item;Quantity;Unit price\n\
        PO-2026-87;Somebody else;Pens;5;1,00\n\
        PO-2026-88;Molenbos Print BV;Flyers A5;1000;0,45\n\
        PO-2026-88;Molenbos Print BV;Posters A2;20;12,50\n\
        PO-2026-88;Molenbos Print BV;Printed handbooks;10;18,00\n";
    assert_eq!(against(table), Vec::<String>::new());
    for nothing in ["", "[]", " {} "] {
        assert_eq!(against(nothing), Vec::<String>::new());
    }
}

#[test]
fn an_order_can_have_its_columns_in_the_languages_of_the_app() {
    let against = |expected: &str| {
        let files = [("a.xml", UBL)];
        says(&report_with(&files, expected, None, Names::InEveryLanguage))
    };
    for names in [
        "N° de commande;Fournisseur;Article;Quantité;Prix unitaire",
        "Bestelnummer;Leverancier;Artikel;Aantal;Eenheidsprijs",
        "Bestellnummer;Lieferant;Artikel;Menge;Einzelpreis",
        "N.º de pedido;Proveedor;Artículo;Cantidad;Precio unitario",
    ] {
        let table = |price: &str| {
            format!(
                "{names}\n\
                 PO-2026-88;Molenbos Print BV;Flyers A5;1000;{price}\n\
                 PO-2026-88;Molenbos Print BV;Posters A2;20;12,50\n\
                 PO-2026-88;Molenbos Print BV;Printed handbooks;10;18,00\n"
            )
        };
        assert_eq!(against(&table("0,45")), Vec::<String>::new(), "{names}");
        assert_eq!(
            against(&table("0,40")),
            ["Line 1, Flyers A5: You expected a price of 0.40 EUR for one “Flyers A5”, and the invoice says 0.45."],
            "{names}"
        );
    }
    // Two names of the same thing with different values are still asked about.
    let twice = r#"{"Bestelnummer": "PO-2026-88", "order": "PO-2026-89", "net": 836.25}"#;
    let found = check_all(
        [(Source::from("a.xml"), Ok(UBL.as_bytes().to_vec()))],
        &Task {
            rules: Rules::Auto,
            expected: twice,
            names: Names::InEveryLanguage,
            ..Task::default()
        },
    );
    let problem = format!("{:?}", found.err());
    assert!(problem.contains("Give only one of them"), "{problem}");
}

#[test]
fn a_workflow_without_a_language_reads_only_the_english_names() {
    let all = |table: &str, names: Names| {
        let task = Task {
            expected: table,
            names,
            ..Task::default()
        };
        let file = (Source::from("a.xml"), Ok(UBL.as_bytes().to_vec()));
        check_all([file], &task)
    };
    // As before: nothing in this table has a name that it knows.
    let dutch = "Bestelnummer;Artikel;Aantal;Eenheidsprijs\nPO-2026-88;Flyers A5;1000;0,45\n";
    let problem = all(dutch, Names::English).unwrap_err();
    assert!(
        problem.contains("has no name that Orchevia knows"),
        "{problem}"
    );
    assert!(all(dutch, Names::InEveryLanguage).is_ok());
    // A column that it never read does not contradict one that it reads.
    let both = r#"{"order": "PO-2026-88", "Bestelnummer": "K-17", "net": 836.25}"#;
    assert!(all(both, Names::English).is_ok());
    let problem = all(both, Names::InEveryLanguage).unwrap_err();
    assert!(problem.contains("Give only one of them"), "{problem}");
    // The same for a new invoice, for its kind and for its units.
    let made = |old: &str, new: &str, names: Names| {
        make(Form::Peppol, &changed(NEW, &[(old, new)]), &own(), names)
    };
    let paid = (r#""paid": 100"#, r#""paid": 100, "Betaald": 50"#);
    let as_before = made(paid.0, paid.1, Names::English).unwrap();
    assert_eq!(value(&as_before.invoice.totals.paid), "100.00");
    assert!(as_before.notes[0].contains("“Betaald”"));
    assert!(made(paid.0, paid.1, Names::InEveryLanguage).is_err());
    let unit = (
        r#""lines": ["#,
        r#""lines": [{"name": "Box", "quantity": 1, "price": 1, "vatRate": 21, "unit": "Stück"},"#,
    );
    assert!(made(unit.0, unit.1, Names::InEveryLanguage).is_ok());
    let problem = made(unit.0, unit.1, Names::English).unwrap_err();
    assert!(problem.contains("“Stück” is not a unit"), "{problem}");
}

#[test]
fn every_difference_is_told_with_both_values() {
    let expected = changed(
        ORDER,
        &[
            ("PO-2026-88", "PO-2026-89"),
            ("Molenbos Print BV", "Molen Print BV"),
            ("EUR", "USD"),
            ("836.25", "800"),
            ("984.86", "968.00"),
            ("BE21 0012 3456 7803", "BE74735009876507"),
            ("1000", "900"),
            ("12,50", "11,00"),
            ("\"net\": 180", "\"net\": 170.5"),
        ],
    );
    assert_eq!(
        against(&expected),
        [
            "You expected the order “PO-2026-89”, and the invoice is for “PO-2026-88”.",
            "Supplier: You expected “Molen Print BV”, and the invoice is from “Molenbos Print BV”.",
            "Currency: You expected “USD”, and the invoice is in EUR.",
            "Bank account: You expected “BE74735009876507”, and the invoice wants the money on BE21001234567803. Call the supplier under a number that you already know before you pay.",
            "Total: You expected 800.00 EUR without VAT, and the invoice says 836.25.",
            "Total: You expected 968.00 EUR with VAT, and the invoice says 984.86.",
            "Line 1, Flyers A5: You expected 900 of “Flyers A5”, and the invoice has 1000.",
            "Line 2, Posters A2: You expected a price of 11.00 EUR for one “PO-A2”, and the invoice says 12.50.",
            "Line 3, Printed handbooks: You expected 170.50 EUR for “printed handbooks”, and the invoice says 180.00.",
        ]
    );
}

#[test]
fn what_is_missing_or_too_much_is_told() {
    let expected = r#"{"order": "PO-2026-88", "lines": [
        {"name": "Flyers A5", "quantity": 1000}, {"name": "Posters A2", "quantity": 20},
        {"name": "Banner", "quantity": 1}]}"#;
    assert_eq!(
        against(expected),
        [
            "Line 3, Printed handbooks: You did not expect this on the invoice.",
            "You expected “Banner”, and it is not on the invoice.",
        ]
    );
    // The same thing in two lines is one amount of it.
    let expected = r#"{"order": "PO-2026-88", "lines": [
        {"name": "Flyers A5", "quantity": 600}, {"name": "Flyers A5", "quantity": 400},
        {"name": "Posters A2", "quantity": 20}, {"name": "Printed handbooks", "quantity": 10}]}"#;
    assert_eq!(against(expected), Vec::<String>::new());
    // A name that fits two things is asked, and none of them is missing.
    let expected = r#"{"order": "PO-2026-88", "lines": [
        {"item": "FL-A5", "name": "Flyers, matt", "quantity": 1000},
        {"item": "FL-A6", "name": "Flyers A5", "quantity": 1000},
        {"name": "Posters A2", "quantity": 20}, {"name": "Printed handbooks", "quantity": 10}]}"#;
    assert_eq!(
        against(expected),
        ["Line 1, Flyers A5: This can be “Flyers, matt” or “Flyers A5”. Nothing says which one."]
    );
}

/// The invoice with 1000 flyers at 0.45, 20 posters at 12.50 and 10 books at 18.
fn order_of(lines: &str) -> Vec<String> {
    against(&format!(
        r#"{{"order": "PO-2026-88", "lines": [{lines}, {{"name": "Flyers A5", "quantity": 1000}},
            {{"name": "Printed handbooks", "quantity": 10}}]}}"#
    ))
}

#[test]
fn a_thing_with_two_prices_is_compared_at_each_price() {
    let posters = |text: &str| order_of(text).join("\n");
    // 10 at 2.50 and 10 at 12.50 were ordered, and 20 at 12.50 are charged.
    assert_eq!(
        posters(
            r#"{"name": "Posters A2", "quantity": 10, "price": 2.5},
            {"name": "Posters A2", "quantity": 10, "price": 12.5}"#
        ),
        "Line 2, Posters A2: You expected 10 of “Posters A2” at 12.50 EUR, and the invoice has 20 at this price."
    );
    // The same price in two lines of the order is one price.
    assert_eq!(
        posters(
            r#"{"name": "Posters A2", "quantity": 15, "price": 12.5},
            {"name": "Posters A2", "quantity": 5, "price": "12,50"}"#
        ),
        ""
    );
    // Nobody can tell how many were ordered at which price.
    assert_eq!(
        posters(
            r#"{"name": "Posters A2", "quantity": 20, "price": 2.5},
            {"name": "Posters A2", "price": 12.5}"#
        ),
        "Line 2, Posters A2: You expected “Posters A2” at several prices, and nothing says how many at each. Look whether 20 at 12.50 EUR is right."
    );
    // A list of prices without any quantity allows each of them.
    assert_eq!(
        posters(r#"{"name": "Posters A2", "price": 2.5}, {"name": "Posters A2", "price": 12.5}"#),
        ""
    );
}

#[test]
fn an_order_in_another_currency_never_fits() {
    let says = order_of(r#"{"name": "Posters A2", "quantity": 20, "price": "12.50 USD"}"#);
    assert_eq!(
        says,
        ["Line 2, Posters A2: You expected “12.50 USD”, and the invoice is in EUR."]
    );
    let fits = order_of(r#"{"name": "Posters A2", "quantity": 20, "price": "€ 12.50"}"#);
    assert_eq!(fits, Vec::<String>::new());
}

#[test]
fn the_sums_in_a_table_with_lines_are_compared_too() {
    let table = |name: &str, sums: [&str; 3]| {
        against(&format!(
            "Order,Name,Quantity,Price,{name}\n\
            PO-2026-88,Flyers A5,1000,0.45,{}\n\
            PO-2026-88,Posters A2,20,12.50,{}\n\
            PO-2026-88,Printed handbooks,10,18.00,{}\n",
            sums[0], sums[1], sums[2]
        ))
    };
    let nothing = Vec::<String>::new();
    assert_eq!(table("Total with VAT", ["984.86"; 3]), nothing);
    assert_eq!(table("Total with VAT", ["984.86", "", ""]), nothing);
    assert_eq!(
        table("Order total", ["900"; 3]),
        ["Total: You expected 900.00 EUR, and the invoice says 836.25 without VAT and 984.86 with VAT."]
    );
    assert_eq!(
        table("Total with VAT", ["900"; 3]),
        ["Total: You expected 900.00 EUR with VAT, and the invoice says 984.86."]
    );
}

#[test]
fn an_order_that_contradicts_itself_is_a_question() {
    let nothing = Vec::<String>::new();
    let order = |sums: &str| against(&format!(r#"{{"order": "PO-2026-88", {sums}}}"#));
    let twice = |name: &str, sum: &str, other: &str, second: &str| {
        [format!(
            "Total: “{name}” is “{sum}”, and “{other}” is “{second}”. Give only one of them."
        )]
    };
    // The gross amount fits the invoice, and the total of the order does not.
    for sums in [
        r#""gross": 984.86, "orderTotal": 900"#,
        r#""orderTotal": 900, "gross": 984.86"#,
        r#""net": 836.25, "gross": 984.86, "orderTotal": 900"#,
    ] {
        let expected = twice("orderTotal", "900.00", "gross", "984.86");
        assert_eq!(order(sums), expected, "{sums}");
    }
    // It can repeat the sum with VAT or the one without it.
    for sums in [
        r#""gross": 984.86, "orderTotal": 984.86"#,
        r#""gross": 984.86, "orderTotal": 836.25"#,
        r#""net": 836.25, "gross": 984.86, "orderTotal": 836.25"#,
    ] {
        assert_eq!(order(sums), nothing, "{sums}");
    }
    // The rows of the lines say another total than the order itself.
    let table = |head: &str, line: &str| {
        against(&format!(
            "Order,Name,Quantity,Price,Total,Order total\n\
            PO-2026-88,,,,{head},\n\
            PO-2026-88,Flyers A5,1000,0.45,,{line}\n\
            PO-2026-88,Posters A2,20,12.50,,{line}\n\
            PO-2026-88,Printed handbooks,10,18.00,,\n"
        ))
    };
    assert_eq!(
        table("984.86", "900"),
        ["“Total” is “984.86”, and “Order total” is “900”. Give only one of them."]
    );
    assert_eq!(table("984.86", "984.86"), nothing);
    let lines = |head: &str, first: &str, second: &str| {
        order(&format!(
            r#"{head}"lines": [
                {{"name": "Flyers A5", "quantity": 1000, "price": 0.45, "orderTotal": {first}}},
                {{"name": "Posters A2", "quantity": 20, "price": 12.5, "orderTotal": {second}}},
                {{"name": "Printed handbooks", "quantity": 10, "price": 18}}]"#
        ))
    };
    assert_eq!(lines("", "984.86", "984.86"), nothing);
    assert_eq!(
        lines("", "984.86", "900"),
        ["“orderTotal” is there twice: “984.86” and “900”."]
    );
    assert_eq!(
        lines(r#""total": 984.86, "#, "900", "900"),
        ["“total” is “984.86”, and “orderTotal” is “900”. Give only one of them."]
    );
}

#[test]
fn a_total_that_rows_repeat_is_never_the_one_that_fits_the_invoice() {
    // The order is a table with two rows, and the invoice says 836.25 without
    // VAT and 984.86 with it.
    let table = |name: &str, rows: [&str; 2]| {
        let rows = rows.map(|row| format!("PO-2026-88,{row}\n")).concat();
        let all = against(&format!("Order,Name,Quantity,Price,{name}\n{rows}"));
        let is_of_total = |one: &String| !one.starts_with("Line ") && !one.contains("is not on");
        all.into_iter().filter(is_of_total).collect::<Vec<_>>()
    };
    let nothing = Vec::<String>::new();
    // The name says that it is the total of the order. Half of the invoice is
    // not what was ordered.
    for name in ["Order total", "Order amount"] {
        assert_eq!(
            table(name, ["Flyers A5,1000,0.45,418.13", "Posters A2,20,12.50,418.13"]),
            ["Total: You expected 418.13 EUR, and the invoice says 836.25 without VAT and 984.86 with VAT."]
        );
        assert_eq!(
            table(
                name,
                ["Flyers A5,1000,0.45,600", "Posters A2,20,12.50,236.25"]
            ),
            [format!("“{name}” is there twice: “600” and “236.25”.")]
        );
    }
    // One total of 492.43, or one for each row.
    let asks = |sum: &str, both: &str| {
        [format!("Total: “Total with VAT” is {sum} in 2 rows of this order. It can be one total, or one for each row, and then it is {both} together. Look which one is right.")]
    };
    for (sum, both) in [("492.43", "984.86"), ("984.86", "1,969.72")] {
        assert_eq!(
            table(
                "Total with VAT",
                [
                    &format!("Flyers A5,1000,,{sum}"),
                    &format!("Posters A2,20,,{sum}")
                ]
            ),
            asks(sum, both)
        );
    }
    assert_eq!(
        table(
            "Total with VAT",
            ["Flyers A5,1000,0.41,492.43", "Posters A2,20,20.50,492.43"]
        ),
        asks("492.43", "984.86")
    );
    // The prices of the rows can say which one it is.
    assert_eq!(
        table(
            "Total without VAT",
            ["Flyers A5,1000,0.45,836.25", "Posters A2,20,12.50,836.25"]
        ),
        nothing
    );
    assert_eq!(
        table(
            "Total without VAT",
            ["Flyers A5,1000,0.4,400", "Posters A2,20,20,400"]
        ),
        ["Total: You expected 800.00 EUR without VAT, and the invoice says 836.25."]
    );
    // Rows without a price say no more than that.
    assert_eq!(
        against("Order,Name,Gross\nPO-2026-88,Flyers A5,984.86\nPO-2026-88,Posters A2,984.86\n"),
        ["Total: “Gross” is 984.86 in 2 rows of this order. It can be one total, or one for each row, and then it is 1,969.72 together. Look which one is right."]
    );
}

#[test]
fn a_currency_in_its_own_field_belongs_to_its_amount() {
    let usd = |price: &str| {
        order_of(&format!(
            r#"{{"name": "Posters A2", "quantity": 20, {price}}}"#
        ))
    };
    for price in [
        r#""price": 12.5, "currency": "USD""#,
        r#""price": 12.5, "Price currency": "USD""#,
        r#""price": "12.50", "currencyCode": "USD""#,
        r#""price": {"amount": 12.5, "currency": "USD"}"#,
        r#""unitPrice": {"value": 12.5, "currencyCode": "USD"}"#,
        r#""net": 225, "netCurrency": "USD""#,
    ] {
        let says = usd(price).join("\n");
        assert!(
            says.starts_with("Line 2, Posters A2: You expected “")
                && says.ends_with(" USD”, and the invoice is in EUR."),
            "{price}: {says}"
        );
        let own = usd(&price.replace("USD", "eur"));
        assert_eq!(own, Vec::<String>::new(), "{price}");
    }
    assert_eq!(
        usd(r#""price": "€ 12.50", "currency": "USD""#),
        ["What you compare with is not clear. “price” is “€ 12.50”, and “currency” is “USD”. Give only one of them."]
    );
    let total = |text: &str| against(&format!(r#"{{"order": "PO-2026-88", {text}}}"#)).join("\n");
    for text in [
        r#""gross": 984.86, "grossCurrency": "USD""#,
        r#""gross": {"amount": 984.86, "currency": "USD"}"#,
    ] {
        assert_eq!(
            total(text),
            "Currency: You expected “984.86 USD”, and the invoice is in EUR.",
            "{text}"
        );
    }
    let table = "Order,Name,Quantity,Price,Price currency\n\
        PO-2026-88,Flyers A5,1000,0.45,EUR\n\
        PO-2026-88,Posters A2,20,12.50,USD\n\
        PO-2026-88,Printed handbooks,10,18.00,EUR\n";
    assert_eq!(
        against(table),
        ["Line 2, Posters A2: You expected “12.50 USD”, and the invoice is in EUR."]
    );
}

#[test]
fn nobody_guesses_which_order_it_is() {
    let orders = "Order,Supplier,Total with VAT\n\
        PO-1,Molenbos Print BV,984.86\n\
        PO-2,Molenbos Print BV,984.86\n\
        PO-3,Other BV,984.86\n";
    assert_eq!(
        against(orders),
        ["The invoice is for the order “PO-2026-88”. There is no such order in what you compare with."]
    );
    let no_order = changed(
        UBL,
        &[
            ("<cac:OrderReference>", "<!--"),
            ("</cac:OrderReference>", "-->"),
        ],
    );
    let says_of =
        |expected: &str| says(&report(&[("a.xml", &no_order)], expected, None)).join("\n");
    assert_eq!(
        says_of(orders),
        "The invoice names no order. From “Molenbos Print BV” there are PO-1, PO-2. Which one is it for?"
    );
    assert_eq!(
        says_of("Order,Supplier,Gross\nPO-1,Molenbos Print BV,984.86\nPO-3,Other BV,984.86"),
        "The invoice names no order. Is it for “PO-1”, the only one from “Molenbos Print BV”?"
    );
    assert_eq!(
        says_of("Order,Supplier,Gross\nPO-2,Some BV,984.86\nPO-3,Other BV,984.86"),
        "The invoice names no order, and what you compare with has nothing from “Molenbos Print BV”."
    );
    // A table of agreed prices has no orders, and one row for each supplier.
    let agreed = "Supplier,Gross\nMolenbos Print,900\nOther BV,984.86";
    assert_eq!(
        says_of(agreed),
        "Total: You expected 900.00 EUR with VAT, and the invoice says 984.86."
    );
    assert_eq!(
        says_of("Supplier,Gross\nMolenbos Print,900\nMolenbos Print BV,984.86"),
        "What you compare with has 2 entries from “Molenbos Print BV”. Nothing says which one this invoice is for."
    );
}

#[test]
fn a_total_that_can_be_two_things_is_asked() {
    let total = |text: &str| against(&format!(r#"{{"order": "PO-2026-88", {text}}}"#)).join("\n");
    assert_eq!(total(r#""total": 984.86"#), "");
    assert_eq!(total(r#""total": 984.86, "net": 836.25"#), "");
    assert_eq!(
        total(r#""Total": 836.25"#),
        "Total: “Total” is 836.25. That is the invoice without VAT, and with VAT it is 984.86. Call it “net” or “gross” where it comes from, then it is clear."
    );
    assert_eq!(
        total(r#""total": 900"#),
        "Total: You expected 900.00 EUR, and the invoice says 836.25 without VAT and 984.86 with VAT."
    );
    assert_eq!(
        total(r#""net": "836.25 USD""#),
        "Currency: You expected “836.25 USD”, and the invoice is in EUR."
    );
    // `1,250` can be a thousand and more, or a little more than one.
    assert_eq!(
        total(r#""gross": "1,250""#),
        "What you compare with is not clear. “gross”: “1,250” can mean 1250 or 1.25."
    );
}

#[test]
fn what_cannot_be_compared_is_said_first() {
    let wrong = |expected: &str| {
        let task = Task {
            expected,
            ..Task::default()
        };
        check_all([], &task).unwrap_err()
    };
    assert_eq!(
        wrong("nothing"),
        "What you compare with holds no entries. It must be JSON, or a table whose first line has the names of the columns."
    );
    assert!(wrong(r#"[{"colour": "red"}]"#).contains("has no name that Orchevia knows"));
    // Two rows of one order that contradict each other.
    let twice = "Order,Supplier,Gross\nPO-2026-88,Molenbos Print BV,984.86\nPO-2026-88,Molenbos Print BV,900";
    assert_eq!(
        against(twice),
        ["“Gross” is there twice: “984.86” and “900”."]
    );
    let credit = says(&report(&[("c.xml", CREDIT)], ORDER, None));
    assert_eq!(
        credit,
        ["This is a credit note, so it was not compared with what you expected."]
    );
}

const EARLIER: &str = "Supplier,Number,Date,Amount,Account\n\
    Molenbos Print BV,2026-0398,2026-11-02,120.00,BE21 0012 3456 7803\n\
    Other BV,77,2026-11-20,10.00,BE74735009876507\n";

#[test]
fn a_new_bank_account_is_never_passed_over() {
    let beside =
        |xml: &str, table: &str| says(&report(&[("a.xml", xml)], "", Some(table))).join("\n");
    assert_eq!(beside(UBL, EARLIER), "");
    // Nothing to compare with yet.
    assert_eq!(beside(UBL, ""), "");
    let other = changed(UBL, &[("BE21001234567803", "BE74735009876507")]);
    assert_eq!(
        beside(&other, EARLIER),
        "Bank account: The bank account is new. The last invoice (2026-0398) from “Molenbos Print BV” had BE21001234567803, and now it is BE74735009876507. Call the supplier under a number that you already know before you pay."
    );
    // Its own row in the table tells nothing.
    let own = format!("{EARLIER}Molenbos Print BV,2026-0417,2026-12-01,984.86,BE74735009876507\n");
    assert!(beside(&other, &own).contains("is new"));
    // An older account comes back.
    let moved = format!("{EARLIER}Molenbos Print BV,2026-0402,2026-11-09,5,BE74735009876507\n");
    assert_eq!(
        beside(UBL, &moved),
        "Bank account: The money shall go to BE21001234567803. The last invoice (2026-0402) from “Molenbos Print BV” had BE74735009876507, and an older one had this account."
    );
    // Somebody else under the same name.
    let vat = "Supplier,Supplier VAT,Number,Date,Account\nMolenbos Print BV,BE0654321022,1,2026-11-02,BE74735009876507\n";
    let both = beside(UBL, vat);
    assert!(both.contains("had the VAT number BE0654321022, and this one has BE0123456749"));
    assert!(both.contains("The bank account is new"));
    // A table that cannot tell says so.
    let report = report(&[("a.xml", UBL)], "", Some("Supplier,Amount\nA,1\n"));
    assert!(report.notes[0].contains("no column for the supplier or for the bank account"));
}

#[test]
fn invoices_of_one_folder_are_compared_by_their_day() {
    let later = changed(
        UBL,
        &[
            ("<cbc:ID>2026-0417</cbc:ID>", "<cbc:ID>2026-0420</cbc:ID>"),
            ("2026-12-01", "2026-12-05"),
            ("BE21001234567803", "BE74735009876507"),
        ],
    );
    let report = report(&[("b.xml", &later), ("a.xml", UBL)], "", Some(""));
    let findings = &report.all[0].findings;
    assert!(findings[0].says.contains("The last invoice (2026-0417)"));
    assert_eq!(report.all[1].findings, []);
}

#[test]
fn an_account_that_nobody_confirmed_is_new_each_time() {
    let next = |number: &str, day: &str| {
        changed(
            UBL,
            &[
                (
                    "<cbc:ID>2026-0417</cbc:ID>",
                    &format!("<cbc:ID>{number}</cbc:ID>"),
                ),
                ("2026-12-01", day),
                ("BE21001234567803", "BE74735009876507"),
            ],
        )
    };
    let (one, two) = (
        next("2026-0420", "2026-12-05"),
        next("2026-0421", "2026-12-06"),
    );
    let all = report(&[("a.xml", &one), ("b.xml", &two)], "", Some(EARLIER));
    for one in &all.all {
        let says = &one.findings[0].says;
        assert!(says.contains("The bank account is new"), "{says}");
        assert!(says.contains("The last invoice (2026-0398)"), "{says}");
    }
}

#[test]
fn an_account_is_known_only_from_another_invoice_without_a_question_about_it() {
    let with = |number: &str, account: &str| {
        let id = format!("<cbc:ID>{number}</cbc:ID>");
        changed(
            UBL,
            &[
                ("<cbc:ID>2026-0417</cbc:ID>", &id),
                ("BE21001234567803", account),
            ],
        )
    };
    let (own, other) = ("BE21001234567803", "BE74735009876507");
    let of_all = |files: &[&str], expected: &str, before: &str| {
        let files: Vec<(&str, &str)> = files.iter().map(|xml| ("a.xml", *xml)).collect();
        let all = report(&files, expected, Some(before)).all;
        let says = |one: Checked| {
            let of_account = |one: &&Finding| one.place == "Bank account";
            let found = one.findings.iter().find(of_account);
            found.map_or(String::new(), |one| one.says.clone())
        };
        all.into_iter().map(says).collect::<Vec<_>>()
    };
    // The first invoice is there again, with another account. The next one has
    // that account too.
    let table = format!("Supplier,Number,Account\nMolenbos Print BV,1,{own}\n");
    let says = of_all(&[&with("1", other), &with("2", other)], "", &table);
    assert_eq!(
        says[0],
        format!("The bank account is new. The other invoice with the number 1 has {own}, and this one has {other}. Call the supplier under a number that you already know before you pay.")
    );
    assert_eq!(
        says[1],
        format!("The bank account is new. The last invoice (1) from “Molenbos Print BV” had {own}, and now it is {other}. Call the supplier under a number that you already know before you pay.")
    );
    // The same file again is nothing new.
    assert_eq!(of_all(&[&with("1", own)], "", &table), [""]);
    // Two files of one number in the same run.
    let says = of_all(
        &[&with("1", own), &with("1", other), &with("2", other)],
        "",
        "",
    );
    assert_eq!(says[0], "");
    assert!(
        says[1].contains("is new") && says[2].contains("is new"),
        "{says:?}"
    );
    // The table knows the supplier, and no account.
    let table = "Supplier,Number,Account\nMolenbos Print BV,1,\n";
    let says = of_all(&[&with("2", other), &with("3", other)], "", table);
    for one in &says {
        assert_eq!(
            *one,
            format!("The bank account is new. No earlier invoice from “Molenbos Print BV” has one that is known, and this one has {other}. Call the supplier under a number that you already know before you pay.")
        );
    }
    // Not even when it is the same invoice again.
    let says = of_all(&[&with("1", other), &with("2", other)], "", table);
    assert!(says.iter().all(|one| one.contains("is new")), "{says:?}");
    // The order says another account, so nothing is known from this invoice.
    let expected = format!(
        r#"[{{"order": "PO-2026-88", "account": "{own}"}}, {{"order": "PO-2026-89", "net": 836.25}}]"#
    );
    let later = changed(&with("2", other), &[("PO-2026-88", "PO-2026-89")]);
    let says = of_all(&[&with("1", other), &later], &expected, "");
    assert!(says.iter().all(|one| !one.is_empty()), "{says:?}");
}

#[test]
fn a_report_has_the_names_of_the_table() {
    let mut one = report(&[("a.xml", UBL)], "", None);
    one.all[0].source.path = "/mail/a.xml".into();
    let json = one.json().unwrap();
    assert_eq!(
        told(&json),
        Told {
            summary: "Invoice 2026-0417 from Molenbos Print BV, 984.86 EUR: everything fits."
                .into(),
            ..Told::default()
        }
    );
    let json: serde_json::Value = serde_json::from_str(&json).unwrap();
    let invoice = &json["invoices"][0];
    for (name, value) in [
        ("source", "a.xml"),
        ("file", "/mail/a.xml"),
        ("result", "good"),
        ("form", "Peppol BIS Billing 3.0"),
        ("kind", "invoice"),
        ("number", "2026-0417"),
        ("date", "2026-12-01"),
        ("due", "2026-12-31"),
        ("supplier", "Molenbos Print BV"),
        ("supplierVat", "BE0123456749"),
        ("customer", "Atelier Noord BV"),
        ("order", "PO-2026-88"),
        ("currency", "EUR"),
        ("net", "836.25"),
        ("vat", "148.61"),
        ("amount", "984.86"),
        ("toPay", "784.86"),
        ("account", "BE21001234567803"),
        ("reference", "2026-0417"),
        ("problems", ""),
    ] {
        assert_eq!(invoice[name], value, "{name}");
    }
    assert_eq!(invoice["lines"][0]["price"], "45.00");
    assert_eq!(invoice["lines"][0]["per"], "100");
    assert_eq!(invoice["vatRates"][1]["vat"], "10.80");
    assert_eq!(invoice["toCheck"], serde_json::json!([]));
}

#[test]
fn a_report_counts_what_needs_a_look() {
    let wrong = changed(UBL, &[(">984.86<", ">985.86<")]);
    let mut all = report(
        &[
            ("a.xml", UBL),
            ("b.xml", &wrong),
            ("c.xml", "<note/>"),
            ("d.pdf", "%PDF-1.4\n%%EOF"),
        ],
        "",
        None,
    );
    let json = all.json().unwrap();
    let told_of = told(&json);
    assert_eq!(
        told_of.summary,
        "4 files: 1 is good, 1 is wrong, 2 could not be read as e-invoices."
    );
    let json: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(json["invoices"][1]["result"], "wrong");
    assert_eq!(json["invoices"][2]["result"], "unread");
    assert_eq!(json["invoices"][2]["source"], "c.xml");
    assert_eq!(json["invoices"][2]["number"], serde_json::Value::Null);
    assert_eq!(json["invoices"][2]["toCheck"].as_array().unwrap().len(), 1);
    let details = told_of.details;
    assert!(
        details.starts_with(
            "Invoice 2026-0417 from Molenbos Print BV (b.xml)\n- 836.25 without VAT and 148.61 VAT make 984.86, but the invoice says 985.86. (BR-CO-15)\n- "
        ),
        "{details}"
    );
    assert!(details.contains("\n\nc.xml\n- This XML file is not an e-invoice"));
    assert_eq!(told_of.problems, details.matches("\n- ").count());
    let empty = told(&report(&[], "", None).json().unwrap());
    assert_eq!(empty.summary, "There is no e-invoice to read.");
    assert_eq!(told("no JSON"), empty);
}

#[test]
fn a_long_result_stays_whole() {
    let files: Vec<(String, String)> = (0..150)
        .map(|at| {
            (
                format!("{at}.xml"),
                changed(UBL, &[(">984.86<", ">985.86<")]),
            )
        })
        .collect();
    let files: Vec<(&str, &str)> = (files.iter())
        .map(|(name, xml)| (name.as_str(), xml.as_str()))
        .collect();
    let mut all = report(&files, "", None);
    let json = all.json().unwrap();
    assert!(json.chars().count() <= crate::engine::MAX_STREAM_CHARS);
    assert_eq!(all.notes.len(), 1);
    let told = told(&json);
    assert_eq!(told.summary, "150 files: 150 are wrong.");
    assert!(told.problems >= 150);
    assert!(told.details.ends_with("\n…"));
}

// -- New invoices ------------------------------------------------------------------

const NEW: &str = r#"{
  "number": "2027-001", "date": "2027-01-04", "due": "2027-02-03", "order": "PO-9",
  "customer": {"name": "Atelier Noord BV", "vat": "BE 0777.712.346", "peppol": "0208:0777712346",
    "address": {"street": "Kaai 7", "postcode": "2000", "city": "Antwerpen", "country": "be"}},
  "paid": 100, "note": "Thank you & goodbye <3",
  "shipping": 12.5,
  "lines": [
    {"name": "Flyers A5", "item": "FL-A5", "quantity": 1500, "unit": "pieces", "price": 45, "per": 100, "vatRate": 21},
    {"name": "Design", "quantity": 2.5, "unit": "hours", "price": 64.999, "vatRate": "21%", "discount": "10%"}
  ]
}"#;

fn own() -> BTreeMap<String, String> {
    [
        ("supplier", "Molenbos Print BV"),
        ("supplierVat", "BE0123456749"),
        ("supplierCompanyNumber", "0208:0123456749"),
        ("supplierStreet", "Molenbosstraat 12"),
        ("supplierPostcode", "9000"),
        ("supplierCity", "Gent"),
        ("supplierCountry", "BE"),
        ("supplierPeppol", "0208:0123456749"),
        ("account", "BE21 0012 3456 7803"),
        ("currency", "EUR"),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_string(), value.to_string()))
    .collect()
}

fn value(figure: &Option<model::Figure>) -> String {
    figure
        .as_ref()
        .map_or(String::new(), |one| one.text.clone())
}

#[test]
fn a_new_invoice_is_worked_out_and_passes_its_own_check() {
    for (form, called) in [(Form::Peppol, "Peppol BIS Billing 3.0"), (Form::Cii, "CII")] {
        let made = make(form, NEW, &own(), Names::English).unwrap();
        assert_eq!(made.notes, Vec::<String>::new(), "{called}");
        let opened = open(made.xml.as_bytes()).unwrap();
        assert_eq!(opened.form(), called);
        assert_eq!(opened.check(Rules::Auto), []);
        let one = &made.invoice;
        // 1500 × 45 / 100, and 2.5 × 64.999 less a tenth.
        assert_eq!(value(&one.lines[0].net), "675.00");
        assert_eq!(value(&one.lines[1].extras[0].amount), "16.25");
        assert_eq!(value(&one.lines[1].net), "146.25");
        assert_eq!(value(&one.lines[1].price), "64.999");
        let sums = &one.totals;
        assert_eq!(value(&sums.lines), "821.25");
        assert_eq!(value(&sums.charges), "12.50");
        assert_eq!(value(&sums.net), "833.75");
        assert_eq!(value(&sums.vat.first().cloned()), "175.09");
        assert_eq!(value(&sums.gross), "1008.84");
        assert_eq!(value(&sums.paid), "100.00");
        assert_eq!(value(&sums.due), "908.84");
        assert_eq!(one.notes, ["Thank you & goodbye <3"]);
        assert_eq!(one.buyer.vat_id.as_deref(), Some("BE0777712346"));
        assert_eq!(one.accounts(), ["BE21001234567803"]);
        assert_eq!(one.payments[0].reference.as_deref(), Some("2027-001"));
        let unit = |at: usize| {
            one.lines[at]
                .quantity
                .as_ref()
                .unwrap()
                .unit
                .clone()
                .unwrap()
        };
        assert_eq!((unit(0), unit(1)), ("H87".into(), "HUR".into()));
    }
}

#[test]
fn a_table_with_lines_makes_the_same_invoice() {
    let table = "Number;Date;Due;Order;Customer;Customer VAT;Customer Peppol;Customer country;Name;Quantity;Price;VAT\n\
        7;04.01.2027;31.01.2027;PO-9;Atelier Noord BV;BE0777712346;0208:0777712346;BE;Flyers A5;1.500;0,45;21%\n\
        7;04.01.2027;31.01.2027;PO-9;Atelier Noord BV;BE0777712346;0208:0777712346;BE;Book;2;10,00;6%\n";
    let made = make(Form::Peppol, table, &own(), Names::English).unwrap();
    let one = &made.invoice;
    assert_eq!(value(&one.totals.net), "695.00");
    assert_eq!(value(&one.totals.gross), "837.95");
    assert_eq!(one.vat.len(), 2);
    assert_eq!(one.date.as_ref().unwrap().text, "2027-01-04");
    let english = made.xml;
    for names in [
        "N° de facture;Date de facture;Échéance;N° de commande;Client;TVA du client;Client Peppol;Pays du client;Désignation;Quantité;Prix unitaire;TVA",
        "Factuurnummer;Factuurdatum;Vervaldatum;Bestelnummer;Klant;Klant btw;Klant Peppol;Klant land;Omschrijving;Aantal;Prijs;Btw",
        "Rechnungsnummer;Rechnungsdatum;Fällig;Bestellnummer;Kunde;Kunden-USt-IdNr.;Kunde Peppol;Kunde Land;Bezeichnung;Menge;Einzelpreis;MwSt.",
        "N.º de factura;Fecha;Vencimiento;Pedido;Cliente;IVA del cliente;Cliente Peppol;País del cliente;Descripción;Cantidad;Precio unitario;IVA",
    ] {
        let (_, lines) = table.split_once('\n').unwrap();
        let table = format!("{names}\n{lines}");
        let made = make(Form::Peppol, &table, &own(), Names::InEveryLanguage).unwrap();
        assert_eq!(made.xml, english, "{names}");
    }
    // A blank rate is not taken from the line above.
    let blank = changed(table, &[(";6%", ";")]);
    assert_eq!(
        make(Form::Peppol, &blank, &own(), Names::English).unwrap_err(),
        "The invoice was not made:\n- Line 2, Book: The VAT rate is missing. The data can give it as “vatRate”."
    );
    let two = changed(table, &[("\n7;04", "\n8;04")]);
    assert_eq!(
        make(Form::Peppol, &two, &own(), Names::English).unwrap_err(),
        "The data is for 2 invoices, and a step makes one. Let a step repeat this for each of them."
    );
}

#[test]
fn everything_that_is_missing_is_said_at_once() {
    let little = r#"{"lines": [{"name": "Work", "quantity": 1, "price": 10, "vatRate": 21}]}"#;
    let problem = make(Form::Peppol, little, &BTreeMap::new(), Names::English).unwrap_err();
    for name in [
        "number",
        "date",
        "currency",
        "supplier",
        "customer",
        "supplierCountry",
        "customerCountry",
        "supplierPeppol",
        "customerPeppol",
        "supplierVat",
        "order",
    ] {
        let hint = format!("The data can give it as “{name}”.");
        assert!(problem.contains(&hint), "{name}: {problem}");
    }
    let bad = |line: &str| {
        let data = changed(NEW, &[(r#""lines": ["#, &format!(r#""lines": [{line},"#))]);
        make(Form::Peppol, &data, &own(), Names::English).unwrap_err()
    };
    for (line, says) in [
        (
            r#"{"name": "A", "price": 1, "vatRate": 21}"#,
            "Line 1, A: The quantity is missing.",
        ),
        (
            r#"{"name": "A", "quantity": 1, "vatRate": 21}"#,
            "Line 1, A: The price is missing.",
        ),
        (
            r#"{"name": "A", "quantity": 1, "price": 1, "vatRate": 0}"#,
            "The VAT is 0%, and the invoice must say why.",
        ),
        (
            r#"{"name": "A", "quantity": 1, "price": 1, "vatRate": 21, "vatKind": "export"}"#,
            "The VAT rate is 21%, and “vatKind” says that there is no VAT.",
        ),
        (
            r#"{"name": "A", "quantity": 1, "price": 1, "vatRate": 21, "unit": "bunch"}"#,
            "“bunch” is not a unit that Orchevia knows.",
        ),
        (
            r#"{"name": "A", "quantity": "1,250", "price": 1, "vatRate": 21}"#,
            "“quantity”: “1,250” can mean",
        ),
        (
            r#"{"name": "A", "quantity": 2, "price": 10, "vatRate": 21, "net": 25}"#,
            "The data says 25.00, and quantity and price give 20.00.",
        ),
    ] {
        let problem = bad(line);
        assert!(problem.contains(says), "{problem}");
        // And nothing else is.
        assert_eq!(problem.matches("\n- ").count(), 1, "{problem}");
    }
}

#[test]
fn sums_that_do_not_fit_stop_a_new_invoice() {
    let with = |text: &str| {
        let data = changed(
            NEW,
            &[(r#""paid": 100"#, &format!(r#""paid": 100, {text}"#))],
        );
        make(Form::Peppol, &data, &own(), Names::English)
    };
    assert!(
        with(r#""total": 1008.84, "net": 833.75, "vatAmount": 175.09, "toPay": 908.84"#).is_ok()
    );
    assert_eq!(
        with(r#""total": 1000"#).unwrap_err(),
        "The invoice was not made:\n- “total” is 1,000.00 in the data, and the lines give 1,008.84."
    );
    assert!(with(r#""vat": 21"#)
        .unwrap_err()
        .contains("For the rate, call it “vatRate”."));
    // The bank account of the step is not changed by the data.
    assert_eq!(
        with(r#""iban": "BE74735009876507""#).unwrap_err(),
        "The invoice was not made:\n- The data has “BE74735009876507” as “iban”, and this step has “BE21 0012 3456 7803”. Take one of them away."
    );
    let note = with(r#""colour": "red""#).unwrap().notes;
    assert_eq!(
        note,
        ["Not used, because an invoice has no place for it here: “colour”."]
    );
}

#[test]
fn an_amount_in_another_currency_is_never_taken_as_it_is() {
    let with = |old: &str, new: &str| {
        let data = changed(NEW, &[(old, new)]);
        make(Form::Peppol, &data, &own(), Names::English)
    };
    for (old, new, says) in [
        (
            r#""price": 64.999"#,
            r#""price": "50 USD""#,
            "Line 2, Design: “price” is “50 USD”, and the invoice is in EUR.",
        ),
        (
            r#""price": 64.999"#,
            r#""price": 64.999, "net": "146.25 USD""#,
            "Line 2, Design: “net” is “146.25 USD”, and the invoice is in EUR.",
        ),
        (
            r#""price": 64.999"#,
            r#""price": 64.999, "currency": "USD""#,
            "Line 2, Design: “currency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""discount": "10%""#,
            r#""discount": "10 USD""#,
            "Line 2, Design: “discount” is “10 USD”, and the invoice is in EUR.",
        ),
        (
            r#""shipping": 12.5"#,
            r#""shipping": "£12.50""#,
            "“shipping” is “£12.50”, and the invoice is in EUR.",
        ),
        (
            r#""paid": 100"#,
            r#""paid": "100 USD""#,
            "“paid” is “100 USD”, and the invoice is in EUR.",
        ),
        (
            r#""paid": 100"#,
            r#""paid": 100, "total": "1008.84 USD""#,
            "“total” is “1008.84 USD”, and the invoice is in EUR.",
        ),
        // An amount is no quantity and no rate.
        (
            r#""quantity": 2.5"#,
            r#""quantity": "2.5 EUR""#,
            "Line 2, Design: “quantity” is “2.5 EUR”. That is an amount of money.",
        ),
        (
            r#""vatRate": "21%""#,
            r#""vat": "21 EUR""#,
            "Line 2, Design: “vat” is “21 EUR”. That is an amount of money.",
        ),
    ] {
        let problem = with(old, new).unwrap_err();
        assert!(problem.contains(&format!("- {says}")), "{new}: {problem}");
    }
    // The same when it stands in a field of its own.
    for (old, new, says) in [
        (
            r#""shipping": 12.5"#,
            r#""shipping": 12.5, "shippingCurrency": "USD""#,
            "“shippingCurrency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""shipping": 12.5"#,
            r#""freight": {"amount": 12.5, "currency": "USD"}"#,
            "“currency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""shipping": 12.5"#,
            r#""charges": [{"amount": 12.5, "currency": "USD", "reason": "Freight"}]"#,
            "Freight: “currency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""shipping": 12.5"#,
            r#""discounts": [{"amount": 12.5, "amountCurrency": "USD", "reason": "Loyal"}]"#,
            "Loyal: “amountCurrency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""paid": 100"#,
            r#""paid": {"value": 100, "currency": "USD"}"#,
            "“currency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""price": 64.999"#,
            r#""price": {"amount": 64.999, "currency": "USD"}"#,
            "Line 2, Design: “currency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""discount": "10%""#,
            r#""discount": 10, "discountCurrency": "USD""#,
            "Line 2, Design: “discountCurrency” is “USD”, and the invoice is in EUR.",
        ),
        (
            r#""price": 64.999"#,
            r#""price": 64.999, "priceCurrency": "dollars""#,
            "Line 2, Design: “priceCurrency”: “dollars” is not a currency that Orchevia knows.",
        ),
    ] {
        let problem = with(old, new).unwrap_err();
        assert!(problem.contains(&format!("- {says}")), "{new}: {problem}");
        assert_eq!(problem.matches("\n- ").count(), 1, "{problem}");
    }
    // The own currency beside an amount is fine.
    let named = [
        (
            r#""shipping": 12.5"#,
            r#""freight": {"amount": 12.5, "currency": "EUR"}"#,
        ),
        (r#""paid": 100"#, r#""paid": 100, "paidCurrency": "€""#),
        (
            r#""price": 64.999"#,
            r#""price": {"amount": 64.999, "currency": "eur"}"#,
        ),
    ];
    let made = make(Form::Peppol, &changed(NEW, &named), &own(), Names::English).unwrap();
    assert_eq!(value(&made.invoice.totals.gross), "1008.84");
    assert_eq!(made.notes, Vec::<String>::new());
    let named = [
        (r#""shipping": 12.5"#, r#""shipping": "€ 12.50""#),
        (r#""paid": 100"#, r#""paid": "100 EUR""#),
        (
            r#""price": 64.999"#,
            r#""price": 64.999, "currency": "EUR""#,
        ),
    ];
    let made = make(Form::Peppol, &changed(NEW, &named), &own(), Names::English).unwrap();
    assert_eq!(value(&made.invoice.totals.gross), "1008.84");
    assert_eq!(made.notes, Vec::<String>::new());
}

/// Two fields that say something else, in both orders.
#[test]
fn fields_that_contradict_each_other_make_no_invoice() {
    let price = r#""price": 64.999"#;
    let both = |one: &str, two: &str, says: &str| {
        for (a, b) in [(one, two), (two, one)] {
            let new = format!("{a}, {b}");
            let problem = changed(NEW, &[(price, &new)]);
            let problem = make(Form::Peppol, &problem, &own(), Names::English).unwrap_err();
            for part in [says, "Give only one of them."] {
                assert!(problem.contains(part), "{new}: {problem}");
            }
        }
    };
    let usd = r#""currency": "USD""#;
    let eur = r#""currencyCode": "EUR""#;
    both(&format!("{price}, {usd}"), eur, "“currency” is “USD”");
    both(
        &format!(r#"{price}, "priceCurrency": "EUR""#),
        usd,
        "“priceCurrency” is “EUR”, and “currency” is “USD”",
    );
    // Another field says that commas are for the decimals.
    let comma = r#""net": "146,25""#;
    both(
        &format!(r#"{comma}, "price": "1.250""#),
        r#""priceAmount": 1.250"#,
        "“1.250”",
    );
    // The same currency in another writing is no contradiction, and no number is.
    for same in [
        format!(r#"{price}, "currency": "EUR", "currencyCode": "€""#),
        format!(r#"{price}, "priceAmount": 64.9990"#),
        format!(r#"{price}, "priceCurrency": "eur", "currency": "EUR""#),
    ] {
        let made = make(
            Form::Peppol,
            &changed(NEW, &[(price, &same)]),
            &own(),
            Names::English,
        );
        let made = made.map(|made| value(&made.invoice.totals.gross));
        assert_eq!(made.as_deref(), Ok("1008.84"), "{same}");
    }
}

#[test]
fn sums_in_a_table_with_lines_have_to_fit_too() {
    let made = |names: &str, rows: &[&str]| {
        let mut table = format!(
            "Number,Date,Due,Order,Customer,Customer VAT,Customer Peppol,Customer country,Name,Quantity,Price,VAT rate,{names}\n"
        );
        for row in rows {
            table.push_str(&format!("7,2027-01-04,2027-01-31,PO-9,Atelier Noord BV,BE0777712346,0208:0777712346,BE,{row}\n"));
        }
        make(Form::Peppol, &table, &own(), Names::English)
            .map(|made| value(&made.invoice.totals.gross))
    };
    let work = "Work,2,50,21%";
    let one = |names: &str, sums: &str| made(names, &[&format!("{work},{sums}")]);
    assert_eq!(
        one("Gross,ToPay", "999,999").unwrap_err(),
        "The invoice was not made:\n- “Gross” is 999.00 in the data, and the lines give 121.00.\n- “ToPay” is 999.00 in the data, and the lines give 121.00."
    );
    assert_eq!(one("Gross,ToPay", "121,121.00").unwrap(), "121.00");
    assert_eq!(one("VAT amount", "21").unwrap(), "121.00");
    assert!(one("VAT amount", "20").is_err());
    assert!(one("Total without VAT", "99").is_err());
    // What is paid already is no part of what is still to pay.
    assert!(one("Paid,ToPay", "21,121").is_err());
    assert_eq!(one("Paid,ToPay", "21,100").unwrap(), "121.00");
    // Two lines: the sum of all, on each of them or once, or the sum of each.
    let book = "Book,1,10,6%";
    let two = |first: &str, second: &str| {
        made(
            "Gross",
            &[&format!("{work},{first}"), &format!("{book},{second}")],
        )
    };
    for (first, second) in [("131.60", "131.60"), ("131.60", ""), ("121", "10.60")] {
        assert_eq!(two(first, second).unwrap(), "131.60");
    }
    assert_eq!(
        two("121", "11").unwrap_err(),
        "The invoice was not made:\n- “Gross” is 121.00 and 11.00 in the data, and the lines give 131.60."
    );
}

#[test]
fn an_amount_of_vat_is_never_its_rate() {
    let heads = "7;04.01.2027;31.01.2027;PO-9;Atelier Noord BV;BE0777712346;0208:0777712346;BE";
    let made = |columns: &str, lines: &[&str]| {
        let mut table = format!(
            "Number;Date;Due;Order;Customer;Customer VAT;Customer Peppol;Customer country;Name;Quantity;Price;{columns}\n"
        );
        for line in lines {
            table.push_str(&format!("{heads};{line}\n"));
        }
        make(Form::Peppol, &table, &own(), Names::InEveryLanguage)
    };
    for amount in [
        "VAT amount",
        "Montant TVA",
        "Montant de la TVA",
        "BTW-bedrag",
        "MwSt-Betrag",
        "Umsatzsteuerbetrag",
        "Importe IVA",
        "Cuota de IVA",
    ] {
        // Alone, it is no rate of 42%. Which one it is, a person says.
        let problem = made(amount, &["Work;2;100;42"]).unwrap_err();
        assert!(
            problem.contains("The VAT rate is missing."),
            "{amount}: {problem}"
        );
        // Beside the rate, both have to say the same.
        let both = format!("VAT rate;{amount}");
        let one = made(&both, &["Work;2;100;21%;42"]).unwrap();
        assert_eq!(value(&one.invoice.totals.gross), "242.00", "{amount}");
        assert_eq!(one.notes, Vec::<String>::new(), "{amount}");
        let problem = made(&both, &["Work;2;100;21%;40"]).unwrap_err();
        assert!(
            problem.contains(&format!("“{amount}” is 40.00")),
            "{problem}"
        );
    }
    // A name that can be both has no such rate, so it is the amount.
    let problem = made("BTW", &["Work;2;100;42"]).unwrap_err();
    assert!(
        problem.contains("“BTW” is “42”. That looks like an amount of VAT."),
        "{problem}"
    );
    assert!(made("BTW", &["Work;2;100;21"]).is_ok());
}

#[test]
fn a_rate_of_vat_with_a_currency_is_an_amount() {
    let with = |vat: &str| {
        let line = format!(r#""lines": [{{"name": "Work", "quantity": 2, "price": 100, {vat}}},"#);
        // Without shipping, which has no rate of its own.
        let data = changed(
            NEW,
            &[(r#""lines": ["#, &line), (r#""shipping": 12.5,"#, "")],
        );
        make(Form::Peppol, &data, &own(), Names::InEveryLanguage)
    };
    for (vat, shown) in [
        (r#""vat": 10, "vatCurrency": "EUR""#, "“vat” is “10 EUR”."),
        (r#""vat": "10", "vatCurrency": "EUR""#, "“vat” is “10 EUR”."),
        (
            r#""vat": "10%", "vatCurrency": "EUR""#,
            "“vat” is “10% EUR”.",
        ),
        (
            r#""vatRate": 10, "vatRateCurrency": "EUR""#,
            "“vatRate” is “10 EUR”.",
        ),
        (r#""BTW": 10, "BTW valuta": "EUR""#, "“BTW” is “10 EUR”."),
        (
            r#""TVA": 10, "Devise de la TVA": "EUR""#,
            "“TVA” is “10 EUR”.",
        ),
        (
            r#""MwSt": 10, "MwSt-Währung": "EUR""#,
            "“MwSt” is “10 EUR”.",
        ),
        (
            r#""IVA": 10, "Moneda del IVA": "EUR""#,
            "“IVA” is “10 EUR”.",
        ),
    ] {
        assert_eq!(
            with(vat).unwrap_err(),
            format!("The invoice was not made:\n- Line 1, Work: {shown} That looks like an amount of VAT. Call it “vatAmount”, and give the rate as “vatRate”.")
        );
    }
    for vat in [r#""vat": "10 EUR""#, r#""vat": "€ 10""#] {
        let problem = with(vat).unwrap_err();
        assert!(problem.contains("That is an amount of money."), "{problem}");
    }
    // The currency of the whole line, and the one of the amount beside the rate.
    for vat in [
        r#""vat": 10, "currency": "EUR""#,
        r#""vat": 10, "vatAmount": 20, "vatCurrency": "EUR""#,
        r#""vatRate": 10, "vatAmount": 20, "vatAmountCurrency": "EUR""#,
    ] {
        let made = with(vat).unwrap();
        assert_eq!(value(&made.invoice.lines[0].rate), "10", "{vat}");
    }
}

#[test]
fn the_amount_of_vat_of_a_line_in_a_list_is_checked() {
    let with = |vat: &str| {
        let line = format!(
            r#""lines": [{{"name": "Work", "quantity": 2, "price": 100, "vatRate": 21, {vat}}},"#
        );
        let data = changed(NEW, &[(r#""lines": ["#, &line)]);
        make(Form::Peppol, &data, &own(), Names::InEveryLanguage)
    };
    let fine = with(r#""Montant TVA": 42"#).unwrap();
    assert_eq!(fine.notes, Vec::<String>::new());
    assert_eq!(
        with(r#""Montant TVA": 40"#).unwrap_err(),
        "The invoice was not made:\n- Line 1, Work: “Montant TVA” is 40.00 in the data, and the rate gives 42.00."
    );
}

#[test]
fn two_lists_of_lines_that_differ_are_told() {
    let line = |name: &str| {
        format!(r#"[{{"name": "{name}", "quantity": 1, "price": 10, "vatRate": 21}}]"#)
    };
    let with = |more: &str| {
        let data = changed(NEW, &[(r#""lines": ["#, &format!(r#"{more}, "lines": ["#))]);
        make(Form::Peppol, &data, &own(), Names::InEveryLanguage)
    };
    assert_eq!(
        with(&format!(r#""lignes": {}"#, line("Travail"))).unwrap_err(),
        "“lignes” and “lines” are two lists for the same, and they differ. Give only one of them."
    );
    // An empty one beside a filled one, and a number beside a text that only
    // looks the same.
    assert_eq!(
        with(r#""lignes": []"#).unwrap_err(),
        "“lignes” and “lines” are two lists for the same, and they differ. Give only one of them."
    );
    let price = |price: &str| {
        format!(r#"[{{"name": "Work", "quantity": 1, "price": {price}, "vatRate": 21}}]"#)
    };
    let both = |lines: &str, lignes: &str| {
        let data: serde_json::Value = serde_json::from_str(NEW).unwrap();
        let mut data = data.as_object().unwrap().clone();
        data.insert("lines".into(), serde_json::from_str(lines).unwrap());
        data.insert("lignes".into(), serde_json::from_str(lignes).unwrap());
        let data = serde_json::to_string(&data).unwrap();
        make(Form::Peppol, &data, &own(), Names::InEveryLanguage)
    };
    assert!(both("[]", &price("10"))
        .unwrap_err()
        .contains("two lists for the same"));
    assert!(both(&price("1.234"), &price("\"1.234\""))
        .unwrap_err()
        .contains("two lists for the same"));
    assert!(both(&price("10"), &price("\"10\"")).is_ok());
    // An empty list about something else changes nothing.
    let orders = format!(
        r#"{{"warnings": [], "orders": [{{"order": "PO-2026-88", "lines": {}}}]}}"#,
        price("10")
    );
    assert_eq!(
        given::rows(&orders, "lines", Names::English).unwrap().len(),
        1
    );
    assert!(given::rows(&orders, "lines", Names::English).unwrap()[0].has("order"));
    assert!(both(&price("10.50"), &price("10.50")).is_ok());
    // Also English names, and in what an invoice is compared with.
    assert!(with(&format!(r#""items": {}"#, line("Work")))
        .unwrap_err()
        .contains("two lists for the same"));
    let order = format!(
        r#"{{"order": "PO-2026-88", "lines": {}, "regels": {}}}"#,
        line("Flyers A5"),
        line("Posters A2")
    );
    let task = |names: Names| Task {
        expected: &order,
        names,
        ..Task::default()
    };
    let problem = check_all([], &task(Names::InEveryLanguage)).unwrap_err();
    assert!(problem.contains("“lines” and “regels”"), "{problem}");
    // It never read the other one.
    assert!(check_all([], &task(Names::English)).is_ok());
    // The same list under two names is one list.
    let same = format!(
        r#"{{"order": "PO-2026-88", "lines": {}, "regels": {}}}"#,
        line("Flyers A5"),
        line("Flyers A5").replace("\"quantity\"", "\"Aantal\"")
    );
    let task = Task {
        expected: &same,
        names: Names::InEveryLanguage,
        ..Task::default()
    };
    assert!(check_all([], &task).is_ok());
}

#[test]
fn two_lists_that_differ_in_a_number_and_a_text_are_told() {
    let list = |price: &str| format!(r#"[{{"name": "Paper", "quantity": 1, "price": {price}}}]"#);
    let with = |lines: &str, items: &str| {
        let (lines, items) = (list(lines), list(items));
        // The amount of the discount says that its texts have decimal commas.
        let more = format!(r#""discount": "146,25", "vatRate": 21, "items": {items}, "lines": "#);
        let whole = NEW.split_once("\"lines\": [").unwrap().0;
        make(
            Form::Peppol,
            &format!("{whole}{more}{lines}}}"),
            &own(),
            Names::English,
        )
    };
    let is_told = |lines: &str, items: &str| {
        let problem = with(lines, items).err().unwrap_or_default();
        problem.contains("are two lists for the same, and they differ")
    };
    // 1.25 against 1250, whichever comes first.
    assert!(is_told("1.250", r#""1.250""#));
    assert!(is_told(r#""1.250""#, "1.250"));
    assert!(is_told("1.25", "1.26"));
    // One number in two writings is one number.
    for (lines, items) in [
        ("1.250", "1.25"),
        ("1250", r#""1250""#),
        (r#""1.250""#, r#""1.250""#),
    ] {
        assert!(!is_told(lines, items), "{lines} {items}");
    }
    // Also in the charges of a line.
    let deep = |price: &str| {
        let line = format!(
            r#"[{{"name": "Paper", "price": 1, "charges": [{{"reason": "Fee", "amount": {price}}}]}}]"#
        );
        line
    };
    let data = format!(
        r#"{{"order": "7", "total": "146,25", "lines": {}, "items": {}}}"#,
        deep("1.250"),
        deep(r#""1.250""#)
    );
    let task = Task {
        expected: &data,
        ..Task::default()
    };
    let problem = check_all([], &task).unwrap_err();
    assert!(problem.contains("two lists for the same"), "{problem}");
}

#[test]
fn a_cell_with_brackets_is_a_cell() {
    let rows = given::rows("Item,Tags\nA,[]\nB,paid\n", "", Names::English).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].get("tags").unwrap().unwrap().text, "[]");
}

#[test]
fn no_vat_needs_its_reason() {
    let line = |vat: &str| {
        format!(
            r#"{{"number": "1", "date": "2027-01-04", "due": "2027-01-30", "order": "x", "deliveryDate": "2027-01-02",
            "deliveryCountry": "FR", "customer": "Client SARL", "customerVat": "FR32123456789", "customerCountry": "FR",
            "customerPeppol": "9957:FR32123456789",
            "lines": [{{"name": "A", "quantity": 3, "price": "9.99", {vat}}}]}}"#
        )
    };
    for (vat, category, reason) in [
        (r#""vatKind": "reverse charge""#, "AE", Some("VATEX-EU-AE")),
        (
            r#""vatKind": "EU sale", "vat": 0"#,
            "K",
            Some("VATEX-EU-IC"),
        ),
        (r#""vatKind": "export""#, "G", Some("VATEX-EU-G")),
        (r#""vatKind": "zero rate""#, "Z", None),
        (
            r#""vatKind": "exempt", "vatReason": "Medical care""#,
            "E",
            None,
        ),
    ] {
        for form in [Form::Peppol, Form::Cii] {
            let made = make(form, &line(vat), &own(), Names::English).unwrap();
            let part = &made.invoice.vat[0];
            assert_eq!(part.category.as_deref(), Some(category));
            assert_eq!(part.reason_code.as_deref(), reason);
            assert_eq!(value(&made.invoice.totals.gross), "29.97");
        }
    }
    let problem = make(
        Form::Peppol,
        &line(r#""vatKind": "exempt""#),
        &own(),
        Names::English,
    )
    .unwrap_err();
    assert!(problem.contains("as “vatReason”"), "{problem}");
}

#[test]
fn a_new_credit_note_names_its_invoice() {
    let data = changed(
        NEW,
        &[(
            r#""number""#,
            r#""kind": "credit note", "corrects": "2026-0417", "correctsDate": "2026-12-01", "number""#,
        )],
    );
    for form in [Form::Peppol, Form::Cii] {
        let made = make(form, &data, &own(), Names::English).unwrap();
        assert!(made.invoice.is_credit());
        assert_eq!(made.invoice.earlier[0].number.as_deref(), Some("2026-0417"));
        assert_eq!(made.xml.contains("<CreditNote "), form == Form::Peppol);
    }
}

#[test]
fn several_rates_need_one_for_the_shipping() {
    let data = changed(NEW, &[(r#""vatRate": "21%""#, r#""vatRate": 6"#)]);
    let problem = make(Form::Peppol, &data, &own(), Names::English).unwrap_err();
    assert!(
        problem.contains("nothing says which one “Shipping” has"),
        "{problem}"
    );
    let data = changed(
        &data,
        &[(
            r#""shipping": 12.5"#,
            r#""charges": [{"amount": 12.5, "reason": "Shipping", "vatRate": 6}], "discounts": [{"amount": "5%", "reason": "Regular customer", "vatRate": 21}]"#,
        )],
    );
    let made = make(Form::Peppol, &data, &own(), Names::English).unwrap();
    let one = &made.invoice;
    // 5% of 821.25, from the part with 21%.
    assert_eq!(value(&one.totals.allowances), "41.06");
    assert_eq!(value(&one.vat[0].base), "633.94");
    assert_eq!(value(&one.vat[1].base), "158.75");
    assert_eq!(value(&one.totals.net), "792.69");
}

/// Prints new files, to look at them with other programs.
#[test]
#[ignore = "writes files for a person"]
fn write_examples() {
    let folder = std::env::var("EXAMPLES").unwrap();
    let credit = changed(
        NEW,
        &[(
            r#""number""#,
            r#""kind": "credit note", "corrects": "1", "correctsDate": "2026-12-01", "number""#,
        )],
    );
    for (name, form, data) in [
        ("invoice.xml", Form::Peppol, NEW),
        ("credit.xml", Form::Peppol, &credit),
        ("cii.xml", Form::Cii, NEW),
    ] {
        let made = make(form, data, &own(), Names::English).unwrap();
        std::fs::write(std::path::Path::new(&folder).join(name), made.xml).unwrap();
    }
}

#[test]
fn a_file_is_written_as_it_is_read() {
    for sample in [UBL, CREDIT, CII, FACTUR_X] {
        let one = open(sample.as_bytes()).unwrap().invoice;
        let again = open(write::write(&one).as_bytes()).unwrap().invoice;
        assert_eq!(again, one);
    }
}
