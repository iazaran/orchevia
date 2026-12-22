//! When to contact the relay. All connected computers share its capacity, so
//! an unchanged computer stays quiet and a relay that cannot answer is asked
//! less often.
use std::time::{Duration, Instant};

const SECOND: Duration = Duration::from_secs(1);
/// How often to check an idle socket, and how long to wait for an answer.
pub(super) const PING: Duration = Duration::from_secs(30);

/// What the live socket offers right now.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) enum Channel {
    #[default]
    Closed,
    /// Open, but the relay did not announce an idle period (1.0.2 and older).
    Open,
    /// The relay sends `wake` and `sync` when something changes, so routine
    /// check-ins only repair a lost hint. They may be this far apart.
    Idle(Duration),
}

/// Plain text messages from the relay. Everything else is an encrypted read
/// or belongs to a newer relay.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Hint {
    /// New mail for this computer.
    Wake,
    /// Something changed on the web: a draft, permissions, appearance, access.
    Sync,
    /// Routine check-ins may be this far apart while this socket is open.
    Idle(Duration),
}
impl Hint {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "wake" => Some(Self::Wake),
            "sync" => Some(Self::Sync),
            _ => {
                let seconds = text.strip_prefix("idle:")?;
                if !seconds.bytes().all(|c| c.is_ascii_digit()) {
                    return None;
                }
                let seconds: u64 = seconds.parse().ok()?;
                Some(Self::Idle(Duration::from_secs(seconds.clamp(60, 900))))
            }
        }
    }
}

/// Checks that an idle socket still reaches the relay. Without it, a computer
/// that lost its network would look online until the operating system notices.
/// Only a relay that announced an idle period understands `ping`.
pub(super) struct Pulse {
    every: Duration,
    next: Option<Instant>,
    unanswered: Option<Instant>,
    checked: (Instant, i64),
}
#[derive(Debug, PartialEq)]
pub(super) enum Beat {
    Quiet,
    Ping,
    /// Nothing arrived for a whole period after a ping.
    Dead,
}
impl Pulse {
    pub fn new(every: Duration, now: Instant, clock: i64) -> Self {
        Self {
            every,
            next: None,
            unanswered: None,
            checked: (now, clock),
        }
    }
    /// The relay announced an idle period on this socket.
    pub fn announced(&mut self, now: Instant) {
        self.next.get_or_insert(now + self.every);
    }
    pub fn active(&self) -> bool {
        self.next.is_some()
    }
    /// Any message is a sign of life.
    pub fn heard(&mut self) {
        self.unanswered = None;
    }
    /// Call about every second. `clock` is the time of day in milliseconds. It
    /// moves on while the computer sleeps, but `now` does not.
    pub fn check(&mut self, now: Instant, clock: i64) -> Beat {
        let (before, clock_before) = std::mem::replace(&mut self.checked, (now, clock));
        let Some(next) = self.next else {
            return Beat::Quiet;
        };
        let ran = now.saturating_duration_since(before).as_millis() as i64;
        if clock - clock_before - ran > 5_000 {
            // Woken from sleep. Ask at once instead of at the next period.
            self.unanswered = None;
        } else if self
            .unanswered
            .is_some_and(|sent| now.saturating_duration_since(sent) >= self.every)
        {
            return Beat::Dead;
        } else if now < next {
            return Beat::Quiet;
        }
        self.next = Some(now + self.every);
        self.unanswered.get_or_insert(now);
        Beat::Ping
    }
}

/// A number from 0 to 1, so computers do not check in at the same moment.
pub(super) fn random() -> f64 {
    f64::from(uuid::Uuid::new_v4().as_bytes()[0]) / 255.0
}

/// At most one routine check-in per idle period: never earlier, up to a fifth
/// later.
pub(super) fn spread(period: Duration, random: f64) -> Duration {
    period.mul_f64(1.0 + 0.2 * random.clamp(0.0, 1.0))
}

/// Double the wait for each failure in a row. A relay that refuses because an
/// allowance is used up needs a longer break than a lost network.
pub(super) fn retry(first: Duration, failures: u32, limited: bool, cap: Duration) -> Duration {
    let cap = if limited { cap.max(300 * SECOND) } else { cap };
    first
        .saturating_mul(1 << failures.min(10))
        .min(cap.max(first))
}

/// Pace of the mailbox that carries a browser's requests and their replies.
pub(super) struct Mail {
    /// Quick follow-ups left after a request arrived.
    warm: u32,
    last_activity: Instant,
    failures: u32,
    limited: bool,
    /// Mail may have arrived just before the relay started to announce it.
    recheck: bool,
}
impl Mail {
    pub fn new(now: Instant) -> Self {
        Self {
            warm: 0,
            last_activity: now,
            failures: 0,
            limited: false,
            recheck: false,
        }
    }
    /// A request arrived: the next one usually follows within seconds.
    pub fn request(&mut self, now: Instant) {
        self.warm = 60;
        self.last_activity = now;
    }
    /// A reply left.
    pub fn activity(&mut self, now: Instant) {
        self.last_activity = now;
    }
    /// The live socket opened, closed or announced its idle period.
    pub fn channel_changed(&mut self, now: Instant, channel: Channel) {
        self.last_activity = now;
        self.recheck = matches!(channel, Channel::Idle(_));
    }
    /// How long even a hint has to wait after a failure. A relay that refuses
    /// requests must not be asked sooner because more of them arrive.
    pub fn hold(&self) -> Duration {
        match (self.failures, self.limited) {
            (0, _) => Duration::ZERO,
            (failures, true) => retry(2 * SECOND, failures - 1, true, 30 * SECOND),
            _ => 2 * SECOND,
        }
    }
    pub fn succeeded(&mut self) {
        self.failures = 0;
        self.limited = false;
    }
    pub fn failed(&mut self, limited: bool) {
        self.warm = 0;
        self.failures = self.failures.saturating_add(1);
        self.limited = limited;
    }
    /// `busy` means a request is running or a reply is waiting to leave.
    pub fn delay(&mut self, now: Instant, channel: Channel, busy: bool, random: f64) -> Duration {
        if self.failures > 0 {
            return retry(2 * SECOND, self.failures - 1, self.limited, 30 * SECOND);
        }
        if std::mem::take(&mut self.recheck) {
            return Duration::ZERO;
        }
        match channel {
            Channel::Idle(period) if !busy => {
                self.warm = 0;
                spread(period, random)
            }
            Channel::Open if !busy => {
                self.warm = 0;
                Duration::from_millis(18_000) + Duration::from_millis(2_550).mul_f64(random)
            }
            _ if self.warm > 0 => {
                self.warm -= 1;
                Duration::from_millis(250)
            }
            // Without a socket nothing announces new mail. Wait a twentieth of
            // the time since the last activity: someone at work gets an answer
            // within seconds, an unused computer asks every 15 seconds.
            _ => (now.saturating_duration_since(self.last_activity) / 20)
                .clamp(2 * SECOND, 15 * SECOND),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Mailbox requests in one hour without any browser activity.
    fn hourly(channel: Channel, failing: bool) -> u32 {
        let start = Instant::now();
        let mut mail = Mail::new(start);
        let mut now = start;
        // Count a settled hour, not the first minutes after a request.
        let warm_up = 600 * SECOND;
        let mut sent = 0;
        while now < start + warm_up + 3600 * SECOND {
            if failing {
                mail.failed(false);
            } else {
                mail.succeeded();
            }
            if now >= start + warm_up {
                sent += 1;
            }
            now += mail.delay(now, channel, false, 0.5);
        }
        sent
    }

    #[test]
    fn an_idle_computer_rarely_asks_for_mail() {
        // 1.0.2 asked 1,800 times an hour without a socket.
        assert_eq!(hourly(Channel::Closed, false), 240);
        // A relay without the idle message keeps the 1.0.2 pace.
        assert!((180..=200).contains(&hourly(Channel::Open, false)));
        assert!(hourly(Channel::Idle(300 * SECOND), false) <= 12);
        assert!(hourly(Channel::Closed, true) <= 121);
    }

    #[test]
    fn mail_stays_quick_around_activity_and_after_losing_the_socket() {
        let start = Instant::now();
        let idle = Channel::Idle(300 * SECOND);
        let mut mail = Mail::new(start);
        let later = start + 3600 * SECOND;
        assert_eq!(mail.delay(later, idle, false, 0.0), 300 * SECOND);
        assert_eq!(mail.delay(later, idle, false, 1.0), 360 * SECOND);
        // A running request or a waiting reply keeps the fast follow-up.
        mail.request(later);
        for _ in 0..60 {
            assert_eq!(
                mail.delay(later, idle, true, 0.0),
                Duration::from_millis(250)
            );
        }
        assert_eq!(mail.delay(later, idle, true, 0.0), 2 * SECOND);
        // Losing the socket restores the old two-second pace at once, then
        // slows down while nobody uses the browser.
        mail.activity(later);
        assert_eq!(mail.delay(later, Channel::Closed, false, 0.0), 2 * SECOND);
        let minute = later + 60 * SECOND;
        assert_eq!(mail.delay(minute, Channel::Closed, false, 0.0), 3 * SECOND);
        let unused = later + 3600 * SECOND;
        assert_eq!(mail.delay(unused, Channel::Closed, false, 0.0), 15 * SECOND);
    }

    #[test]
    fn mail_is_checked_once_when_the_relay_starts_to_announce_it() {
        let start = Instant::now();
        let idle = Channel::Idle(300 * SECOND);
        let mut mail = Mail::new(start);
        mail.channel_changed(start, idle);
        assert_eq!(mail.delay(start, idle, false, 0.0), Duration::ZERO);
        assert_eq!(mail.delay(start, idle, false, 0.0), 300 * SECOND);
        // Not while the relay cannot answer, but after that.
        mail.failed(true);
        mail.channel_changed(start, idle);
        assert_eq!(mail.delay(start, idle, false, 0.0), mail.hold());
        mail.succeeded();
        assert_eq!(mail.delay(start, idle, false, 0.0), Duration::ZERO);
    }

    #[test]
    fn a_hint_waits_after_a_failure() {
        let mut mail = Mail::new(Instant::now());
        assert_eq!(mail.hold(), Duration::ZERO);
        mail.failed(false);
        assert_eq!(mail.hold(), 2 * SECOND);
        // After too many requests it waits as long as everything else.
        for _ in 0..9 {
            mail.failed(true);
            let full = mail.delay(Instant::now(), Channel::Closed, false, 0.0);
            assert_eq!(mail.hold(), full);
        }
        assert_eq!(mail.hold(), 300 * SECOND);
        mail.succeeded();
        assert_eq!(mail.hold(), Duration::ZERO);
    }

    #[test]
    fn a_relay_that_cannot_answer_is_asked_less_often() {
        let now = Instant::now();
        let mut mail = Mail::new(now);
        let mut waits = vec![];
        for _ in 0..6 {
            mail.failed(false);
            waits.push(mail.delay(now, Channel::Closed, true, 0.0).as_secs());
        }
        assert_eq!(waits, [2, 4, 8, 16, 30, 30]);
        mail.failed(true);
        assert_eq!(
            mail.delay(now, Channel::Closed, true, 0.0),
            128 * SECOND,
            "a used-up allowance waits longer"
        );
        mail.succeeded();
        assert_eq!(mail.delay(now, Channel::Closed, true, 0.0), 2 * SECOND);
        assert_eq!(retry(5 * SECOND, 0, false, 60 * SECOND), 5 * SECOND);
        assert_eq!(retry(5 * SECOND, 3, false, 60 * SECOND), 40 * SECOND);
        assert_eq!(retry(5 * SECOND, 99, false, 60 * SECOND), 60 * SECOND);
        assert_eq!(retry(5 * SECOND, 99, true, 60 * SECOND), 300 * SECOND);
    }

    #[test]
    fn only_an_announced_idle_socket_is_pinged_every_30_seconds() {
        let start = Instant::now();
        let clock = 1_800_000_000_000_i64;
        let mut pulse = Pulse::new(PING, start, clock);
        let beat = |pulse: &mut Pulse, second: u64| {
            pulse.check(start + second as u32 * SECOND, clock + second as i64 * 1000)
        };
        // An older relay closes a socket that sends `ping`.
        for second in 1..=600 {
            assert_eq!(beat(&mut pulse, second), Beat::Quiet);
        }
        pulse.announced(start + 600 * SECOND);
        let mut pings = vec![];
        for second in 601..=900 {
            match beat(&mut pulse, second) {
                Beat::Ping => pings.push(second),
                Beat::Quiet => pulse.heard(),
                Beat::Dead => panic!("an answering relay is alive"),
            }
            // A repeated announcement does not move the next ping.
            pulse.announced(start + second as u32 * SECOND);
        }
        assert_eq!(pings, (630..=900).step_by(30).collect::<Vec<_>>());
    }

    #[test]
    fn a_missing_pong_ends_the_socket_within_30_seconds() {
        let start = Instant::now();
        let mut pulse = Pulse::new(PING, start, 0);
        pulse.announced(start);
        let mut beats = vec![];
        for second in 1..=60 {
            let beat = pulse.check(start + second * SECOND, i64::from(second) * 1000);
            if beat != Beat::Quiet {
                beats.push((second, beat));
            }
        }
        assert_eq!(beats, [(30, Beat::Ping), (60, Beat::Dead)]);
    }

    #[test]
    fn waking_from_sleep_checks_the_socket_at_once() {
        let start = Instant::now();
        let mut pulse = Pulse::new(PING, start, 0);
        pulse.announced(start);
        assert_eq!(pulse.check(start + SECOND, 1000), Beat::Quiet);
        // Eight hours pass on the clock, but none for the program.
        let slept = 8 * 3_600_000;
        assert_eq!(pulse.check(start + 2 * SECOND, slept + 2000), Beat::Ping);
        for second in 3..32 {
            let beat = pulse.check(start + second * SECOND, slept + i64::from(second) * 1000);
            assert_eq!(beat, Beat::Quiet, "{second}");
        }
        assert_eq!(pulse.check(start + 32 * SECOND, slept + 32_000), Beat::Dead);
    }

    #[test]
    fn only_known_text_messages_are_hints() {
        assert_eq!(Hint::parse("wake"), Some(Hint::Wake));
        assert_eq!(Hint::parse("sync"), Some(Hint::Sync));
        for (text, seconds) in [
            ("idle:300", 300),
            ("idle:0", 60),
            ("idle:1", 60),
            ("idle:900", 900),
            ("idle:99999999", 900),
        ] {
            assert_eq!(
                Hint::parse(text),
                Some(Hint::Idle(Duration::from_secs(seconds))),
                "{text}"
            );
        }
        for text in [
            "",
            "idle",
            "idle:",
            "idle:abc",
            "idle:-5",
            "idle:+300",
            "idle:3.5",
            "idle: 300",
            "idle:300 ",
            "idle:99999999999999999999999",
            "IDLE:300",
            "pong",
            "sync:1",
            "later",
            "{}",
        ] {
            assert_eq!(Hint::parse(text), None, "{text}");
        }
    }
}
