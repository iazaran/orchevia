//! When something happens: how often in 30 days, and whether it has a rhythm.
//! Work without one is never called regular.

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Mirrored by `AdvisorRhythm`. Days count from 1, Monday.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Rhythm {
    /// Too few days to tell.
    #[default]
    Few,
    Irregular,
    /// Nearly every day.
    Daily,
    /// Nearly every day from Monday to Friday.
    Workdays,
    /// Nearly every week on this day.
    Weekly {
        day: u32,
    },
    /// Every month on about the same days.
    Monthly {
        from: u32,
        to: u32,
    },
}

/// The days of a month that a rhythm may move by.
const MONTH_SLACK: u32 = 4;

fn is_work(day: NaiveDate) -> bool {
    !matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
}

/// `part` of `all` is at least this share, in percent.
fn mostly(part: usize, all: usize, share: usize) -> bool {
    all > 0 && part * 100 >= all * share
}

pub(super) fn rhythm(days: &[NaiveDate]) -> Rhythm {
    let days: BTreeSet<NaiveDate> = days.iter().copied().collect();
    let (Some(first), Some(last)) = (days.first(), days.last()) else {
        return Rhythm::Few;
    };
    let between: Vec<NaiveDate> = first.iter_days().take_while(|day| day <= last).collect();

    // The day of the week that has the most of them.
    let mut of_week: BTreeMap<u32, usize> = BTreeMap::new();
    for day in &days {
        *of_week
            .entry(day.weekday().number_from_monday())
            .or_default() += 1;
    }
    let busiest = of_week
        .iter()
        .max_by_key(|(day, count)| (**count, std::cmp::Reverse(**day)));
    if let Some((day, count)) = busiest {
        let weeks = between
            .iter()
            .filter(|one| one.weekday().number_from_monday() == *day)
            .count();
        if *count >= 4 && mostly(*count, days.len(), 80) && mostly(*count, weeks, 75) {
            return Rhythm::Weekly { day: *day };
        }
    }

    // Three months in a row, once in each, on about the same day.
    let mut months: BTreeMap<i32, Vec<NaiveDate>> = BTreeMap::new();
    for day in &days {
        let month = day.year() * 12 + day.month0() as i32;
        months.entry(month).or_default().push(*day);
    }
    let in_a_row = (months.keys().next())
        .zip(months.keys().last())
        .is_some_and(|(first, last)| (last - first + 1) as usize == months.len());
    let dates: Vec<u32> = days.iter().map(Datelike::day).collect();
    if let (Some(from), Some(to)) = (dates.iter().min(), dates.iter().max()) {
        if months.len() >= 3 && in_a_row && to - from <= MONTH_SLACK {
            return Rhythm::Monthly {
                from: *from,
                to: *to,
            };
        }
    }

    if days.len() < 5 {
        return Rhythm::Few;
    }
    let work = days.iter().filter(|day| is_work(**day)).count();
    let work_days = between.iter().filter(|day| is_work(**day)).count();
    if days.len() >= 8 {
        if mostly(days.len(), between.len(), 80) {
            return Rhythm::Daily;
        }
        if mostly(work, work_days, 80) && mostly(work, days.len(), 90) {
            return Rhythm::Workdays;
        }
    }
    Rhythm::Irregular
}

/// How often in 30 days: the quietest and the busiest 30 days of what was
/// covered. With less than 30 days, what was seen for sure up to what it would
/// be when it goes on like this.
pub(super) fn often(days: &[NaiveDate], covered: u32, today: NaiveDate) -> (u32, u32) {
    let count = super::many(days.len());
    let covered = covered.max(1);
    let blocks = covered / 30;
    if blocks == 0 {
        return (count, count.saturating_mul(30).div_ceil(covered));
    }
    let counts = (0..blocks).map(|block| {
        let to = today - Duration::days(i64::from(block) * 30);
        let from = to - Duration::days(30);
        super::many(
            days.iter()
                .filter(|day| **day > from && **day <= to)
                .count(),
        )
    });
    let counts: Vec<u32> = counts.collect();
    let low = counts.iter().min().copied().unwrap_or(0);
    let high = counts.iter().max().copied().unwrap_or(0);
    (low, high)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }

    /// Every `step` days from `first`, `count` times.
    fn every(first: &str, step: i64, count: i64) -> Vec<NaiveDate> {
        (0..count)
            .map(|at| day(first) + Duration::days(at * step))
            .collect()
    }

    #[test]
    fn nothing_and_a_few_days_have_no_rhythm() {
        assert_eq!(rhythm(&[]), Rhythm::Few);
        assert_eq!(rhythm(&[day("2026-12-07")]), Rhythm::Few);
        // Three Mondays can be chance.
        assert_eq!(rhythm(&every("2026-12-07", 7, 3)), Rhythm::Few);
        assert_eq!(often(&[], 90, day("2026-12-24")), (0, 0));
    }

    #[test]
    fn a_week_a_month_and_a_working_day_are_found() {
        let mondays = every("2026-10-05", 7, 11);
        assert_eq!(rhythm(&mondays), Rhythm::Weekly { day: 1 });
        // One Monday was a holiday, and one came a day later.
        let mut nearly = mondays.clone();
        nearly.remove(4);
        nearly[7] += Duration::days(1);
        assert_eq!(rhythm(&nearly), Rhythm::Weekly { day: 1 });
        // Several on one day are one day.
        let twice: Vec<NaiveDate> = mondays.iter().flat_map(|day| [*day, *day]).collect();
        assert_eq!(rhythm(&twice), Rhythm::Weekly { day: 1 });

        let first: Vec<NaiveDate> = ["2026-10-01", "2026-11-03", "2026-12-02"].map(day).to_vec();
        assert_eq!(rhythm(&first), Rhythm::Monthly { from: 1, to: 3 });

        let working: Vec<NaiveDate> = every("2026-11-02", 1, 33)
            .into_iter()
            .filter(|day| is_work(*day))
            .collect();
        assert_eq!(rhythm(&working), Rhythm::Workdays);
        assert_eq!(rhythm(&every("2026-11-02", 1, 33)), Rhythm::Daily);
    }

    #[test]
    fn irregular_work_is_not_called_regular() {
        // Bursts, gaps, and different days of the week.
        for days in [
            &[
                "2026-10-02",
                "2026-10-03",
                "2026-10-19",
                "2026-11-11",
                "2026-11-12",
                "2026-12-20",
            ][..],
            // Mostly Mondays, but only every now and then.
            &[
                "2026-09-28",
                "2026-10-26",
                "2026-11-02",
                "2026-12-07",
                "2026-12-21",
            ][..],
            // Once a month, on any day.
            &[
                "2026-08-04",
                "2026-09-19",
                "2026-10-11",
                "2026-11-27",
                "2026-12-02",
            ][..],
        ] {
            let days: Vec<NaiveDate> = days.iter().copied().map(day).collect();
            assert_eq!(rhythm(&days), Rhythm::Irregular, "{days:?}");
        }
        // Many on two days are not many days.
        let burst = vec![day("2026-12-01"); 40];
        assert_eq!(rhythm(&burst), Rhythm::Few);
    }

    #[test]
    fn how_often_is_the_quietest_and_the_busiest_month() {
        let today = day("2026-12-24");
        // 4 in the last 30 days, 2 before, none before that.
        let days = ["2026-12-24", "2026-12-20", "2026-12-01", "2026-11-25"]
            .into_iter()
            .chain(["2026-11-24", "2026-10-26"])
            .map(day)
            .collect::<Vec<_>>();
        assert_eq!(often(&days, 90, today), (0, 4));
        assert_eq!(often(&days, 60, today), (2, 4));
        assert_eq!(often(&days, 30, today), (4, 4));
        // Seen for ten days: at least these, at most three times as many.
        assert_eq!(often(&days[..2], 10, today), (2, 6));
        assert_eq!(often(&days[..2], 0, today), (2, 60));
    }
}
