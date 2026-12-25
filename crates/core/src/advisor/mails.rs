//! One look at a mailbox: sender, subject, day, whether a file hangs on a mail
//! and whether it was answered. Nothing is marked as read, no text is asked
//! for, and no watcher learns that anything is known.

use super::group::{groups, names_in, subject, Group, Item};
use super::places::{covered, largest, repeats, seen, task};
use super::{many, said, Evidence, Found, Harvest, Now, Seen, Shape, Source, CANCELLED};
use crate::db::SqliteDb;
use crate::mailbox::Mailbox;
use crate::watch_web::{in_time, read_new_heads, MailState};
use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};

/// Mails of one look, and the sent ones that they are compared with.
const MOST_MAILS: usize = 2_000;
const PAGE: usize = 100;
/// The share of answered mails from which answering is the work, in percent.
const ANSWERED_SHARE: usize = 30;
const ATTACHED_SHARE: usize = 50;
/// Answers to different mails that are worth a line of their own.
const LEAST_MIXED: usize = 5;

/// A mail without its words.
#[derive(Debug, Clone)]
struct Line {
    at: DateTime<Utc>,
    from: String,
    address: String,
    subject: String,
    attached: bool,
    answered: bool,
    /// How long it waited for the answer, if that is known.
    waited: Option<Duration>,
}

pub(super) async fn look(
    db: &SqliteDb,
    mailbox: &Mailbox,
    sent: &str,
    now: Now,
    cancel: &AtomicBool,
) -> Result<Harvest, String> {
    let mut mailbox = mailbox.clone();
    mailbox.normalize();
    if let Some(problem) = mailbox.problems().first() {
        return Err(problem.clone());
    }
    // One day more, because a day begins somewhere else at the server.
    let floor = now.floor().and_time(NaiveTime::MIN).and_utc() - Duration::days(1);
    let (mut lines, limited, knows_when) = if mailbox.is_outlook() {
        outlook(db, &mailbox, floor, cancel).await?
    } else {
        imap(&mailbox, sent.trim(), floor, cancel).await?
    };
    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED.into());
    }
    let own = match mailbox.is_outlook() {
        true => crate::outlook::list(db)?
            .into_iter()
            .find(|account| account.id == mailbox.account)
            .map_or_else(String::new, |account| account.address),
        false => mailbox.user.clone(),
    };
    let days = now.floor()..=now.today();
    lines.retain(|line| {
        days.contains(&now.day(line.at)) && !line.address.eq_ignore_ascii_case(own.trim())
    });
    lines.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.subject.cmp(&b.subject)));
    Ok(harvest(&lines, limited, knows_when, now))
}

/// Everything about mails that needs no mailbox.
fn harvest(lines: &[Line], limited: bool, knows_when: bool, now: Now) -> Harvest {
    let first = lines.iter().map(|line| now.day(line.at)).min();
    let window = covered(first, now);
    let names: HashSet<String> = (lines.iter())
        // `Ada Lovelace (ada@example.com)`
        .flat_map(|line| names_in(line.from.split('(').next().unwrap_or_default()))
        .collect();
    let items: Vec<Item> = (lines.iter())
        .map(|line| Item {
            text: subject(&line.subject).to_string(),
            ending: String::new(),
        })
        .collect();
    let sorted = groups(&items, &names);
    let mut found = Vec::new();
    let mut taken = HashSet::new();
    for group in &sorted {
        let own: Vec<&Line> = group.items.iter().filter_map(|at| lines.get(*at)).collect();
        if let Some(one) = of_group(Some(group), &own, window, limited, knows_when, now) {
            taken.extend(group.items.iter().copied());
            found.push(one);
        }
    }
    // What is left are single questions. Answering them is work too.
    let rest: Vec<&Line> = (lines.iter().enumerate())
        .filter(|(at, line)| !taken.contains(at) && line.answered)
        .map(|(_, line)| line)
        .collect();
    if rest.len() >= LEAST_MIXED {
        found.extend(of_group(None, &rest, window, limited, knows_when, now));
    }
    Harvest {
        counted: lines.len(),
        window,
        limited,
        found: largest(found),
    }
}

fn of_group(
    group: Option<&Group>,
    lines: &[&Line],
    window: u32,
    limited: bool,
    knows_when: bool,
    now: Now,
) -> Option<Found> {
    let days: Vec<NaiveDate> = lines.iter().map(|line| now.day(line.at)).collect();
    if !repeats(&days) {
        return None;
    }
    let count = |fits: fn(&Line) -> bool| lines.iter().filter(|line| fits(line)).count();
    let answered = count(|line| line.answered);
    let attached = count(|line| line.attached);
    let soon = count(|line| {
        (line.waited)
            .is_some_and(|waited| waited <= Duration::days(1) && waited >= Duration::zero())
    });
    let share = |part: usize, share: usize| part * 100 >= lines.len() * share;
    let shape = if share(answered, ANSWERED_SHARE) {
        Shape::Answers
    } else if share(attached, ATTACHED_SHARE) {
        Shape::Attachments
    } else {
        Shape::Reading
    };
    let senders: HashSet<String> = lines
        .iter()
        .map(|line| line.address.to_lowercase())
        .collect();
    let title = group.map_or_else(String::new, |group| group.title.clone());
    let mut task = task(Source::Mail, shape, title);
    task.topic = group.and_then(|group| group.topic.clone());
    task.seen = Some(Seen {
        others: many(senders.len()),
        mixed: group.is_none(),
        limited,
        answered: Some(many(answered)),
        soon: knows_when.then(|| many(soon)),
        attached: Some(many(attached)),
        ..seen(&days, window, now)
    });
    let evidence = lines.iter().map(|line| Evidence {
        at: now.shown(line.at),
        text: said(&line.subject, 160),
        who: said(&line.from, 120),
        answered: line.answered,
        attached: line.attached,
    });
    Some(Found {
        key: group.map_or_else(|| "mixed".to_string(), |group| group.key.clone()),
        task,
        evidence: evidence.collect(),
    })
}

type Read = Result<(Vec<Line>, bool, bool), String>;

// -- A mail server ---------------------------------------------------------------------

async fn imap(mailbox: &Mailbox, sent: &str, floor: DateTime<Utc>, cancel: &AtomicBool) -> Read {
    let host = &mailbox.host;
    // A state of its own that nobody keeps: the first look with it only learns
    // where the folder ends.
    let mut place = MailState::default();
    let mut session = read_new_heads(mailbox, &mut place, true, false, |_| true).await?;
    let mut numbers = in_time(host, session.since(floor.date_naive())).await?;
    let limited = numbers.len() > MOST_MAILS;
    let older = numbers.len().saturating_sub(MOST_MAILS);
    numbers.drain(..older);
    let mut lines = Vec::new();
    // The name that each mail has in the answers to it.
    let mut ids: Vec<String> = Vec::new();
    for page in numbers.rchunks(PAGE) {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        let heads = in_time(host, session.heads(page)).await?;
        let signs = in_time(host, session.signs(page)).await?;
        let threads = match sent.is_empty() {
            true => Vec::new(),
            false => in_time(host, session.threads(page)).await?,
        };
        let signs: HashMap<u32, _> = signs.into_iter().map(|one| (one.uid, one)).collect();
        let mut names: HashMap<u32, String> =
            threads.into_iter().map(|one| (one.uid, one.id)).collect();
        for head in heads {
            let Ok(at) = head.at.parse::<DateTime<Utc>>() else {
                continue;
            };
            let sign = signs.get(&head.uid);
            ids.push(names.remove(&head.uid).unwrap_or_default());
            lines.push(Line {
                at,
                from: head.from,
                address: head.address,
                subject: head.subject,
                attached: sign.is_some_and(|sign| sign.attached),
                answered: sign.is_some_and(|sign| sign.answered),
                waited: None,
            });
        }
    }
    session.end().await;
    if sent.is_empty() || cancel.load(Ordering::SeqCst) {
        return Ok((lines, limited, false));
    }

    // The mails that the person sent since then: only which ones they answer.
    let folder = Mailbox {
        folder: sent.to_string(),
        ..mailbox.clone()
    };
    let mut place = MailState::default();
    let mut session = read_new_heads(&folder, &mut place, true, false, |_| true).await?;
    let mut numbers = in_time(host, session.since(floor.date_naive())).await?;
    let more = numbers.len().saturating_sub(MOST_MAILS);
    numbers.drain(..more);
    let mut answers: HashMap<String, DateTime<Utc>> = HashMap::new();
    for page in numbers.rchunks(PAGE) {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        for one in in_time(host, session.threads(page)).await? {
            let (Ok(at), Some(to)) = (one.at.parse::<DateTime<Utc>>(), one.answers.first()) else {
                continue;
            };
            first_answer(&mut answers, to, at);
        }
    }
    session.end().await;
    for (line, id) in lines.iter_mut().zip(&ids) {
        if let Some(at) = answers.get(id).filter(|_| !id.is_empty()) {
            line.answered = true;
            line.waited = Some(at.signed_duration_since(line.at));
        }
    }
    Ok((lines, limited || more > 0, true))
}

fn first_answer(answers: &mut HashMap<String, DateTime<Utc>>, to: &str, at: DateTime<Utc>) {
    let known = answers.entry(to.to_string()).or_insert(at);
    *known = at.min(*known);
}

// -- Outlook ---------------------------------------------------------------------------

async fn outlook(
    db: &SqliteDb,
    mailbox: &Mailbox,
    floor: DateTime<Utc>,
    cancel: &AtomicBool,
) -> Read {
    if let Some(left) = crate::outlook::busy(&mailbox.account) {
        return Err(format!(
            "Microsoft asks for a pause. Try it again in {left}."
        ));
    }
    let read = |folder: String| async move {
        crate::outlook::heads_since(db, mailbox, &folder, floor, MOST_MAILS, cancel).await
    };
    let (mails, limited) = read(mailbox.folder.clone()).await?;
    let (sent, more) = read(crate::outlook::SENT.to_string()).await?;
    // The answers of a conversation, by the time they went out.
    let mut answers: HashMap<String, Vec<DateTime<Utc>>> = HashMap::new();
    for one in sent {
        answers.entry(one.thread).or_default().push(one.at);
    }
    let lines = mails.into_iter().map(|mail| {
        let after = answers.get(&mail.thread).into_iter().flatten();
        let answer = after.filter(|at| **at >= mail.at).min();
        Line {
            answered: answer.is_some(),
            waited: answer.map(|at| at.signed_duration_since(mail.at)),
            at: mail.at,
            from: mail.from,
            address: mail.address,
            subject: mail.subject,
            attached: mail.attached,
        }
    });
    Ok((lines.collect(), limited || more, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::advisor::Rhythm;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap()
    }

    fn now() -> Now {
        Now {
            utc: at("2026-12-24T12:00:00Z"),
            local: |at| at.naive_utc(),
        }
    }

    fn line(day: &str, from: &str, subject: &str, answered: bool) -> Line {
        Line {
            at: at(&format!("{day}T09:00:00Z")),
            from: format!("{from} ({}@example.com)", from.to_lowercase()),
            address: format!("{}@example.com", from.to_lowercase()),
            subject: subject.into(),
            attached: false,
            answered,
            waited: answered.then(|| Duration::hours(30)),
        }
    }

    #[test]
    fn mails_are_sorted_by_what_stays_the_same() {
        let mut lines = vec![
            line("2026-12-01", "Lina", "Question about my booking 12", true),
            line("2026-12-08", "Jules", "Re: question about booking 14", true),
            line("2026-12-15", "Noor", "Question: booking of 3 May", false),
        ];
        // Five answers to mails that have nothing in common.
        for (day, subject) in [
            ("2026-12-02", "Lunch tomorrow"),
            ("2026-12-03", "The key of the cellar"),
            ("2026-12-04", "Can you help?"),
            ("2026-12-09", "Photos from the party"),
            ("2026-12-10", "Your bicycle"),
        ] {
            lines.push(line(day, "Vale", subject, true));
        }
        let harvest = harvest(&lines, false, true, now());
        assert_eq!((harvest.counted, harvest.window), (8, 24));
        let [mixed, questions] = harvest.found.as_slice() else {
            panic!("{:?}", harvest.found);
        };
        let seen = questions.task.seen.as_ref().unwrap();
        assert_eq!(questions.task.shape, Shape::Answers);
        assert_eq!((seen.count, seen.others), (3, 3));
        assert_eq!((seen.answered, seen.soon), (Some(2), Some(0)));
        assert_eq!(seen.rhythm, Rhythm::Few);
        assert!(
            !questions.task.title.contains("12"),
            "{}",
            questions.task.title
        );
        let seen = mixed.task.seen.as_ref().unwrap();
        assert!(seen.mixed && mixed.task.title.is_empty());
        assert_eq!((seen.count, seen.others), (5, 1));
    }

    #[test]
    fn mails_that_nobody_answers_are_only_read() {
        let mut lines: Vec<Line> = ["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21"]
            .iter()
            .map(|day| line(day, "Post", "Newsletter of the week", false))
            .collect();
        let harvest_of = |lines: &[Line]| {
            let harvest = harvest(lines, false, false, now());
            harvest.found[0].task.clone()
        };
        let task = harvest_of(&lines);
        assert_eq!(task.shape, Shape::Reading);
        let seen = task.seen.unwrap();
        assert_eq!(seen.rhythm, Rhythm::Weekly { day: 1 });
        assert_eq!(seen.soon, None);
        for line in &mut lines {
            line.attached = true;
        }
        assert_eq!(harvest_of(&lines).shape, Shape::Attachments);
    }
}
