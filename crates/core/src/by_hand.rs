//! How many minutes the person needs for one run of a workflow without
//! Orchevia (v1.2.0). It belongs to this person on this computer, so it is a
//! setting and never part of the workflow. Mirrored in `src/lib/time-back.ts`.

use std::collections::BTreeMap;

pub const SETTING: &str = "time.byHand";
/// A setting of 1,000 workflows still fits.
pub const MAX_BYTES: usize = 64_000;
/// Would the person take this workflow for the next real one? Workflow id to
/// yes or no. Mirrored in `src/lib/first-use.ts`.
pub const AGAIN_SETTING: &str = "work.again";
/// One day.
const MAX_MINUTES: u32 = 24 * 60;

pub fn validate(value: &str) -> Result<(), String> {
    let refused = || "Say how long each workflow takes by hand in whole minutes, up to a day.";
    let minutes: BTreeMap<String, u32> = serde_json::from_str(value).map_err(|_| refused())?;
    if minutes
        .iter()
        .any(|(id, minutes)| id.is_empty() || !(1..=MAX_MINUTES).contains(minutes))
    {
        return Err(refused().into());
    }
    Ok(())
}

pub fn validate_again(value: &str) -> Result<(), String> {
    let refused = || "Say yes or no for each workflow.".to_string();
    let answers: BTreeMap<String, bool> = serde_json::from_str(value).map_err(|_| refused())?;
    if answers.contains_key("") {
        return Err(refused());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn it_takes_the_same_answers_as_the_interface() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/again.json")).unwrap();
        for (kind, good) in [("good", true), ("bad", false)] {
            for value in cases[kind].as_array().unwrap() {
                let value = value.as_str().unwrap();
                assert_eq!(super::validate_again(value).is_ok(), good, "{value}");
            }
        }
    }

    #[test]
    fn it_takes_the_same_values_as_the_interface() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/test/by-hand.json")).unwrap();
        for (kind, good) in [("good", true), ("bad", false)] {
            for value in cases[kind].as_array().unwrap() {
                let value = value.as_str().unwrap();
                assert_eq!(super::validate(value).is_ok(), good, "{value}");
            }
        }
    }
}
