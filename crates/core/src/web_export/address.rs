//! Which addresses a website export may open, and what is kept of them.

use reqwest::Url;
use serde::{Deserialize, Serialize};

/// Names of values that sign somebody in or belong to one visit.
const SECRET_NAMES: [&str; 26] = [
    "token",
    "session",
    "sessionid",
    "sess",
    "sid",
    "auth",
    "authorization",
    "authuser",
    "password",
    "passwd",
    "pwd",
    "pass",
    "secret",
    "key",
    "apikey",
    "code",
    "state",
    "nonce",
    "ticket",
    "signature",
    "sig",
    "jwt",
    "csrf",
    "xsrf",
    "otp",
    "samlresponse",
];
const MAX_ADDRESS: usize = 2_000;

fn is_here(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

/// The address when it is encrypted, or on this computer.
fn safe(address: &str) -> Option<Url> {
    let url = Url::parse(address.trim()).ok()?;
    let scheme = url.scheme() == "https" || (url.scheme() == "http" && is_here(&url));
    (scheme && url.host_str().is_some_and(|host| !host.is_empty())).then_some(url)
}

/// What a person typed as a full address.
pub fn typed_address(text: &str) -> Result<String, String> {
    let text = text.trim();
    let full = match text.split_once("://") {
        Some(_) => text.to_string(),
        None if text.starts_with("localhost") || text.starts_with("127.0.0.1") => {
            format!("http://{text}")
        }
        None => format!("https://{text}"),
    };
    let url = Url::parse(&full)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .filter(|url| {
            url.host_str()
                .is_some_and(|h| h.contains('.') || is_here(url))
        })
        .ok_or("Enter the address of the website, such as https://www.example.com.")?;
    if safe(url.as_str()).is_none() {
        return Err("This address starts with http://, so others could read along. Orchevia opens only encrypted websites here: use https://.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Leave the user name and the password out of the address. You sign in on the website itself.".into());
    }
    if url.as_str().len() > MAX_ADDRESS {
        return Err("This address is too long.".into());
    }
    Ok(url.to_string())
}

/// `https://shop.example.com`, for an address that may be opened at all.
pub fn site_of(address: &str) -> Option<String> {
    safe(address).map(|url| url.origin().ascii_serialization())
}

/// `shop.example.com`, for a person.
pub fn site_name(address: &str) -> String {
    let url = Url::parse(address).ok();
    let host = url.as_ref().and_then(Url::host_str).unwrap_or(address);
    let port = url.as_ref().and_then(Url::port);
    port.map_or(host.to_string(), |port| format!("{host}:{port}"))
}

/// Whether an address belongs to the site: the same host, with or without
/// `www.`, or a part of it. Another name of the same company is another site.
pub fn same_site(site: &str, address: &str) -> bool {
    let (Some(site), Some(other)) = (safe(site), safe(address)) else {
        return false;
    };
    if site.origin() == other.origin() {
        return true;
    }
    let usual = |url: &Url| url.scheme() == "https" && url.port().is_none();
    let (Some(own), Some(host)) = (site.host_str(), other.host_str()) else {
        return false;
    };
    let base = own.strip_prefix("www.").unwrap_or(own);
    // The digits of an address are no name with parts.
    let named = own.chars().any(|c| c.is_ascii_alphabetic()) && base.contains('.');
    usual(&site)
        && usual(&other)
        && named
        && (host == base
            || host
                .strip_suffix(base)
                .is_some_and(|front| front.ends_with('.')))
}

/// Some servers write the session behind the path: `/list;jsessionid=…`.
fn plain_path(url: &Url) -> String {
    let parts = url.path().split('/');
    let bare: Vec<&str> = parts
        .map(|part| part.split(';').next().unwrap_or(""))
        .collect();
    bare.join("/")
}

/// The page without its query and fragment: `https://shop.example.com/orders`.
pub fn page_of(address: &str) -> Option<String> {
    let url = safe(address)?;
    let path = plain_path(&url);
    Some(format!("{}{path}", url.origin().ascii_serialization()))
}

/// A value of the address that the person can see and leave out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryValue {
    pub name: String,
    pub value: String,
}

/// The first address, as it is stored.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    pub address: String,
    pub query: Vec<QueryValue>,
    /// Names of values that look like a secret, so they are never kept.
    pub left_out: Vec<String>,
}

fn looks_secret(name: &str, value: &str) -> bool {
    let words: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(str::to_ascii_lowercase)
        .collect();
    let whole = words.concat();
    let named = |word: &str| SECRET_NAMES.contains(&word);
    let inside = [
        "session",
        "sessid",
        "token",
        "passw",
        "secret",
        "signature",
        "apikey",
    ];
    if named(&whole)
        || words.iter().any(|word| named(word))
        || inside.iter().any(|part| whole.contains(part))
    {
        return !value.is_empty();
    }
    // `eyJ…` is a signed token.
    if value.starts_with("eyJ") && value.len() > 20 {
        return true;
    }
    // A number of a customer is short, and so is a word. A long mix is a key.
    let longest = value
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(|part| {
            let digits = part.bytes().any(|b| b.is_ascii_digit());
            let letters = part.bytes().any(|b| b.is_ascii_alphabetic());
            if digits && letters {
                part.len()
            } else {
                0
            }
        })
        .max();
    longest.is_some_and(|length| length >= 20)
}

/// What is kept of the address where the showing starts: no fragment, no user
/// name and nothing that looks like a session.
pub fn clean_start(address: &str) -> Result<Start, String> {
    let url = safe(address).ok_or("This page has no safe web address.")?;
    let page = page_of(address).ok_or("This page has no safe web address.")?;
    let mut clean = Url::parse(&page).map_err(|_| "This page has no safe web address.")?;
    let mut start = Start::default();
    for (name, value) in url.query_pairs() {
        if looks_secret(&name, &value) {
            start.left_out.push(name.into_owned());
        } else {
            start.query.push(QueryValue {
                name: name.into_owned(),
                value: value.into_owned(),
            });
        }
    }
    if url.path() != plain_path(&url) {
        start.left_out.push("session".into());
    }
    with_query(&mut clean, &start.query);
    if clean.as_str().len() > MAX_ADDRESS {
        return Err("This address is too long to repeat it.".into());
    }
    start.address = clean.to_string();
    Ok(start)
}

fn with_query(url: &mut Url, query: &[QueryValue]) {
    url.set_query(None);
    if !query.is_empty() {
        let pairs = query.iter().map(|q| (&q.name, &q.value));
        url.query_pairs_mut().extend_pairs(pairs);
    }
}

/// The same address without the values that the person does not want.
pub(super) fn without(start: &Start, dropped: &[String]) -> Result<String, String> {
    let mut url = Url::parse(&start.address).map_err(|_| "This page has no safe web address.")?;
    let kept: Vec<QueryValue> = start
        .query
        .iter()
        .filter(|value| !dropped.contains(&value.name))
        .cloned()
        .collect();
    with_query(&mut url, &kept);
    Ok(url.to_string())
}

/// Words in an address that lead to a sign-in.
const SIGN_IN_WORDS: [&str; 16] = [
    "login",
    "signin",
    "logon",
    "sso",
    "saml",
    "saml2",
    "oauth",
    "oauth2",
    "openid",
    "auth",
    "authorize",
    "authenticate",
    "accounts",
    "anmelden",
    "connexion",
    "inloggen",
];

/// Whether an address that was not opened wanted to know who is there.
pub(super) fn looks_like_sign_in(address: &str) -> bool {
    let Some(url) = safe(address) else {
        return false;
    };
    let host = url.host_str().unwrap_or("").split('.').next().unwrap_or("");
    let known = |word: &str| SIGN_IN_WORDS.contains(&word);
    let path = plain_path(&url).to_ascii_lowercase();
    let mut parts = path.split(['/', '.']);
    known(host) || parts.any(|part| known(&part.replace(['-', '_'], "")))
}

/// `/orders/page/2` and `/orders` are pages of one list.
fn list_path(page: &str) -> String {
    let mut path = String::new();
    let mut digits = false;
    for c in page.trim_end_matches('/').chars() {
        if !c.is_ascii_digit() {
            path.push(c);
        } else if !digits {
            path.push('#');
        }
        digits = c.is_ascii_digit();
    }
    let mut parts: Vec<&str> = path.split('/').collect();
    if parts.last() == Some(&"#") && parts.len() > 4 {
        parts.pop();
        if matches!(
            parts.last(),
            Some(&("page" | "p" | "pages" | "seite" | "pagina" | "página"))
        ) {
            parts.pop();
        }
    }
    parts.join("/")
}

/// Whether `page` can be another page of the list on `list`.
pub fn next_page_fits(list: &str, page: &str) -> bool {
    site_of(list).is_some_and(|site| site_of(page) == Some(site))
        && list_path(list) == list_path(page)
}

/// Whether the window may open this address while repeating.
pub fn may_open(pages: &[String], list: Option<&str>, address: &str) -> bool {
    if address == "about:blank" {
        return true;
    }
    let Some(page) = page_of(address) else {
        return false;
    };
    pages.contains(&page) || list.is_some_and(|list| next_page_fits(list, &page))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_person_types_becomes_a_safe_address() {
        assert_eq!(
            typed_address(" shop.example.com/orders ").unwrap(),
            "https://shop.example.com/orders"
        );
        assert_eq!(
            typed_address("localhost:4180").unwrap(),
            "http://localhost:4180/"
        );
        assert!(typed_address("http://shop.example.com")
            .unwrap_err()
            .contains("https://"));
        for bad in [
            "",
            "orders",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost",
            "https://",
            "https://me:pw@shop.example.com",
        ] {
            assert!(typed_address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_site_is_its_host_and_its_parts() {
        let site = "https://www.example.com";
        for own in [
            "https://www.example.com/a?b=1",
            "https://example.com/",
            "https://app.example.com/x",
        ] {
            assert!(same_site(site, own), "{own}");
        }
        for other in [
            "http://www.example.com/",
            "https://example.com.bad.example/",
            "https://badexample.com/",
            "https://example.org/",
            "https://www.example.com:8443/",
            "data:text/html,x",
            "about:blank",
        ] {
            assert!(!same_site(site, other), "{other}");
        }
        // A part of a site is not the whole company.
        assert!(!same_site(
            "https://app.example.com",
            "https://login.example.com"
        ));
        assert!(!same_site("http://127.0.0.1:4180", "http://localhost:4180"));
        assert!(!same_site("http://127.0.0.1:4180", "http://127.0.0.1:4181"));
        assert!(!same_site("https://1.2.3.4", "https://9.1.2.3.4"));
    }

    #[test]
    fn sessions_and_tokens_never_stay_in_an_address() {
        let start = clean_start(
            "https://shop.example.com/list;jsessionid=8A7F?status=open&page=2&PHPSESSID=abc&access_token=x1&from=2026-12-01&q=caf%C3%A9+noir#top",
        )
        .unwrap();
        assert_eq!(
            start.address,
            "https://shop.example.com/list?status=open&page=2&from=2026-12-01&q=caf%C3%A9+noir"
        );
        assert_eq!(start.left_out, ["PHPSESSID", "access_token", "session"]);
        assert_eq!(start.query.len(), 4);
        for secret in [
            "sid=1",
            "state=ab",
            "X-Amz-Signature=ab",
            "csrf-token=1",
            "x=eyJhbGciOiJIUzI1NiJ9.e30.abc",
            "v=9f8e7d6c5b4a39281706f5e4d3c2b1a0",
        ] {
            let start = clean_start(&format!("https://a.example/x?{secret}")).unwrap();
            assert_eq!(start.address, "https://a.example/x", "{secret}");
            assert_eq!(start.left_out.len(), 1, "{secret}");
        }
        // A project of its own, a sorting and a search stay.
        for plain in [
            "project=3f2504e0-4f89-11d3-9a0c-0305e82c3301",
            "sort=created_at_descending",
            "keyword=lamp",
            "country=be",
        ] {
            let address = format!("https://a.example/x?{plain}");
            assert_eq!(clean_start(&address).unwrap().address, address);
        }
        assert!(clean_start("https://me:pw@a.example/x").unwrap().address == "https://a.example/x");
        // Cleaning again changes nothing: a stored address is checked this way.
        let once = clean_start("https://a.example/x?b=%20c&d").unwrap().address;
        assert_eq!(clean_start(&once).unwrap().address, once);
    }

    #[test]
    fn a_way_to_the_sign_in_is_recognised() {
        for yes in [
            "https://login.example.com/x",
            "https://a.example/Account/LogOn",
            "https://a.example/users/sign_in?next=%2Forders",
            "https://a.example/login.php",
            "https://id.example/realms/shop/protocol/openid/auth",
        ] {
            assert!(looks_like_sign_in(yes), "{yes}");
        }
        for no in [
            "https://a.example/orders",
            "https://a.example/x?to=login",
            "https://a.example/authors",
            "about:blank",
        ] {
            assert!(!looks_like_sign_in(no), "{no}");
        }
    }

    #[test]
    fn a_person_can_leave_a_value_out() {
        let start = clean_start("https://a.example/x?status=open&mail=me").unwrap();
        assert_eq!(
            without(&start, &["mail".into()]).unwrap(),
            "https://a.example/x?status=open"
        );
        assert_eq!(
            without(&start, &["mail".into(), "status".into()]).unwrap(),
            "https://a.example/x"
        );
    }

    #[test]
    fn repeating_opens_only_what_was_shown_and_more_pages_of_the_list() {
        let pages = vec![
            "https://shop.example.com/".to_string(),
            "https://shop.example.com/orders".to_string(),
        ];
        let list = Some("https://shop.example.com/orders");
        for fine in [
            "https://shop.example.com/orders?page=7",
            "https://shop.example.com/orders/page/2",
            "https://shop.example.com/orders/2",
            "https://shop.example.com/#x",
            "about:blank",
        ] {
            assert!(may_open(&pages, list, fine), "{fine}");
        }
        for not in [
            "https://shop.example.com/orders/2/delete",
            "https://shop.example.com/login",
            "https://login.example.com/orders",
            "http://shop.example.com/orders",
            "data:text/html,hi",
            "blob:https://shop.example.com/1",
        ] {
            assert!(!may_open(&pages, list, not), "{not}");
        }
        assert!(!may_open(&pages, None, "https://shop.example.com/orders/2"));
        assert!(next_page_fits(
            "https://a.example/list/page/1",
            "https://a.example/list/page/12"
        ));
        assert!(!next_page_fits("https://a.example/", "https://a.example/7"));
    }
}
