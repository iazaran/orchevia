//! An invoice as a file: UBL for the Peppol network, or CII. Everything stands
//! in the order that the official schemas ask for.

use super::model::{Address, Extra, Figure, Id, Invoice, Line, Party, Syntax, VatPart};
use crate::values::Decimal;
use chrono::NaiveDate;
use std::fmt::Write as _;

/// XML with two spaces for each level.
struct Xml {
    text: String,
    depth: usize,
}

/// What stands for a sign that has a meaning in XML. Signs that no XML file can
/// hold are left out.
fn escaped(text: &str) -> String {
    let mut all = String::with_capacity(text.len());
    for c in text.trim().chars() {
        match c {
            '&' => all.push_str("&amp;"),
            '<' => all.push_str("&lt;"),
            '>' => all.push_str("&gt;"),
            '"' => all.push_str("&quot;"),
            '\n' | '\t' => all.push(c),
            '\u{fffe}' | '\u{ffff}' => {}
            c if c.is_control() => {}
            c => all.push(c),
        }
    }
    all
}

impl Xml {
    fn new() -> Self {
        Self {
            text: "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n".into(),
            depth: 0,
        }
    }

    fn indent(&mut self) {
        for _ in 0..self.depth {
            self.text.push_str("  ");
        }
    }

    /// An element with others in it. Without any, nothing is written.
    fn group(&mut self, name: &str, inside: impl FnOnce(&mut Self)) {
        self.root(name, "", inside);
    }

    fn root(&mut self, name: &str, attributes: &str, inside: impl FnOnce(&mut Self)) {
        let before = self.text.len();
        self.indent();
        let _ = writeln!(self.text, "<{name}{attributes}>");
        let empty = self.text.len();
        self.depth += 1;
        inside(self);
        self.depth -= 1;
        if self.text.len() == empty {
            self.text.truncate(before);
            return;
        }
        self.indent();
        let _ = writeln!(self.text, "</{name}>");
    }

    fn put(&mut self, name: &str, attribute: Option<(&str, &str)>, text: &str) {
        let text = escaped(text);
        if text.is_empty() {
            return;
        }
        self.indent();
        let attribute = attribute.map_or(String::new(), |(name, value)| {
            format!(" {name}=\"{}\"", escaped(value))
        });
        let _ = writeln!(self.text, "<{name}{attribute}>{text}</{name}>");
    }

    fn text(&mut self, name: &str, text: Option<&String>) {
        self.put(name, None, text.map_or("", String::as_str));
    }

    fn id(&mut self, name: &str, scheme: &str, id: Option<&Id>) {
        if let Some(id) = id {
            let scheme = id.scheme.as_deref().map(|value| (scheme, value));
            self.put(name, scheme, &id.text);
        }
    }

    fn number(&mut self, name: &str, figure: &Option<Figure>) {
        if let Some(figure) = figure {
            self.put(name, None, &figure.text);
        }
    }

    fn quantity(&mut self, name: &str, figure: &Option<Figure>) {
        if let Some(figure) = figure {
            let unit = figure.unit.as_deref().map(|unit| ("unitCode", unit));
            self.put(name, unit, &figure.text);
        }
    }
}

pub(super) fn write(invoice: &Invoice) -> String {
    match invoice.syntax {
        Syntax::Ubl => Ubl { one: invoice }.write(),
        Syntax::Cii => Cii { one: invoice }.write(),
    }
}

fn day_of(day: &Option<super::model::Day>) -> Option<NaiveDate> {
    day.as_ref().and_then(|day| day.value)
}

// -- UBL -------------------------------------------------------------------------

struct Ubl<'a> {
    one: &'a Invoice,
}

impl Ubl<'_> {
    fn write(&self) -> String {
        let one = self.one;
        let credit = one.is_credit_document;
        let (root, line, quantity, kind) = if credit {
            (
                "CreditNote",
                "cac:CreditNoteLine",
                "cbc:CreditedQuantity",
                "cbc:CreditNoteTypeCode",
            )
        } else {
            (
                "Invoice",
                "cac:InvoiceLine",
                "cbc:InvoicedQuantity",
                "cbc:InvoiceTypeCode",
            )
        };
        let base = "urn:oasis:names:specification:ubl:schema:xsd:";
        let spaces = format!(
            " xmlns=\"{base}{root}-2\" xmlns:cac=\"{base}CommonAggregateComponents-2\" xmlns:cbc=\"{base}CommonBasicComponents-2\""
        );
        let mut xml = Xml::new();
        xml.root(root, &spaces, |xml| {
            xml.text("cbc:CustomizationID", one.specification.as_ref());
            xml.text("cbc:ProfileID", one.process.as_ref());
            xml.text("cbc:ID", one.number.as_ref());
            Self::day(xml, "cbc:IssueDate", day_of(&one.date));
            if !credit {
                Self::day(xml, "cbc:DueDate", day_of(&one.due));
            }
            xml.text(kind, one.kind.as_ref());
            for note in &one.notes {
                xml.put("cbc:Note", None, note);
            }
            xml.text("cbc:DocumentCurrencyCode", one.currency.as_ref());
            xml.text("cbc:BuyerReference", one.buyer_reference.as_ref());
            xml.group("cac:OrderReference", |xml| {
                xml.text("cbc:ID", one.order.as_ref());
            });
            for earlier in &one.earlier {
                xml.group("cac:BillingReference", |xml| {
                    xml.group("cac:InvoiceDocumentReference", |xml| {
                        xml.text("cbc:ID", earlier.number.as_ref());
                        Self::day(xml, "cbc:IssueDate", day_of(&earlier.date));
                    });
                });
            }
            xml.group("cac:AccountingSupplierParty", |xml| {
                Self::party(xml, &one.seller);
            });
            xml.group("cac:AccountingCustomerParty", |xml| {
                Self::party(xml, &one.buyer);
            });
            if let Some(delivery) = &one.delivery {
                xml.group("cac:Delivery", |xml| {
                    Self::day(xml, "cbc:ActualDeliveryDate", day_of(&delivery.date));
                    if let Some(address) = &delivery.address {
                        xml.group("cac:DeliveryLocation", |xml| {
                            Self::address(xml, "cac:Address", address);
                        });
                    }
                });
            }
            for payment in &one.payments {
                xml.group("cac:PaymentMeans", |xml| {
                    xml.text("cbc:PaymentMeansCode", payment.code.as_ref());
                    if credit {
                        Self::day(xml, "cbc:PaymentDueDate", day_of(&one.due));
                    }
                    xml.text("cbc:PaymentID", payment.reference.as_ref());
                    for account in &payment.accounts {
                        xml.group("cac:PayeeFinancialAccount", |xml| {
                            xml.text("cbc:ID", account.id.as_ref());
                            xml.text("cbc:Name", account.name.as_ref());
                            xml.group("cac:FinancialInstitutionBranch", |xml| {
                                xml.text("cbc:ID", account.bank.as_ref());
                            });
                        });
                    }
                });
            }
            xml.group("cac:PaymentTerms", |xml| {
                xml.text("cbc:Note", one.terms.as_ref());
            });
            for extra in &one.extras {
                self.extra(xml, extra);
            }
            xml.group("cac:TaxTotal", |xml| {
                for tax in &one.totals.vat {
                    self.amount(xml, "cbc:TaxAmount", &Some(tax.clone()));
                }
                for part in &one.vat {
                    self.vat_part(xml, part);
                }
            });
            let sums = &one.totals;
            xml.group("cac:LegalMonetaryTotal", |xml| {
                for (name, figure) in [
                    ("cbc:LineExtensionAmount", &sums.lines),
                    ("cbc:TaxExclusiveAmount", &sums.net),
                    ("cbc:TaxInclusiveAmount", &sums.gross),
                    ("cbc:AllowanceTotalAmount", &sums.allowances),
                    ("cbc:ChargeTotalAmount", &sums.charges),
                    ("cbc:PrepaidAmount", &sums.paid),
                    ("cbc:PayableRoundingAmount", &sums.rounding),
                    ("cbc:PayableAmount", &sums.due),
                ] {
                    self.amount(xml, name, figure);
                }
            });
            for own in &one.lines {
                xml.group(line, |xml| self.line(xml, own, quantity));
            }
        });
        xml.text
    }

    fn day(xml: &mut Xml, name: &str, day: Option<NaiveDate>) {
        if let Some(day) = day {
            xml.put(name, None, &day.format("%Y-%m-%d").to_string());
        }
    }

    fn amount(&self, xml: &mut Xml, name: &str, figure: &Option<Figure>) {
        if let Some(figure) = figure {
            let currency = self.one.currency.as_deref().unwrap_or("");
            xml.put(name, Some(("currencyID", currency)), &figure.text);
        }
    }

    fn address(xml: &mut Xml, name: &str, address: &Address) {
        let line = |at: usize| address.lines.get(at);
        xml.group(name, |xml| {
            xml.text("cbc:StreetName", line(0));
            xml.text("cbc:AdditionalStreetName", line(1));
            xml.text("cbc:CityName", address.city.as_ref());
            xml.text("cbc:PostalZone", address.postcode.as_ref());
            xml.text("cbc:CountrySubentity", address.region.as_ref());
            xml.group("cac:AddressLine", |xml| xml.text("cbc:Line", line(2)));
            xml.group("cac:Country", |xml| {
                xml.text("cbc:IdentificationCode", address.country.as_ref());
            });
        });
    }

    fn party(xml: &mut Xml, party: &Party) {
        xml.group("cac:Party", |xml| {
            xml.id("cbc:EndpointID", "schemeID", party.endpoint.as_ref());
            for id in &party.ids {
                xml.group("cac:PartyIdentification", |xml| {
                    xml.id("cbc:ID", "schemeID", Some(id));
                });
            }
            xml.group("cac:PartyName", |xml| {
                xml.text("cbc:Name", party.trading_name.as_ref());
            });
            if let Some(address) = &party.address {
                Self::address(xml, "cac:PostalAddress", address);
            }
            for (id, scheme) in [(&party.vat_id, "VAT"), (&party.tax_id, "TAX")] {
                if id.is_some() {
                    xml.group("cac:PartyTaxScheme", |xml| {
                        xml.text("cbc:CompanyID", id.as_ref());
                        Self::scheme(xml, scheme);
                    });
                }
            }
            xml.group("cac:PartyLegalEntity", |xml| {
                xml.text("cbc:RegistrationName", party.name.as_ref());
                xml.id("cbc:CompanyID", "schemeID", party.legal_id.as_ref());
            });
            xml.group("cac:Contact", |xml| {
                xml.text("cbc:Name", party.contact.name.as_ref());
                xml.text("cbc:Telephone", party.contact.phone.as_ref());
                xml.text("cbc:ElectronicMail", party.contact.email.as_ref());
            });
        });
    }

    fn scheme(xml: &mut Xml, scheme: &str) {
        xml.group("cac:TaxScheme", |xml| xml.put("cbc:ID", None, scheme));
    }

    fn category(
        xml: &mut Xml,
        name: &str,
        category: &Option<String>,
        rate: &Option<Figure>,
        reason: Option<&VatPart>,
    ) {
        if category.is_none() {
            return;
        }
        xml.group(name, |xml| {
            xml.text("cbc:ID", category.as_ref());
            xml.number("cbc:Percent", rate);
            if let Some(part) = reason {
                xml.text("cbc:TaxExemptionReasonCode", part.reason_code.as_ref());
                xml.text("cbc:TaxExemptionReason", part.reason.as_ref());
            }
            Self::scheme(xml, "VAT");
        });
    }

    fn extra(&self, xml: &mut Xml, extra: &Extra) {
        xml.group("cac:AllowanceCharge", |xml| {
            let is_charge = extra.is_charge == Some(true);
            xml.put(
                "cbc:ChargeIndicator",
                None,
                if is_charge { "true" } else { "false" },
            );
            xml.text("cbc:AllowanceChargeReasonCode", extra.reason_code.as_ref());
            xml.text("cbc:AllowanceChargeReason", extra.reason.as_ref());
            xml.number("cbc:MultiplierFactorNumeric", &extra.percent);
            self.amount(xml, "cbc:Amount", &extra.amount);
            self.amount(xml, "cbc:BaseAmount", &extra.base);
            Self::category(xml, "cac:TaxCategory", &extra.category, &extra.rate, None);
        });
    }

    fn vat_part(&self, xml: &mut Xml, part: &VatPart) {
        xml.group("cac:TaxSubtotal", |xml| {
            self.amount(xml, "cbc:TaxableAmount", &part.base);
            self.amount(xml, "cbc:TaxAmount", &part.tax);
            Self::category(
                xml,
                "cac:TaxCategory",
                &part.category,
                &part.rate,
                Some(part),
            );
        });
    }

    fn line(&self, xml: &mut Xml, line: &Line, quantity: &str) {
        xml.text("cbc:ID", line.id.as_ref());
        xml.quantity(quantity, &line.quantity);
        self.amount(xml, "cbc:LineExtensionAmount", &line.net);
        xml.group("cac:OrderLineReference", |xml| {
            xml.text("cbc:LineID", line.order_line.as_ref());
        });
        for extra in &line.extras {
            self.extra(xml, extra);
        }
        xml.group("cac:Item", |xml| {
            xml.text("cbc:Description", line.description.as_ref());
            xml.text("cbc:Name", line.name.as_ref());
            xml.group("cac:BuyersItemIdentification", |xml| {
                xml.text("cbc:ID", line.buyer_item_id.as_ref());
            });
            xml.group("cac:SellersItemIdentification", |xml| {
                xml.text("cbc:ID", line.item_id.as_ref());
            });
            xml.group("cac:StandardItemIdentification", |xml| {
                xml.id("cbc:ID", "schemeID", line.standard_id.as_ref());
            });
            Self::category(
                xml,
                "cac:ClassifiedTaxCategory",
                &line.category,
                &line.rate,
                None,
            );
        });
        xml.group("cac:Price", |xml| {
            self.amount(xml, "cbc:PriceAmount", &line.price);
            xml.quantity("cbc:BaseQuantity", &line.price_quantity);
        });
    }
}

// -- CII -------------------------------------------------------------------------

struct Cii<'a> {
    one: &'a Invoice,
}

/// Whether an account number is a whole IBAN.
fn is_iban(id: &str) -> bool {
    let plain = super::model::plain_account(id);
    let looks = plain.len() >= 15 && plain.is_ascii();
    looks
        && plain.as_bytes()[..2].iter().all(u8::is_ascii_uppercase)
        && plain.as_bytes()[2..4].iter().all(u8::is_ascii_digit)
        && !super::check::is_broken_iban(&plain)
}

impl Cii<'_> {
    fn write(&self) -> String {
        let one = self.one;
        let base = "urn:un:unece:uncefact:data:standard:";
        let spaces = format!(
            " xmlns:rsm=\"{base}CrossIndustryInvoice:100\" xmlns:qdt=\"{base}QualifiedDataType:100\" xmlns:ram=\"{base}ReusableAggregateBusinessInformationEntity:100\" xmlns:udt=\"{base}UnqualifiedDataType:100\""
        );
        let mut xml = Xml::new();
        xml.root("rsm:CrossIndustryInvoice", &spaces, |xml| {
            xml.group("rsm:ExchangedDocumentContext", |xml| {
                xml.group(
                    "ram:BusinessProcessSpecifiedDocumentContextParameter",
                    |xml| xml.text("ram:ID", one.process.as_ref()),
                );
                xml.group("ram:GuidelineSpecifiedDocumentContextParameter", |xml| {
                    xml.text("ram:ID", one.specification.as_ref());
                });
            });
            xml.group("rsm:ExchangedDocument", |xml| {
                xml.text("ram:ID", one.number.as_ref());
                xml.text("ram:TypeCode", one.kind.as_ref());
                Self::day(xml, "ram:IssueDateTime", "udt", day_of(&one.date));
                for note in &one.notes {
                    xml.group("ram:IncludedNote", |xml| {
                        xml.put("ram:Content", None, note);
                    });
                }
            });
            xml.group("rsm:SupplyChainTradeTransaction", |xml| {
                for line in &one.lines {
                    xml.group("ram:IncludedSupplyChainTradeLineItem", |xml| {
                        Self::line(xml, line);
                    });
                }
                self.agreement(xml);
                // This one has to be there, also when there is nothing in it.
                let before = xml.text.len();
                self.delivery(xml);
                if xml.text.len() == before {
                    xml.indent();
                    xml.text.push_str("<ram:ApplicableHeaderTradeDelivery/>\n");
                }
                self.settlement(xml);
            });
        });
        xml.text
    }

    fn day(xml: &mut Xml, name: &str, space: &str, day: Option<NaiveDate>) {
        if let Some(day) = day {
            xml.group(name, |xml| {
                xml.put(
                    &format!("{space}:DateTimeString"),
                    Some(("format", "102")),
                    &day.format("%Y%m%d").to_string(),
                );
            });
        }
    }

    fn address(xml: &mut Xml, address: &Address) {
        let line = |at: usize| address.lines.get(at);
        xml.group("ram:PostalTradeAddress", |xml| {
            xml.text("ram:PostcodeCode", address.postcode.as_ref());
            xml.text("ram:LineOne", line(0));
            xml.text("ram:LineTwo", line(1));
            xml.text("ram:LineThree", line(2));
            xml.text("ram:CityName", address.city.as_ref());
            xml.text("ram:CountryID", address.country.as_ref());
            xml.text("ram:CountrySubDivisionName", address.region.as_ref());
        });
    }

    fn party(xml: &mut Xml, name: &str, party: &Party) {
        xml.group(name, |xml| {
            // A number of a known list has a place of its own.
            for id in party.ids.iter().filter(|id| id.scheme.is_none()) {
                xml.id("ram:ID", "schemeID", Some(id));
            }
            for id in party.ids.iter().filter(|id| id.scheme.is_some()) {
                xml.id("ram:GlobalID", "schemeID", Some(id));
            }
            xml.text("ram:Name", party.name.as_ref());
            xml.group("ram:SpecifiedLegalOrganization", |xml| {
                xml.id("ram:ID", "schemeID", party.legal_id.as_ref());
                xml.text("ram:TradingBusinessName", party.trading_name.as_ref());
            });
            xml.group("ram:DefinedTradeContact", |xml| {
                xml.text("ram:PersonName", party.contact.name.as_ref());
                xml.group("ram:TelephoneUniversalCommunication", |xml| {
                    xml.text("ram:CompleteNumber", party.contact.phone.as_ref());
                });
                xml.group("ram:EmailURIUniversalCommunication", |xml| {
                    xml.text("ram:URIID", party.contact.email.as_ref());
                });
            });
            if let Some(address) = &party.address {
                Self::address(xml, address);
            }
            xml.group("ram:URIUniversalCommunication", |xml| {
                xml.id("ram:URIID", "schemeID", party.endpoint.as_ref());
            });
            for (id, scheme) in [(&party.vat_id, "VA"), (&party.tax_id, "FC")] {
                if let Some(id) = id {
                    xml.group("ram:SpecifiedTaxRegistration", |xml| {
                        xml.put("ram:ID", Some(("schemeID", scheme)), id);
                    });
                }
            }
        });
    }

    fn agreement(&self, xml: &mut Xml) {
        let one = self.one;
        xml.group("ram:ApplicableHeaderTradeAgreement", |xml| {
            xml.text("ram:BuyerReference", one.buyer_reference.as_ref());
            Self::party(xml, "ram:SellerTradeParty", &one.seller);
            Self::party(xml, "ram:BuyerTradeParty", &one.buyer);
            xml.group("ram:BuyerOrderReferencedDocument", |xml| {
                xml.text("ram:IssuerAssignedID", one.order.as_ref());
            });
        });
    }

    fn delivery(&self, xml: &mut Xml) {
        let Some(delivery) = &self.one.delivery else {
            return;
        };
        xml.group("ram:ApplicableHeaderTradeDelivery", |xml| {
            if let Some(address) = &delivery.address {
                xml.group("ram:ShipToTradeParty", |xml| Self::address(xml, address));
            }
            xml.group("ram:ActualDeliverySupplyChainEvent", |xml| {
                Self::day(xml, "ram:OccurrenceDateTime", "udt", day_of(&delivery.date));
            });
        });
    }

    fn settlement(&self, xml: &mut Xml) {
        let one = self.one;
        xml.group("ram:ApplicableHeaderTradeSettlement", |xml| {
            let reference = one.payments.iter().find_map(|one| one.reference.as_ref());
            xml.text("ram:PaymentReference", reference);
            xml.text("ram:InvoiceCurrencyCode", one.currency.as_ref());
            for payment in &one.payments {
                xml.group("ram:SpecifiedTradeSettlementPaymentMeans", |xml| {
                    xml.text("ram:TypeCode", payment.code.as_ref());
                    let account = payment.accounts.first();
                    xml.group("ram:PayeePartyCreditorFinancialAccount", |xml| {
                        let Some(account) = account else { return };
                        let id = account.id.as_ref();
                        let iban = id.filter(|id| is_iban(id));
                        xml.text("ram:IBANID", iban);
                        xml.text("ram:AccountName", account.name.as_ref());
                        xml.text("ram:ProprietaryID", id.filter(|_| iban.is_none()));
                    });
                    xml.group("ram:PayeeSpecifiedCreditorFinancialInstitution", |xml| {
                        xml.text("ram:BICID", account.and_then(|one| one.bank.as_ref()));
                    });
                });
            }
            for part in &one.vat {
                xml.group("ram:ApplicableTradeTax", |xml| {
                    xml.number("ram:CalculatedAmount", &part.tax);
                    xml.put("ram:TypeCode", None, "VAT");
                    xml.text("ram:ExemptionReason", part.reason.as_ref());
                    xml.number("ram:BasisAmount", &part.base);
                    xml.text("ram:CategoryCode", part.category.as_ref());
                    xml.text("ram:ExemptionReasonCode", part.reason_code.as_ref());
                    xml.number("ram:RateApplicablePercent", &part.rate);
                });
            }
            for extra in &one.extras {
                Self::extra(xml, extra);
            }
            xml.group("ram:SpecifiedTradePaymentTerms", |xml| {
                xml.text("ram:Description", one.terms.as_ref());
                Self::day(xml, "ram:DueDateDateTime", "udt", day_of(&one.due));
            });
            let sums = &one.totals;
            xml.group(
                "ram:SpecifiedTradeSettlementHeaderMonetarySummation",
                |xml| {
                    xml.number("ram:LineTotalAmount", &sums.lines);
                    xml.number("ram:ChargeTotalAmount", &sums.charges);
                    xml.number("ram:AllowanceTotalAmount", &sums.allowances);
                    xml.number("ram:TaxBasisTotalAmount", &sums.net);
                    for tax in &sums.vat {
                        let currency = one.currency.as_deref().unwrap_or("");
                        xml.put(
                            "ram:TaxTotalAmount",
                            Some(("currencyID", currency)),
                            &tax.text,
                        );
                    }
                    xml.number("ram:RoundingAmount", &sums.rounding);
                    xml.number("ram:GrandTotalAmount", &sums.gross);
                    xml.number("ram:TotalPrepaidAmount", &sums.paid);
                    xml.number("ram:DuePayableAmount", &sums.due);
                },
            );
            for earlier in &one.earlier {
                xml.group("ram:InvoiceReferencedDocument", |xml| {
                    xml.text("ram:IssuerAssignedID", earlier.number.as_ref());
                    Self::day(
                        xml,
                        "ram:FormattedIssueDateTime",
                        "qdt",
                        day_of(&earlier.date),
                    );
                });
            }
        });
    }

    fn extra(xml: &mut Xml, extra: &Extra) {
        xml.group("ram:SpecifiedTradeAllowanceCharge", |xml| {
            let is_charge = extra.is_charge == Some(true);
            xml.group("ram:ChargeIndicator", |xml| {
                let text = if is_charge { "true" } else { "false" };
                xml.put("udt:Indicator", None, text);
            });
            xml.number("ram:CalculationPercent", &extra.percent);
            xml.number("ram:BasisAmount", &extra.base);
            xml.number("ram:ActualAmount", &extra.amount);
            xml.text("ram:ReasonCode", extra.reason_code.as_ref());
            xml.text("ram:Reason", extra.reason.as_ref());
            if extra.category.is_some() {
                xml.group("ram:CategoryTradeTax", |xml| {
                    xml.put("ram:TypeCode", None, "VAT");
                    xml.text("ram:CategoryCode", extra.category.as_ref());
                    xml.number("ram:RateApplicablePercent", &extra.rate);
                });
            }
        });
    }

    fn line(xml: &mut Xml, line: &Line) {
        xml.group("ram:AssociatedDocumentLineDocument", |xml| {
            xml.text("ram:LineID", line.id.as_ref());
        });
        xml.group("ram:SpecifiedTradeProduct", |xml| {
            xml.id("ram:GlobalID", "schemeID", line.standard_id.as_ref());
            xml.text("ram:SellerAssignedID", line.item_id.as_ref());
            xml.text("ram:BuyerAssignedID", line.buyer_item_id.as_ref());
            xml.text("ram:Name", line.name.as_ref());
            xml.text("ram:Description", line.description.as_ref());
        });
        xml.group("ram:SpecifiedLineTradeAgreement", |xml| {
            xml.group("ram:BuyerOrderReferencedDocument", |xml| {
                xml.text("ram:LineID", line.order_line.as_ref());
            });
            xml.group("ram:NetPriceProductTradePrice", |xml| {
                xml.number("ram:ChargeAmount", &line.price);
                xml.quantity("ram:BasisQuantity", &line.price_quantity);
            });
        });
        xml.group("ram:SpecifiedLineTradeDelivery", |xml| {
            xml.quantity("ram:BilledQuantity", &line.quantity);
        });
        xml.group("ram:SpecifiedLineTradeSettlement", |xml| {
            xml.group("ram:ApplicableTradeTax", |xml| {
                xml.put("ram:TypeCode", None, "VAT");
                xml.text("ram:CategoryCode", line.category.as_ref());
                xml.number("ram:RateApplicablePercent", &line.rate);
            });
            for extra in &line.extras {
                Self::extra(xml, extra);
            }
            xml.group("ram:SpecifiedTradeSettlementLineMonetarySummation", |xml| {
                xml.number("ram:LineTotalAmount", &line.net)
            });
        });
    }
}

/// An amount with two decimals, as money is written.
pub(super) fn cents(number: Decimal) -> Figure {
    Figure::of(&number.with_places(2).to_string(), None)
}
