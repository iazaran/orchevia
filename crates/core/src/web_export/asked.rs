//! Who wanted an address that the window did not open. Linux and macOS report
//! the address alone, for the page and for every frame in it. A frame is only
//! a part of the page: opened as a page of its own, it would lose the page
//! around it. So the script in the page says what it saw, and here is decided
//! what it means. Also here: what a website says when it does not accept the
//! window.

use super::site_of;
use reqwest::Url;

/// An address that the window did not open.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Away {
    pub address: String,
    /// The system says that it was for a whole page: a new window, or any
    /// address on Windows, which does not report frames.
    pub whole: bool,
}

/// What the script in the page saw.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Around {
    /// The websites of the frames in the page.
    pub frames: Vec<String>,
    /// There is a frame, also one that does not say where it is.
    pub framed: bool,
    /// The websites that the page itself wanted to go to a moment ago.
    pub goes: Vec<String>,
    /// The page was on its way to another one.
    pub leaving: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asker {
    /// The page itself wants to go there.
    Page,
    /// The page has nothing else that could have asked.
    SeemsPage,
    /// A frame in the page wants to show it.
    Part,
    /// The page has frames, and nothing says whether it was one of them.
    Unclear,
}

pub fn who_asked(away: &Away, around: &Around) -> Asker {
    let site = site_of(&away.address);
    let among = |sites: &[String]| site.as_ref().is_some_and(|site| sites.contains(site));
    if away.whole || among(&around.goes) {
        Asker::Page
    } else if among(&around.frames) || is_robot_check(&away.address) {
        Asker::Part
    } else if around.leaving || !around.framed {
        Asker::SeemsPage
    } else {
        Asker::Unclear
    }
}

/// Services that show “I am not a robot” in a frame of another website.
const ROBOT_CHECKS: [&str; 7] = [
    "challenges.cloudflare.com",
    "hcaptcha.com",
    "recaptcha.net",
    "arkoselabs.com",
    "funcaptcha.com",
    "captcha-delivery.com",
    "friendlycaptcha.com",
];

pub fn is_robot_check(address: &str) -> bool {
    let Ok(url) = Url::parse(address) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    let of = |name: &str| {
        host.strip_suffix(name)
            .is_some_and(|front| front.is_empty() || front.ends_with('.'))
    };
    ROBOT_CHECKS.iter().any(|name| of(name))
        || (of("google.com") && url.path().starts_with("/recaptcha/"))
}

/// Parts of an address, without `-` and `_`.
const REFUSED_PAGES: [&str; 4] = [
    "unsupportedbrowser",
    "browsernotsupported",
    "browserunsupported",
    "disalloweduseragent",
];
/// In a title or a heading, in small letters. A sentence in the text of a page
/// is often only advice for old browsers.
const REFUSED_WORDS: [&str; 18] = [
    "browser is not supported",
    "browser isn't supported",
    "browser not supported",
    "browser is no longer supported",
    "unsupported browser",
    "browser or app may not be secure",
    "disallowed_useragent",
    "browser wird nicht unterstützt",
    "browser nicht unterstützt",
    "browser oder diese app ist unter umständen nicht sicher",
    "navigateur n'est pas pris en charge",
    "navigateur non pris en charge",
    "navigateur ou cette application ne sont peut-être pas sécurisés",
    "browser wordt niet ondersteund",
    "browser of app is mogelijk niet veilig",
    "navegador no es compatible",
    "navegador no compatible",
    "navegador o esta aplicación no sean seguros",
];

/// Whether the website says that it does not work in this window. `says`: the
/// title and the headings of the page.
pub fn refuses_window(address: &str, says: &str) -> bool {
    let by_address = Url::parse(address).is_ok_and(|url| {
        let google = url.host_str() == Some("accounts.google.com");
        let path = url.path().to_ascii_lowercase();
        (google && path.ends_with("/signin/rejected"))
            || path
                .split(['/', '.'])
                .any(|part| REFUSED_PAGES.contains(&part.replace(['-', '_'], "").as_str()))
    });
    let says = says.replace('’', "'").to_lowercase();
    by_address || REFUSED_WORDS.iter().any(|words| says.contains(words))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOGIN: &str = "https://login.example.org/authorize?state=1";
    const SITE: &str = "https://login.example.org";
    const CHECK: &str = "https://challenges.cloudflare.com/turnstile/f/x?y=1";

    fn away(address: &str) -> Away {
        Away {
            address: address.into(),
            whole: false,
        }
    }

    fn with_frames(frames: &[&str]) -> Around {
        Around {
            frames: frames.iter().map(ToString::to_string).collect(),
            framed: true,
            ..Around::default()
        }
    }

    #[test]
    fn a_frame_is_a_part_and_the_rest_is_the_page() {
        // Nothing else can have asked in a page without frames, or without a page.
        assert_eq!(
            who_asked(&away(LOGIN), &Around::default()),
            Asker::SeemsPage
        );
        let framed = with_frames(&[SITE]);
        assert_eq!(who_asked(&away(LOGIN), &framed), Asker::Part);
        // The person pressed a link to the website that also has a frame here.
        let goes = Around {
            goes: vec![SITE.into()],
            ..framed.clone()
        };
        assert_eq!(who_asked(&away(LOGIN), &goes), Asker::Page);
        // Windows and a new window say it themselves.
        let whole = Away {
            whole: true,
            ..away(LOGIN)
        };
        assert_eq!(who_asked(&whole, &framed), Asker::Page);
        // A page of the website itself that leads on to the sign-in.
        let other = with_frames(&["https://ads.example.net"]);
        let leaving = Around {
            leaving: true,
            ..other.clone()
        };
        assert_eq!(who_asked(&away(LOGIN), &leaving), Asker::SeemsPage);
        // A frame can go on by itself, and then it does not say where it is.
        assert_eq!(who_asked(&away(LOGIN), &other), Asker::Unclear);
    }

    #[test]
    fn a_robot_check_is_a_part_also_when_its_frame_is_hidden() {
        for around in [Around::default(), with_frames(&["https://ads.example.net"])] {
            assert_eq!(who_asked(&away(CHECK), &around), Asker::Part);
        }
        for check in [
            "https://newassets.hcaptcha.com/captcha/v1/x",
            "https://www.google.com/recaptcha/api2/anchor?k=1",
            "https://www.recaptcha.net/recaptcha/api2/anchor",
        ] {
            assert!(is_robot_check(check), "{check}");
        }
        for other in [
            LOGIN,
            "https://www.google.com/search?q=recaptcha",
            "https://nothcaptcha.com/",
            "https://hcaptcha.com.example.org/",
            "about:blank",
            "",
        ] {
            assert!(!is_robot_check(other), "{other}");
        }
    }

    #[test]
    fn a_website_that_does_not_accept_the_window_is_heard() {
        let page = "https://shop.example.com/login";
        for (address, says) in [
            ("https://accounts.google.com/v3/signin/rejected?rrk=46", ""),
            ("https://shop.example.com/unsupported-browser", ""),
            ("https://shop.example.com/browser_not_supported.html", ""),
            (
                page,
                "Couldn’t sign you in · This browser or app may not be secure",
            ),
            (page, "Your browser isn’t supported"),
            (page, "Ihr Browser wird nicht unterstützt"),
            (page, "Votre navigateur n’est pas pris en charge"),
        ] {
            assert!(refuses_window(address, says), "{address} {says}");
        }
        for (address, says) in [
            (page, "Sign in"),
            (page, ""),
            ("https://shop.example.com/signin/rejected", "Orders"),
            (
                "https://shop.example.com/supported-browsers",
                "Supported browsers",
            ),
            ("", ""),
        ] {
            assert!(!refuses_window(address, says), "{address} {says}");
        }
    }
}
