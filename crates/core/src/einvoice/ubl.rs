//! An invoice or credit note in UBL 2.1.

use super::model::{
    Account, Address, Contact, Day, Delivery, Earlier, Extra, Figure, Id, Invoice, Line, Party,
    Payment, Period, Syntax, Totals, VatPart,
};
use super::xml::{Element, Space};
use chrono::NaiveDate;

fn day(element: &Element) -> Day {
    let text = element.text.clone();
    // A time zone can stand behind the day.
    let only = text.get(..10).unwrap_or(&text);
    Day {
        value: NaiveDate::parse_from_str(only, "%Y-%m-%d").ok(),
        text,
    }
}

fn day_at(element: &Element, path: &str) -> Option<Day> {
    element.at(path).filter(|one| !one.text.is_empty()).map(day)
}

fn amount(element: &Element) -> Figure {
    Figure::of(&element.text, element.attribute("currencyID"))
}

fn amount_at(element: &Element, path: &str) -> Option<Figure> {
    element.at(path).map(amount)
}

fn quantity_at(element: &Element, path: &str) -> Option<Figure> {
    let one = element.at(path)?;
    Some(Figure::of(&one.text, one.attribute("unitCode")))
}

fn number_at(element: &Element, path: &str) -> Option<Figure> {
    let one = element.at(path)?;
    Some(Figure::of(&one.text, None))
}

fn id(element: &Element, scheme: &str) -> Option<Id> {
    Some(Id {
        text: element.said()?,
        scheme: element.attribute(scheme).map(str::to_string),
    })
}

/// Whether a tax is VAT. Others are not part of the rules.
pub(super) fn is_vat(category: &Element) -> bool {
    let scheme = category.text_at("TaxScheme/ID").unwrap_or_default();
    scheme.eq_ignore_ascii_case("VAT")
}

fn vat_category<'a>(element: &'a Element, name: &'a str) -> Option<&'a Element> {
    element.all(name).find(|one| is_vat(one))
}

fn address(element: &Element) -> Address {
    let lines = ["StreetName", "AdditionalStreetName", "AddressLine/Line"];
    Address {
        lines: lines
            .iter()
            .filter_map(|path| element.text_at(path))
            .collect(),
        city: element.text_at("CityName"),
        postcode: element.text_at("PostalZone"),
        region: element.text_at("CountrySubentity"),
        country: element.text_at("Country/IdentificationCode"),
    }
}

fn period(element: &Element) -> Period {
    Period {
        start: day_at(element, "StartDate"),
        end: day_at(element, "EndDate"),
    }
}

fn party(element: &Element) -> Party {
    let tax = |vat: bool| {
        let mut schemes = element
            .all("PartyTaxScheme")
            .filter(move |one| is_vat(one) == vat);
        schemes.find_map(|one| one.text_at("CompanyID"))
    };
    let trading = element.text_at("PartyName/Name");
    let contact = element.first("Contact");
    let of = |name: &str| contact.and_then(|one| one.text_at(name));
    Party {
        name: element.text_at("PartyLegalEntity/RegistrationName"),
        trading_name: trading,
        ids: element
            .all_at("PartyIdentification/ID")
            .into_iter()
            // This one is for direct debits only.
            .filter(|one| one.attribute("schemeID") != Some("SEPA"))
            .filter_map(|one| id(one, "schemeID"))
            .collect(),
        legal_id: element
            .at("PartyLegalEntity/CompanyID")
            .and_then(|one| id(one, "schemeID")),
        vat_id: tax(true),
        tax_id: tax(false),
        endpoint: element
            .first("EndpointID")
            .and_then(|one| id(one, "schemeID")),
        address: element.first("PostalAddress").map(address),
        contact: Contact {
            name: of("Name"),
            phone: of("Telephone"),
            email: of("ElectronicMail"),
        },
    }
}

fn extra(element: &Element) -> Extra {
    let category = vat_category(element, "TaxCategory");
    Extra {
        is_charge: match element.text_at("ChargeIndicator").as_deref() {
            Some("true" | "1") => Some(true),
            Some("false" | "0") => Some(false),
            _ => None,
        },
        amount: amount_at(element, "Amount"),
        base: amount_at(element, "BaseAmount"),
        percent: number_at(element, "MultiplierFactorNumeric"),
        reason: element.text_at("AllowanceChargeReason"),
        reason_code: element.text_at("AllowanceChargeReasonCode"),
        category: category.and_then(|one| one.text_at("ID")),
        rate: category.and_then(|one| number_at(one, "Percent")),
    }
}

fn vat_part(element: &Element) -> VatPart {
    let category = vat_category(element, "TaxCategory");
    VatPart {
        base: amount_at(element, "TaxableAmount"),
        tax: amount_at(element, "TaxAmount"),
        category: category.and_then(|one| one.text_at("ID")),
        rate: category.and_then(|one| number_at(one, "Percent")),
        reason: category.and_then(|one| one.text_at("TaxExemptionReason")),
        reason_code: category.and_then(|one| one.text_at("TaxExemptionReasonCode")),
    }
}

fn payment(element: &Element) -> Payment {
    let account = |one: &Element| Account {
        id: one.text_at("ID"),
        name: one.text_at("Name"),
        bank: one.text_at("FinancialInstitutionBranch/ID"),
    };
    Payment {
        code: element.text_at("PaymentMeansCode"),
        reference: element.text_at("PaymentID"),
        accounts: element.all("PayeeFinancialAccount").map(account).collect(),
        card: element.text_at("CardAccount/PrimaryAccountNumberID"),
        mandate: element.text_at("PaymentMandate/ID"),
    }
}

fn line(element: &Element, quantity: &str) -> Line {
    let none = Element::empty();
    let item = element.first("Item").unwrap_or(&none);
    let price = element.first("Price").unwrap_or(&none);
    let category = vat_category(item, "ClassifiedTaxCategory");
    Line {
        id: element.text_at("ID"),
        quantity: quantity_at(element, quantity),
        net: amount_at(element, "LineExtensionAmount"),
        order_line: element.text_at("OrderLineReference/LineID"),
        period: element.first("InvoicePeriod").map(period),
        extras: element.all("AllowanceCharge").map(extra).collect(),
        name: item.text_at("Name"),
        description: item.text_at("Description"),
        item_id: item.text_at("SellersItemIdentification/ID"),
        buyer_item_id: item.text_at("BuyersItemIdentification/ID"),
        standard_id: item
            .at("StandardItemIdentification/ID")
            .and_then(|one| id(one, "schemeID")),
        classes: item
            .all_at("CommodityClassification/ItemClassificationCode")
            .into_iter()
            .filter_map(|one| id(one, "listID"))
            .collect(),
        origin: item.text_at("OriginCountry/IdentificationCode"),
        attributes: item
            .all("AdditionalItemProperty")
            .map(|one| (one.text_at("Name"), one.text_at("Value")))
            .collect(),
        price: amount_at(price, "PriceAmount"),
        gross_price: amount_at(price, "AllowanceCharge/BaseAmount"),
        price_discount: amount_at(price, "AllowanceCharge/Amount"),
        price_quantity: quantity_at(price, "BaseQuantity"),
        category: category.and_then(|one| one.text_at("ID")),
        rate: category.and_then(|one| number_at(one, "Percent")),
    }
}

fn totals(root: &Element, currency: Option<&str>, vat_currency: Option<&str>) -> Totals {
    let none = Element::empty();
    let sums = root.first("LegalMonetaryTotal").unwrap_or(&none);
    let taxes: Vec<Figure> = root
        .all_at("TaxTotal/TaxAmount")
        .into_iter()
        .map(amount)
        .collect();
    let is_in = |figure: &&Figure, currency: Option<&str>| figure.unit.as_deref() == currency;
    Totals {
        lines: amount_at(sums, "LineExtensionAmount"),
        allowances: amount_at(sums, "AllowanceTotalAmount"),
        charges: amount_at(sums, "ChargeTotalAmount"),
        net: amount_at(sums, "TaxExclusiveAmount"),
        vat: taxes
            .iter()
            .filter(|one| is_in(one, currency))
            .cloned()
            .collect(),
        vat_accounting: vat_currency.and_then(|_| {
            let mut all = taxes.iter().filter(|one| is_in(one, vat_currency));
            all.next_back().cloned()
        }),
        gross: amount_at(sums, "TaxInclusiveAmount"),
        paid: amount_at(sums, "PrepaidAmount"),
        rounding: amount_at(sums, "PayableRoundingAmount"),
        due: amount_at(sums, "PayableAmount"),
    }
}

pub(super) fn invoice(root: &Element) -> Invoice {
    let is_credit = root.space == Space::UblCredit;
    let (kind, lines, quantity) = if is_credit {
        ("CreditNoteTypeCode", "CreditNoteLine", "CreditedQuantity")
    } else {
        ("InvoiceTypeCode", "InvoiceLine", "InvoicedQuantity")
    };
    let currency = root.text_at("DocumentCurrencyCode");
    let vat_currency = root.text_at("TaxCurrencyCode");
    Invoice {
        syntax: Syntax::Ubl,
        specification: root.text_at("CustomizationID"),
        process: root.text_at("ProfileID"),
        number: root.text_at("ID"),
        date: day_at(root, "IssueDate"),
        due: day_at(root, "DueDate").or_else(|| day_at(root, "PaymentMeans/PaymentDueDate")),
        kind: root.text_at(kind),
        is_credit_document: is_credit,
        tax_point: day_at(root, "TaxPointDate"),
        tax_point_code: root.text_at("InvoicePeriod/DescriptionCode"),
        notes: root.all("Note").filter_map(Element::said).collect(),
        buyer_reference: root.text_at("BuyerReference"),
        order: root.text_at("OrderReference/ID"),
        sales_order: root.text_at("OrderReference/SalesOrderID"),
        contract: root.text_at("ContractDocumentReference/ID"),
        project: root.text_at("ProjectReference/ID"),
        earlier: root
            .all("BillingReference")
            .map(|one| Earlier {
                number: one.text_at("InvoiceDocumentReference/ID"),
                date: day_at(one, "InvoiceDocumentReference/IssueDate"),
            })
            .collect(),
        seller: root
            .at("AccountingSupplierParty/Party")
            .map(party)
            .unwrap_or_default(),
        buyer: root
            .at("AccountingCustomerParty/Party")
            .map(party)
            .unwrap_or_default(),
        payee: root.first("PayeeParty").map(party),
        representative: root.first("TaxRepresentativeParty").map(party),
        delivery: root.first("Delivery").map(|one| Delivery {
            date: day_at(one, "ActualDeliveryDate"),
            address: one.at("DeliveryLocation/Address").map(address),
        }),
        period: root.first("InvoicePeriod").map(period),
        payments: root.all("PaymentMeans").map(payment).collect(),
        terms: root.text_at("PaymentTerms/Note"),
        extras: root.all("AllowanceCharge").map(extra).collect(),
        totals: totals(root, currency.as_deref(), vat_currency.as_deref()),
        vat: root
            .all_at("TaxTotal/TaxSubtotal")
            .into_iter()
            .map(vat_part)
            .collect(),
        lines: root.all(lines).map(|one| line(one, quantity)).collect(),
        documents: root.all("AdditionalDocumentReference").count(),
        currency,
        vat_currency,
    }
}
