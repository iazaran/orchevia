//! Report access is a separate local choice. The relay gets no plaintext or key.
use super::{connected, Result, SqliteDb, Value};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use orchevia_core::{
    db::StoredNodeResult,
    workflow::{NodeKind, Workflow},
};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const FAILED: &str = "Cannot encrypt the report. Check your OS credential store.";
#[cfg(test)]
pub(super) fn generate() -> Result<String> {
    let mut key = [0; 32];
    SystemRandom::new().fill(&mut key).map_err(|_| FAILED)?;
    Ok(B64.encode(key))
}

/// Mirrors reportResult in src/lib/run-report.ts. Only the final selected
/// result is eligible. Error streams and tool events are never attached.
fn report<'a>(w: &Workflow, rows: &'a [StoredNodeResult]) -> Option<&'a str> {
    let routing = |k| {
        matches!(
            k,
            NodeKind::Start | NodeKind::Condition | NodeKind::Approval | NodeKind::End
        )
    };
    let nodes: HashMap<_, _> = w.nodes.iter().map(|n| (n.id.as_str(), n.kind)).collect();
    let mut queue: Vec<_> = w
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::End)
        .map(|n| n.id.as_str())
        .collect();
    let mut seen = HashSet::new();
    let mut finals = HashSet::new();
    while let Some(target) = queue.pop() {
        if !seen.insert(target) {
            continue;
        }
        for e in w.edges.iter().filter(|e| e.target == target) {
            if let Some(&kind) = nodes.get(e.source.as_str()) {
                if routing(kind) {
                    queue.push(&e.source);
                } else {
                    finals.insert(e.source.as_str());
                }
            }
        }
    }
    for r in rows.iter().rev() {
        let Some(&kind) = nodes.get(r.node_id.as_str()) else {
            continue;
        };
        if routing(kind)
            || r.node_id.starts_with("__")
            || r.stdout.trim().is_empty()
            || r.status != "succeeded"
        {
            continue;
        }
        if finals.contains(r.node_id.as_str()) {
            return Some(&r.stdout);
        }
    }
    None
}
fn seal(key: &str, device: &str, id: &str, text: &str) -> Result<String> {
    let mut iv = [0; 12];
    SystemRandom::new().fill(&mut iv).map_err(|_| FAILED)?;
    let mut bytes = if text.len() > 48000 {
        let mut end = 47900;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        format!(
            "{}\n\n[Report shortened. Open the full result on desktop.]",
            &text[..end]
        )
        .into_bytes()
    } else {
        text.as_bytes().to_vec()
    };
    let cipher = LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, &B64.decode(key).map_err(|_| FAILED)?).map_err(|_| FAILED)?,
    );
    cipher
        .seal_in_place_append_tag(
            Nonce::assume_unique_for_key(iv),
            Aad::from(format!("orchevia-report-v1.{device}.{id}")),
            &mut bytes,
        )
        .map_err(|_| FAILED)?;
    Ok(B64.encode([&iv[..], &bytes].concat()))
}

#[derive(Default)]
pub(super) struct Reports {
    pub key: Option<Arc<String>>,
    cache: HashMap<String, (i64, Option<String>)>,
}
impl Reports {
    pub fn attach(
        &mut self,
        db: &SqliteDb,
        state: &connected::State,
        payload: &mut Value,
    ) -> Result<()> {
        let key = self.key.as_deref().ok_or(FAILED)?;
        let runs = state.report_runs(db, payload)?;
        self.cache
            .retain(|opaque, _| runs.iter().any(|(id, _)| id == opaque));
        let mut budget =
            250_000usize.saturating_sub(serde_json::to_vec(payload).map_err(|_| FAILED)?.len());
        let mut reports = serde_json::Map::new();
        for (id, local) in runs {
            let finished = payload["runs"]
                .as_array()
                .and_then(|rs| rs.iter().find(|r| r["id"] == id))
                .and_then(|r| r["finishedAt"].as_i64())
                .ok_or(FAILED)?;
            if self
                .cache
                .get(&id)
                .map_or(true, |(stamp, _)| *stamp != finished)
            {
                let Some(w) = db.get_run_snapshot(&local).map_err(|_| FAILED)? else {
                    continue;
                };
                let rows = db.list_node_results(&local).map_err(|_| FAILED)?;
                let body = report(&w, &rows)
                    .map(|text| seal(key, &state.device_id, &id, text))
                    .transpose()?;
                self.cache.insert(id.clone(), (finished, body));
            }
            if let Some((_, Some(data))) = self.cache.get(&id) {
                let size = data.len() + id.len() + 8;
                if size <= budget {
                    budget -= size;
                    reports.insert(id, Value::String(data.clone()));
                }
            }
        }
        if !reports.is_empty() {
            payload["reports"] = Value::Object(reports);
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_are_bound_to_the_computer_and_run() {
        let key = generate().unwrap();
        let body = seal(&key, "a", "r", "private summary").unwrap();
        assert!(!body.contains("private"));
        let cipher =
            LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &B64.decode(key).unwrap()).unwrap());
        for (scope, valid) in [("a.r", true), ("b.r", false), ("a.s", false)] {
            let mut bytes = B64.decode(&body).unwrap();
            let (iv, content) = bytes.split_at_mut(12);
            let opened = cipher.open_in_place(
                Nonce::try_assume_unique_for_key(iv).unwrap(),
                Aad::from(format!("orchevia-report-v1.{scope}")),
                content,
            );
            assert_eq!(opened.is_ok(), valid);
            if valid {
                assert_eq!(opened.unwrap(), b"private summary");
            }
        }
    }
}
