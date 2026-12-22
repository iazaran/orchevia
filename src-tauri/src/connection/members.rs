//! The desktop keeps a separate ECDH secret for every full browser. Only
//! public replies leave the vault. The original key authenticates the paired
//! browser without granting any other browser its limited permissions.
use super::{browser, load, store, Result, Value};
use chrono::Utc;
use orchevia_core::connected::digest;
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, sync::Arc};

const INVALID: &str = "Invalid browser registration.";
const MAX: usize = 32;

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
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Roster {
    pub grant: String,
    pub accepting: bool,
    members: BTreeMap<String, Member>,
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
        };
        self.members.insert(id.into(), member);
        self
    }
    pub fn key(&self, id: &str) -> Option<(&str, &str)> {
        let m = self.members.get(id)?;
        Some((m.secret.as_deref()?, &m.answer))
    }
    pub fn view(&self) -> Value {
        let browsers: Vec<_> = self.members.iter()
            .filter(|(_, m)| m.secret.is_some())
            .map(|(id, m)| json!({
                "id": id, "kind": m.kind, "paired": m.confirmation.is_some(), "created": m.created
            }))
            .collect();
        json!({"accepting":self.accepting,"browsers":browsers})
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
    pub fn admit(&mut self, device: &str, primary: &str, request: Request) -> Result<bool> {
        let Request {
            id,
            point,
            kind,
            proof,
            fresh,
        } = request;
        if self.members.contains_key(&id) || self.members.len() >= MAX {
            return Ok(false);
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
        if !self.accepting || (!paired && fresh != 1) {
            return Ok(false);
        }
        let (private, answer) = browser::offer()?;
        let shared = browser::pair(private, &point, device)?;
        let confirmation =
            paired.then(|| mac(&key, &format!("desktop.{}.{id}.{answer}", self.grant)));
        self.members.insert(
            id,
            Member {
                answer,
                confirmation,
                secret: Some(shared.secret),
                kind: if kind == "mobile" {
                    "Mobile"
                } else {
                    "Computer"
                }
                .into(),
                created: Utc::now().timestamp_millis(),
            },
        );
        Ok(true)
    }
    pub async fn save(&self, device: &str) -> Result<()> {
        let data = serde_json::to_string(self).map_err(|_| INVALID)?;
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
        let roster: Self = serde_json::from_str(&data).map_err(|_| INVALID)?;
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

    #[test]
    fn validates_enrollments_pins_independent_keys_and_persists_revocation() {
        let mut roster = Roster::new("epoch".into());
        let primary = B64.encode([8u8; 32]);
        let key = hmac::Key::new(
            hmac::HMAC_SHA256,
            &browser::derive(&primary, "pc", "enroll-v2").unwrap(),
        );
        let (phone, point) = browser::offer().unwrap();
        let (original, paired) = browser::offer().unwrap();
        let request = |point: &str, fresh, proof| Request {
            point: point.into(),
            id: digest(&("orchevia-browser-v2", "pc", "epoch", point)).unwrap(),
            fresh,
            proof,
            kind: "mobile".into(),
        };
        let a = request(&point, 1, None).id;
        let b = request(&paired, 0, None).id;
        assert!(!roster
            .admit("pc", &primary, request(&point, 0, None))
            .unwrap());
        assert!(roster
            .admit("pc", &primary, request(&point, 0, Some("bad".into())))
            .is_err());
        assert!(roster
            .admit("other", &primary, request(&point, 1, None))
            .is_err());
        roster.accepting = false;
        assert!(!roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap());
        roster.accepting = true;
        assert!(roster
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap());
        let proof = mac(&key, &format!("browser.epoch.{b}"));
        assert!(roster
            .admit("pc", &primary, request(&paired, 0, Some(proof)))
            .unwrap());
        let (secret, answer) = roster.key(&a).unwrap();
        assert_eq!(browser::pair(phone, answer, "pc").unwrap().secret, secret);
        assert!(!roster.view().to_string().contains(secret));
        assert!(!json!(roster.answers()).to_string().contains(secret));
        let second = browser::pair(original, roster.key(&b).unwrap().1, "pc").unwrap();
        assert_ne!(second.secret, secret);
        roster.revoke(&a).unwrap();
        let mut restored: Roster =
            serde_json::from_str(&serde_json::to_string(&roster).unwrap()).unwrap();
        assert!(!restored
            .admit("pc", &primary, request(&point, 1, None))
            .unwrap());
        assert_eq!(restored.key(&a), None);
        assert_eq!(restored.key(&b).unwrap().0, second.secret);
    }
}
