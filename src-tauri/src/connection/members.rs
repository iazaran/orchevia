//! The desktop keeps a separate ECDH secret for every full browser. Only
//! public replies leave the vault. The original key authenticates the paired
//! browser without granting any other browser its limited permissions.
//!
//! A key is not permission. A new browser gets one at once, so that both
//! screens can show the same code, but it may do nothing until the person
//! compares that code here and chooses a level.
use super::{browser, load, store, Result, Value};
use chrono::Utc;
use orchevia_core::connected::{digest, safe_text};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashSet},
    sync::{Arc, OnceLock},
};

const INVALID: &str = "Invalid browser registration.";
const MAX: usize = 32;
/// Nobody answered a request for this long, in milliseconds.
const FORGOTTEN: i64 = 7 * 86_400_000;

/// What a browser may do. Each level includes the ones before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Read workflows, runs, results and automations.
    View,
    /// Also start saved workflows, answer, approve and cancel.
    Operate,
    /// Everything the app can do.
    Full,
}
impl Level {
    /// The interface uses the same file to hide what a browser may not do.
    pub fn allows(self, cmd: &str) -> bool {
        #[derive(Default, Deserialize)]
        struct Lists {
            view: HashSet<String>,
            operate: HashSet<String>,
        }
        static LISTS: OnceLock<Lists> = OnceLock::new();
        let lists = LISTS.get_or_init(|| {
            serde_json::from_str(include_str!("../../../src/lib/access-levels.json"))
                .unwrap_or_default()
        });
        match self {
            Self::Full => true,
            Self::Operate => lists.view.contains(cmd) || lists.operate.contains(cmd),
            Self::View => lists.view.contains(cmd),
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::View => "View only",
            Self::Operate => "Run and approve",
            Self::Full => "Full control",
        }
    }
}

#[derive(Deserialize)]
pub(super) struct Request {
    id: String,
    point: String,
    kind: String,
    proof: Option<String>,
    fresh: u8,
}

#[derive(Clone, Serialize, Deserialize)]
struct Member {
    answer: String,
    confirmation: Option<String>,
    secret: Option<String>,
    kind: String,
    created: i64,
    /// Nothing while it waits for an answer. Browsers from before levels
    /// existed were allowed to do everything, and stay so.
    #[serde(default = "everything")]
    level: Option<Level>,
    /// How the browser describes itself, for example "Chrome on Android".
    #[serde(default)]
    name: Option<String>,
}
#[allow(clippy::unnecessary_wraps)]
fn everything() -> Option<Level> {
    Some(Level::Full)
}
pub(super) fn full() -> Level {
    Level::Full
}

#[derive(Clone)]
pub(super) struct Roster {
    pub grant: String,
    pub accepting: bool,
    /// What the browser that was paired with this computer may do. Its codes
    /// were compared during pairing, so it does not wait again.
    pub paired: Level,
    members: BTreeMap<String, Member>,
}
/// An older version reads `members` only and lets each of them do everything.
/// Others are kept apart, so there they have no access at all.
#[derive(Serialize, Deserialize)]
struct Stored {
    grant: String,
    /// Only for an older version, which would let each new browser do
    /// everything: always false from 1.1.0 on.
    accepting: bool,
    /// Whether new browsers may ask here. Missing in what an older version
    /// saved.
    #[serde(default)]
    open: Option<bool>,
    members: BTreeMap<String, Member>,
    #[serde(default)]
    limited: BTreeMap<String, Member>,
    #[serde(default = "full")]
    paired: Level,
}
impl From<Roster> for Stored {
    fn from(roster: Roster) -> Self {
        let (members, limited) = roster
            .members
            .into_iter()
            .partition(|(_, m)| m.secret.is_none() || m.level == Some(Level::Full));
        Self {
            grant: roster.grant,
            accepting: false,
            open: Some(roster.accepting),
            members,
            limited,
            paired: roster.paired,
        }
    }
}
impl From<Stored> for Roster {
    fn from(mut stored: Stored) -> Self {
        stored.members.append(&mut stored.limited);
        Self {
            grant: stored.grant,
            accepting: stored.open.unwrap_or(stored.accepting),
            paired: stored.paired,
            members: stored.members,
        }
    }
}
/// A browser that was just added.
pub(super) struct Added {
    pub id: String,
    pub kind: String,
    pub code: String,
    pub level: Option<Level>,
}
/// Four groups of four are easier to compare.
pub(super) fn grouped(code: &str) -> String {
    let chars: Vec<char> = code.chars().collect();
    let groups: Vec<String> = chars.chunks(4).map(|c| c.iter().collect()).collect();
    groups.join(" ")
}

fn mac(key: &hmac::Key, text: &str) -> String {
    hmac::sign(key, text.as_bytes())
        .as_ref()
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect()
}

impl Roster {
    pub fn new(grant: String) -> Self {
        Self {
            grant,
            accepting: true,
            paired: Level::Full,
            members: BTreeMap::new(),
        }
    }
    /// A browser that joined, for tests of what comes after that.
    #[cfg(test)]
    pub fn with(mut self, id: &str, secret: String) -> Self {
        let member = Member {
            answer: "answer".into(),
            confirmation: None,
            secret: Some(secret),
            kind: "computer".into(),
            created: 0,
            level: everything(),
            name: None,
        };
        self.members.insert(id.into(), member);
        self
    }
    pub fn key(&self, id: &str) -> Option<(&str, &str)> {
        let m = self.members.get(id)?;
        Some((m.secret.as_deref()?, &m.answer))
    }
    /// What this browser may do. Nothing while it waits.
    pub fn level(&self, id: &str) -> Option<Level> {
        let member = self.members.get(id)?;
        member.secret.as_ref()?;
        member.level
    }
    /// Both screens show this. A service between them that swapped a key
    /// cannot make it match.
    pub fn code(&self, id: &str, device: &str) -> Option<String> {
        let (secret, _) = self.key(id)?;
        browser::verification(secret, device).ok()
    }
    /// How to call this browser in the activity list.
    pub fn title(&self, id: &str) -> String {
        let short = id.get(..12).unwrap_or(id);
        match self.members.get(id) {
            Some(Member {
                name: Some(name), ..
            }) => format!("{name} ({short})"),
            Some(member) => format!("{} ({short})", member.kind),
            None => short.to_owned(),
        }
    }
    pub fn view(&self, device: &str) -> Value {
        let browsers: Vec<_> = self
            .members
            .iter()
            .filter(|(_, m)| m.secret.is_some())
            .map(|(id, m)| {
                json!({
                    "id": id,
                    "kind": m.kind,
                    "name": m.name,
                    "paired": m.confirmation.is_some(),
                    "created": m.created,
                    "level": m.level,
                    "code": self.code(id, device),
                })
            })
            .collect();
        json!({"accepting":self.accepting,"browsers":browsers})
    }
    /// Answer a request, or change what a browser may do.
    pub fn allow(&mut self, id: &str, level: Level) -> Result<()> {
        let member = self.members.get_mut(id).ok_or(INVALID)?;
        if member.secret.is_none() {
            return Err(INVALID.into());
        }
        member.level = Some(level);
        Ok(())
    }
    /// Returns whether the name is new. It comes from the browser, so it is
    /// only shown, and only when it is short and plain.
    pub fn rename(&mut self, id: &str, name: &str) -> bool {
        match self.members.get_mut(id) {
            Some(m) if m.secret.is_some() && safe_text(name, 40) => {
                let new = m.name.as_deref() != Some(name);
                m.name = Some(name.to_owned());
                new
            }
            _ => false,
        }
    }
    /// Requests nobody answered must not fill the list. Returns their codes.
    pub fn forget_unanswered(&mut self, device: &str, now: i64) -> Vec<String> {
        let old = |m: &Member| m.secret.is_some() && m.level.is_none();
        let ids: Vec<_> = self
            .members
            .iter()
            .filter(|(_, m)| old(m) && m.created < now - FORGOTTEN)
            .map(|(id, _)| id.clone())
            .collect();
        let codes = ids.iter().filter_map(|id| self.code(id, device)).collect();
        for id in ids {
            let _ = self.revoke(&id);
        }
        codes
    }
    /// Whether the browser from the pairing came already.
    fn paired_came(&self) -> bool {
        self.members.values().any(|m| m.confirmation.is_some())
    }
    /// A full list drops the oldest browser that has no access any more. It
    /// may ask again. The one from the pairing stays, see `paired_came`.
    fn make_room(&mut self) -> bool {
        if self.members.len() < MAX {
            return true;
        }
        let gone = self
            .members
            .iter()
            .filter(|(_, m)| m.secret.is_none() && m.confirmation.is_none())
            .min_by_key(|(_, m)| m.created)
            .map(|(id, _)| id.clone());
        gone.is_some_and(|id| self.members.remove(&id).is_some())
    }
    pub fn knows(&self, request: &Request) -> bool {
        self.members.contains_key(&request.id)
    }
    pub fn answers(&self) -> Vec<Value> {
        self.members
            .iter()
            .map(|(id, m)| {
                if m.secret.is_some() {
                    json!({"id":id,"answer":m.answer,"confirmation":m.confirmation})
                } else {
                    json!({"id":id,"revoked":true})
                }
            })
            .collect()
    }
    pub fn revoke(&mut self, id: &str) -> Result<()> {
        let m = self.members.get_mut(id).ok_or(INVALID)?;
        m.secret = None;
        Ok(())
    }
    pub fn admit(
        &mut self,
        device: &str,
        primary: &str,
        request: Request,
    ) -> Result<Option<Added>> {
        let Request {
            id,
            point,
            kind,
            proof,
            fresh,
        } = request;
        if self.members.contains_key(&id) {
            return Ok(None);
        }
        if point.len() != 87
            || !point.starts_with('B')
            || digest(&("orchevia-browser-v2", device, &self.grant, &point))? != id
        {
            return Err(INVALID.into());
        }
        let key = hmac::Key::new(
            hmac::HMAC_SHA256,
            &browser::derive(primary, device, "enroll-v2")?,
        );
        let paired = if let Some(proof) = proof {
            if proof.len() != 64 || !proof.is_ascii() {
                return Err(INVALID.into());
            }
            let bytes: Vec<_> = (0..64)
                .step_by(2)
                .filter_map(|i| u8::from_str_radix(&proof[i..i + 2], 16).ok())
                .collect();
            hmac::verify(
                &key,
                format!("browser.{}.{id}", self.grant).as_bytes(),
                &bytes,
            )
            .map_err(|_| INVALID)?;
            true
        } else {
            false
        };
        if !self.accepting || (!paired && fresh != 1) || !self.make_room() {
            return Ok(None);
        }
        // The codes were compared for one browser. Another one with the same
        // proof waits, also after the first got less access or lost it.
        let level = (paired && !self.paired_came()).then_some(self.paired);
        let (private, answer) = browser::offer()?;
        let shared = browser::pair(private, &point, device)?;
        let confirmation =
            paired.then(|| mac(&key, &format!("desktop.{}.{id}.{answer}", self.grant)));
        let kind = if kind == "mobile" {
            "Mobile"
        } else {
            "Computer"
        };
        self.members.insert(
            id.clone(),
            Member {
                answer,
                confirmation,
                secret: Some(shared.secret),
                kind: kind.into(),
                created: Utc::now().timestamp_millis(),
                level,
                name: None,
            },
        );
        Ok(Some(Added {
            id,
            kind: kind.into(),
            code: shared.id,
            level,
        }))
    }
    fn encode(&self) -> Result<String> {
        serde_json::to_string(&Stored::from(self.clone())).map_err(|_| INVALID.into())
    }
    fn decode(data: &str) -> Result<Self> {
        serde_json::from_str::<Stored>(data)
            .map(Self::from)
            .map_err(|_| INVALID.into())
    }
    pub async fn save(&self, device: &str) -> Result<()> {
        let data = self.encode()?;
        store(
            format!("full:{device}:{}", self.grant),
            Some(Arc::new(data)),
        )
        .await
    }
    pub fn load_async(
        device: String,
        grant: String,
    ) -> tokio::sync::oneshot::Receiver<Result<Self>> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let _ = tx.send(Self::read(&device, &grant).await);
        });
        rx
    }
    async fn read(device: &str, grant: &str) -> Result<Self> {
        let data = load(format!("full:{device}:{grant}")).await?;
        let roster = Self::decode(&data)?;
        if roster.grant != grant || roster.members.len() > MAX {
            return Err(INVALID.into());
        }
        Ok(roster)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};

    fn request(point: &str, fresh: u8, proof: Option<String>) -> Request {
        Request {
            point: point.into(),
            id: digest(&("orchevia-browser-v2", "pc", "epoch", point)).unwrap(),
            fresh,
            proof,
            kind: "mobile".into(),
        }
    }
    fn primary() -> (String, hmac::Key) {
        let primary = B64.encode([8u8; 32]);
        let key = hmac::Key::new(
            hmac::HMAC_SHA256,
            &browser::derive(&primary, "pc", "enroll-v2").unwrap(),
        );
        (primary, key)
    }

    #[test]
    fn validates_enrollments_pins_independent_keys_and_persists_revocation() {
        let mut roster = Roster::new("epoch".into());
        let (primary, key) = primary();
        let (phone, point) = browser::offer().unwrap();
        let (original, paired) = browser::offer().unwrap();
        let a = request(&point, 1, None).id;
        let b = request(&paired, 0, None).id;
        assert!(roster
            .admit("pc", &primary, request(&point, 0, None))
            .unwrap()
            .is_none());
        assert!(roster
            .admit("pc", &primary, request(&point, 0, Some("bad".into())))
            .is_err());
        assert!(roster
            .admit("other", &primary, request(&point, 1, None))
            .is_err());
        roster.accepting = false;
        assert!(roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap()
            .is_none());
        roster.accepting = true;
        assert!(roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap()
            .is_some());
        let proof = mac(&key, &format!("browser.epoch.{b}"));
        assert!(roster
            .admit("pc", &primary, request(&paired, 0, Some(proof)))
            .unwrap()
            .is_some());
        let (secret, answer) = roster.key(&a).unwrap();
        assert_eq!(browser::pair(phone, answer, "pc").unwrap().secret, secret);
        assert!(!roster.view("pc").to_string().contains(secret));
        assert!(!json!(roster.answers()).to_string().contains(secret));
        let second = browser::pair(original, roster.key(&b).unwrap().1, "pc").unwrap();
        assert_ne!(second.secret, secret);
        roster.revoke(&a).unwrap();
        let mut restored = Roster::decode(&roster.encode().unwrap()).unwrap();
        assert!(restored
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap()
            .is_none());
        assert_eq!(restored.key(&a), None);
        assert_eq!(restored.level(&a), None);
        assert!(restored.allow(&a, Level::Full).is_err());
        assert_eq!(restored.key(&b).unwrap().0, second.secret);
    }

    #[test]
    fn a_new_browser_waits_until_the_person_compares_the_code_and_chooses() {
        let mut roster = Roster::new("epoch".into());
        let (primary, key) = primary();
        let (phone, point) = browser::offer().unwrap();
        let added = roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap()
            .unwrap();
        let id = added.id.clone();
        assert_eq!(added.level, None);
        assert_eq!(roster.level(&id), None);
        // The browser computes the same code from its own half of the key.
        let there = browser::pair(phone, roster.key(&id).unwrap().1, "pc").unwrap();
        assert_eq!(added.code, there.id);
        assert_eq!(roster.code(&id, "pc"), Some(there.id));
        assert_eq!(roster.view("pc")["browsers"][0]["level"], Value::Null);
        roster.allow(&id, Level::Operate).unwrap();
        assert_eq!(roster.level(&id), Some(Level::Operate));
        assert!(roster.allow("unknown", Level::View).is_err());

        // The browser from the pairing was compared then.
        roster.paired = Level::View;
        let (_, point) = browser::offer().unwrap();
        let other = request(&point, 0, None).id;
        let proof = mac(&key, &format!("browser.epoch.{other}"));
        let added = roster
            .admit("pc", &primary, request(&point, 0, Some(proof)))
            .unwrap()
            .unwrap();
        assert_eq!(added.level, Some(Level::View));

        // The same proof opens the door once. The next browser waits, also
        // after the first one lost its access.
        roster.revoke(&other).unwrap();
        let (_, point) = browser::offer().unwrap();
        let next = request(&point, 0, None).id;
        let proof = mac(&key, &format!("browser.epoch.{next}"));
        let added = roster
            .admit("pc", &primary, request(&point, 0, Some(proof)))
            .unwrap()
            .unwrap();
        assert_eq!(added.level, None);

        let restored = Roster::decode(&roster.encode().unwrap()).unwrap();
        assert_eq!(restored.level(&id), Some(Level::Operate));
        assert_eq!(restored.level(&other), None);
        assert_eq!(restored.paired, Level::View);
    }

    #[test]
    fn a_full_list_makes_room_only_from_browsers_without_access() {
        let mut roster = Roster::new("epoch".into());
        let (primary, _) = primary();
        let mut ids = Vec::new();
        for _ in 0..MAX {
            let (_, point) = browser::offer().unwrap();
            let added = roster.admit("pc", &primary, request(&point, 1, None));
            ids.push(added.unwrap().unwrap().id);
        }
        let (_, point) = browser::offer().unwrap();
        let mut ask = || {
            roster
                .admit("pc", &primary, request(&point, 1, None))
                .unwrap()
                .is_some()
        };
        assert!(!ask());
        roster.revoke(&ids[3]).unwrap();
        let ask = roster.admit("pc", &primary, request(&point, 1, None));
        assert!(ask.unwrap().is_some());
        assert_eq!(roster.members.len(), MAX);
        assert!(!roster.members.contains_key(&ids[3]));
    }

    #[test]
    fn an_older_version_finds_only_browsers_that_may_do_everything() {
        let member =
            r#"{"answer":"a","confirmation":null,"secret":"s","kind":"Mobile","created":1}"#;
        // Stored by 1.0.x: everyone in it was allowed to do everything.
        let old = format!(r#"{{"grant":"epoch","accepting":true,"members":{{"a":{member}}}}}"#);
        let mut roster = Roster::decode(&old).unwrap();
        assert_eq!(roster.level("a"), Some(Level::Full));
        assert_eq!(roster.paired, Level::Full);
        for (id, level) in [
            ("b", Some(Level::View)),
            ("c", None),
            ("d", Some(Level::Full)),
        ] {
            let mut copy = roster.members["a"].clone();
            copy.level = level;
            roster.members.insert(id.into(), copy);
        }
        let stored: Value = serde_json::from_str(&roster.encode().unwrap()).unwrap();
        let names = |key: &str| {
            let map = stored[key].as_object().unwrap();
            map.keys().cloned().collect::<Vec<_>>()
        };
        assert_eq!(names("members"), ["a", "d"]);
        assert_eq!(names("limited"), ["b", "c"]);
        // There a new browser would get everything at once.
        assert_eq!(stored["accepting"], false);
        let again = Roster::decode(&roster.encode().unwrap()).unwrap();
        assert!(again.accepting);
    }

    #[test]
    fn unanswered_requests_and_odd_names_do_not_stay() {
        let mut roster = Roster::new("epoch".into());
        let (primary, _) = primary();
        let (_, point) = browser::offer().unwrap();
        let id = roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap()
            .unwrap()
            .id;
        assert!(roster.rename(&id, "Chrome on Android"));
        assert!(!roster.rename(&id, "Chrome on Android"));
        for name in ["", "two\nlines", &"x".repeat(41)] {
            assert!(!roster.rename(&id, name));
        }
        assert!(roster.title(&id).starts_with("Chrome on Android ("));
        let now = Utc::now().timestamp_millis();
        assert!(roster
            .forget_unanswered("pc", now + FORGOTTEN - 60_000)
            .is_empty());
        assert!(roster.key(&id).is_some());
        let code = roster.code(&id, "pc").unwrap();
        let later = now + FORGOTTEN + 60_000;
        assert_eq!(roster.forget_unanswered("pc", later), [code]);
        assert!(roster.key(&id).is_none());
        // The relay must forget its key too.
        assert_eq!(roster.answers(), [json!({"id":id,"revoked":true})]);
    }

    #[test]
    fn each_level_may_use_only_what_its_list_names() {
        let lists: BTreeMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../../src/lib/access-levels.json")).unwrap();
        let classes: BTreeMap<String, String> =
            serde_json::from_str(include_str!("../../../src/lib/paired-commands.json")).unwrap();
        assert_eq!(lists.keys().collect::<Vec<_>>(), ["operate", "view"]);
        // Its own alerts are all that a browser which may only look can change.
        let own = ["save_browser_alerts", "test_browser_alerts"];
        for cmd in &lists["view"] {
            assert!(
                classes[cmd] == "read" || own.contains(&cmd.as_str()),
                "{cmd} changes something"
            );
            assert!(Level::View.allows(cmd) && Level::Operate.allows(cmd));
        }
        for cmd in &lists["operate"] {
            assert!(!Level::View.allows(cmd), "{cmd}");
            assert!(Level::Operate.allows(cmd), "{cmd}");
            // Nothing that edits a stored item.
            assert!(matches!(classes[cmd].as_str(), "read" | "live"), "{cmd}");
        }
        for cmd in [
            "save_workflow",
            "delete_run",
            "save_agent_profile",
            "save_mcp_server",
            "save_schedule",
            "set_setting",
            "export_memory",
            "scan_work_signals",
            "generate_workflow",
            "do_once",
            "other_ais",
            "switch_other_ai",
            "save_other_ai_limit",
            "unknown",
        ] {
            assert!(!Level::Operate.allows(cmd), "{cmd}");
        }
        assert!(Level::View < Level::Operate && Level::Operate < Level::Full);
        assert_eq!(grouped("0123456789abcdef"), "0123 4567 89ab cdef");
    }
}
