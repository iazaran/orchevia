//! Numbers by chance that are the same every time. Each one is drawn from what
//! it is for (which world, which piece of work, which step), so the same piece
//! of work has the same luck before and after a change, and a difference comes
//! from the change alone. Mirrored in `src/lib/what-if-chance.ts`, with
//! 32 bits only, so that both get the same numbers.

/// What a number is for.
#[derive(Debug, Clone, Copy)]
#[repr(u32)]
pub(crate) enum For {
    Fails = 1,
    FailsAgain,
    Yes,
    YesAgain,
    Took,
    TookFailed,
    Cost,
    Asked,
    Wait,
    Rejected,
    Items,
    Limit,
    LimitWait,
    PerWeek,
    Minutes,
    Day,
    Copies,
    Moment,
    Helps,
}

fn mix(hash: u32, value: u32) -> u32 {
    let mut h = hash ^ value.wrapping_mul(0xcc9e_2d51);
    h = (h ^ (h >> 16)).wrapping_mul(0x85eb_ca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2_ae35);
    (h ^ (h >> 16)).wrapping_add(0x9e37_79b9)
}

/// A short mark of a name (FNV-1a).
pub(crate) fn mark(name: &str) -> u32 {
    name.bytes().fold(0x811c_9dc5, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x0100_0193)
    })
}

pub(crate) fn key(parts: &[u32]) -> u32 {
    parts
        .iter()
        .fold(0x5bd1_e995, |hash, part| mix(hash, *part))
}

/// Between 0 and 1, and never one of them.
pub(crate) fn unit(key: u32) -> f64 {
    (f64::from(mix(key, 0x2f)) + 0.5) / 4_294_967_296.0
}

/// Numbers one after another from one key.
struct Stream {
    key: u32,
    count: u32,
}

impl Stream {
    fn next(&mut self) -> f64 {
        self.count += 1;
        unit(mix(self.key, self.count))
    }

    fn normal(&mut self) -> f64 {
        let radius = (-2.0 * self.next().ln()).sqrt();
        radius * (std::f64::consts::TAU * self.next()).cos()
    }

    /// Marsaglia and Tsang, 2000.
    fn gamma(&mut self, shape: f64) -> f64 {
        if shape < 1.0 {
            let small = self.next().powf(1.0 / shape);
            return self.gamma(shape + 1.0) * small;
        }
        let d = shape - 1.0 / 3.0;
        let c = 1.0 / (9.0 * d).sqrt();
        loop {
            let x = self.normal();
            let v = (1.0 + c * x).powi(3);
            if v > 0.0 && self.next().ln() < 0.5 * x * x + d - d * v + d * v.ln() {
                return d * v;
            }
        }
    }
}

pub(crate) fn normal(key: u32) -> f64 {
    Stream { key, count: 0 }.normal()
}

/// A share that would explain what was seen.
fn beta(key: u32, yes: f64, no: f64) -> f64 {
    let mut stream = Stream { key, count: 0 };
    let (a, b) = (stream.gamma(yes), stream.gamma(no));
    if a + b > 0.0 {
        a / (a + b)
    } else {
        0.0
    }
}

/// How often something happened, out of how many times it could.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Tally {
    pub yes: usize,
    pub of: usize,
}

impl Tally {
    pub fn count(&mut self, yes: bool) {
        self.of += 1;
        self.yes += usize::from(yes);
    }
}

/// A share: seen, typed by the person, or not known.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Share {
    Seen(Tally),
    Typed(f64, f64),
    Unknown,
}

impl Share {
    /// What it is in one possible world. `rare` is how much of a doubt there
    /// is before anything was seen: a half for one share, less when many
    /// steps share the doubt about a whole run.
    pub fn draw(self, key: u32, rare: f64) -> Option<f64> {
        match self {
            Self::Seen(Tally { yes, of }) if of > 0 => {
                let (yes, no) = (yes as f64, (of - yes.min(of)) as f64);
                Some(beta(key, yes + rare, no + 0.5))
            }
            Self::Typed(low, high) => Some(between(key, low, high)),
            Self::Seen(_) | Self::Unknown => None,
        }
    }
}

/// Evenly between two values. The same value twice stays exactly that.
pub(crate) fn between(key: u32, low: f64, high: f64) -> f64 {
    if high <= low {
        low
    } else {
        low + unit(key) * (high - low)
    }
}

/// Before anything is seen, times and costs of a step differ about this much
/// (as a factor, on a log scale), with the weight of two samples.
const SPREAD_BEFORE: f64 = 0.6;
const WEIGHT_BEFORE: f64 = 2.0;

/// A time or a cost: seen, typed by the person, or not known.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Amount {
    /// Sorted, with how unsure the whole of it is.
    Seen(Vec<f64>, f64),
    Typed(f64, f64),
    Unknown,
}

impl Amount {
    pub fn seen(mut samples: Vec<f64>) -> Self {
        samples.retain(|sample| sample.is_finite() && *sample >= 0.0);
        if samples.is_empty() {
            return Self::Unknown;
        }
        samples.sort_by(f64::total_cmp);
        let logs: Vec<f64> = (samples.iter())
            .filter(|sample| **sample > 0.0)
            .map(|sample| sample.ln())
            .collect();
        let count = logs.len() as f64;
        if logs.is_empty() {
            return Self::Seen(samples, 0.0);
        }
        let mean = logs.iter().sum::<f64>() / count;
        let apart: f64 = logs.iter().map(|log| (log - mean).powi(2)).sum();
        let spread = ((apart + SPREAD_BEFORE.powi(2) * WEIGHT_BEFORE)
            / (count - 1.0 + WEIGHT_BEFORE))
            .sqrt();
        Self::Seen(samples, spread / count.sqrt())
    }

    pub fn known(&self) -> bool {
        *self != Self::Unknown
    }

    /// What it is in one possible world.
    pub fn draw(&self, key: u32) -> Drawn<'_> {
        match self {
            Self::Seen(samples, unsure) => Drawn::Of(samples, (normal(key) * unsure).exp()),
            Self::Typed(low, high) => Drawn::Fixed(between(key, *low, *high)),
            Self::Unknown => Drawn::Fixed(0.0),
        }
    }
}

/// A time or a cost in one world.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Drawn<'a> {
    Of(&'a [f64], f64),
    Fixed(f64),
}

impl Drawn<'_> {
    /// For one piece of work. The same luck gives a slow one in any list.
    pub fn at(self, luck: f64) -> f64 {
        match self {
            Self::Of(samples, factor) => {
                let last = samples.len().saturating_sub(1);
                let index = ((luck * samples.len() as f64) as usize).min(last);
                samples.get(index).copied().unwrap_or(0.0) * factor
            }
            Self::Fixed(value) => value,
        }
    }
}

/// The value that this share of a sorted list is below.
pub(crate) fn part_of(sorted: &[f64], share: f64) -> Option<f64> {
    let last = sorted.len().checked_sub(1)?;
    let place = share * last as f64;
    let (below, above) = (place.floor() as usize, place.ceil() as usize);
    let (low, high) = (sorted.get(below)?, sorted.get(above)?);
    Some(low + (high - low) * (place - below as f64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_share_is_unsure_after_a_few_runs_and_sure_after_many() {
        let ends = |tally: Tally| {
            let mut all: Vec<f64> = (0..2000)
                .filter_map(|world| Share::Seen(tally).draw(key(&[world]), 0.5))
                .collect();
            all.sort_by(f64::total_cmp);
            (part_of(&all, 0.1).unwrap(), part_of(&all, 0.9).unwrap())
        };
        // Beta(1.5, 3.5): a tenth lies below 0.075, nine tenths below 0.568.
        let (low, high) = ends(Tally { yes: 1, of: 4 });
        assert!((low - 0.075).abs() < 0.02, "{low}");
        assert!((high - 0.568).abs() < 0.03, "{high}");
        // Beta(100.5, 300.5): a quarter, give or take three in a hundred.
        let (low, high) = ends(Tally { yes: 100, of: 400 });
        assert!((low - 0.223).abs() < 0.006, "{low}");
        assert!((high - 0.279).abs() < 0.006, "{high}");
    }

    #[test]
    fn a_few_times_say_less_than_many() {
        let unsure = |samples: Vec<f64>| match Amount::seen(samples) {
            Amount::Seen(_, unsure) => unsure,
            _ => panic!("nothing seen"),
        };
        assert!(unsure(vec![60.0]) > 0.5);
        assert!(unsure(vec![60.0, 70.0, 50.0]) > 0.2);
        assert!(unsure([50.0, 60.0, 70.0].repeat(40)) < 0.03);
        assert_eq!(unsure(vec![0.0, 0.0]), 0.0);
    }

    #[test]
    fn numbers_by_chance_are_the_same_every_time_and_spread_evenly() {
        assert_eq!(unit(key(&[1, 2, 3])), unit(key(&[1, 2, 3])));
        let all: Vec<f64> = (0..10_000).map(|n| unit(key(&[7, n]))).collect();
        let mean = all.iter().sum::<f64>() / 10_000.0;
        assert!((mean - 0.5).abs() < 0.01, "{mean}");
        let low = all.iter().filter(|n| **n < 0.1).count();
        assert!((900..1100).contains(&low), "{low}");
        let normals: Vec<f64> = (0..10_000).map(|n| normal(key(&[9, n]))).collect();
        let mean = normals.iter().sum::<f64>() / 10_000.0;
        let apart = normals.iter().map(|n| n * n).sum::<f64>() / 10_000.0;
        assert!(
            mean.abs() < 0.03 && (apart - 1.0).abs() < 0.05,
            "{mean} {apart}"
        );
    }
}
