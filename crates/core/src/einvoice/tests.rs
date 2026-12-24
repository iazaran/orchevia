//! Every rule with an invented invoice that breaks it. The samples themselves
//! break none.

use super::*;
use crate::values::Decimal;
use flate2::{write::ZlibEncoder, Compression};
use std::io::Write as _;

pub(crate) const UBL: &str = include_str!("samples/ubl-invoice.xml");
pub(crate) const CREDIT: &str = include_str!("samples/ubl-credit-note.xml");
pub(super) const CII: &str = include_str!("samples/cii-invoice.xml");
pub(crate) const FACTUR_X: &str = include_str!("samples/factur-x.xml");

fn read(xml: &str) -> Opened {
    open(xml.as_bytes()).unwrap()
}

/// The sample with changes. Each must be possible, so that a test cannot check
/// nothing.
pub(crate) fn changed(sample: &str, changes: &[(&str, &str)]) -> String {
    changes.iter().fold(sample.to_string(), |text, (from, to)| {
        assert!(text.contains(from), "the sample has no {from}");
        text.replacen(from, to, 1)
    })
}

fn sentences(xml: &str, rules: Rules) -> Vec<String> {
    let found = read(xml).check(rules);
    found.iter().map(Finding::sentence).collect()
}

fn number(text: &str) -> Decimal {
    Decimal::plain(text).unwrap()
}

#[test]
fn the_samples_break_no_rule() {
    for sample in [UBL, CREDIT] {
        assert_eq!(sentences(sample, Rules::Peppol), Vec::<String>::new());
    }
    for sample in [CII, FACTUR_X] {
        assert_eq!(sentences(sample, Rules::Auto), Vec::<String>::new());
    }
}

#[test]
fn a_ubl_invoice_is_read_as_it_was_written() {
    let opened = read(UBL);
    assert_eq!(opened.form(), "Peppol BIS Billing 3.0");
    let one = &opened.invoice;
    assert_eq!(one.number.as_deref(), Some("2026-0417"));
    assert_eq!(
        one.date.as_ref().unwrap().value.unwrap().to_string(),
        "2026-12-01"
    );
    assert_eq!(one.due.as_ref().unwrap().text, "2026-12-31");
    assert_eq!(one.currency.as_deref(), Some("EUR"));
    assert_eq!(one.order.as_deref(), Some("PO-2026-88"));
    assert_eq!(one.buyer_reference.as_deref(), Some("Marketing"));
    assert_eq!(one.seller.name.as_deref(), Some("Molenbos Print BV"));
    assert_eq!(one.seller.trading_name.as_deref(), Some("Molenbos Print"));
    assert_eq!(one.seller.vat_id.as_deref(), Some("BE0123456749"));
    assert_eq!(
        one.seller.endpoint.as_ref().unwrap().to_string(),
        "0208:0123456749"
    );
    assert_eq!(one.buyer.called(), Some("Atelier Noord BV"));
    assert_eq!(one.accounts(), ["BE21001234567803"]);
    assert_eq!(one.payments[0].reference.as_deref(), Some("2026-0417"));
    let totals = &one.totals;
    let is = |figure: &Option<model::Figure>, text: &str| {
        assert_eq!(model::value(figure), Some(number(text)));
    };
    is(&totals.lines, "855.00");
    is(&totals.allowances, "33.75");
    is(&totals.charges, "15.00");
    is(&totals.net, "836.25");
    is(&totals.gross, "984.86");
    is(&totals.paid, "200.00");
    is(&totals.due, "784.86");
    assert_eq!(one.vat_total(), Some(number("148.61")));
    assert_eq!(one.vat.len(), 2);
    assert_eq!(one.lines.len(), 3);
    let line = &one.lines[0];
    assert_eq!(line.name.as_deref(), Some("Flyers A5"));
    assert_eq!(line.item_id.as_deref(), Some("FL-A5"));
    is(&line.quantity, "1000");
    is(&line.price, "45.00");
    is(&line.price_quantity, "100");
    is(&line.rate, "21");
    assert_eq!(line.quantity.as_ref().unwrap().unit.as_deref(), Some("C62"));
    assert!(!one.is_credit());
}

#[test]
fn a_credit_note_says_that_it_is_one() {
    let one = read(CREDIT).invoice;
    assert!(one.is_credit());
    assert_eq!(one.called(), "credit note");
    assert_eq!(one.earlier[0].number.as_deref(), Some("2026-0417"));
    assert_eq!(one.lines[0].name.as_deref(), Some("Posters A2, returned"));
    // CII has one document for both, and the kind tells them apart.
    let cii = changed(CII, &[(">380<", ">381<")]);
    assert!(read(&cii).invoice.is_credit());
}

#[test]
fn a_cii_invoice_has_the_same_shape() {
    let opened = read(CII);
    assert_eq!(opened.form(), "XRechnung");
    let one = &opened.invoice;
    assert_eq!(one.syntax, Syntax::Cii);
    assert_eq!(one.number.as_deref(), Some("R-1093"));
    assert_eq!(
        one.date.as_ref().unwrap().value.unwrap().to_string(),
        "2026-12-03"
    );
    assert_eq!(
        one.due.as_ref().unwrap().value.unwrap().to_string(),
        "2027-01-02"
    );
    assert_eq!(
        one.seller.name.as_deref(),
        Some("Tischlerei Beispielholz GmbH")
    );
    assert_eq!(one.seller.vat_id.as_deref(), Some("DE123456788"));
    assert_eq!(
        one.buyer.address.as_ref().unwrap().city.as_deref(),
        Some("Leipzig")
    );
    assert_eq!(one.order.as_deref(), Some("B-2026-17"));
    assert_eq!(one.accounts(), ["DE23100000001234567890"]);
    assert_eq!(one.payments[0].reference.as_deref(), Some("R-1093"));
    assert_eq!(one.vat_total(), Some(number("174.04")));
    let line = &one.lines[1];
    assert_eq!(line.name.as_deref(), Some("Montage"));
    assert_eq!(model::value(&line.quantity), Some(number("3.5")));
    assert_eq!(line.quantity.as_ref().unwrap().unit.as_deref(), Some("HUR"));
}

type Changes = &'static [(&'static str, &'static str)];

/// Sample, changes, rule, and a part of what is said.
type Case = (&'static str, Changes, &'static str, &'static str);

const COUNTRY: &str = "<cbc:IdentificationCode>BE</cbc:IdentificationCode>";
const SELLER_ADDRESS_END: &str = "<cbc:PostalZone>9000</cbc:PostalZone>\n        <cac:Country>\n          <cbc:IdentificationCode>BE</cbc:IdentificationCode>\n        </cac:Country>";
const BUYER_ADDRESS_END: &str = "<cbc:PostalZone>2000</cbc:PostalZone>\n        <cac:Country>\n          <cbc:IdentificationCode>BE</cbc:IdentificationCode>\n        </cac:Country>";
const DELIVERY: &str = "<cbc:ActualDeliveryDate>2026-11-30</cbc:ActualDeliveryDate>";
const FIRST_ITEM: &str = "<cbc:Name>Flyers A5</cbc:Name>";
const PERIOD_AFTER: &str = "</cbc:BuyerReference>";
const PAYEE_BEFORE: &str = "  <cac:Delivery>";

const EUROPEAN: &[Case] = &[
    (UBL, &[("urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0", "")], "BR-01", "which rules it follows"),
    (UBL, &[(">2026-0417<", "><")], "BR-02", "The invoice has no number"),
    (CREDIT, &[(">CN-2026-009<", "><")], "BR-02", "The credit note has no number"),
    (UBL, &[("<cbc:IssueDate>2026-12-01</cbc:IssueDate>", "")], "BR-03", "has no date"),
    (UBL, &[("<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>", "")], "BR-04", "what kind of invoice"),
    (UBL, &[("<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>", "")], "BR-05", "currency is missing"),
    (UBL, &[("<cbc:RegistrationName>Molenbos Print BV</cbc:RegistrationName>", "")], "BR-06", "Seller: The name is missing"),
    (UBL, &[("<cbc:RegistrationName>Atelier Noord BV</cbc:RegistrationName>", "")], "BR-07", "Buyer: The name is missing"),
    (CII, &[("<ram:PostalTradeAddress>\n          <ram:PostcodeCode>10115", "<ram:Old>\n          <ram:PostcodeCode>10115"), ("<ram:CountryID>DE</ram:CountryID>\n        </ram:PostalTradeAddress>", "<ram:CountryID>DE</ram:CountryID>\n        </ram:Old>")], "BR-08", "Seller: The address is missing"),
    (UBL, &[(SELLER_ADDRESS_END, "")], "BR-09", "Seller: The country is missing"),
    (CII, &[("<ram:PostalTradeAddress>\n          <ram:PostcodeCode>04109</ram:PostcodeCode>\n          <ram:LineOne>Marktplatz 1</ram:LineOne>\n          <ram:CityName>Leipzig</ram:CityName>\n          <ram:CountryID>DE</ram:CountryID>\n        </ram:PostalTradeAddress>", "")], "BR-10", "Buyer: The address is missing"),
    (UBL, &[(BUYER_ADDRESS_END, "")], "BR-11", "Buyer: The country is missing"),
    (UBL, &[("<cbc:LineExtensionAmount currencyID=\"EUR\">855.00</cbc:LineExtensionAmount>", "")], "BR-12", "sum of the lines is missing"),
    (UBL, &[("<cbc:TaxExclusiveAmount currencyID=\"EUR\">836.25</cbc:TaxExclusiveAmount>", "")], "BR-13", "total without VAT is missing"),
    (UBL, &[("<cbc:TaxInclusiveAmount currencyID=\"EUR\">984.86</cbc:TaxInclusiveAmount>", "")], "BR-14", "total with VAT is missing"),
    (UBL, &[("<cbc:PayableAmount currencyID=\"EUR\">784.86</cbc:PayableAmount>", "")], "BR-15", "amount to pay is missing"),
    (CREDIT, &[("<cac:CreditNoteLine>", "<cac:Old>"), ("</cac:CreditNoteLine>", "</cac:Old>")], "BR-16", "has no lines"),
    (UBL, &[(PAYEE_BEFORE, "<cac:PayeeParty><cac:PartyIdentification><cbc:ID>77</cbc:ID></cac:PartyIdentification></cac:PayeeParty><cac:Delivery>")], "BR-17", "the name is missing"),
    (UBL, &[(PAYEE_BEFORE, "<cac:PayeeParty><cac:PartyName><cbc:Name>Molenbos Print</cbc:Name></cac:PartyName></cac:PayeeParty><cac:Delivery>")], "BR-17", "a second time"),
    (UBL, &[(PAYEE_BEFORE, "<cac:TaxRepresentativeParty><cac:PostalAddress><cac:Country><cbc:IdentificationCode>BE</cbc:IdentificationCode></cac:Country></cac:PostalAddress></cac:TaxRepresentativeParty><cac:Delivery>")], "BR-18", "Tax representative: The name is missing"),
    (UBL, &[(PAYEE_BEFORE, "<cac:TaxRepresentativeParty><cac:PartyName><cbc:Name>Kantoor</cbc:Name></cac:PartyName></cac:TaxRepresentativeParty><cac:Delivery>")], "BR-19", "Tax representative: The address is missing"),
    (UBL, &[(PAYEE_BEFORE, "<cac:TaxRepresentativeParty><cac:PartyName><cbc:Name>Kantoor</cbc:Name></cac:PartyName><cac:PostalAddress><cbc:CityName>Gent</cbc:CityName></cac:PostalAddress></cac:TaxRepresentativeParty><cac:Delivery>")], "BR-20", "Tax representative: The country is missing"),
    (UBL, &[(PAYEE_BEFORE, "<cac:TaxRepresentativeParty><cac:PartyName><cbc:Name>Kantoor</cbc:Name></cac:PartyName></cac:TaxRepresentativeParty><cac:Delivery>")], "BR-56", "Tax representative: The VAT number is missing"),
    (UBL, &[("<cac:InvoiceLine>\n    <cbc:ID>1</cbc:ID>", "<cac:InvoiceLine>")], "BR-21", "number of the line"),
    (UBL, &[("<cbc:InvoicedQuantity unitCode=\"C62\">1000</cbc:InvoicedQuantity>", "")], "BR-22", "quantity is missing"),
    (UBL, &[("unitCode=\"C62\">1000<", ">1000<")], "BR-23", "unit of the quantity"),
    (UBL, &[("<cbc:LineExtensionAmount currencyID=\"EUR\">450.00</cbc:LineExtensionAmount>", "")], "BR-24", "amount is missing"),
    (UBL, &[(FIRST_ITEM, "")], "BR-25", "name of the item"),
    (UBL, &[("<cbc:PriceAmount currencyID=\"EUR\">45.00</cbc:PriceAmount>", "")], "BR-26", "price is missing"),
    (UBL, &[(">45.00<", ">-45.00<")], "BR-27", "less than zero"),
    (UBL, &[("<cbc:BaseQuantity unitCode=\"C62\">100</cbc:BaseQuantity>", "<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">-90.00</cbc:Amount><cbc:BaseAmount currencyID=\"EUR\">-45.00</cbc:BaseAmount></cac:AllowanceCharge>")], "BR-28", "before the discount is less than zero"),
    (UBL, &[(PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod><cbc:StartDate>2026-12-02</cbc:StartDate><cbc:EndDate>2026-11-01</cbc:EndDate></cac:InvoicePeriod>")], "BR-29", "ends on 2026-11-01, before it starts on 2026-12-02"),
    (UBL, &[("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:InvoicePeriod><cbc:StartDate>2026-12-02</cbc:StartDate><cbc:EndDate>2026-11-01</cbc:EndDate></cac:InvoicePeriod>")], "BR-30", "The period of the line ends"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">33.75</cbc:Amount>", "")], "BR-31", ": The amount is missing"),
    (CII, &[("<ram:SpecifiedTradePaymentTerms>", "<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>0.00</ram:ActualAmount><ram:Reason>Rabatt</ram:Reason></ram:SpecifiedTradeAllowanceCharge><ram:SpecifiedTradePaymentTerms>")], "BR-32", "which VAT belongs to it"),
    (UBL, &[("<cbc:AllowanceChargeReasonCode>95</cbc:AllowanceChargeReasonCode>", ""), ("<cbc:AllowanceChargeReason>Regular customer</cbc:AllowanceChargeReason>", "")], "BR-33", "The reason is missing"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">15.00</cbc:Amount>", "")], "BR-36", ": The amount is missing"),
    (CII, &[("<ram:SpecifiedTradePaymentTerms>", "<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>true</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>0.00</ram:ActualAmount><ram:Reason>Versand</ram:Reason></ram:SpecifiedTradeAllowanceCharge><ram:SpecifiedTradePaymentTerms>")], "BR-37", "which VAT belongs to it"),
    (UBL, &[("<cbc:AllowanceChargeReasonCode>FC</cbc:AllowanceChargeReasonCode>", ""), ("<cbc:AllowanceChargeReason>Shipping</cbc:AllowanceChargeReason>", "")], "BR-38", "The reason is missing"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount>", "")], "BR-41", "The amount of a discount is missing"),
    (UBL, &[("<cbc:AllowanceChargeReason>Small damage</cbc:AllowanceChargeReason>", "")], "BR-42", "The reason of a discount is missing"),
    (UBL, &[("<cbc:ChargeIndicator>false</cbc:ChargeIndicator>\n      <cbc:AllowanceChargeReason>Small damage</cbc:AllowanceChargeReason>\n      <cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount>", "<cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rush</cbc:AllowanceChargeReason>")], "BR-43", "The amount of an extra charge is missing"),
    (UBL, &[("<cbc:ChargeIndicator>false</cbc:ChargeIndicator>\n      <cbc:AllowanceChargeReason>Small damage</cbc:AllowanceChargeReason>", "<cbc:ChargeIndicator>true</cbc:ChargeIndicator>")], "BR-44", "The reason of an extra charge is missing"),
    (UBL, &[("<cbc:TaxableAmount currencyID=\"EUR\">180.00</cbc:TaxableAmount>", "")], "BR-45", "amount before VAT is missing"),
    (UBL, &[("<cbc:TaxAmount currencyID=\"EUR\">10.80</cbc:TaxAmount>", "")], "BR-46", "VAT amount is missing"),
    (CII, &[("<ram:CategoryCode>S</ram:CategoryCode>\n        <ram:RateApplicablePercent>19</ram:RateApplicablePercent>", "<ram:RateApplicablePercent>19</ram:RateApplicablePercent>")], "BR-47", "VAT category is missing"),
    (CII, &[("<ram:CategoryCode>S</ram:CategoryCode>\n        <ram:RateApplicablePercent>19</ram:RateApplicablePercent>", "<ram:CategoryCode>S</ram:CategoryCode>")], "BR-48", "VAT rate is missing"),
    (UBL, &[("<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>", "")], "BR-49", "how the invoice is paid"),
    (UBL, &[("<cbc:ID>BE21001234567803</cbc:ID>", "")], "BR-50", "number of the account"),
    (UBL, &[("<cac:PayeeFinancialAccount>\n      <cbc:ID>BE21001234567803</cbc:ID>\n      <cbc:Name>Molenbos Print BV</cbc:Name>\n    </cac:PayeeFinancialAccount>", "")], "BR-61", "the account is missing"),
    (UBL, &[("<cac:PayeeFinancialAccount>", "<cac:CardAccount><cbc:PrimaryAccountNumberID>4000000000000002</cbc:PrimaryAccountNumberID></cac:CardAccount><cac:PayeeFinancialAccount>")], "BR-51", "payment card"),
    (UBL, &[("  <cac:Delivery>", "<cac:AdditionalDocumentReference><cbc:DocumentDescription>Timesheet</cbc:DocumentDescription></cac:AdditionalDocumentReference><cac:Delivery>")], "BR-52", "has no number"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxCurrencyCode>SEK</cbc:TaxCurrencyCode><cbc:BuyerReference>")], "BR-53", "in SEK"),
    (UBL, &[("</cac:ClassifiedTaxCategory>", "</cac:ClassifiedTaxCategory><cac:AdditionalItemProperty><cbc:Name>Color</cbc:Name></cac:AdditionalItemProperty>")], "BR-54", "needs a name and a value"),
    (CREDIT, &[(">2026-0417<", "><")], "BR-55", "without its number"),
    (UBL, &[(DELIVERY, "<cac:DeliveryLocation><cac:Address><cbc:CityName>Gent</cbc:CityName></cac:Address></cac:DeliveryLocation>")], "BR-57", "Place of delivery: The country is missing"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">0123456749", "<cbc:EndpointID>0123456749")], "BR-62", "Seller: The electronic address “0123456749” does not say"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">0777712346", "<cbc:EndpointID>0777712346")], "BR-63", "Buyer: The electronic address “0777712346” does not say"),
    (UBL, &[(FIRST_ITEM, "<cbc:Name>Flyers A5</cbc:Name><cac:StandardItemIdentification><cbc:ID>123</cbc:ID></cac:StandardItemIdentification>")], "BR-64", "item number “123”"),
    (UBL, &[(FIRST_ITEM, "<cbc:Name>Flyers A5</cbc:Name><cac:CommodityClassification><cbc:ItemClassificationCode>4911</cbc:ItemClassificationCode></cac:CommodityClassification>")], "BR-65", "class “4911”"),
    // Sums.
    (UBL, &[(">855.00<", ">1855.00<")], "BR-CO-10", "The lines add up to 855.00, but the invoice says 1,855.00."),
    (CREDIT, &[("\"EUR\">125.00</cbc:LineExtensionAmount>\n    <cbc:TaxExclusiveAmount", "\"EUR\">152.00</cbc:LineExtensionAmount>\n    <cbc:TaxExclusiveAmount")], "BR-CO-10", "The lines add up to 125.00, but the invoice says 152.00."),
    (CII, &[("<ram:LineTotalAmount>916.00<", "<ram:LineTotalAmount>961.00<")], "BR-CO-10", "The lines add up to 916.00, but the invoice says 961.00."),
    (UBL, &[("AllowanceTotalAmount currencyID=\"EUR\">33.75", "AllowanceTotalAmount currencyID=\"EUR\">37.35")], "BR-CO-11", "The discounts add up to 33.75, but the invoice says 37.35."),
    (UBL, &[("<cbc:AllowanceTotalAmount currencyID=\"EUR\">33.75</cbc:AllowanceTotalAmount>", "")], "BR-CO-11", "their sum is missing"),
    (UBL, &[("ChargeTotalAmount currencyID=\"EUR\">15.00", "ChargeTotalAmount currencyID=\"EUR\">51.00")], "BR-CO-12", "The extra charges add up to 15.00, but the invoice says 51.00."),
    (UBL, &[(">836.25<", ">863.25<")], "BR-CO-13", "make 836.25 without VAT, but the invoice says 863.25"),
    (UBL, &[(">148.61<", ">149.61<")], "BR-CO-14", "The VAT of all rates makes 148.61, but the invoice says 149.61."),
    (UBL, &[(">984.86<", ">948.86<")], "BR-CO-15", "836.25 without VAT and 148.61 VAT make 984.86, but the invoice says 948.86."),
    (UBL, &[("<cbc:TaxAmount currencyID=\"EUR\">148.61</cbc:TaxAmount>", "")], "BR-CO-15", "The total VAT in EUR is missing."),
    (UBL, &[(">784.86<", ">984.86<")], "BR-CO-16", "makes 784.86, but the invoice asks for 984.86"),
    (CII, &[("<ram:DuePayableAmount>1090.04<", "<ram:DuePayableAmount>1900.04<")], "BR-CO-16", "The total is 1,090.04, but the invoice asks for 1,900.04."),
    (UBL, &[(">137.81<", ">173.81<")], "BR-CO-17", "21% of 656.25 is 137.81, but the invoice says 173.81."),
    (CII, &[("<ram:ApplicableTradeTax>\n        <ram:CalculatedAmount>174.04", "<ram:Old>\n        <ram:CalculatedAmount>174.04"), ("<ram:RateApplicablePercent>19</ram:RateApplicablePercent>\n      </ram:ApplicableTradeTax>", "</ram:Old>")], "BR-CO-18", "which VAT it has"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxPointDate>2026-12-01</cbc:TaxPointDate><cbc:BuyerReference>"), (PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod><cbc:DescriptionCode>35</cbc:DescriptionCode></cac:InvoicePeriod>")], "BR-CO-03", "as a date and as a code"),
    (CII, &[("<ram:CategoryCode>S</ram:CategoryCode>\n          <ram:RateApplicablePercent>19</ram:RateApplicablePercent>", "")], "BR-CO-04", "which VAT belongs to the line"),
    (UBL, &[("<cbc:CompanyID>BE0123456749<", "<cbc:CompanyID>0123456749<")], "BR-CO-09", "does not begin with a country"),
    (UBL, &[(PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod/>")], "BR-CO-19", "neither a start nor an end"),
    (UBL, &[("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:InvoicePeriod/>")], "BR-CO-20", "neither a start nor an end"),
    (CII, &[("<ram:ID schemeID=\"VA\">DE123456788</ram:ID>", "")], "BR-CO-26", "cannot be recognized"),
    // Decimals.
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">33.75", "<cbc:Amount currencyID=\"EUR\">33.755")], "BR-DEC-01", "33.755"),
    (UBL, &[(">675.00<", ">675.001<")], "BR-DEC-02", "675.001"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">15.00", "<cbc:Amount currencyID=\"EUR\">15.001")], "BR-DEC-05", "15.001"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">15.00", "<cbc:BaseAmount currencyID=\"EUR\">15.001</cbc:BaseAmount><cbc:Amount currencyID=\"EUR\">15.00")], "BR-DEC-06", "15.001"),
    (UBL, &[(">855.00<", ">855.001<")], "BR-DEC-09", "855.001"),
    (UBL, &[("AllowanceTotalAmount currencyID=\"EUR\">33.75", "AllowanceTotalAmount currencyID=\"EUR\">33.751")], "BR-DEC-10", "33.751"),
    (UBL, &[("ChargeTotalAmount currencyID=\"EUR\">15.00", "ChargeTotalAmount currencyID=\"EUR\">15.001")], "BR-DEC-11", "15.001"),
    (UBL, &[(">836.25<", ">836.251<")], "BR-DEC-12", "836.251"),
    (UBL, &[(">148.61<", ">148.611<")], "BR-DEC-13", "148.611"),
    (UBL, &[(">984.86<", ">984.861<")], "BR-DEC-14", "984.861"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxCurrencyCode>SEK</cbc:TaxCurrencyCode><cbc:BuyerReference>"), ("  <cac:TaxTotal>", "<cac:TaxTotal><cbc:TaxAmount currencyID=\"SEK\">1700.123</cbc:TaxAmount></cac:TaxTotal><cac:TaxTotal>")], "BR-DEC-15", "1700.123"),
    (UBL, &[(">200.00<", ">200.001<")], "BR-DEC-16", "200.001"),
    (UBL, &[("<cbc:PayableAmount", "<cbc:PayableRoundingAmount currencyID=\"EUR\">0.001</cbc:PayableRoundingAmount><cbc:PayableAmount")], "BR-DEC-17", "0.001"),
    (UBL, &[(">784.86<", ">784.861<")], "BR-DEC-18", "784.861"),
    (UBL, &[(">656.25<", ">656.251<")], "BR-DEC-19", "656.251"),
    (UBL, &[(">137.81<", ">137.811<")], "BR-DEC-20", "137.811"),
    (UBL, &[(">450.00<", ">450.001<")], "BR-DEC-23", "450.001"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">25.00", "<cbc:Amount currencyID=\"EUR\">25.001")], "BR-DEC-24", "25.001"),
    (UBL, &[("<cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount>", "<cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount><cbc:BaseAmount currencyID=\"EUR\">250.001</cbc:BaseAmount>")], "BR-DEC-25", "250.001"),
    (UBL, &[("<cbc:ChargeIndicator>false</cbc:ChargeIndicator>\n      <cbc:AllowanceChargeReason>Small damage</cbc:AllowanceChargeReason>\n      <cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount>", "<cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rush</cbc:AllowanceChargeReason><cbc:Amount currencyID=\"EUR\">25.001</cbc:Amount><cbc:BaseAmount currencyID=\"EUR\">250.00</cbc:BaseAmount>")], "BR-DEC-27", "25.001"),
    (UBL, &[("<cbc:ChargeIndicator>false</cbc:ChargeIndicator>\n      <cbc:AllowanceChargeReason>Small damage</cbc:AllowanceChargeReason>\n      <cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount>", "<cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Rush</cbc:AllowanceChargeReason><cbc:Amount currencyID=\"EUR\">25.00</cbc:Amount><cbc:BaseAmount currencyID=\"EUR\">250.001</cbc:BaseAmount>")], "BR-DEC-28", "250.001"),
    // Codes.
    (UBL, &[(">380<", ">999<")], "BR-CL-01", "“999” is not a kind of invoice"),
    (UBL, &[(">380<", ">381<")], "BR-CL-01", "“381” is not a kind of"),
    (UBL, &[("<cbc:PayableAmount currencyID=\"EUR\"", "<cbc:PayableAmount currencyID=\"EUX\"")], "BR-CL-03", "“EUX” is not a currency"),
    (UBL, &[(">EUR<", ">EURO<")], "BR-CL-04", "“EURO” is not a currency"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxCurrencyCode>KR</cbc:TaxCurrencyCode><cbc:BuyerReference>")], "BR-CL-05", "“KR”"),
    (UBL, &[(PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod><cbc:DescriptionCode>99</cbc:DescriptionCode></cac:InvoicePeriod>")], "BR-CL-06", "“99”"),
    (UBL, &[("      <cac:PostalAddress>", "<cac:PartyIdentification><cbc:ID schemeID=\"0999\">5</cbc:ID></cac:PartyIdentification><cac:PostalAddress>")], "BR-CL-10", "“0999”"),
    (UBL, &[("<cbc:CompanyID schemeID=\"0208\">", "<cbc:CompanyID schemeID=\"0999\">")], "BR-CL-11", "“0999”"),
    (UBL, &[(FIRST_ITEM, "<cbc:Name>Flyers A5</cbc:Name><cac:CommodityClassification><cbc:ItemClassificationCode listID=\"XYZ\">4911</cbc:ItemClassificationCode></cac:CommodityClassification>")], "BR-CL-13", "“XYZ”"),
    (UBL, &[(COUNTRY, "<cbc:IdentificationCode>BX</cbc:IdentificationCode>")], "BR-CL-14", "Seller: “BX” is not the code of a country"),
    (UBL, &[(FIRST_ITEM, "<cbc:Name>Flyers A5</cbc:Name><cac:OriginCountry><cbc:IdentificationCode>Belgium</cbc:IdentificationCode></cac:OriginCountry>")], "BR-CL-15", "“Belgium”"),
    (UBL, &[("<cbc:PaymentMeansCode>30<", "<cbc:PaymentMeansCode>99<")], "BR-CL-16", "“99” is not a way to pay"),
    (UBL, &[("<cac:TaxCategory>\n      <cbc:ID>S<", "<cac:TaxCategory>\n      <cbc:ID>SR<")], "BR-CL-17", "“SR” is not a VAT category"),
    (UBL, &[("<cac:ClassifiedTaxCategory>\n        <cbc:ID>S<", "<cac:ClassifiedTaxCategory>\n        <cbc:ID>SR<")], "BR-CL-18", "“SR” is not a VAT category"),
    (UBL, &[("ReasonCode>95<", "ReasonCode>96<")], "BR-CL-19", "“96”"),
    (UBL, &[("ReasonCode>FC<", "ReasonCode>XX<")], "BR-CL-20", "“XX”"),
    (UBL, &[(FIRST_ITEM, "<cbc:Name>Flyers A5</cbc:Name><cac:StandardItemIdentification><cbc:ID schemeID=\"GTIN\">123</cbc:ID></cac:StandardItemIdentification>")], "BR-CL-21", "“GTIN”"),
    (UBL, &[("<cbc:Percent>6</cbc:Percent>", "<cbc:Percent>6</cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-NONE</cbc:TaxExemptionReasonCode>")], "BR-CL-22", "“VATEX-NONE”"),
    (UBL, &[("unitCode=\"C62\">1000<", "unitCode=\"pcs\">1000<")], "BR-CL-23", "“pcs” is not a unit"),
    (UBL, &[("  <cac:Delivery>", "<cac:AdditionalDocumentReference><cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode=\"text/html\" filename=\"a.html\">AA==</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:Delivery>")], "BR-CL-24", "“text/html”"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">", "<cbc:EndpointID schemeID=\"0999\">")], "BR-CL-25", "“0999”"),
    // Two of what can only be there once.
    (UBL, &[("<cac:PartyLegalEntity>", "<cac:PartyTaxScheme><cbc:CompanyID>BE0777712346</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity>")], "UBL-SR-12", "The seller has 2 VAT numbers"),
    (UBL, &[("<cac:PartyLegalEntity>\n        <cbc:RegistrationName>Atelier", "<cac:PartyTaxScheme><cbc:CompanyID>BE0123456749</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>Atelier")], "UBL-SR-18", "The buyer has 2 VAT numbers"),
    (UBL, &[("  <cac:PaymentTerms>", "<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentID>OTHER</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>BE21001234567803</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>")], "UBL-SR-44", "“OTHER”"),
    (UBL, &[("  <cac:PaymentTerms>", "<cac:PaymentMeans><cbc:PaymentMeansCode>10</cbc:PaymentMeansCode></cac:PaymentMeans><cac:PaymentTerms>")], "UBL-SR-47", "several ways to pay"),
    (UBL, &[("<cbc:PayableAmount currencyID=\"EUR\">784.86</cbc:PayableAmount>", "<cbc:PayableAmount currencyID=\"EUR\">784.86</cbc:PayableAmount><cbc:PayableAmount currencyID=\"EUR\">1.00</cbc:PayableAmount>")], "", "PayableAmount stands 2 times"),
    // What cannot be read is said, never taken for something else.
    (UBL, &[(">784.86<", ">784,86<")], "", "“784,86” is not a number"),
    (UBL, &[(">784.86<", "><")], "", "place for the amount to pay, but nothing in it"),
    (UBL, &[(">2026-12-31<", ">31.12.2026<")], "", "“31.12.2026” is not a day"),
    (CII, &[(">20270102<", ">20271302<")], "", "“20271302” is not a day"),
    (UBL, &[(">2026-12-31<", ">2026-11-30<")], "", "before its own date"),
    (UBL, &[(">BE21001234567803<", ">BE21001234567830<")], "", "check digits do not fit"),
];

const PEPPOL: &[Case] = &[
    (UBL, &[("<cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>", "")], "PEPPOL-EN16931-R001", "ProfileID"),
    (UBL, &[("</cbc:Note>", "</cbc:Note><cbc:Note>Another</cbc:Note>")], "PEPPOL-EN16931-R002", "several notes"),
    (UBL, &[("<cbc:BuyerReference>Marketing</cbc:BuyerReference>", ""), ("<cac:OrderReference>\n    <cbc:ID>PO-2026-88</cbc:ID>\n  </cac:OrderReference>", "")], "PEPPOL-EN16931-R003", "reference of the buyer or the number of the order"),
    (CII, &[], "PEPPOL-EN16931-R004", "Peppol BIS Billing 3.0"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxCurrencyCode>EUR</cbc:TaxCurrencyCode><cbc:BuyerReference>")], "PEPPOL-EN16931-R005", "must be left out"),
    (UBL, &[("billing:01:1.0", "billing:99:1.0")], "PEPPOL-EN16931-R007", "business process of Peppol"),
    (UBL, &[(DELIVERY, "")], "PEPPOL-EN16931-R008", "nothing in them: Delivery"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">0777712346</cbc:EndpointID>", "")], "PEPPOL-EN16931-R010", "Buyer: The Peppol address is missing"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">0123456749</cbc:EndpointID>", "")], "PEPPOL-EN16931-R020", "Seller: The Peppol address is missing"),
    (UBL, &[("Numeric>5<", "Numeric>6<")], "PEPPOL-EN16931-R040", "6% of 675.00 is 40.50, but the invoice says 33.75."),
    (UBL, &[("<cbc:BaseAmount currencyID=\"EUR\">675.00</cbc:BaseAmount>", "")], "PEPPOL-EN16931-R041", "not the amount that it is a part of"),
    (UBL, &[("<cbc:MultiplierFactorNumeric>5</cbc:MultiplierFactorNumeric>", "")], "PEPPOL-EN16931-R042", "not the percentage"),
    (UBL, &[("<cbc:ChargeIndicator>true<", "<cbc:ChargeIndicator>1<")], "PEPPOL-EN16931-R043", "true or false"),
    (UBL, &[("<cbc:BaseQuantity unitCode=\"C62\">100</cbc:BaseQuantity>", "<cbc:BaseQuantity unitCode=\"C62\">100</cbc:BaseQuantity><cac:AllowanceCharge><cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">5.00</cbc:Amount></cac:AllowanceCharge>")], "PEPPOL-EN16931-R044", "only have a discount"),
    (UBL, &[("<cbc:BaseQuantity unitCode=\"C62\">100</cbc:BaseQuantity>", "<cbc:BaseQuantity unitCode=\"C62\">100</cbc:BaseQuantity><cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">5.00</cbc:Amount><cbc:BaseAmount currencyID=\"EUR\">60.00</cbc:BaseAmount></cac:AllowanceCharge>")], "PEPPOL-EN16931-R046", "The price 60.00 less the discount 5.00 is 55.00, but the invoice says 45.00."),
    (UBL, &[("<cbc:PayableAmount currencyID=\"EUR\"", "<cbc:PayableAmount currencyID=\"USD\"")], "PEPPOL-EN16931-R051", "“USD”"),
    (UBL, &[("  <cac:TaxTotal>", "<cac:TaxTotal><cbc:TaxAmount currencyID=\"SEK\">9.00</cbc:TaxAmount><cac:TaxSubtotal/></cac:TaxTotal><cac:TaxTotal>")], "PEPPOL-EN16931-R053", "there are 2"),
    (UBL, &[("  <cac:TaxTotal>", "<cac:TaxTotal><cbc:TaxAmount currencyID=\"SEK\">9.00</cbc:TaxAmount></cac:TaxTotal><cac:TaxTotal>")], "PEPPOL-EN16931-R054", "second currency"),
    (UBL, &[("<cbc:BuyerReference>", "<cbc:TaxCurrencyCode>SEK</cbc:TaxCurrencyCode><cbc:BuyerReference>"), ("  <cac:TaxTotal>", "<cac:TaxTotal><cbc:TaxAmount currencyID=\"SEK\">-1700.12</cbc:TaxAmount></cac:TaxTotal><cac:TaxTotal>")], "PEPPOL-EN16931-R055", "below zero in one currency"),
    (UBL, &[("<cbc:PaymentMeansCode>30<", "<cbc:PaymentMeansCode>59<")], "PEPPOL-EN16931-R061", "mandate"),
    (CREDIT, &[("  <cac:AccountingSupplierParty>", "<cac:AdditionalDocumentReference><cbc:ID>A</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference><cbc:ID>B</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:AdditionalDocumentReference><cac:AccountingSupplierParty>")], "PEPPOL-EN16931-R080", "several projects"),
    (UBL, &[("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:DocumentReference><cbc:ID>A</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode></cac:DocumentReference><cac:DocumentReference><cbc:ID>B</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode></cac:DocumentReference>")], "PEPPOL-EN16931-R100", "several documents"),
    (UBL, &[("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:DocumentReference><cbc:ID>A</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:DocumentReference>")], "PEPPOL-EN16931-R101", "refers to a document"),
    (UBL, &[(PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate></cac:InvoicePeriod>"), ("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:InvoicePeriod><cbc:StartDate>2026-10-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate></cac:InvoicePeriod>")], "PEPPOL-EN16931-R110", "begins on 2026-10-01"),
    (UBL, &[(PERIOD_AFTER, "</cbc:BuyerReference><cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate></cac:InvoicePeriod>"), ("450.00</cbc:LineExtensionAmount>", "450.00</cbc:LineExtensionAmount><cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-12-05</cbc:EndDate></cac:InvoicePeriod>")], "PEPPOL-EN16931-R111", "ends on 2026-12-05"),
    (UBL, &[(">20</cbc:InvoicedQuantity>", ">22</cbc:InvoicedQuantity>")], "PEPPOL-EN16931-R120", "Quantity times price, with its discounts and charges, makes 250.00, but the line says 225.00."),
    (UBL, &[(">100</cbc:BaseQuantity>", ">0</cbc:BaseQuantity>")], "PEPPOL-EN16931-R121", "zero or less"),
    (UBL, &[("<cbc:BaseQuantity unitCode=\"C62\">", "<cbc:BaseQuantity unitCode=\"KGM\">")], "PEPPOL-EN16931-R130", "“C62” and the price is for “KGM”"),
    (UBL, &[(">2026-12-31<", ">2026-12-31+01:00<")], "PEPPOL-EN16931-F001", "only a day"),
    (UBL, &[("<cbc:EndpointID schemeID=\"0208\">0777712346", "<cbc:EndpointID schemeID=\"0203\">0777712346")], "PEPPOL-EN16931-CL008", "“0203”"),
    (UBL, &[(">380<", ">751<")], "PEPPOL-EN16931-P0100", "“751”"),
    (CREDIT, &[(">381<", ">261<")], "PEPPOL-EN16931-P0101", "“261”"),
    (UBL, &[(">380<", ">384<")], "PEPPOL-EN16931-P0112", "“384”"),
    (UBL, &[("<cbc:Percent>6</cbc:Percent>", "<cbc:Percent>6</cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-EU-AE</cbc:TaxExemptionReasonCode>")], "PEPPOL-EN16931-P0107", "category AE"),
    (UBL, &[("</cac:PaymentTerms>", "<cbc:Note>Two</cbc:Note></cac:PaymentTerms>")], "PEPPOL-EN16931-R260", "Note stands 2 times"),
    (CREDIT, &[("</cac:Price>", "</cac:Price><cac:Price><cbc:PriceAmount currencyID=\"EUR\">12.50</cbc:PriceAmount></cac:Price>")], "PEPPOL-EN16931-R177", "Price stands 2 times"),
    // Company numbers with a wrong digit.
    (UBL, &[(">0777712346</cbc:EndpointID>", ">0777712364</cbc:EndpointID>")], "PEPPOL-COMMON-R043", "not a Belgian company number"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0088\">5412345000014</cbc:EndpointID>")], "PEPPOL-COMMON-R040", "not a GLN"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0192\">974760674</cbc:EndpointID>")], "PEPPOL-COMMON-R041", "Norwegian"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0184\">1234567</cbc:EndpointID>")], "PEPPOL-COMMON-R042", "Danish"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0007\">1234567890</cbc:EndpointID>")], "PEPPOL-COMMON-R049", "Swedish"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0151\">12345678901</cbc:EndpointID>")], "PEPPOL-COMMON-R050", "Australian"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0096\">123</cbc:EndpointID>")], "PEPPOL-COMMON-R052", "Danish P number"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0198\">12345678</cbc:EndpointID>")], "PEPPOL-COMMON-R053", "Danish SE number"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0106\">1234567</cbc:EndpointID>")], "PEPPOL-COMMON-R054", "KVK"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0190\">1234567</cbc:EndpointID>")], "PEPPOL-COMMON-R055", "OIN"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"9944\">NL123456789</cbc:EndpointID>")], "PEPPOL-COMMON-R056-1", "Dutch VAT number"),
    (UBL, &[(">BE0777712346<", ">NL123456789<")], "PEPPOL-COMMON-R056-2", "Dutch VAT number"),
    (UBL, &[("schemeID=\"0208\">0777712346</cbc:EndpointID>", "schemeID=\"0217\">12345678</cbc:EndpointID>")], "PEPPOL-COMMON-R057", "KVK place"),
    (UBL, &[(">BE0777712346<", ">LU12345678<")], "PEPPOL-COMMON-R058", "Luxembourg VAT number"),
    (UBL, &[(">BE0777712346<", ">BE0777712364<")], "PEPPOL-COMMON-R062", "Belgian VAT number"),
];

fn all_break(cases: &[Case], rules: Rules) {
    for (sample, changes, rule, says) in cases {
        let found = read(&changed(sample, changes)).check(rules);
        let is_said = found
            .iter()
            .any(|one| one.rule == *rule && one.sentence().contains(says));
        assert!(is_said, "{rule} “{says}” is not among {found:#?}");
    }
}

#[test]
fn each_european_rule_is_noticed_when_it_is_broken() {
    all_break(EUROPEAN, Rules::Auto);
}

#[test]
fn each_peppol_rule_is_noticed_when_it_is_broken() {
    all_break(PEPPOL, Rules::Peppol);
}

/// The sample as one line of 100.00 with one kind of VAT.
fn one_vat(code: &str, rate: &str, tax: &str, more: &str) -> String {
    let gross = number("100").plus(number(tax)).unwrap();
    let start = &UBL[..UBL.find("  <cac:AllowanceCharge>").unwrap()];
    let rate = if rate.is_empty() {
        String::new()
    } else {
        format!("<cbc:Percent>{rate}</cbc:Percent>")
    };
    let scheme = "<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>";
    format!(
        r#"{start}<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">{tax}</cbc:TaxAmount><cac:TaxSubtotal>
<cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">{tax}</cbc:TaxAmount>
<cac:TaxCategory><cbc:ID>{code}</cbc:ID>{rate}{more}{scheme}</cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount>
<cbc:TaxExclusiveAmount currencyID="EUR">100.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">{gross}</cbc:TaxInclusiveAmount>
<cbc:PayableAmount currencyID="EUR">{gross}</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity>
<cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Work</cbc:Name>
<cac:ClassifiedTaxCategory><cbc:ID>{code}</cbc:ID>{rate}{scheme}</cac:ClassifiedTaxCategory></cac:Item>
<cac:Price><cbc:PriceAmount currencyID="EUR">100.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine></Invoice>"#
    )
}

const REASON: &str = "<cbc:TaxExemptionReason>Reverse charge</cbc:TaxExemptionReason>";
const DELIVERED: (&str, &str) = (
    DELIVERY,
    "<cbc:ActualDeliveryDate>2026-11-30</cbc:ActualDeliveryDate><cac:DeliveryLocation><cac:Address><cac:Country><cbc:IdentificationCode>FR</cbc:IdentificationCode></cac:Country></cac:Address></cac:DeliveryLocation>",
);
const SELLER_VAT: (&str, &str) = (
    "<cac:PartyTaxScheme>
        <cbc:CompanyID>BE0123456749</cbc:CompanyID>
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>",
    "",
);
const BUYER_VAT: (&str, &str) = (
    "<cac:PartyTaxScheme>
        <cbc:CompanyID>BE0777712346</cbc:CompanyID>
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>",
    "",
);

/// Every category as it should be, and what each of its rules says.
#[test]
fn every_kind_of_vat_has_its_own_rules() {
    let good: &[(&str, &str, &str, Changes)] = &[
        ("S", "21", "", &[]),
        ("Z", "0", "", &[]),
        ("E", "0", REASON, &[]),
        ("AE", "0", REASON, &[]),
        ("K", "0", REASON, &[DELIVERED]),
        ("G", "0", REASON, &[]),
        ("O", "", REASON, &[SELLER_VAT, BUYER_VAT]),
        ("L", "7", "", &[]),
        ("M", "10", "", &[]),
    ];
    for (code, rate, more, changes) in good {
        let tax = if rate.is_empty() { "0" } else { rate };
        let xml = changed(&one_vat(code, rate, &format!("{tax}.00"), more), changes);
        assert_eq!(sentences(&xml, Rules::Auto), Vec::<String>::new(), "{code}");
        // A second time with its rules broken, one after the other.
        let short = match *code {
            "K" => "IC",
            "L" => "IG",
            "M" => "IP",
            code => code,
        };
        let is_free = matches!(*code, "Z" | "E" | "AE" | "K" | "G" | "O");
        let breaks = |number: &str, more: &[(&str, &str)]| {
            let rule = format!("BR-{short}-{number}");
            let xml = changed(&xml, more);
            let found = read(&xml).check(Rules::Auto);
            assert!(
                found.iter().any(|one| one.rule == rule),
                "{rule}: {found:#?}"
            );
        };
        let scheme = "<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>";
        breaks("01", &[(scheme, "</cac:TaxCategory>")]);
        breaks(
            "08",
            &[(
                "<cbc:TaxableAmount currencyID=\"EUR\">100.00",
                "<cbc:TaxableAmount currencyID=\"EUR\">90.00",
            )],
        );
        if is_free {
            let sum = "</cbc:TaxableAmount><cbc:TaxAmount currencyID=\"EUR\">0.00";
            breaks(
                "09",
                &[(
                    sum,
                    "</cbc:TaxableAmount><cbc:TaxAmount currencyID=\"EUR\">3.00",
                )],
            );
        }
        if more.is_empty() {
            breaks("10", &[(scheme, "<cbc:TaxExemptionReason>None</cbc:TaxExemptionReason><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory>")]);
        } else {
            breaks("10", &[(REASON, "")]);
        }
        let of_line = format!("<cac:ClassifiedTaxCategory><cbc:ID>{code}</cbc:ID>");
        let old = if rate.is_empty() {
            of_line.clone()
        } else {
            format!("{of_line}<cbc:Percent>{rate}</cbc:Percent>")
        };
        let wrong_rate = match *code {
            "S" => "0",
            "L" | "M" => "-1",
            _ => "21",
        };
        let new = format!("{of_line}<cbc:Percent>{wrong_rate}</cbc:Percent>");
        breaks("05", &[(&old, &new)]);
        for (charge, number) in [("false", "06"), ("true", "07")] {
            let extra = format!("<cac:AllowanceCharge><cbc:ChargeIndicator>{charge}</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Why</cbc:AllowanceChargeReason><cbc:Amount currencyID=\"EUR\">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>{code}</cbc:ID><cbc:Percent>{wrong_rate}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge><cac:TaxTotal>");
            breaks(number, &[("<cac:TaxTotal>", &extra)]);
        }
        // Whose VAT numbers are needed, or must not be there.
        if *code == "O" {
            let party = "<cac:PartyLegalEntity>";
            breaks("02", &[(party, &format!("{}{party}", SELLER_VAT.0))]);
        } else {
            breaks("02", &[SELLER_VAT]);
        }
        if *code == "K" {
            breaks("02", &[BUYER_VAT]);
            breaks(
                "11",
                &[(
                    "<cbc:ActualDeliveryDate>2026-11-30</cbc:ActualDeliveryDate>",
                    "",
                )],
            );
            breaks(
                "12",
                &[("<cbc:IdentificationCode>FR</cbc:IdentificationCode>", "")],
            );
        }
    }
}

#[test]
fn some_kinds_of_vat_cannot_stand_beside_others() {
    let xml = one_vat("O", "", "0.00", REASON);
    let extra = |charge: &str| {
        format!("<cac:AllowanceCharge><cbc:ChargeIndicator>{charge}</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Why</cbc:AllowanceChargeReason><cbc:Amount currencyID=\"EUR\">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge><cac:TaxTotal>")
    };
    let has = |changes: &[(&str, &str)], rule: &str| {
        let found = read(&changed(&xml, changes)).check(Rules::Auto);
        assert!(
            found.iter().any(|one| one.rule == rule),
            "{rule}: {found:#?}"
        );
    };
    let second = "<cac:TaxSubtotal><cbc:TaxableAmount currencyID=\"EUR\">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID=\"EUR\">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>";
    has(&[("</cac:TaxTotal>", second)], "BR-O-11");
    has(
        &[(
            "<cac:ClassifiedTaxCategory><cbc:ID>O<",
            "<cac:ClassifiedTaxCategory><cbc:ID>S<",
        )],
        "BR-O-12",
    );
    has(&[("<cac:TaxTotal>", &extra("false"))], "BR-O-13");
    has(&[("<cac:TaxTotal>", &extra("true"))], "BR-O-14");
    let split = one_vat("B", "22", "22.00", "");
    let found = read(&split).check(Rules::Auto);
    assert!(found.iter().any(|one| one.rule == "BR-B-01"), "{found:#?}");
    let mixed = changed(
        &split,
        &[(
            "<cac:ClassifiedTaxCategory><cbc:ID>B<",
            "<cac:ClassifiedTaxCategory><cbc:ID>S<",
        )],
    );
    let found = read(&mixed).check(Rules::Auto);
    assert!(found.iter().any(|one| one.rule == "BR-B-02"), "{found:#?}");
}

/// Rounding is no mistake: the official checks let less than 1 pass for the VAT
/// of a rate, and 0.02 for the sum of a line.
#[test]
fn small_differences_from_rounding_pass() {
    let xml = changed(
        UBL,
        &[
            (">137.81<", ">137.80<"),
            (">148.61<", ">148.60<"),
            (">984.86<", ">984.85<"),
            (">784.86<", ">784.85<"),
        ],
    );
    assert_eq!(sentences(&xml, Rules::Peppol), Vec::<String>::new());
    let rounded = changed(
        UBL,
        &[
            ("<cbc:PayableAmount", "<cbc:PayableRoundingAmount currencyID=\"EUR\">-0.01</cbc:PayableRoundingAmount><cbc:PayableAmount"),
            (">784.86<", ">784.85<"),
        ],
    );
    assert_eq!(sentences(&rounded, Rules::Peppol), Vec::<String>::new());
    // One cent in the total itself is one.
    let off = changed(UBL, &[(">984.86<", ">984.87<")]);
    assert_eq!(
        sentences(&off, Rules::Peppol)[0],
        "836.25 without VAT and 148.61 VAT make 984.86, but the invoice says 984.87. (BR-CO-15)"
    );
}

#[test]
fn a_credit_note_in_an_invoice_can_have_sums_below_zero() {
    let minus = one_vat("S", "21", "21.00", "");
    let mut xml = minus
        .replace(">100.00<", ">-100.00<")
        .replace(">21.00<", ">-21.00<");
    xml = xml
        .replace(">121.00<", ">-121.00<")
        .replace(">1</cbc:InvoicedQuantity>", ">-1</cbc:InvoicedQuantity>");
    xml = xml.replace(
        "<cbc:PriceAmount currencyID=\"EUR\">-100.00",
        "<cbc:PriceAmount currencyID=\"EUR\">100.00",
    );
    assert_eq!(sentences(&xml, Rules::Peppol), Vec::<String>::new());
}

#[test]
fn a_small_form_is_not_blamed_for_what_it_cannot_hold() {
    let small = "urn:factur-x.eu:1p0:minimum";
    let xml = changed(FACTUR_X, &[("urn:cen.eu:en16931:2017", small)]);
    let start = xml.find("<ram:IncludedSupplyChainTradeLineItem>").unwrap();
    let end = xml.find("<ram:ApplicableHeaderTradeAgreement>").unwrap();
    let mut xml = format!("{}{}", &xml[..start], &xml[end..]);
    while let Some(start) = xml.find("<ram:ApplicableTradeTax>") {
        let end = xml.find("</ram:ApplicableTradeTax>").unwrap();
        xml.replace_range(start..end + 25, "");
    }
    let xml = changed(
        &xml,
        &[("<ram:LineTotalAmount>470.60</ram:LineTotalAmount>", "")],
    );
    let opened = read(&xml);
    assert_eq!(opened.form(), "Factur-X MINIMUM");
    let found = opened.check(Rules::Auto);
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].weight, Weight::Look);
    assert!(found[0].says.contains("has no lines"));
    // Its few sums still have to fit.
    let off = changed(
        &xml,
        &[(
            "<ram:GrandTotalAmount>500.69<",
            "<ram:GrandTotalAmount>600.69<",
        )],
    );
    let rules: Vec<String> = read(&off)
        .check(Rules::Auto)
        .into_iter()
        .map(|one| one.rule)
        .collect();
    assert!(rules.contains(&"BR-CO-15".to_string()), "{rules:?}");
}

#[test]
fn a_larger_form_is_looked_at_but_not_called_wrong() {
    let large = "urn:cen.eu:en16931:2017#conformant#urn:factur-x.eu:1p0:extended";
    let xml = changed(
        FACTUR_X,
        &[
            ("urn:cen.eu:en16931:2017", large),
            (
                "<ram:LineTotalAmount>470.60<",
                "<ram:LineTotalAmount>480.60<",
            ),
        ],
    );
    let found = read(&xml).check(Rules::Auto);
    assert!(
        found.iter().all(|one| one.weight == Weight::Look),
        "{found:#?}"
    );
    assert!(found.iter().any(|one| one.rule == "BR-CO-10"));
    let without = changed(&xml, &[("<ram:ID>FA-2026-311</ram:ID>", "")]);
    let found = read(&without).check(Rules::Auto);
    assert_eq!(
        (found[0].rule.as_str(), found[0].weight),
        ("BR-02", Weight::Wrong)
    );
}

// -- Files that are something else, or bad on purpose ------------------------------------

fn refused(bytes: &[u8]) -> String {
    match open(bytes) {
        Err(why) => why,
        Ok(_) => panic!("this was read"),
    }
}

#[test]
fn other_files_are_named_for_what_they_are() {
    assert_eq!(refused(b""), "The file is empty.");
    assert!(refused(b"PK\x03\x04rest").contains("ZIP or an Office file"));
    assert!(refused(b"Dear Sir").contains("This is not an e-invoice"));
    assert!(refused(b"<html><body/></html>").contains("begins with \u{201c}html\u{201d}"));
    let old =
        "<rsm:CrossIndustryDocument xmlns:rsm=\"urn:ferd:CrossIndustryDocument:invoice:1p0\"/>";
    assert!(refused(old.as_bytes()).contains("ZUGFeRD 1"));
    // The right word from another vocabulary is not an invoice.
    assert!(refused(b"<Invoice xmlns=\"urn:something:else\"/>").contains("“Invoice”"));
    assert!(refused(b"<Invoice/>").contains("not an e-invoice"));
}

#[test]
fn xml_that_wants_more_than_to_be_read_is_refused() {
    let body = &UBL[UBL.find("<Invoice").unwrap()..];
    let with = |start: &str| format!("<?xml version=\"1.0\"?>{start}{body}");
    let file = with("<!DOCTYPE Invoice [<!ENTITY x SYSTEM \"file:///etc/passwd\">]>");
    assert!(refused(file.as_bytes()).contains("document type"));
    let bomb = with("<!DOCTYPE lolz [<!ENTITY a \"ha\"><!ENTITY b \"&a;&a;&a;\">]>");
    assert!(refused(bomb.as_bytes()).contains("document type"));
    let unknown = changed(UBL, &[("Thank you for your order.", "&secret;")]);
    assert!(refused(unknown.as_bytes()).contains("damaged"));
    let known = changed(UBL, &[("Atelier Noord BV", "Noord &amp; Zuid &#66;V")]);
    assert_eq!(read(&known).invoice.buyer.called(), Some("Noord & Zuid BV"));
    let packed = changed(UBL, &[("Atelier Noord BV", "<![CDATA[Noord & Zuid]]>")]);
    assert_eq!(read(&packed).invoice.buyer.called(), Some("Noord & Zuid"));
    let deep = format!("{}{}", "<a>".repeat(5_000), "</a>".repeat(5_000));
    assert!(refused(deep.as_bytes()).contains("larger or deeper"));
    let cut = &UBL[..UBL.len() / 2];
    assert!(refused(cut.as_bytes()).contains("not complete"));
}

#[test]
fn an_invoice_is_read_whatever_its_letters_are_written_in() {
    let name = |bytes: &[u8]| open(bytes).unwrap().invoice.seller.name.unwrap();
    let wanted = "Fromagerie des Trois Vallées SARL";
    let latin = changed(
        FACTUR_X,
        &[("encoding=\"UTF-8\"", "encoding=\"ISO-8859-1\"")],
    );
    let (bytes, _, _) = encoding_rs::WINDOWS_1252.encode(&latin);
    assert_eq!(name(&bytes), wanted);
    let utf16: Vec<u8> = [0xFF, 0xFE]
        .into_iter()
        .chain(FACTUR_X.encode_utf16().flat_map(u16::to_le_bytes))
        .collect();
    assert_eq!(name(&utf16), wanted);
    let marked: Vec<u8> = [0xEF, 0xBB, 0xBF]
        .into_iter()
        .chain(FACTUR_X.bytes())
        .collect();
    assert_eq!(name(&marked), wanted);
    let (bytes, _, _) = encoding_rs::WINDOWS_1252.encode(FACTUR_X);
    assert!(refused(&bytes).contains("characters that cannot be read"));
}

#[test]
fn the_envelope_of_the_peppol_network_is_opened() {
    let body = &UBL[UBL.find("<Invoice").unwrap()..];
    let space = "http://www.unece.org/cefact/namespaces/StandardBusinessDocumentHeader";
    let with = |inside: &str| {
        format!("<StandardBusinessDocument xmlns=\"{space}\"><StandardBusinessDocumentHeader/>{inside}</StandardBusinessDocument>")
    };
    assert_eq!(sentences(&with(body), Rules::Peppol), Vec::<String>::new());
    assert!(refused(with("").as_bytes()).contains("without an invoice"));
    assert!(refused(with(&format!("{body}{body}")).as_bytes()).contains("several invoices"));
}

// -- PDF files -----------------------------------------------------------------------------

fn packed(data: &[u8]) -> Vec<u8> {
    let mut out = ZlibEncoder::new(Vec::new(), Compression::default());
    out.write_all(data).unwrap();
    out.finish().unwrap()
}

/// A PDF of one empty page that carries files, as the makers of Factur-X files
/// write it.
pub(crate) fn pdf_with(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut names = String::new();
    for (at, (name, _)) in files.iter().enumerate() {
        names.push_str(&format!("({name}) {} 0 R ", 10 + at * 2));
    }
    pdf.extend(format!("1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [{names}] >> >> >>\nendobj\n").bytes());
    pdf.extend(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
    pdf.extend(b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n");
    for (at, (name, bytes)) in files.iter().enumerate() {
        let (about, file) = (10 + at * 2, 11 + at * 2);
        let data = packed(bytes);
        pdf.extend(format!("{about} 0 obj\n<< /Type /Filespec /F ({name}) /UF ({name}) /AFRelationship /Alternative /EF << /F {file} 0 R /UF {file} 0 R >> >>\nendobj\n").bytes());
        pdf.extend(format!("{file} 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Filter /FlateDecode /Length {} >>\nstream\n", data.len()).bytes());
        pdf.extend(data);
        pdf.extend(b"\nendstream\nendobj\n");
    }
    pdf.extend(b"trailer\n<< /Root 1 0 R /Size 40 >>\nstartxref\n0\n%%EOF\n");
    pdf
}

#[test]
fn the_invoice_in_a_pdf_is_found() {
    let pdf = pdf_with(&[("factur-x.xml", FACTUR_X.as_bytes())]);
    let opened = open(&pdf).unwrap();
    assert_eq!(opened.inside.as_deref(), Some("factur-x.xml"));
    assert_eq!(opened.form(), "Factur-X EN 16931");
    assert_eq!(opened.invoice.number.as_deref(), Some("FA-2026-311"));
    assert_eq!(opened.xml, FACTUR_X);
    assert_eq!(opened.check(Rules::Auto), []);
    // Other files beside it do not matter.
    let pdf = pdf_with(&[
        ("photo.png", b"\x89PNG"),
        ("factur-x.xml", FACTUR_X.as_bytes()),
    ]);
    assert_eq!(
        open(&pdf).unwrap().invoice.number.as_deref(),
        Some("FA-2026-311")
    );
    // A name of its own is no obstacle, what is in the file counts.
    let pdf = pdf_with(&[("rechnung.xml", CII.as_bytes()), ("other.xml", b"<a/>")]);
    assert_eq!(
        open(&pdf).unwrap().invoice.number.as_deref(),
        Some("R-1093")
    );
}

/// Newer files pack their objects, and the length of a file can stand
/// elsewhere. A file in it can be a PDF itself.
#[test]
fn a_packed_pdf_is_read_too() {
    let data = packed(FACTUR_X.as_bytes());
    let inner = pdf_with(&[("factur-x.xml", CII.as_bytes())]);
    let objects = [
        "<< /Type /Catalog /AF [5 0 R 8 0 R] >>",
        "<< /Type /Filespec /F (factur-x.xml) /UF <FEFF0066006100630074007500720 02D0078002E0078006D006C> /EF << /F 6 0 R >> >>",
        "<< /Type /Filespec /F (copy.pdf) /EF << /F 9 0 R >> >>",
    ];
    let (mut heads, mut body) = (String::new(), String::new());
    for (number, object) in [1, 5, 8].iter().zip(objects) {
        heads.push_str(&format!("{number} {} ", body.len()));
        body.push_str(object);
        body.push('\n');
    }
    let pack = packed(format!("{heads}{body}").as_bytes());
    let mut pdf = b"%PDF-1.7\n".to_vec();
    pdf.extend(b"9 0 obj <</Type/EmbeddedFile/Length 12 0 R>>stream\r\n");
    pdf.extend(&inner);
    pdf.extend(format!("\r\nendstream endobj\n12 0 obj {} endobj\n", inner.len()).bytes());
    pdf.extend(b"6 0 obj <</Type/EmbeddedFile/Filter[/FlateDecode]/Length 7 0 R>>stream\r\n");
    pdf.extend(&data);
    pdf.extend(format!("\r\nendstream endobj\n7 0 obj {} endobj\n", data.len()).bytes());
    pdf.extend(
        format!(
            "4 0 obj <</Type/ObjStm/N 3/First {}/Filter/FlateDecode/Length {}>>stream\n",
            heads.len(),
            pack.len()
        )
        .bytes(),
    );
    pdf.extend(&pack);
    pdf.extend(b"\nendstream endobj\n11 0 obj <</Type/XRef/Root 1 0 R/Size 13/W[1 2 1]/Length 0>>stream\n\nendstream endobj\nstartxref\n0\n%%EOF");
    let opened = open(&pdf).unwrap();
    assert_eq!(opened.inside.as_deref(), Some("factur-x.xml"));
    assert_eq!(opened.invoice.number.as_deref(), Some("FA-2026-311"));
}

#[test]
fn a_pdf_without_an_invoice_is_an_ordinary_one() {
    let says = refused(&pdf_with(&[]));
    assert!(says.starts_with("This is an ordinary PDF"), "{says}");
    assert!(says.contains("An AI step can read it."));
    assert!(refused(&pdf_with(&[("notes.txt", b"hello")])).starts_with("This is an ordinary PDF"));
    assert!(refused(b"%PDF-1.4\nnothing").starts_with("This is an ordinary PDF"));
}

#[test]
fn a_pdf_that_cannot_be_trusted_is_refused_with_a_reason() {
    let two = pdf_with(&[
        ("factur-x.xml", FACTUR_X.as_bytes()),
        ("xrechnung.xml", CII.as_bytes()),
    ]);
    let says = refused(&two);
    assert!(
        says.contains("several e-invoices (factur-x.xml, xrechnung.xml)"),
        "{says}"
    );
    // The same one twice is one.
    let same = pdf_with(&[
        ("factur-x.xml", CII.as_bytes()),
        ("xrechnung.xml", CII.as_bytes()),
    ]);
    assert!(open(&same).is_ok());
    let locked = String::from_utf8_lossy(&pdf_with(&[]))
        .replace("/Root 1 0 R", "/Root 1 0 R /Encrypt 9 0 R");
    assert!(refused(locked.as_bytes()).contains("protected"));
    // The invoice is there and damaged: that is not an ordinary PDF.
    let mut broken = pdf_with(&[("factur-x.xml", FACTUR_X.as_bytes())]);
    let at = broken
        .windows(8)
        .position(|part| part == b"\nstream\n")
        .unwrap()
        + 12;
    broken[at..at + 40].fill(b'x');
    let says = refused(&broken);
    assert!(says.contains("“factur-x.xml”, but it is damaged"), "{says}");
}

#[test]
fn a_small_file_that_unpacks_to_a_huge_one_is_stopped() {
    let zeros = vec![b' '; MAX_FILE + 10];
    let bomb = pdf_with(&[("factur-x.xml", &zeros)]);
    assert!(bomb.len() < 100_000);
    assert!(refused(&bomb).contains("more than Orchevia unpacks"));
}

/// Damaged files end with a sentence, never with a crash.
#[test]
fn no_cut_or_changed_file_makes_it_stop() {
    let pdf = pdf_with(&[("factur-x.xml", FACTUR_X.as_bytes())]);
    for file in [UBL.as_bytes(), CII.as_bytes(), &pdf] {
        for at in (0..file.len()).step_by(97) {
            if let Ok(opened) = open(&file[..at]) {
                opened.check(Rules::Peppol);
            }
            let mut other = file.to_vec();
            other[at] = other[at].wrapping_add(13);
            if let Ok(opened) = open(&other) {
                opened.check(Rules::Peppol);
            }
        }
    }
}

#[test]
fn no_code_is_broken_in_two() {
    use codes::*;
    for list in [
        CHARGES,
        EXEMPTIONS,
        ID_SCHEMES,
        ADDRESS_SCHEMES,
        ITEM_LISTS,
        UNITS,
    ] {
        assert!(list
            .split(' ')
            .all(|code| !code.is_empty() && !code.ends_with('-')));
    }
    assert!(known(EXEMPTIONS, "VATEX-EU-132-1J"));
    assert!(EXEMPTIONS.split(' ').all(|code| code.starts_with("VATEX-")));
}
