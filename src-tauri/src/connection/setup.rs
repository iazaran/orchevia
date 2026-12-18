use super::{new_id, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use orchevia_core::connected::Setup;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};

const INVALID: &str = "Cannot open this setup. Check your account and recovery key.";
fn key(bytes: &[u8]) -> Result<LessSafeKey> {
    Ok(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, bytes).map_err(|_| INVALID)?,
    ))
}
pub fn seal(setup: &Setup, account: &str) -> Result<(String, String, String)> {
    let mut bytes = [0; 32];
    let mut iv = [0; 12];
    let rng = SystemRandom::new();
    rng.fill(&mut bytes)
        .map_err(|_| "Cannot generate recovery key.")?;
    rng.fill(&mut iv).map_err(|_| "Cannot generate nonce.")?;
    let id = new_id();
    let mut data = serde_json::to_vec(setup).map_err(|_| "Cannot encode setup.")?;
    if data.len() > 720_000 {
        return Err("Select fewer workflows. Setup copies are limited to 720 KB.".into());
    }
    key(&bytes)?
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(iv),
            Aad::from(format!("setup-v1:{account}:{id}")),
            &mut data,
        )
        .map_err(|_| "Cannot encrypt setup.")?;
    Ok((
        id.clone(),
        B64.encode([&iv[..], &data].concat()),
        format!("{}.{}", id, B64.encode(bytes)),
    ))
}
pub fn open(data: &str, account: &str, code: &str) -> Result<Setup> {
    let (id, secret) = code.split_once('.').ok_or(INVALID)?;
    let mut bytes = B64.decode(data).map_err(|_| INVALID)?;
    if bytes.len() < 28 || bytes.len() > 720028 {
        return Err(INVALID.into());
    }
    let (iv, body) = bytes.split_at_mut(12);
    let plaintext = key(&B64.decode(secret).map_err(|_| INVALID)?)?
        .open_in_place(
            Nonce::try_assume_unique_for_key(iv).map_err(|_| INVALID)?,
            Aad::from(format!("setup-v1:{account}:{id}")),
            body,
        )
        .map_err(|_| INVALID)?;
    serde_json::from_slice(plaintext).map_err(|_| INVALID.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use orchevia_core::{
        connected::{Graph, State},
        db::SqliteDb,
    };
    #[test]
    fn copy_is_bound_to_its_account_and_key_and_restores_inert_copies() {
        let db = SqliteDb::open_in_memory().unwrap();
        let g: Graph = serde_json::from_str(include_str!(
            "../../../crates/core/src/connected/decision.json"
        ))
        .unwrap();
        let w = g.local_copy().unwrap();
        db.upsert_workflow(&w).unwrap();
        db.upsert_schedule(&serde_json::from_value(serde_json::json!({"id":"s","workflowId":w.id,"name":"Morning","trusted":true,"enabled":true,"kind":{"kind":"daily","hour":8,"minute":0},"inputs":{"key":"private"}})).unwrap()).unwrap();
        let snapshot = Setup::capture(&db, std::slice::from_ref(&w.id)).unwrap();
        let (_, data, code) = seal(&snapshot, "owner").unwrap();
        assert!(!data.contains("Morning"));
        assert!(open(&data, "other", &code).is_err());
        assert!(open(&data, "owner", &format!("{code}X")).is_err());
        assert!(open(&data[1..], "owner", &code).is_err());
        let mut state = State {
            device_id: "paired".into(),
            ..Default::default()
        };
        state.save(&db).unwrap();
        open(&data, "owner", &code)
            .unwrap()
            .restore(&db, &mut state, "first")
            .unwrap();
        assert!(open(&data, "owner", &code)
            .unwrap()
            .restore(&db, &mut state, "first")
            .is_err());
        assert_eq!(db.list_workflows().unwrap().len(), 2);
        assert_eq!(db.get_workflow(&w.id).unwrap().unwrap().definition, w);
        let restored = db
            .list_schedules()
            .unwrap()
            .into_iter()
            .find(|s| s.id != "s")
            .unwrap();
        assert!(!restored.enabled && !restored.trusted && restored.inputs.is_empty());
        assert_ne!(restored.workflow_id, w.id);
    }
}
