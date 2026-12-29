//! What each made-up app does, after its documentation.

use super::stand_in::{file, many, pairs, part, says, Asked, Says, Stand};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub(crate) type Rows = Arc<Mutex<Vec<Value>>>;

pub(crate) fn rows(all: Vec<Value>) -> Rows {
    Arc::new(Mutex::new(all))
}

pub(crate) fn today_plus(days: i64) -> String {
    let day = chrono::Local::now().date_naive() + chrono::Duration::days(days);
    day.format("%Y-%m-%d").to_string()
}

fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Things that were made with a key that is sent again are not made twice.
#[derive(Default)]
struct Keys(HashMap<String, Says>);

impl Keys {
    fn once(&mut self, key: &str, make: impl FnOnce() -> Says) -> Says {
        if let Some(says) = self.0.get(key).filter(|_| !key.is_empty()) {
            return says.clone();
        }
        let says = make();
        if says.status < 300 {
            self.0.insert(key.into(), says.clone());
        }
        says
    }
}

// -- Odoo --------------------------------------------------------------------------------

/// Both ways into Odoo: JSON-2 with a bearer key, and JSON-RPC.
pub(crate) fn odoo(moves: &Rows, partners: &Rows) -> Stand {
    let (moves, partners) = (Arc::clone(moves), Arc::clone(partners));
    let fits = |row: &Value, rule: &Value| {
        let (field, sign, want) = (
            rule[0].as_str().unwrap(),
            rule[1].as_str().unwrap(),
            &rule[2],
        );
        let have = &row[field];
        let have_id = if have.is_array() { &have[0] } else { have };
        let text = |value: &Value| value.as_str().unwrap_or("").to_lowercase();
        match sign {
            "=" => have_id == want,
            "!=" => have_id != want,
            "in" => want.as_array().unwrap().contains(have),
            "ilike" => text(have).contains(&text(want)),
            "=ilike" => text(have) == text(want),
            "<" => have
                .as_str()
                .is_some_and(|have| have < want.as_str().unwrap()),
            ">=" => have
                .as_str()
                .is_some_and(|have| have >= want.as_str().unwrap()),
            other => panic!("{other}"),
        }
    };
    let call = move |model: &str, method: &str, body: &Value| -> Result<Value, Says> {
        let store = match model {
            "res.partner" => &partners,
            "account.move" | "sale.order" => &moves,
            "res.users" if method == "context_get" => {
                return Ok(json!({"lang": "en_US", "tz": "Europe/Brussels", "uid": 2}))
            }
            "res.users" => {
                return Ok(json!([{"id": 2, "name": "Emma", "company_id": [1, "My Company"]}]))
            }
            other => panic!("{other}"),
        };
        let mut store = store.lock().unwrap();
        if method == "create" {
            let vals = &body["vals_list"][0];
            if model == "account.move" && vals["invoice_line_ids"][0][2]["name"] == "wrong" {
                return Err(says(
                    422,
                    json!({"name": "odoo.exceptions.ValidationError",
                    "message": "The line is not valid.", "debug": "Traceback"}),
                ));
            }
            let id = store.len() + 100;
            let mut row = vals.clone();
            row["id"] = id.into();
            row["create_date"] = now().replace('T', " ").trim_end_matches('Z').into();
            if model == "account.move" {
                row["name"] = "/".into();
                row["state"] = "draft".into();
            }
            store.push(row);
            return Ok(json!([id]));
        }
        assert_eq!(method, "search_read");
        let rules = body["domain"].as_array().cloned().unwrap_or_default();
        let found: Vec<Value> = store
            .iter()
            .filter(|row| rules.iter().all(|rule| fits(row, rule)))
            .cloned()
            .collect();
        let from = body["offset"].as_u64().unwrap_or(0) as usize;
        Ok(part(
            &found,
            from,
            body["limit"].as_u64().unwrap_or(10_000) as usize,
        )
        .into())
    };
    Stand::start(move |asked| {
        let body = asked.json();
        if asked.path == "/jsonrpc" {
            let args = &body["params"]["args"];
            let fail = |name: &str, message: &str| {
                says(
                    200,
                    json!({"jsonrpc": "2.0", "id": 1, "error": {"code": 200,
                    "message": "Odoo Server Error", "data": {"name": name, "message": message}}}),
                )
            };
            if body["params"]["service"] == "common" {
                let good =
                    args[0] == "shop" && args[1] == "emma@example.com" && args[2] == "good-key";
                let uid = if good { json!(2) } else { json!(false) };
                return says(200, json!({"jsonrpc": "2.0", "id": 1, "result": uid}));
            }
            if args[2] != "good-key" {
                return fail("odoo.exceptions.AccessDenied", "Access Denied");
            }
            // The first value of each method stands in the list, the rest has names.
            let mut named = args[6].clone();
            let first = if args[4] == "create" {
                "vals_list"
            } else {
                "domain"
            };
            if args[4] != "context_get" {
                named[first] = args[5][0].clone();
            }
            return match call(args[3].as_str().unwrap(), args[4].as_str().unwrap(), &named) {
                Ok(result) => says(200, json!({"jsonrpc": "2.0", "id": 1, "result": result})),
                Err(_) => fail("odoo.exceptions.ValidationError", "The line is not valid."),
            };
        }
        if asked.h("authorization") != "Bearer good-key" {
            return says(
                401,
                json!({"name": "werkzeug.exceptions.Unauthorized",
                "message": "Invalid apikey", "arguments": ["Invalid apikey", 401]}),
            );
        }
        let mut words = asked.path.trim_start_matches("/json/2/").split('/');
        match call(words.next().unwrap(), words.next().unwrap(), &body) {
            Ok(result) => says(200, result),
            Err(problem) => problem,
        }
    })
}

pub(crate) fn odoo_invoices(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": n, "name": format!("INV/2026/{n:05}"), "move_type": "out_invoice",
            "state": "posted", "payment_state": "not_paid", "partner_id": [7, "Bakery Janssens"],
            "invoice_date": today_plus(-60), "invoice_date_due": today_plus(if n % 2 == 0 { 5 } else { -30 }),
            "amount_total": 121.0, "amount_residual": 121.5, "currency_id": [1, "EUR"], "ref": false})
    })
}

// -- Pennylane ----------------------------------------------------------------------------

pub(crate) fn pennylane(invoices: &Rows, customers: &Rows) -> Stand {
    let (invoices, customers) = (Arc::clone(invoices), Arc::clone(customers));
    let fits = |row: &Value, rule: &Value| {
        let (have, want) = (&row[rule["field"].as_str().unwrap()], &rule["value"]);
        let text = |value: &Value| value.as_str().unwrap_or("").to_string();
        match rule["operator"].as_str().unwrap() {
            "eq" => have == want,
            "gteq" => text(have) >= text(want),
            "start_with" => text(have).starts_with(&text(want)),
            "in" => {
                let have = have
                    .as_array()
                    .map_or(std::slice::from_ref(have), Vec::as_slice);
                have.iter()
                    .any(|one| want.as_array().unwrap().contains(one))
            }
            other => panic!("{other}"),
        }
    };
    Stand::start(move |asked| {
        if asked.path == "/file/2026-7.pdf" {
            assert_eq!(asked.h("authorization"), "", "a key went to a file");
            return file(b"%PDF-1.7 invoice\0");
        }
        let path = asked.path.trim_start_matches("/api/external/v2");
        let key = asked.h("authorization");
        if key == "Bearer read-only" && asked.method != "GET" {
            return says(
                403,
                json!({"error": "Forbidden", "status": 403,
                "message": "Missing scope customer_invoices:all"}),
            );
        }
        if !["Bearer good-key", "Bearer read-only"].contains(&key) {
            return says(
                401,
                json!({"error": "Unauthorized", "status": 401, "message": "Token is invalid"}),
            );
        }
        let list = |store: &Rows| {
            let rules: Value = serde_json::from_str(asked.q("filter")).unwrap_or(json!([]));
            let all = store.lock().unwrap();
            let found: Vec<Value> = (all.iter())
                .filter(|row| rules.as_array().unwrap().iter().all(|rule| fits(row, rule)))
                .cloned()
                .collect();
            let limit = asked.number("limit", 20);
            assert!(limit <= 100);
            let from = asked.number("cursor", 0);
            let more = from + limit < found.len();
            let next = if more {
                json!((from + limit).to_string())
            } else {
                Value::Null
            };
            says(
                200,
                json!({"items": part(&found, from, limit), "has_more": more, "next_cursor": next}),
            )
        };
        match (asked.method.as_str(), path) {
            ("GET", "/me") => says(
                200,
                json!({"user": {"id": 1}, "company": {"id": 55, "name": "Boulangerie SARL"}}),
            ),
            ("GET", "/customers") => list(&customers),
            ("GET", "/customer_invoices" | "/supplier_invoices") => list(&invoices),
            ("POST", "/customer_invoices") => {
                let mut row = asked.json();
                assert_eq!(row["draft"], json!(true));
                if row["invoice_lines"][0]["vat_rate"].is_null() {
                    return says(
                        422,
                        json!({"error": "Unprocessable", "status": 422,
                        "message": "invoice_lines: vat_rate is missing"}),
                    );
                }
                let mut all = invoices.lock().unwrap();
                row["id"] = (all.len() + 900).into();
                row["invoice_number"] = "".into();
                row["amount"] = "216.0".into();
                row["currency"] = "EUR".into();
                row["status"] = "draft".into();
                all.push(row.clone());
                says(201, row)
            }
            ("POST", "/company_customers") => {
                let mut all = customers.lock().unwrap();
                let mut row = asked.json();
                row["id"] = (all.len() + 300).into();
                all.push(row.clone());
                says(201, row)
            }
            ("GET", one) if one.starts_with("/customer_invoices/") => {
                let id = one.rsplit('/').next().unwrap().parse::<i64>().unwrap();
                let all = invoices.lock().unwrap();
                match all.iter().find(|row| row["id"] == id) {
                    Some(row) => says(200, row.clone()),
                    None => says(404, json!({"error": "Not found", "status": 404})),
                }
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn pennylane_invoices(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": n, "invoice_number": format!("F-2026-{n}"), "label": "Pain", "draft": false,
            "customer": {"id": 12}, "date": "2026-11-02", "deadline": today_plus(-3), "paid": n % 10 == 0,
            "amount": "120.0", "remaining_amount_with_tax": "120.0", "currency": "EUR", "status": "late",
            "filename": format!("Facture 2026/{n}.pdf"), "public_file_url": "/file/2026-7.pdf"})
    })
}

// -- Billit -------------------------------------------------------------------------------

pub(crate) fn billit(orders: &Rows) -> Stand {
    let orders = Arc::clone(orders);
    let mut keys = Keys::default();
    Stand::start(move |asked| {
        if asked.h("apikey") != "good-key" {
            return says(
                401,
                json!({"errors": [{"Code": "Unauthorized", "Description": "The API key is wrong."}]}),
            );
        }
        if asked.path == "/v1/account/accountInformation" {
            return says(
                200,
                json!({"Email": "me@example.com", "Companies": [
                {"PartyID": 10, "Name": "First BV"}, {"PartyID": 20, "Name": "Second BV"}]}),
            );
        }
        if asked.h("partyid") != "20" {
            return says(
                403,
                json!({"errors": [{"Code": "TheCompanyIsNotFound", "Description": "Choose a company."}]}),
            );
        }
        let page = |all: &[Value]| {
            let top = asked.number("$top", 120);
            assert!(top <= 120);
            says(
                200,
                json!({"Items": part(all, asked.number("$skip", 0), top)}),
            )
        };
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/v1/parties") => {
                let all = [
                    json!({"PartyID": 77, "Name": "Bakery Janssens", "VATNumber": "BE0123456749", "PartyType": "Customer"}),
                    json!({"PartyID": 78, "Name": "Bakery Janssens and Son", "PartyType": "Customer"}),
                ];
                let text = asked.q("fullTextSearch").to_lowercase();
                let found: Vec<Value> = (all.into_iter())
                    .filter(|one| one["Name"].as_str().unwrap().to_lowercase().contains(&text))
                    .collect();
                page(&found)
            }
            ("GET", "/v1/orders") => {
                assert!(asked
                    .q("$filter")
                    .starts_with("OrderType eq 'Invoice' and OrderDirection eq "));
                page(&orders.lock().unwrap())
            }
            ("GET", "/v1/orders/5") => {
                says(200, json!({"OrderID": 5, "OrderPDF": {"FileID": "f-1"}}))
            }
            ("GET", "/v1/orders/6") => says(200, json!({"OrderID": 6})),
            ("GET", "/v1/files/f-1") => says(
                200,
                json!({"FileName": "2026-5.pdf", "FileContent": "JVBERi0xLjcA"}),
            ),
            ("POST", "/v1/orders" | "/v1/parties") => {
                assert_eq!(asked.h("idempotency-version"), "2");
                let orders = &orders;
                keys.once(asked.h("idempotency-key"), || {
                    let mut row = asked.json();
                    let mut all = orders.lock().unwrap();
                    row["OrderID"] = (all.len() + 500).into();
                    all.push(row);
                    says(200, json!(all.len() + 499))
                })
            }
            other => panic!("{other:?}"),
        }
    })
}

// -- Lexware Office --------------------------------------------------------------------------

pub(crate) fn lexware(vouchers: Vec<Value>, invoices: &Rows) -> Stand {
    let invoices = Arc::clone(invoices);
    const ID: &str = "e9066f04-8cc7-4616-93f8-ac9ecc8479c8";
    Stand::start(move |asked| {
        if asked.h("authorization") != "Bearer good-key" {
            return says(401, json!({"message": "Unauthorized"}));
        }
        let page = |all: Vec<Value>| {
            let size = asked.number("size", 25);
            assert!(size <= 250);
            let at = asked.number("page", 0);
            let pages = all.len().div_ceil(size);
            says(
                200,
                json!({"content": part(&all, at * size, size), "totalPages": pages,
                "last": at + 1 >= pages, "number": at, "size": size}),
            )
        };
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/v1/profile") => says(
                200,
                json!({"organizationId": "org-1", "companyName": "Muster GmbH"}),
            ),
            ("GET", "/v1/contacts") => {
                if asked.q("name").len() < 3 {
                    return says(
                        400,
                        json!({"message": "name must have at least 3 characters"}),
                    );
                }
                page(vec![
                    json!({"id": ID, "roles": {"customer": {"number": 10307}},
                    "company": {"name": "Bäckerei Sonne", "vatRegistrationId": "DE123"},
                    "emailAddresses": {"office": ["info@example.com"]},
                    "addresses": {"billing": [{"city": "Köln"}]}}),
                ])
            }
            ("POST", "/v1/contacts") => {
                let body = asked.json();
                assert_eq!(body["version"], json!(0));
                assert_eq!(body["roles"], json!({"customer": {}}));
                says(200, json!({"id": ID, "resourceUri": "x", "version": 1}))
            }
            ("GET", "/v1/voucherlist") => {
                assert_eq!(asked.q("voucherType"), "invoice");
                let mut found = vouchers.clone();
                for one in &mut found {
                    one["voucherStatus"] = asked.q("voucherStatus").into();
                }
                page(found)
            }
            ("POST", "/v1/invoices") => {
                assert_eq!(asked.q("finalize"), "", "an invoice was finished");
                let row = asked.json();
                if row["lineItems"][0]["unitPrice"]["taxRatePercentage"] == json!(3) {
                    return says(
                        406,
                        json!({"message": "Validation failed.", "details": [
                        {"violation": "INVALID", "field": "lineItems[0].taxRate", "message": "3 is no tax rate"}]}),
                    );
                }
                invoices.lock().unwrap().push(row);
                says(201, json!({"id": ID, "version": 1}))
            }
            ("GET", one) if one == format!("/v1/invoices/{ID}/file") => file(b"%PDF-1.7 lexware\0"),
            ("GET", "/v1/invoices/draft/file") => {
                says(409, json!({"message": "The document is a draft"}))
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn lexware_vouchers(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": format!("v{n}"), "voucherType": "invoice", "voucherNumber": format!("RE{n}"),
            "voucherDate": "2026-12-01T00:00:00.000+01:00", "dueDate": "2026-12-15T00:00:00.000+01:00",
            "contactId": "c1", "contactName": "Bäckerei Sonne", "totalAmount": 119.9,
            "openAmount": 119.9, "currency": "EUR"})
    })
}

// -- sevdesk -----------------------------------------------------------------------------------

pub(crate) fn sevdesk(contacts: &Rows, invoices: Vec<Value>) -> Stand {
    let contacts = Arc::clone(contacts);
    Stand::start(move |asked| {
        if asked.h("authorization") != "good-key" {
            return says(
                401,
                json!({"status": 401, "message": "Authentication required"}),
            );
        }
        let page = |all: &[Value]| {
            let limit = asked.number("limit", 100);
            assert!((1..=1000).contains(&limit));
            says(
                200,
                json!({"objects": part(all, asked.number("offset", 0), limit)}),
            )
        };
        match (
            asked.method.as_str(),
            asked.path.trim_start_matches("/api/v1"),
        ) {
            ("GET", "/Contact") => page(&contacts.lock().unwrap()),
            ("POST", "/Contact") => {
                let mut row = asked.json();
                assert_eq!(row["category"], json!({"id": 3, "objectName": "Category"}));
                let mut all = contacts.lock().unwrap();
                row["id"] = (all.len() + 1).to_string().into();
                all.push(row.clone());
                says(201, json!({"objects": row}))
            }
            ("GET", "/Invoice") => {
                let mut found = invoices.clone();
                found.retain(|one| one["status"] == asked.q("status"));
                // Without this word it gives only the number of the contact.
                if asked.q("embed") != "contact" {
                    for one in &mut found {
                        one["contact"] =
                            json!({"id": one["contact"]["id"], "objectName": "Contact"});
                    }
                }
                page(&found)
            }
            ("GET", "/Invoice/1/getPdf") => says(
                200,
                json!({"objects": {"filename": "RE-1.pdf",
                "mimeType": "application/pdf", "base64encoded": true, "content": "JVBERi0xLjcA"}}),
            ),
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn sevdesk_invoices(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": n.to_string(), "invoiceNumber": format!("RE-{n}"),
            "contact": {"id": "1", "objectName": "Contact", "name": "Muster GmbH"}, "header": "Rechnung",
            "invoiceDate": "2026-12-01T00:00:00+01:00", "timeToPay": if n == 1 { json!("14") } else { Value::Null },
            "sumGross": "119", "currency": "EUR", "status": "200"})
    })
}

// -- Moneybird ----------------------------------------------------------------------------------

pub(crate) fn moneybird(invoices: &Rows) -> Stand {
    let invoices = Arc::clone(invoices);
    let mut keys = Keys::default();
    Stand::start(move |asked| {
        if asked.path == "/temporary/invoice.pdf" {
            assert_eq!(asked.h("authorization"), "", "a key went to a file");
            return file(b"%PDF-1.7 moneybird\0");
        }
        if asked.h("authorization") != "Bearer good-key" {
            return says(
                401,
                json!({"error": "invalid_token", "symbolic": {"error": "invalid_token"}}),
            );
        }
        let path = asked.path.trim_start_matches("/api/v2");
        if path == "/administrations.json" {
            return says(
                200,
                json!([{"id": "123", "name": "Winkel"}, {"id": "456", "name": "Holding"}]),
            );
        }
        let Some(path) = path.strip_prefix("/123") else {
            return says(404, json!({"error": "record not found"}));
        };
        let page = |all: Vec<Value>| {
            let size = asked.number("per_page", 50);
            assert!(size <= 100);
            says(
                200,
                part(&all, (asked.number("page", 1) - 1) * size, size).into(),
            )
        };
        match (asked.method.as_str(), path) {
            ("GET", "/contacts.json") => {
                let all = [
                    json!({"id": "9001", "company_name": "Bakkerij De Molen", "customer_id": "7", "city": "Amsterdam"}),
                ];
                let text = asked.q("query").to_lowercase();
                page(
                    all.into_iter()
                        .filter(|one| {
                            one["company_name"]
                                .as_str()
                                .unwrap()
                                .to_lowercase()
                                .contains(&text)
                        })
                        .collect(),
                )
            }
            ("GET", "/tax_rates.json") => page(vec![
                json!({"id": "397000000000000021", "name": "21% btw", "percentage": "21.0", "active": true}),
                json!({"id": "397000000000000009", "name": "9% btw", "percentage": "9.0", "active": true}),
                json!({"id": "397000000000000019", "name": "19% btw", "percentage": "19.0", "active": false}),
            ]),
            ("GET", "/sales_invoices.json") => page(invoices.lock().unwrap().clone()),
            ("GET", "/sales_invoices/5/download_pdf") => {
                says(302, Value::Null).with("Location", "/temporary/invoice.pdf")
            }
            ("POST", "/contacts.json") => {
                let body = asked.json();
                keys.once(asked.h("idempotency-key"), || {
                    let mut one = body["contact"].clone();
                    one["id"] = "9002".into();
                    says(201, one)
                })
            }
            ("POST", "/sales_invoices.json") => {
                let body = asked.json()["sales_invoice"].clone();
                let invoices = &invoices;
                keys.once(asked.h("idempotency-key"), || {
                    if !["9001", "\"9001\""].contains(&body["contact_id"].to_string().as_str()) {
                        return says(422, json!({"error": {"contact_id": ["is not there"]}, "details": {"contact_id": "is not there"}}));
                    }
                    let mut one = body.clone();
                    let mut all = invoices.lock().unwrap();
                    one["id"] = (all.len() + 700).to_string().into();
                    one["state"] = "draft".into();
                    one["currency"] = "EUR".into();
                    one["total_price_incl_tax"] = "217.8".into();
                    all.push(one.clone());
                    says(201, one)
                })
            }
            other => panic!("{other:?}"),
        }
    })
}

// -- Sage -------------------------------------------------------------------------------------------

/// The sign-in and the API in one place.
pub(crate) fn sage(invoices: &Rows) -> Stand {
    let invoices = Arc::clone(invoices);
    let mut renewal = 0;
    Stand::start(move |asked| {
        if asked.path == "/token" {
            let form: HashMap<String, String> = pairs(std::str::from_utf8(&asked.body).unwrap())
                .into_iter()
                .collect();
            if form["client_id"] != "client-1" || form["client_secret"] != "good-key" {
                return says(401, json!({"error": "invalid_client"}));
            }
            let fine = match form["grant_type"].as_str() {
                "authorization_code" => {
                    form["code"] == "code-1" && form["code_verifier"].len() >= 43
                }
                _ => form["refresh_token"] == format!("renewal-{renewal}"),
            };
            if !fine {
                return says(400, json!({"error": "invalid_grant"}));
            }
            renewal += 1;
            return says(
                200,
                json!({"access_token": format!("access-{renewal}"), "expires_in": 300,
                "refresh_token": format!("renewal-{renewal}"), "refresh_token_expires_in": 2_678_400}),
            );
        }
        if asked.h("authorization") != format!("Bearer access-{renewal}") {
            return says(
                401,
                json!({"error": "invalid_token", "error_description": "The access token expired"}),
            );
        }
        let page = |all: Vec<Value>| {
            let size = asked.number("items_per_page", 20);
            assert!(size <= 200);
            let at = asked.number("page", 1);
            let next = if at * size < all.len() {
                json!(format!("/x?page={}", at + 1))
            } else {
                Value::Null
            };
            says(
                200,
                json!({"$total": all.len(), "$page": at, "$next": next,
                "$items": part(&all, (at - 1) * size, size)}),
            )
        };
        if asked.path == "/businesses" {
            return page(vec![
                json!({"id": "b1", "displayed_as": "Baker Ltd"}),
                json!({"id": "b2", "displayed_as": "Other Ltd"}),
            ]);
        }
        assert_eq!(asked.h("x-business"), "b1");
        let hex = |n: usize| format!("{n:032x}");
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/contacts") => page(vec![
                json!({"id": hex(5), "displayed_as": "Baker and Sons (BAK)", "name": "Baker and Sons"}),
            ]),
            ("GET", "/ledger_accounts") => page(vec![
                json!({"id": hex(40), "displayed_as": "Sales - Products (4000)", "nominal_code": 4000}),
                json!({"id": hex(41), "displayed_as": "Sales - Services (4001)", "nominal_code": 4001}),
            ]),
            ("GET", "/tax_rates") => page(vec![
                json!({"id": "GB_STANDARD", "displayed_as": "Standard 20.00%", "percentage": "20.0"}),
                json!({"id": "GB_LOWER", "displayed_as": "Lower Rate 5.00%", "percentage": "5.0"}),
            ]),
            ("GET", "/sales_invoices") => {
                let text = asked.q("search").to_string();
                let all = invoices.lock().unwrap();
                page(
                    all.iter()
                        .filter(|one| one["reference"].as_str().unwrap_or("").contains(&text))
                        .cloned()
                        .collect(),
                )
            }
            ("POST", "/sales_invoices") => {
                let mut one = asked.json()["sales_invoice"].clone();
                assert_eq!(one["status_id"], "DRAFT");
                if one["invoice_lines"][0]["description"] == "wrong" {
                    return says(
                        422,
                        json!([{"$severity": "error", "$dataCode": "ValidationError",
                        "$message": "The description is not right.", "$source": "description"}]),
                    );
                }
                let mut all = invoices.lock().unwrap();
                one["id"] = hex(all.len() + 100).into();
                one["displayed_as"] = "Draft".into();
                one["status"] = json!({"id": "DRAFT", "displayed_as": "Draft"});
                one["created_at"] = now().into();
                one["total_amount"] = "216.0".into();
                all.push(one.clone());
                says(201, one)
            }
            other => panic!("{other:?}"),
        }
    })
}

// -- Holded, WooCommerce, Stripe, HubSpot, Pipedrive ----------------------------------------------------

pub(crate) fn holded_invoices(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": format!("h{n}"), "document_number": format!("F{n}"),
            "contact_name": "Panadería Sol", "contact_id": "c1", "date": "2026-12-01", "due_date": "2026-12-31",
            "total": 121, "payments_pending": 121, "currency": "eur", "status": "outstanding"})
    })
}

pub(crate) fn holded(invoices: Vec<Value>) -> Stand {
    Stand::start(move |asked| {
        if asked.h("authorization") != "Bearer good-key" {
            return says(
                401,
                json!({"type": "about:blank", "title": "Unauthorized", "status": 401, "detail": "Invalid token"}),
            );
        }
        let page = |all: Vec<Value>| {
            let limit = asked.number("limit", 50);
            assert!(limit <= 100);
            let from = asked.number("cursor", 0);
            let more = from + limit < all.len();
            let next = if more {
                json!((from + limit).to_string())
            } else {
                Value::Null
            };
            says(
                200,
                json!({"items": part(&all, from, limit), "cursor": next, "has_more": more}),
            )
        };
        match (
            asked.method.as_str(),
            asked.path.trim_start_matches("/api/v2"),
        ) {
            ("GET", "/invoices") => {
                assert_eq!(asked.q("status"), "outstanding");
                page(invoices.clone())
            }
            ("GET", "/contacts/search") => page(vec![
                json!({"id": "c1", "name": "Panadería Sol", "vat_number": "ESB12345678"}),
            ]),
            ("POST", "/contacts") => {
                let body = asked.json();
                if body["vat_number"] == "wrong" {
                    return says(
                        422,
                        json!({"title": "Validation error", "status": 422, "detail": "vat_number is not valid"}),
                    );
                }
                says(201, json!({"id": "c2"}))
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn woocommerce(orders: &Rows) -> Stand {
    let orders = Arc::clone(orders);
    Stand::start(move |asked| {
        let good = format!("Basic {}", crate::web_request::base64(b"ck_1:good-key"));
        if asked.h("authorization") != good {
            return says(
                401,
                json!({"code": "woocommerce_rest_cannot_view",
                "message": "Sorry, you cannot list resources.", "data": {"status": 401}}),
            );
        }
        let page = |all: &[Value]| {
            let size = asked.number("per_page", 10);
            assert!(size <= 100);
            says(
                200,
                part(all, (asked.number("page", 1) - 1) * size, size).into(),
            )
        };
        match (
            asked.method.as_str(),
            asked.path.trim_start_matches("/wp-json/wc/v3"),
        ) {
            ("GET", "/orders") => page(&orders.lock().unwrap()),
            ("GET", "/customers") => page(&[
                json!({"id": 3, "first_name": "Emma", "last_name": "Janssens", "email": "emma@example.com"}),
            ]),
            ("PUT", one) if one.starts_with("/orders/") => {
                let id: i64 = one.rsplit('/').next().unwrap().parse().unwrap();
                let mut all = orders.lock().unwrap();
                match all.iter_mut().find(|row| row["id"] == id) {
                    Some(row) => {
                        row["status"] = asked.json()["status"].clone();
                        says(200, row.clone())
                    }
                    None => says(
                        404,
                        json!({"code": "woocommerce_rest_shop_order_invalid_id", "message": "Invalid ID."}),
                    ),
                }
            }
            ("POST", one) if one.ends_with("/notes") => {
                assert_eq!(asked.json()["customer_note"], json!(false));
                says(201, json!({"id": 281, "note": asked.json()["note"]}))
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn woo_orders(count: usize) -> Vec<Value> {
    many(count, |n| {
        json!({"id": n + 700, "number": (n + 700).to_string(), "status": "processing", "currency": "EUR",
            "total": "29.35", "date_created": "2026-12-22T09:30:00",
            "billing": {"first_name": "Emma", "last_name": "Janssens", "company": "", "email": "emma@example.com"}})
    })
}

pub(crate) fn stripe(customers: &Rows) -> Stand {
    let customers = Arc::clone(customers);
    let mut keys = Keys::default();
    Stand::start(move |asked| {
        if asked.h("authorization") != "Bearer good-key" {
            return says(
                401,
                json!({"error": {"type": "invalid_request_error", "message": "Invalid API Key provided: good****bad"}}),
            );
        }
        let page = |all: Vec<Value>| {
            let limit = asked.number("limit", 10);
            assert!(limit <= 100);
            let after = asked.q("starting_after");
            let from = all
                .iter()
                .position(|one| one["id"] == after)
                .map_or(0, |at| at + 1);
            says(
                200,
                json!({"object": "list", "data": part(&all, from, limit), "has_more": from + limit < all.len()}),
            )
        };
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/v1/invoices") => page(many(150, |n| {
                json!({"id": format!("in_{n}"), "number": format!("S-{n}"),
                "customer": "cus_1", "customer_name": "Jenny", "customer_email": "jenny@example.com",
                "created": 1_766_570_400, "due_date": null, "total": 12_105, "amount_remaining": 12_105,
                "currency": if n == 2 { "jpy" } else { "eur" }, "status": "open"})
            })),
            ("GET", "/v1/customers") => {
                let all = customers.lock().unwrap();
                page(
                    all.iter()
                        .filter(|one| one["email"] == asked.q("email"))
                        .cloned()
                        .collect(),
                )
            }
            ("POST", "/v1/customers") => {
                assert_eq!(asked.h("content-type"), "application/x-www-form-urlencoded");
                let form: Map<String, Value> = pairs(std::str::from_utf8(&asked.body).unwrap())
                    .into_iter()
                    .map(|(name, value)| (name, value.into()))
                    .collect();
                let customers = &customers;
                keys.once(asked.h("idempotency-key"), || {
                    let mut one = Value::Object(form);
                    let mut all = customers.lock().unwrap();
                    one["id"] = format!("cus_{}", all.len() + 1).into();
                    all.push(one.clone());
                    says(200, one)
                })
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn hubspot(contacts: &Rows) -> Stand {
    let contacts = Arc::clone(contacts);
    Stand::start(move |asked| {
        if asked.h("authorization") != "Bearer good-key" {
            return says(
                401,
                json!({"status": "error", "message": "Authentication credentials not found.", "category": "INVALID_AUTHENTICATION"}),
            );
        }
        let body = asked.json();
        let path = asked.path.trim_start_matches("/crm/objects/2026-09");
        match (asked.method.as_str(), path) {
            ("POST", "/contacts/search" | "/deals/search") => {
                let all = contacts.lock().unwrap();
                let rule = &body["filterGroups"][0]["filters"][0];
                let found: Vec<Value> = (all.iter())
                    .filter(|one| {
                        rule.is_null()
                            || one["properties"][rule["propertyName"].as_str().unwrap()]
                                == rule["value"]
                    })
                    .cloned()
                    .collect();
                let limit = body["limit"].as_u64().unwrap_or(10) as usize;
                assert!(limit <= 200);
                let from: usize = body["after"].as_str().unwrap_or("0").parse().unwrap();
                let mut says_ = json!({"total": found.len(), "results": part(&found, from, limit)});
                if from + limit < found.len() {
                    says_["paging"] = json!({"next": {"after": (from + limit).to_string()}});
                }
                says(200, says_)
            }
            ("POST", "/contacts" | "/deals") => {
                let mut all = contacts.lock().unwrap();
                if path == "/contacts"
                    && all
                        .iter()
                        .any(|one| one["properties"]["email"] == body["properties"]["email"])
                {
                    return says(
                        409,
                        json!({"status": "error", "message": "Contact already exists. Existing ID: 1", "category": "CONFLICT"}),
                    );
                }
                let one = json!({"id": (all.len() + 1).to_string(), "properties": body["properties"], "createdAt": now()});
                all.push(one.clone());
                says(201, one)
            }
            ("PATCH", "/deals/1") => {
                says(200, json!({"id": "1", "properties": body["properties"]}))
            }
            ("POST", "/notes") => {
                assert_eq!(
                    body["associations"][0]["types"][0]["associationTypeId"],
                    json!(202)
                );
                says(201, json!({"id": "88"}))
            }
            other => panic!("{other:?}"),
        }
    })
}

pub(crate) fn task_lists() -> Stand {
    Stand::start(|asked| {
        if asked.h("authorization") != "Bearer good-key" {
            return says(401, json!({"error":"Unauthorized"}));
        }
        assert_eq!(asked.method, "GET");
        assert!((1..=100).contains(&asked.number("limit", 0)));
        match asked.path.as_str() {
            "/api/v1/projects" => says(
                200,
                json!({"results":[{"id":"A1","name":"Shop"}],"next_cursor":null}),
            ),
            "/api/v1/sections" => {
                assert_eq!(asked.q("project_id"), "A1");
                match asked.q("cursor") {
                    "" => says(
                        200,
                        json!({"results":[{"id":"B2","name":"Packing"}],"next_cursor":"b+2"}),
                    ),
                    "b+2" => says(
                        200,
                        json!({"results":[{"id":"B3","name":"Shipping"}],"next_cursor":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            "/api/1.0/projects/1001/sections" => {
                assert_eq!(asked.q("opt_fields"), "gid,name");
                match asked.q("offset") {
                    "" => says(
                        200,
                        json!({"data":[{"gid":"2002","name":"Packing"}],"next_page":{"offset":"b+2"}}),
                    ),
                    "b+2" => says(
                        200,
                        json!({"data":[{"gid":"2003","name":"Shipping"}],"next_page":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            "/api/v1/tasks" if !asked.q("section_id").is_empty() => {
                assert_eq!(asked.q("section_id"), "B2");
                assert!(asked.q("project_id").is_empty());
                match asked.q("cursor") {
                    "" => says(
                        200,
                        json!({"results":[{"id":"C3","content":"Pack","priority":3}],"next_cursor":"b+2"}),
                    ),
                    "b+2" => says(
                        200,
                        json!({"results":[{"id":"C4","content":"Ship","priority":4}],"next_cursor":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            "/api/1.0/sections/2002/tasks" => {
                assert_eq!(
                    asked.q("opt_fields"),
                    "gid,name,assignee.name,due_on,due_at,completed,permalink_url"
                );
                match asked.q("offset") {
                    "" => says(
                        200,
                        json!({"data":[{"gid":"3003","name":"Pack","completed":false}],"next_page":{"offset":"b+2"}}),
                    ),
                    "b+2" => says(
                        200,
                        json!({"data":[{"gid":"3004","name":"Ship","completed":true}],"next_page":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            "/api/v1/tasks" => {
                if asked.q("project_id").is_empty() {
                    return says(200, json!({"results":[],"next_cursor":null}));
                }
                assert_eq!(asked.q("project_id"), "A1");
                match asked.q("cursor") {
                    "" => says(
                        200,
                        json!({"results":[{"content":"Ship","id":"big-id","project_id":"A1","priority":4,"due":{"date":"2026-12-31"}}],"next_cursor":"next+/="}),
                    ),
                    "next+/=" => says(
                        200,
                        json!({"results":[{"content":"Review","id":"two","priority":1,"due":{"date":"2027-01-03T01:00:00Z","timezone":"America/New_York"}}],"next_cursor":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            "/api/1.0/workspaces" | "/api/1.0/workspaces/1001/projects" => says(
                200,
                json!({"data":[{"gid":"1001","name":"Workshop"}],"next_page":null}),
            ),
            "/api/1.0/projects/1001/tasks" => {
                assert_eq!(
                    asked.q("opt_fields"),
                    "gid,name,assignee.name,due_on,due_at,completed,permalink_url"
                );
                match asked.q("offset") {
                    "" => says(
                        200,
                        json!({"data":[{"gid":"3001","name":"Review","assignee":{"name":"Emma"},"due_on":"2026-12-31","due_at":null,"completed":false}],"next_page":{"offset":"b+2"}}),
                    ),
                    "b+2" => says(
                        200,
                        json!({"data":[{"gid":"3002","name":"Ship","assignee":null,"completed":true,"due_at":"2027-01-03T01:00:00Z","due_on":"2027-01-02"}],"next_page":null}),
                    ),
                    _ => says(400, json!({})),
                }
            }
            _ => says(404, json!({})),
        }
    })
}

pub(crate) fn pipedrive() -> Stand {
    Stand::start(|asked| {
        if asked.h("x-api-token") != "good-key" {
            return says(
                401,
                json!({"success": false, "error": "unauthorized access", "errorCode": 401}),
            );
        }
        let page = |all: Vec<Value>, wrap: bool| {
            let limit = asked.number("limit", 100);
            assert!(limit <= 500);
            let from = asked.number("cursor", 0);
            let more = from + limit < all.len();
            let next = if more {
                json!((from + limit).to_string())
            } else {
                Value::Null
            };
            let data = part(&all, from, limit);
            let data = if wrap {
                json!({"items": data})
            } else {
                json!(data)
            };
            says(
                200,
                json!({"success": true, "data": data, "additional_data": {"next_cursor": next}}),
            )
        };
        match (asked.method.as_str(), asked.path.as_str()) {
            ("GET", "/api/v2/deals") => page(
                many(120, |n| {
                    json!({"id": n, "title": format!("Deal {n}"),
                "value": 1500, "currency": "EUR", "status": asked.q("status"), "stage_id": 1})
                }),
                false,
            ),
            ("GET", "/api/v2/persons/search") => page(
                vec![
                    json!({"result_score": 0.9, "item": {"id": 87, "type": "person",
                "name": "Emma Janssens", "emails": ["emma@example.com"], "phones": ["+32 2 555"], "organization": {"id": 1, "name": "Bakery"}}}),
                ],
                true,
            ),
            ("POST", "/api/v2/deals" | "/api/v2/persons") => {
                if asked.json()["title"] == "wrong" {
                    return says(
                        400,
                        json!({"success": false, "error": "Validation failed", "error_info": "title: is not right"}),
                    );
                }
                let mut one = asked.json();
                one["id"] = 512.into();
                says(201, json!({"success": true, "data": one}))
            }
            ("PATCH", "/api/v2/deals/512") => {
                let mut one = asked.json();
                one["id"] = 512.into();
                says(200, json!({"success": true, "data": one}))
            }
            ("POST", "/api/v1/notes") => says(
                200,
                json!({"success": true, "data": {"id": 9, "content": asked.json()["content"]}}),
            ),
            other => panic!("{other:?}"),
        }
    })
}

// -- Microsoft --------------------------------------------------------------------------------------------

#[derive(Default)]
pub(crate) struct Office {
    pub rows: Vec<Value>,
    pub files: HashMap<String, Vec<u8>>,
    /// When the files were changed. Empty: right now.
    pub changed: String,
    /// It does not say what is in a file.
    pub no_hashes: bool,
    pub events: Vec<Value>,
    pub tasks: Vec<Value>,
}

/// The hash that Microsoft gives for a file, bit by bit as its documentation
/// describes it: each byte starts 11 bits further on a ring of 160 bits, and
/// the length is put over the last 64.
pub(crate) fn quick_xor_hash(bytes: &[u8]) -> String {
    let mut ring = [false; 160];
    for (at, byte) in bytes.iter().enumerate() {
        for bit in 0..8 {
            ring[(at * 11 + bit) % 160] ^= byte >> bit & 1 == 1;
        }
    }
    for bit in 0..64 {
        ring[96 + bit] ^= (bytes.len() as u64) >> bit & 1 == 1;
    }
    let hash: Vec<u8> = (ring.chunks(8))
        .map(|bits| (0..8).fold(0, |byte, bit| byte | (u8::from(bits[bit]) << bit)))
        .collect();
    crate::web_request::base64(&hash)
}

/// The sign-in and the parts of Microsoft Graph that the list of apps uses.
pub(crate) fn office(office: &Arc<Mutex<Office>>) -> Stand {
    let office = Arc::clone(office);
    let mut given = 0;
    let port = Arc::new(Mutex::new(String::new()));
    let own = Arc::clone(&port);
    let stand = Stand::start(move |asked: &Asked| {
        let own = own.lock().unwrap().clone();
        if asked.path.ends_with("/oauth2/v2.0/token") {
            given += 1;
            return says(
                200,
                json!({"access_token": format!("pass-{given}"), "expires_in": 3600,
                "refresh_token": format!("renewal-{given}")}),
            );
        }
        if asked.path.starts_with("/download/") {
            assert_eq!(asked.h("authorization"), "", "a pass went to a file");
            let name = asked.path.trim_start_matches("/download/");
            return file(&office.lock().unwrap().files[name]);
        }
        if asked.h("authorization") != format!("Bearer pass-{given}") {
            return says(
                401,
                json!({"error": {"code": "InvalidAuthenticationToken", "message": "Lifetime validation failed, the token is expired."}}),
            );
        }
        let mut office = office.lock().unwrap();
        let path = asked.path.trim_start_matches("/v1.0").to_string();
        let linked = |all: Vec<Value>, size: usize| {
            let from = asked.number("skiptoken", 0);
            let mut out = json!({"value": part(&all, from, size)});
            if from + size < all.len() {
                out["@odata.nextLink"] =
                    format!("{own}/v1.0{path}?skiptoken={}", from + size).into();
            }
            says(200, out)
        };
        let missing = || {
            says(
                404,
                json!({"error": {"code": "itemNotFound", "message": "The resource could not be found."}}),
            )
        };
        let table = "/me/drive/root:/Documents/Orders.xlsx:/workbook/tables/Table1";
        let drive = path
            .strip_prefix("/me/drive/root")
            .or_else(|| path.strip_prefix("/sites/site-1/drive/root"));
        if let Some(rest) = path.strip_prefix(table) {
            return match (asked.method.as_str(), rest) {
                ("GET", "/columns") => says(
                    200,
                    json!({"value": [{"name": "Customer", "index": 0}, {"name": "Amount", "index": 1}]}),
                ),
                ("GET", "/rows") => {
                    let rows: Vec<Value> = (office.rows.iter().enumerate())
                        .map(|(at, row)| json!({"index": at, "values": [row]}))
                        .collect();
                    says(
                        200,
                        json!({"value": part(&rows, asked.number("$skip", 0), asked.number("$top", 1000))}),
                    )
                }
                ("POST", "/rows") => {
                    let rows = asked.json()["values"].as_array().unwrap().clone();
                    office.rows.extend(rows);
                    says(
                        201,
                        json!({"index": office.rows.len() - 1, "values": asked.json()["values"]}),
                    )
                }
                other => panic!("{other:?}"),
            };
        }
        if path == "/sites/contoso.sharepoint.com:/sites/finance" {
            return says(200, json!({"id": "site-1"}));
        }
        if let Some(rest) = drive {
            if let Some(folder) = rest.strip_suffix("/children") {
                let folder = folder
                    .trim_start_matches(":/")
                    .trim_end_matches(':')
                    .to_string();
                let mut names: Vec<_> = office.files.keys().cloned().collect();
                names.sort();
                let all: Vec<Value> = (names.iter())
                    .filter(|name| name.rsplit_once('/').map_or("", |(folder, _)| folder) == folder)
                    .map(|name| json!({"id": name, "name": name.rsplit('/').next(), "size": office.files[name].len(),
                        "lastModifiedDateTime": "2026-12-20T08:15:00Z", "webUrl": "https://example.com"}))
                    .collect();
                return linked(all, 2);
            }
            let name = rest.trim_start_matches(":/");
            if let Some(name) = name.strip_suffix(":/content") {
                if office.files.contains_key(name)
                    && asked.q("@microsoft.graph.conflictBehavior") == "fail"
                {
                    return says(
                        409,
                        json!({"error": {"code": "nameAlreadyExists", "message": "The specified item name already exists."}}),
                    );
                }
                office.files.insert(name.into(), asked.body.clone());
                return says(
                    201,
                    json!({"id": name, "name": name.rsplit('/').next(), "size": asked.body.len(), "webUrl": "https://example.com"}),
                );
            }
            return match office.files.get(name) {
                Some(bytes) => {
                    let changed = match office.changed.as_str() {
                        "" => now(),
                        changed => changed.to_string(),
                    };
                    let mut file = json!({"mimeType": "application/pdf"});
                    if !office.no_hashes {
                        file["hashes"] = json!({"quickXorHash": quick_xor_hash(bytes)});
                    }
                    says(
                        200,
                        json!({"id": name, "name": name.rsplit('/').next(), "size": bytes.len(), "file": file,
                        "lastModifiedDateTime": changed, "webUrl": "https://example.com",
                        "@microsoft.graph.downloadUrl": format!("{own}/download/{name}")}),
                    )
                }
                None => missing(),
            };
        }
        match (asked.method.as_str(), path.as_str()) {
            ("GET", "/me/calendar/calendarView") => {
                assert!(asked.q("startDateTime") < asked.q("endDateTime"));
                assert_eq!(asked.h("prefer"), "outlook.timezone=\"UTC\"");
                let day = |text: &str| text.get(..16).unwrap_or("").to_string();
                let (from, to) = (day(asked.q("startDateTime")), day(asked.q("endDateTime")));
                let within = office.events.iter().filter(|one| {
                    let time = |name: &str| day(one[name]["dateTime"].as_str().unwrap_or(""));
                    time("start") < to && time("end") > from
                });
                linked(within.cloned().collect(), 10)
            }
            ("POST", "/me/events") => {
                let mut one = asked.json();
                one["id"] = format!("event-{}", office.events.len()).into();
                one["webLink"] = "https://outlook.example.com/1".into();
                office.events.push(one.clone());
                says(201, one)
            }
            ("GET", "/me/todo/lists") => linked(
                vec![
                    json!({"id": "LIST=1", "displayName": "Tasks"}),
                    json!({"id": "LIST=2", "displayName": "Shop"}),
                ],
                1,
            ),
            ("GET", "/me/todo/lists/LIST=2/tasks") => {
                let size = if office.tasks.len() > 50 { 100 } else { 2 };
                linked(office.tasks.clone(), size)
            }
            ("POST", "/me/todo/lists/LIST=2/tasks") => {
                let mut one = asked.json();
                one["id"] = format!("task-{}", office.tasks.len()).into();
                one["createdDateTime"] = now().into();
                one["status"] = "notStarted".into();
                office.tasks.push(one.clone());
                says(201, one)
            }
            _ => missing(),
        }
    });
    *port.lock().unwrap() = stand.url();
    stand
}
