//! What a step says about the invoices that it read: JSON for the next steps,
//! and words for people.

use super::check::{Finding, Weight};
use super::compare::{Before, Expected};
use super::model::{Figure, Invoice};
use super::{open, Rules};
use crate::data::Value as Json;
use crate::values::{decimals_of, Decimals};
use serde::{Deserialize, Serialize};

/// The longest JSON that a step gives on.
const MAX_JSON: usize = crate::engine::MAX_STREAM_CHARS;
/// The longest text about what does not fit.
const MAX_DETAILS: usize = 20_000;

/// What became of an invoice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    /// Everything that Orchevia checks fits.
    Good,
    /// A person should look at it.
    Look,
    /// It breaks a rule.
    Wrong,
    /// It is not an e-invoice, or it is damaged.
    Unread,
}

/// Where an invoice comes from.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Source {
    /// The name of the file.
    pub name: String,
    /// Its whole path, so that a person finds it again.
    pub path: String,
}

impl From<&str> for Source {
    fn from(name: &str) -> Self {
        Self {
            name: name.into(),
            path: String::new(),
        }
    }
}

/// One file.
#[derive(Debug)]
pub struct Checked {
    pub source: Source,
    /// The name of its form. Empty when it could not be read.
    pub form: String,
    pub invoice: Option<Invoice>,
    /// What does not fit, and for a file that could not be read the reason.
    pub findings: Vec<Finding>,
}

/// What a step shall do with the files.
#[derive(Debug, Default)]
pub struct Task<'a> {
    pub rules: Rules,
    /// An order, a delivery or another invoice, as JSON or as a table.
    pub expected: &'a str,
    /// The table with the earlier invoices.
    pub before: Option<&'a str>,
}

#[derive(Debug, Default)]
pub struct Report {
    pub all: Vec<Checked>,
    /// What a person should know besides.
    pub notes: Vec<String>,
}

/// Read and check files, one after another.
pub fn check_all(
    files: impl IntoIterator<Item = (Source, Result<Vec<u8>, String>)>,
    task: &Task<'_>,
) -> Result<Report, String> {
    let expected = Expected::read(task.expected)?;
    let mut before = Before::read(task.before.unwrap_or(""))?;
    let mut report = Report::default();
    report.notes.extend(before.problem.take());
    for (source, bytes) in files {
        let opened = bytes.and_then(|bytes| open(&bytes));
        report.all.push(match opened {
            Ok(opened) => Checked {
                source,
                form: opened.form(),
                findings: opened.check(task.rules),
                invoice: Some(opened.invoice),
            },
            Err(why) => Checked {
                source,
                form: String::new(),
                invoice: None,
                findings: vec![Finding {
                    rule: String::new(),
                    weight: Weight::Look,
                    place: String::new(),
                    says: why,
                }],
            },
        });
    }
    // The oldest first: each is compared with those before it.
    let day = |one: &Checked| {
        let date = one.invoice.as_ref().and_then(|one| one.date.as_ref());
        date.and_then(|date| date.value)
    };
    let mut order: Vec<usize> = (0..report.all.len()).collect();
    order.sort_by_key(|at| day(&report.all[*at]));
    for at in order {
        let one = &mut report.all[at];
        let Some(invoice) = &one.invoice else {
            continue;
        };
        if let Some(expected) = &expected {
            one.findings.extend(expected.compare(invoice));
        }
        if task.before.is_some() {
            let news = before.compare(invoice);
            // An account that a person has to look at first is not known yet.
            if news.is_empty() {
                before.add(invoice);
            }
            one.findings.extend(news);
        }
    }
    Ok(report)
}

fn text(value: Option<&str>) -> Json {
    Json::Text(value.unwrap_or("").to_string())
}

/// A number that no later step can take for another one: `1.250` could be a
/// thousand.
fn figure(figure: &Option<Figure>, places: u32) -> Json {
    let Some(figure) = figure else {
        return text(None);
    };
    let mut written = figure.value.map_or(figure.text.clone(), |number| {
        number.with_places(number.places().max(places)).to_string()
    });
    let is_clear = !written.contains('.') || decimals_of(&written) != Decimals::Unknown;
    if figure.value.is_some() && !is_clear {
        written.push('0');
    }
    Json::Text(written)
}

fn record(fields: Vec<(&str, Json)>) -> Json {
    let fields = fields.into_iter().map(|(name, v)| (name.to_string(), v));
    Json::Record(fields.collect())
}

impl Checked {
    pub fn verdict(&self) -> Verdict {
        let has = |weight: Weight| self.findings.iter().any(|one| one.weight == weight);
        if self.invoice.is_none() {
            Verdict::Unread
        } else if has(Weight::Wrong) {
            Verdict::Wrong
        } else if has(Weight::Look) {
            Verdict::Look
        } else {
            Verdict::Good
        }
    }

    fn sentences(&self) -> Vec<String> {
        self.findings.iter().map(Finding::sentence).collect()
    }

    /// The names are those of the table for invoices, so that a step can keep
    /// them without anything between.
    fn json(&self, with_lines: bool) -> Json {
        let sentences = self.sentences();
        let verdict = match self.verdict() {
            Verdict::Good => "good",
            Verdict::Look => "look",
            Verdict::Wrong => "wrong",
            Verdict::Unread => "unread",
        };
        let mut fields = vec![
            ("source", text(Some(&self.source.name))),
            ("file", text(Some(&self.source.path))),
            ("result", text(Some(verdict))),
        ];
        fields.retain(|(name, value)| *name != "file" || *value != text(None));
        if let Some(one) = &self.invoice {
            let day = |day: &Option<super::model::Day>| {
                let written = day.as_ref().map(|day| match day.value {
                    Some(value) => value.format("%Y-%m-%d").to_string(),
                    None => day.text.clone(),
                });
                text(written.as_deref())
            };
            let vat = match one.totals.vat.as_slice() {
                [one] => Some(one.clone()),
                _ => None,
            };
            let accounts = one.accounts().join(", ");
            let reference = one.payments.iter().find_map(|one| one.reference.as_deref());
            fields.extend([
                ("form", text(Some(&self.form))),
                ("kind", text(Some(one.called()))),
                ("number", text(one.number.as_deref())),
                ("date", day(&one.date)),
                ("due", day(&one.due)),
                ("supplier", text(one.seller.called())),
                ("supplierVat", text(one.seller.vat_id.as_deref())),
                ("customer", text(one.buyer.called())),
                ("customerVat", text(one.buyer.vat_id.as_deref())),
                ("order", text(one.order.as_deref())),
                ("customerReference", text(one.buyer_reference.as_deref())),
                ("currency", text(one.currency.as_deref())),
                ("net", figure(&one.totals.net, 2)),
                ("vat", figure(&vat, 2)),
                ("amount", figure(&one.totals.gross, 2)),
                ("toPay", figure(&one.totals.due, 2)),
                ("account", text(Some(&accounts))),
                ("reference", text(reference)),
            ]);
            if with_lines {
                let lines = one.lines.iter().map(|line| {
                    let unit = line.quantity.as_ref().and_then(|one| one.unit.as_deref());
                    record(vec![
                        ("line", text(line.id.as_deref())),
                        ("item", text(line.item_id.as_deref())),
                        ("name", text(line.name.as_deref())),
                        ("quantity", figure(&line.quantity, 0)),
                        ("unit", text(unit)),
                        ("price", figure(&line.price, 2)),
                        ("per", figure(&line.price_quantity, 0)),
                        ("net", figure(&line.net, 2)),
                        ("vatRate", figure(&line.rate, 0)),
                    ])
                });
                fields.push(("lines", Json::List(lines.collect())));
                let rates = one.vat.iter().map(|part| {
                    record(vec![
                        ("category", text(part.category.as_deref())),
                        ("rate", figure(&part.rate, 0)),
                        ("net", figure(&part.base, 2)),
                        ("vat", figure(&part.tax, 2)),
                    ])
                });
                fields.push(("vatRates", Json::List(rates.collect())));
            }
        }
        fields.push(("problems", text(Some(&sentences.join("\n")))));
        let to_check = sentences.into_iter().map(Json::Text).collect();
        fields.push((crate::records::TO_CHECK, Json::List(to_check)));
        record(fields)
    }
}

impl Report {
    /// `{"invoices": […]}` for the next steps.
    pub fn json(&mut self) -> Result<String, String> {
        for (with_lines, wide) in [(true, true), (true, false), (false, true), (false, false)] {
            let all = self.all.iter().map(|one| one.json(with_lines)).collect();
            let all = record(vec![("invoices", Json::List(all))]);
            let text = if wide {
                serde_json::to_string_pretty(&all)
            } else {
                serde_json::to_string(&all)
            }
            .unwrap_or_default();
            if text.chars().count() <= MAX_JSON {
                if !with_lines {
                    self.notes.push("The lines of the invoices are left out of the result, because they are too long together. Everything was checked.".into());
                }
                return Ok(text);
            }
        }
        Err(
            "These invoices are too many for one step. Let the workflow start with fewer files."
                .into(),
        )
    }
}

/// What the result says in words, for a message, a condition or a person.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Told {
    /// One sentence about everything.
    pub summary: String,
    /// How many things a person should look at.
    pub problems: usize,
    /// Each of them, in lines.
    pub details: String,
}

/// `1 is good`, `3 are good`.
fn count(number: usize, one: &str, more: &str) -> Option<String> {
    match number {
        0 => None,
        1 => Some(format!("1 {one}")),
        many => Some(format!("{many} {more}")),
    }
}

/// Reads the result of a step. Mirrored by `toldOfInvoices` in
/// `src/lib/invoice-step.ts`.
pub fn told(result: &str) -> Told {
    let result: serde_json::Value = serde_json::from_str(result.trim()).unwrap_or_default();
    let all = result["invoices"].as_array().cloned().unwrap_or_default();
    let word = |one: &serde_json::Value, name: &str| {
        one[name].as_str().unwrap_or_default().trim().to_string()
    };
    let problems = |one: &serde_json::Value| -> Vec<String> {
        let list = one[crate::records::TO_CHECK].as_array();
        let texts = list.into_iter().flatten().filter_map(|one| one.as_str());
        texts.map(String::from).collect()
    };
    // “Invoice 2026-0417 from Molenbos Print BV”
    let title = |one: &serde_json::Value| {
        let (source, number) = (word(one, "source"), word(one, "number"));
        if word(one, "kind").is_empty() {
            return source;
        }
        let kind = if word(one, "kind") == "credit note" {
            "Credit note"
        } else {
            "Invoice"
        };
        let number = if number.is_empty() { source } else { number };
        match word(one, "supplier") {
            supplier if supplier.is_empty() => format!("{kind} {number}"),
            supplier => format!("{kind} {number} from {supplier}"),
        }
    };
    let summary = match all.as_slice() {
        [] => "There is no e-invoice to read.".into(),
        [one] => {
            let title = title(one);
            let sum = format!("{} {}", word(one, "amount"), word(one, "currency"));
            let title = match sum.trim() {
                "" => title,
                sum => format!("{title}, {sum}"),
            };
            match (word(one, "result").as_str(), problems(one).len()) {
                ("unread", _) => format!("{title} could not be read as an e-invoice."),
                (_, 0) => format!("{title}: everything fits."),
                (_, 1) => format!("{title}: 1 thing to look at."),
                (_, many) => format!("{title}: {many} things to look at."),
            }
        }
        all => {
            let of = |result: &str| {
                let same = all.iter().filter(|one| word(one, "result") == result);
                same.count()
            };
            let parts: Vec<String> = [
                count(of("good"), "is good", "are good"),
                count(of("look"), "needs a look", "need a look"),
                count(of("wrong"), "is wrong", "are wrong"),
                count(
                    of("unread"),
                    "could not be read as an e-invoice",
                    "could not be read as e-invoices",
                ),
            ]
            .into_iter()
            .flatten()
            .collect();
            format!("{} files: {}.", all.len(), parts.join(", "))
        }
    };
    let parts = all.iter().filter_map(|one| {
        let lines: Vec<String> = (problems(one).iter())
            .map(|says| format!("- {says}"))
            .collect();
        let source = match word(one, "kind").as_str() {
            "" => String::new(),
            _ => format!(" ({})", word(one, "source")),
        };
        (!lines.is_empty()).then(|| format!("{}{source}\n{}", title(one), lines.join("\n")))
    });
    let mut details = parts.collect::<Vec<_>>().join("\n\n");
    if details.chars().count() > MAX_DETAILS {
        let short: String = details.chars().take(MAX_DETAILS).collect();
        let end = short.rfind('\n').unwrap_or(short.len());
        details = format!("{}\n…", &short[..end]);
    }
    Told {
        summary,
        problems: all.iter().map(|one| problems(one).len()).sum(),
        details,
    }
}
