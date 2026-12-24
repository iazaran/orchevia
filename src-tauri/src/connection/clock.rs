//! Pairing codes and browser requests are valid for minutes, so they fail when
//! a clock is wrong. Compare this computer's clock with the relay's to say why.
use chrono::{DateTime, Utc};
use std::sync::atomic::{AtomicI64, Ordering};

/// Milliseconds this computer is ahead of the relay, negative when behind.
/// Zero means right, or not known yet.
#[cfg(not(test))]
static AHEAD: AtomicI64 = AtomicI64::new(0);
// Each test runs on its own thread and may use another clock.
#[cfg(test)]
thread_local!(static AHEAD: AtomicI64 = const { AtomicI64::new(0) });

/// How far ahead a clock is that was read before and after a request, given
/// the answer's `Date`. That date has whole seconds and any time in between is
/// possible, so a slow answer is not mistaken for a wrong clock.
fn difference(before: i64, after: i64, date: i64) -> i64 {
    if before > date + 999 {
        before - (date + 999)
    } else {
        (after - date).min(0)
    }
}
/// Learn the difference from an answer of the relay.
pub(super) fn observe(before: i64, response: &reqwest::Response) {
    let date = response
        .headers()
        .get("date")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| DateTime::parse_from_rfc2822(v).ok());
    if let Some(date) = date {
        let after = Utc::now().timestamp_millis();
        set(difference(before, after, date.timestamp_millis()));
    }
}
#[cfg(not(test))]
fn set(ahead: i64) {
    AHEAD.store(ahead, Ordering::Relaxed);
}
#[cfg(not(test))]
pub(super) fn ahead() -> i64 {
    AHEAD.load(Ordering::Relaxed)
}
#[cfg(test)]
pub(super) fn set(ahead: i64) {
    AHEAD.with(|a| a.store(ahead, Ordering::Relaxed));
}
#[cfg(test)]
pub(super) fn ahead() -> i64 {
    AHEAD.with(|a| a.load(Ordering::Relaxed))
}
/// For example "about 5 minutes ahead".
pub(super) fn describe(ahead: i64) -> String {
    let seconds = ahead.unsigned_abs().div_ceil(1000);
    // Whole words, because each language has its own for one and for many.
    let count = |half: u64, unit: u64| (seconds + half) / unit;
    let time = match seconds {
        1 => "1 second".to_owned(),
        0..=89 => format!("{seconds} seconds"),
        90..=3569 => format!("{} minutes", count(30, 60)),
        3570..=5399 => "1 hour".to_owned(),
        5400..=129_599 => format!("{} hours", count(1800, 3600)),
        _ => format!("{} days", count(43_200, 86_400)),
    };
    if ahead > 0 {
        format!("about {time} ahead")
    } else {
        format!("about {time} behind")
    }
}
/// A message for this computer when its clock is far enough off that browsers
/// refuse to work with it.
pub(super) fn warning(ahead: i64) -> Option<String> {
    (!(-30_000..90_000).contains(&ahead)).then(|| {
        format!(
            "The clock on this computer is {}. Turn on automatic date and time. Browsers cannot use this computer until then.",
            describe(ahead)
        )
    })
}
/// Whether a secure connection failed because of the date. The certificate of
/// a public service is current, so the date of this computer is not.
pub(super) fn broke_connection(error: &reqwest::Error) -> bool {
    certificate_date(&format!("{error:?}"))
}
fn certificate_date(error: &str) -> bool {
    error.contains("InvalidCertificate(")
        && ["(Expired", "(NotValidYet"]
            .iter()
            .any(|s| error.contains(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_answers_are_not_a_wrong_clock() {
        // The relay answered somewhere between 10.0 and 10.999 seconds.
        assert_eq!(difference(10_000, 10_200, 10_000), 0);
        assert_eq!(difference(2_000, 11_000, 10_000), 0);
        assert_eq!(difference(10_999, 19_000, 10_000), 0);
        assert_eq!(difference(310_999, 311_500, 10_000), 300_000);
        assert_eq!(difference(3_000, 4_000, 10_000), -6_000);
    }

    #[test]
    fn differences_read_naturally() {
        for (ahead, text) in [
            (1_000, "about 1 second ahead"),
            (-45_000, "about 45 seconds behind"),
            (300_000, "about 5 minutes ahead"),
            (89_000, "about 89 seconds ahead"),
            (90_000, "about 2 minutes ahead"),
            (-3_600_000, "about 1 hour behind"),
            (5_399_000, "about 1 hour ahead"),
            (5_400_000, "about 2 hours ahead"),
            (7_200_000, "about 2 hours ahead"),
            (-31_536_000_000, "about 365 days behind"),
        ] {
            assert_eq!(describe(ahead), text);
        }
        for usable in [0, -29_000, 60_000] {
            assert_eq!(warning(usable), None);
        }
        assert!(warning(-31_000)
            .unwrap()
            .contains("about 31 seconds behind"));
        assert!(warning(120_000).unwrap().contains("about 2 minutes ahead"));
    }

    #[test]
    fn a_certificate_outside_its_dates_points_to_the_clock() {
        for (error, expected) in [
            ("InvalidCertificate(ExpiredContext { time: 1 })", true),
            ("InvalidCertificate(Expired)", true),
            ("InvalidCertificate(NotValidYetContext { time: 1 })", true),
            ("InvalidCertificate(UnknownIssuer)", false),
            ("ConnectionRefused", false),
        ] {
            assert_eq!(certificate_date(error), expected, "{error}");
        }
    }

    #[tokio::test]
    #[ignore = "opens a public test site with an expired certificate"]
    async fn an_expired_certificate_is_recognized() {
        let request = super::super::client()
            .unwrap()
            .get("https://expired-rsa-dv.ssl.com/");
        let error = request.send().await.unwrap_err();
        assert!(broke_connection(&error), "{error:?}");
    }
}
