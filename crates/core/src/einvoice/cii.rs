//! An invoice in CII, the XML that Factur-X, ZUGFeRD and many XRechnung files
//! hold.

use super::model::{
    Account, Address, Contact, Day, Delivery, Earlier, Extra, Figure, Id, Invoice, Line, Party,
    Payment, Period, Syntax, Totals, VatPart,
};
use super::xml::Element;
use chrono::NaiveDate;

/// A day such as `20261224`. 102 is the only form that the rules allow.
fn day(element: &Element) -> Option<Day> {
    let inner = element
        .first("DateTimeString")
        .or_else(|| element.first("DateString"))?;
    let text = inner.said()?;
    let is_known = matches!(inner.attribute("format"), Some("102") | None) && text.len() == 8;
    let value = NaiveDate::parse_from_str(&text, "%Y%m%d").ok();
    Some(Day {
        value: value.filter(|_| is_known),
        text,
    })
}

fn day_at(element: &Element, path: &str) -> Option<Day> {
    element.at(path).and_then(day)
}

fn amount_at(element: &Element, path: &str) -> Option<Figure> {
    element.at(path).map(amount)
}

fn amount(element: &Element) -> Figure {
    Figure::of(&element.text, element.attribute("currencyID"))
}

fn quantity_at(element: &Element, path: &str) -> Option<Figure> {
    let one = element.at(path)?;
    Some(Figure::of(&one.text, one.attribute("unitCode")))
}

fn id(element: &Element, scheme: &str) -> Option<Id> {
    Some(Id {
        text: element.said()?,
        scheme: element.attribute(scheme).map(str::to_string),
    })
}

/// Whether a tax is VAT. Others are not part of the rules.
fn is_vat(tax: &Element) -> bool {
    let kind = tax.text_at("TypeCode").unwrap_or_default();
    kind.eq_ignore_ascii_case("VAT")
}

fn vat_of<'a>(element: &'a Element, name: &'a str) -> Option<&'a Element> {
    element.all(name).find(|one| is_vat(one))
}

fn address(element: &Element) -> Address {
    Address {
        lines: ["LineOne", "LineTwo", "LineThree"]
            .iter()
            .filter_map(|path| element.text_at(path))
            .collect(),
        city: element.text_at("CityName"),
        postcode: element.text_at("PostcodeCode"),
        region: element.text_at("CountrySubDivisionName"),
        country: element.text_at("CountryID"),
    }
}

fn period(element: &Element) -> Period {
    Period {
        start: day_at(element, "StartDateTime"),
        end: day_at(element, "EndDateTime"),
    }
}

fn party(element: &Element) -> Party {
    let tax = |scheme: &str| {
        let all = element.all_at("SpecifiedTaxRegistration/ID");
        let mut all = all.into_iter();
        all.find(|one| one.attribute("schemeID") == Some(scheme))
            .and_then(Element::said)
    };
    let none = Element::empty();
    let contact = element.first("DefinedTradeContact").unwrap_or(&none);
    Party {
        name: element.text_at("Name"),
        trading_name: element.text_at("SpecifiedLegalOrganization/TradingBusinessName"),
        ids: (element.all("ID").chain(element.all("GlobalID")))
            .filter_map(|one| id(one, "schemeID"))
            .collect(),
        legal_id: element
            .at("SpecifiedLegalOrganization/ID")
            .and_then(|one| id(one, "schemeID")),
        vat_id: tax("VA"),
        tax_id: tax("FC"),
        endpoint: element
            .at("URIUniversalCommunication/URIID")
            .and_then(|one| id(one, "schemeID")),
        address: element.first("PostalTradeAddress").map(address),
        contact: Contact {
            name: contact
                .text_at("PersonName")
                .or_else(|| contact.text_at("DepartmentName")),
            phone: contact.text_at("TelephoneUniversalCommunication/CompleteNumber"),
            email: contact.text_at("EmailURIUniversalCommunication/URIID"),
        },
    }
}

fn is_charge(element: &Element) -> Option<bool> {
    match element.text_at("ChargeIndicator/Indicator").as_deref() {
        Some("true" | "1") => Some(true),
        Some("false" | "0") => Some(false),
        _ => None,
    }
}

fn extra(element: &Element) -> Extra {
    let category = vat_of(element, "CategoryTradeTax");
    Extra {
        is_charge: is_charge(element),
        amount: amount_at(element, "ActualAmount"),
        base: amount_at(element, "BasisAmount"),
        percent: amount_at(element, "CalculationPercent"),
        reason: element.text_at("Reason"),
        reason_code: element.text_at("ReasonCode"),
        category: category.and_then(|one| one.text_at("CategoryCode")),
        rate: category.and_then(|one| amount_at(one, "RateApplicablePercent")),
    }
}

fn vat_part(element: &Element) -> VatPart {
    VatPart {
        base: amount_at(element, "BasisAmount"),
        tax: amount_at(element, "CalculatedAmount"),
        category: element.text_at("CategoryCode").filter(|_| is_vat(element)),
        rate: amount_at(element, "RateApplicablePercent"),
        reason: element.text_at("ExemptionReason"),
        reason_code: element.text_at("ExemptionReasonCode"),
    }
}

fn payment(element: &Element, reference: Option<&String>, mandate: Option<&String>) -> Payment {
    let account = |one: &Element| Account {
        id: (one.text_at("IBANID")).or_else(|| one.text_at("ProprietaryID")),
        name: one.text_at("AccountName"),
        bank: element.text_at("PayeeSpecifiedCreditorFinancialInstitution/BICID"),
    };
    Payment {
        code: element.text_at("TypeCode"),
        reference: reference.cloned(),
        accounts: element
            .all("PayeePartyCreditorFinancialAccount")
            .map(account)
            .collect(),
        card: element.text_at("ApplicableTradeSettlementFinancialCard/ID"),
        mandate: mandate.cloned(),
    }
}

fn line(element: &Element) -> Line {
    let none = Element::empty();
    let of = |name: &str| element.first(name).unwrap_or(&none);
    let product = of("SpecifiedTradeProduct");
    let agreement = of("SpecifiedLineTradeAgreement");
    let settlement = of("SpecifiedLineTradeSettlement");
    let gross = agreement
        .first("GrossPriceProductTradePrice")
        .unwrap_or(&none);
    let tax = vat_of(settlement, "ApplicableTradeTax");
    Line {
        id: element.text_at("AssociatedDocumentLineDocument/LineID"),
        quantity: quantity_at(element, "SpecifiedLineTradeDelivery/BilledQuantity"),
        net: amount_at(
            settlement,
            "SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount",
        ),
        order_line: agreement.text_at("BuyerOrderReferencedDocument/LineID"),
        period: settlement.first("BillingSpecifiedPeriod").map(period),
        extras: settlement
            .all("SpecifiedTradeAllowanceCharge")
            .map(extra)
            .collect(),
        name: product.text_at("Name"),
        description: product.text_at("Description"),
        item_id: product.text_at("SellerAssignedID"),
        buyer_item_id: product.text_at("BuyerAssignedID"),
        standard_id: product
            .first("GlobalID")
            .and_then(|one| id(one, "schemeID")),
        classes: product
            .all_at("DesignatedProductClassification/ClassCode")
            .into_iter()
            .filter_map(|one| id(one, "listID"))
            .collect(),
        origin: product.text_at("OriginTradeCountry/ID"),
        attributes: product
            .all("ApplicableProductCharacteristic")
            .map(|one| (one.text_at("Description"), one.text_at("Value")))
            .collect(),
        price: amount_at(agreement, "NetPriceProductTradePrice/ChargeAmount"),
        gross_price: amount_at(gross, "ChargeAmount"),
        price_discount: amount_at(gross, "AppliedTradeAllowanceCharge/ActualAmount"),
        price_quantity: quantity_at(agreement, "NetPriceProductTradePrice/BasisQuantity")
            .or_else(|| quantity_at(gross, "BasisQuantity")),
        category: tax.and_then(|one| one.text_at("CategoryCode")),
        rate: tax.and_then(|one| amount_at(one, "RateApplicablePercent")),
    }
}

fn totals(settlement: &Element, currency: Option<&str>, vat_currency: Option<&str>) -> Totals {
    let none = Element::empty();
    let sums = settlement
        .first("SpecifiedTradeSettlementHeaderMonetarySummation")
        .unwrap_or(&none);
    let taxes: Vec<Figure> = sums.all("TaxTotalAmount").map(amount).collect();
    let is_in = |figure: &&Figure, currency: Option<&str>| figure.unit.as_deref() == currency;
    Totals {
        lines: amount_at(sums, "LineTotalAmount"),
        allowances: amount_at(sums, "AllowanceTotalAmount"),
        charges: amount_at(sums, "ChargeTotalAmount"),
        net: amount_at(sums, "TaxBasisTotalAmount"),
        vat: taxes
            .iter()
            .filter(|one| is_in(one, currency))
            .cloned()
            .collect(),
        vat_accounting: vat_currency.and_then(|_| {
            let mut all = taxes.iter().filter(|one| is_in(one, vat_currency));
            all.next_back().cloned()
        }),
        gross: amount_at(sums, "GrandTotalAmount"),
        paid: amount_at(sums, "TotalPrepaidAmount"),
        rounding: amount_at(sums, "RoundingAmount"),
        due: amount_at(sums, "DuePayableAmount"),
    }
}

pub(super) fn invoice(root: &Element) -> Invoice {
    let none = Element::empty();
    let head = root.first("ExchangedDocument").unwrap_or(&none);
    let deal = root.first("SupplyChainTradeTransaction").unwrap_or(&none);
    let of = |name: &str| deal.first(name).unwrap_or(&none);
    let agreement = of("ApplicableHeaderTradeAgreement");
    let delivery = of("ApplicableHeaderTradeDelivery");
    let settlement = of("ApplicableHeaderTradeSettlement");
    let currency = settlement.text_at("InvoiceCurrencyCode");
    let vat_currency = settlement.text_at("TaxCurrencyCode");
    let reference = settlement.text_at("PaymentReference");
    let mandate = settlement.text_at("SpecifiedTradePaymentTerms/DirectDebitMandateID");
    let ship_to = delivery.first("ShipToTradeParty");
    let delivered = day_at(
        delivery,
        "ActualDeliverySupplyChainEvent/OccurrenceDateTime",
    );
    Invoice {
        syntax: Syntax::Cii,
        specification: root
            .text_at("ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID"),
        process: root.text_at(
            "ExchangedDocumentContext/BusinessProcessSpecifiedDocumentContextParameter/ID",
        ),
        number: head.text_at("ID"),
        date: day_at(head, "IssueDateTime"),
        due: (settlement.all_at("SpecifiedTradePaymentTerms/DueDateDateTime"))
            .into_iter()
            .find_map(day),
        kind: head.text_at("TypeCode"),
        is_credit_document: false,
        tax_point: (settlement.all_at("ApplicableTradeTax/TaxPointDate"))
            .into_iter()
            .find_map(day),
        tax_point_code: (settlement.all_at("ApplicableTradeTax/DueDateTypeCode"))
            .into_iter()
            .find_map(Element::said),
        notes: (head.all_at("IncludedNote/Content").into_iter())
            .filter_map(Element::said)
            .collect(),
        buyer_reference: agreement.text_at("BuyerReference"),
        order: agreement.text_at("BuyerOrderReferencedDocument/IssuerAssignedID"),
        sales_order: agreement.text_at("SellerOrderReferencedDocument/IssuerAssignedID"),
        contract: agreement.text_at("ContractReferencedDocument/IssuerAssignedID"),
        project: agreement.text_at("SpecifiedProcuringProject/ID"),
        earlier: settlement
            .all("InvoiceReferencedDocument")
            .map(|one| Earlier {
                number: one.text_at("IssuerAssignedID"),
                date: day_at(one, "FormattedIssueDateTime"),
            })
            .collect(),
        seller: agreement
            .first("SellerTradeParty")
            .map(party)
            .unwrap_or_default(),
        buyer: agreement
            .first("BuyerTradeParty")
            .map(party)
            .unwrap_or_default(),
        payee: settlement.first("PayeeTradeParty").map(party),
        representative: agreement
            .first("SellerTaxRepresentativeTradeParty")
            .map(party),
        delivery: (ship_to.is_some() || delivered.is_some()).then(|| Delivery {
            date: delivered,
            address: ship_to
                .and_then(|one| one.first("PostalTradeAddress"))
                .map(address),
        }),
        period: settlement.first("BillingSpecifiedPeriod").map(period),
        payments: settlement
            .all("SpecifiedTradeSettlementPaymentMeans")
            .map(|one| payment(one, reference.as_ref(), mandate.as_ref()))
            .collect(),
        terms: settlement.text_at("SpecifiedTradePaymentTerms/Description"),
        extras: settlement
            .all("SpecifiedTradeAllowanceCharge")
            .map(extra)
            .collect(),
        totals: totals(settlement, currency.as_deref(), vat_currency.as_deref()),
        vat: settlement.all("ApplicableTradeTax").map(vat_part).collect(),
        lines: deal
            .all("IncludedSupplyChainTradeLineItem")
            .map(line)
            .collect(),
        documents: agreement.all("AdditionalReferencedDocument").count(),
        currency,
        vat_currency,
    }
}
