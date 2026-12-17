//! A pairing code locates an offer. The two endpoints compare a value
//! derived from a fresh ECDH exchange before the desktop trusts the browser.
//! The relay sees public points only. Never serialize the shared secret.
use super::Result;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{
    agreement::{self, EphemeralPrivateKey, ECDH_P256},
    hkdf,
    rand::SystemRandom,
};

const INVALID: &str = "Browser verification failed. Request a new pairing code.";

pub(super) struct Pairing {
    pub id: String,
    pub secret: String,
}
pub(super) fn offer() -> Result<(EphemeralPrivateKey, String)> {
    let private =
        EphemeralPrivateKey::generate(&ECDH_P256, &SystemRandom::new()).map_err(|_| INVALID)?;
    let public = private.compute_public_key().map_err(|_| INVALID)?;
    Ok((private, B64.encode(public.as_ref())))
}

pub(super) fn pair(private: EphemeralPrivateKey, point: &str, device: &str) -> Result<Pairing> {
    let peer =
        agreement::UnparsedPublicKey::new(&ECDH_P256, B64.decode(point).map_err(|_| INVALID)?);
    let secret = agreement::agree_ephemeral(private, &peer, |shared| B64.encode(shared))
        .map_err(|_| INVALID)?;
    let id = verification(&secret, device)?;
    Ok(Pairing { id, secret })
}

pub(super) fn verification(secret: &str, device: &str) -> Result<String> {
    let hash = derive(secret, device, "verify")?;
    Ok(hash[..8].iter().map(|v| format!("{v:02x}")).collect())
}

pub(super) fn derive(secret: &str, device: &str, purpose: &str) -> Result<[u8; 32]> {
    let salt = hkdf::Salt::new(
        hkdf::HKDF_SHA256,
        format!("orchevia-pair-v1.{device}").as_bytes(),
    );
    let shared = B64.decode(secret).map_err(|_| INVALID)?;
    if shared.len() != 32 {
        return Err(INVALID.into());
    }
    let prk = salt.extract(&shared);
    let mut bytes = [0; 32];
    prk.expand(&[purpose.as_bytes()], hkdf::HKDF_SHA256)
        .map_err(|_| INVALID)?
        .fill(&mut bytes)
        .map_err(|_| INVALID)?;
    Ok(bytes)
}

pub(super) fn report_key(secret: &str, device: &str, salt: &str) -> Result<String> {
    Ok(B64.encode(derive(secret, device, &format!("reports.{salt}"))?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_the_web_crypto_vectors() {
        let secret = B64.encode([9u8; 32]);
        assert_eq!(verification(&secret, "pc").unwrap(), "e10e48b9ceca582b");
        assert_eq!(
            report_key(&secret, "pc", "one").unwrap(),
            "KZ43wVHj6MxUEaF6Q4G01wL5ZnDXXbmyr6LZeVCaRIs"
        );
        for (purpose, expected) in [
            (
                "start",
                "c01b16ce680a0eaedb0fa294c6ec150c6fc65b4bff447682b0c43a8f32a1dd38",
            ),
            (
                "manage",
                "2e1b3477828c7297a691de1ef066bced56230b1c1b600ff354790d85fb9e3310",
            ),
        ] {
            let key = ring::hmac::Key::new(
                ring::hmac::HMAC_SHA256,
                &derive(&secret, "pc", purpose).unwrap(),
            );
            let signature = ring::hmac::sign(&key, b"orchevia-v1.pc.challenge.start.workflow.1");
            assert_eq!(
                signature
                    .as_ref()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>(),
                expected
            );
        }
    }

    #[test]
    fn only_the_two_endpoints_agree_and_separate_every_capability() {
        let (a, ap) = offer().unwrap();
        let (b, bp) = offer().unwrap();
        let desktop = pair(a, &bp, "pc").unwrap();
        let web = pair(b, &ap, "pc").unwrap();
        assert_eq!(desktop.id, web.id);
        assert_eq!(desktop.secret, web.secret);
        assert_ne!(desktop.id, verification(&web.secret, "other").unwrap());
        assert_ne!(
            derive(&desktop.secret, "pc", "start").unwrap(),
            derive(&web.secret, "pc", "manage").unwrap()
        );
        assert_ne!(
            report_key(&desktop.secret, "pc", "a").unwrap(),
            report_key(&desktop.secret, "pc", "b").unwrap()
        );
        assert!(pair(offer().unwrap().0, "bad", "pc").is_err());
    }
}
