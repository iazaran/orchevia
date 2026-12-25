//! Alerts for a phone or browser that is paired with this computer.
//!
//! This computer encrypts each alert for that one browser (RFC 8291) and hands
//! it to the push service of the browser's maker. Neither that service nor
//! Orchevia's own can read it, and Orchevia's own is not involved at all. The
//! browser made the key that signs the requests (RFC 8292) and sent it here
//! through the encrypted channel, so there is nothing to set up.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use orchevia_core::notify::Outgoing;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM},
    agreement::{self, EphemeralPrivateKey, UnparsedPublicKey, ECDH_P256},
    hkdf,
    rand::{SecureRandom, SystemRandom},
    signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING},
};
use serde::{Deserialize, Serialize};
use serde_json::json;

const INVALID: &str = "This browser's alert address is not valid. Turn alerts off and on again.";
/// Where a push service can ask about the sender.
const CONTACT: &str = "https://orchevia.dev";
/// An alert about a run is of no use much later, in seconds.
const KEPT: u32 = 12 * 3600;

/// What the browser gave this computer. All of it lives in the credential store.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Subscription {
    pub endpoint: String,
    /// The browser's public key and secret for the content.
    pub p256dh: String,
    pub auth: String,
    /// The pair of keys that signs requests to the push service.
    pub public: String,
    pub private: String,
}

fn bytes<const N: usize>(text: &str) -> Option<[u8; N]> {
    B64.decode(text).ok()?.try_into().ok()
}

impl Subscription {
    /// The browser chooses the address, so it may only lead to a push service
    /// and never into the network of this computer.
    pub fn checked(self) -> Result<Self, String> {
        let url = reqwest::Url::parse(&self.endpoint).map_err(|_| INVALID)?;
        let host = url.host_str().unwrap_or_default();
        let known = host == "fcm.googleapis.com"
            || [
                ".push.services.mozilla.com",
                ".push.apple.com",
                ".notify.windows.com",
            ]
            .iter()
            .any(|end| host.ends_with(end));
        let plain = url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && self.endpoint.len() <= 1000;
        let keys = [&self.p256dh, &self.public]
            .iter()
            .all(|key| bytes::<65>(key).is_some_and(|k| k[0] == 4))
            && bytes::<16>(&self.auth).is_some()
            && self.signer().is_some();
        if !plain || !keys {
            return Err(INVALID.into());
        }
        if !known {
            return Err("This browser uses a push service that Orchevia does not know.".into());
        }
        Ok(self)
    }
    fn signer(&self) -> Option<EcdsaKeyPair> {
        EcdsaKeyPair::from_private_key_and_public_key(
            &ECDSA_P256_SHA256_FIXED_SIGNING,
            &bytes::<32>(&self.private)?,
            &bytes::<65>(&self.public)?,
            &SystemRandom::new(),
        )
        .ok()
    }
    /// Proves to the push service that the holder of the key sends this.
    fn authorization(&self, now: i64) -> Option<String> {
        let url = reqwest::Url::parse(&self.endpoint).ok()?;
        let head = B64.encode(json!({"typ":"JWT","alg":"ES256"}).to_string());
        let claims = json!({
            "aud": url.origin().ascii_serialization(),
            "exp": now + 12 * 3600,
            "sub": CONTACT,
        });
        let signed = format!("{head}.{}", B64.encode(claims.to_string()));
        let signature = self
            .signer()?
            .sign(&SystemRandom::new(), signed.as_bytes())
            .ok()?;
        let token = format!("{signed}.{}", B64.encode(signature));
        Some(format!("vapid t={token}, k={}", self.public))
    }
    /// The request for one alert, ready to send. A push service takes little, so
    /// a long text ends with `…`. The whole of it stands in the run.
    pub fn request(&self, event: &Outgoing, computer: &str, now: i64) -> Result<Request, String> {
        let content = json!({
            "title": short(&event.title, 120),
            "body": short(&event.body, 500),
            "kind": event.kind,
            "runId": event.run_id,
            "computer": computer,
        });
        let random = SystemRandom::new();
        let mut salt = [0; 16];
        random.fill(&mut salt).map_err(|_| INVALID)?;
        let own = EphemeralPrivateKey::generate(&ECDH_P256, &random).map_err(|_| INVALID)?;
        let public = own.compute_public_key().map_err(|_| INVALID)?;
        let theirs = bytes::<65>(&self.p256dh).ok_or(INVALID)?;
        let peer = UnparsedPublicKey::new(&ECDH_P256, theirs);
        let auth = bytes::<16>(&self.auth).ok_or(INVALID)?;
        let body = agreement::agree_ephemeral(own, &peer, |shared| {
            let text = content.to_string();
            encrypt(
                shared,
                public.as_ref(),
                &theirs,
                &auth,
                salt,
                text.as_bytes(),
            )
        })
        .ok()
        .flatten()
        .ok_or(INVALID)?;
        Ok(Request {
            url: self.endpoint.clone(),
            authorization: self.authorization(now).ok_or(INVALID)?,
            // A phone may delay the rest until someone uses it.
            urgency: if matches!(event.kind.as_str(), "approval" | "failure" | "sample") {
                "high"
            } else {
                "normal"
            },
            body,
        })
    }
}

fn short(text: &str, most: usize) -> String {
    if text.chars().count() <= most {
        return text.into();
    }
    text.chars().take(most - 1).chain(['…']).collect()
}

pub struct Request {
    url: String,
    authorization: String,
    urgency: &'static str,
    body: Vec<u8>,
}
impl Request {
    pub fn build(self, client: &reqwest::Client) -> reqwest::RequestBuilder {
        client
            .post(self.url)
            .header("Authorization", self.authorization)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("TTL", KEPT)
            .header("Urgency", self.urgency)
            .body(self.body)
    }
}

struct Length(usize);
impl hkdf::KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}
fn expand<const N: usize>(key: &hkdf::Prk, info: &[u8]) -> Option<[u8; N]> {
    let mut out = [0; N];
    key.expand(&[info], Length(N)).ok()?.fill(&mut out).ok()?;
    Some(out)
}

/// One record of `aes128gcm`, as RFC 8188 and 8291 describe it.
fn encrypt(
    shared: &[u8],
    own: &[u8],
    theirs: &[u8],
    auth: &[u8],
    salt: [u8; 16],
    text: &[u8],
) -> Option<Vec<u8>> {
    let info = [b"WebPush: info\0", theirs, own].concat();
    let key = hkdf::Salt::new(hkdf::HKDF_SHA256, auth).extract(shared);
    let key: [u8; 32] = expand(&key, &info)?;
    let key = hkdf::Salt::new(hkdf::HKDF_SHA256, &salt).extract(&key);
    let content: [u8; 16] = expand(&key, b"Content-Encoding: aes128gcm\0")?;
    let nonce: [u8; 12] = expand(&key, b"Content-Encoding: nonce\0")?;
    // The last byte marks the end of the only record.
    let mut data = [text, &[2]].concat();
    LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &content).ok()?)
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut data)
        .ok()?;
    let size = 4096u32.to_be_bytes();
    let own_length = [u8::try_from(own.len()).ok()?];
    Some([&salt, &size[..], &own_length, own, &data].concat())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ring::signature::{KeyPair, UnparsedPublicKey as Verifier, ECDSA_P256_SHA256_FIXED};

    /// A browser that can be subscribed, with the private half of its key.
    pub fn browser(endpoint: &str) -> (Subscription, EphemeralPrivateKey) {
        let random = SystemRandom::new();
        let own = EphemeralPrivateKey::generate(&ECDH_P256, &random).unwrap();
        let point = own.compute_public_key().unwrap();
        // The pair from RFC 8291, appendix A.
        let subscription = Subscription {
            endpoint: endpoint.into(),
            p256dh: B64.encode(point.as_ref()),
            auth: B64.encode([7; 16]),
            public: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8".into(),
            private: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw".into(),
        };
        (subscription, own)
    }

    #[test]
    fn matches_the_example_of_the_standard() {
        let read = |text: &str| B64.decode(text).unwrap();
        let body = encrypt(
            &read("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs"),
            &read("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"),
            &read("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
            &read("BTBZMqHH6r4Tts7J_aSIgg"),
            bytes("DGv6ra1nlYgDCS1FRnbzlw").unwrap(),
            b"When I grow up, I want to be a watermelon",
        )
        .unwrap();
        assert_eq!(
            B64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[test]
    fn a_cut_text_says_that_it_goes_on() {
        assert_eq!(short("Offer", 5), "Offer");
        assert_eq!(short("Offers", 5), "Offe…");
    }

    #[test]
    fn signs_for_one_service_and_hides_the_content() {
        let (browser, _) = browser("https://fcm.googleapis.com/fcm/send/abc");
        let event = Outgoing {
            kind: "approval".into(),
            title: "Approval needed".into(),
            body: "secret ".repeat(200),
            run_id: Some("run-1".into()),
        };
        let request = browser.request(&event, "pc", 1_000).unwrap();
        assert_eq!(request.urgency, "high");
        // Push services refuse more than 4,096 bytes.
        assert!(request.body.len() < 2000, "{}", request.body.len());
        assert!(!request.body.windows(6).any(|w| w == b"secret"));
        let token = request.authorization.strip_prefix("vapid t=").unwrap();
        let (token, key) = token.split_once(", k=").unwrap();
        assert_eq!(key, browser.public);
        let (signed, signature) = token.rsplit_once('.').unwrap();
        let public = browser.signer().unwrap();
        Verifier::new(&ECDSA_P256_SHA256_FIXED, public.public_key().as_ref())
            .verify(signed.as_bytes(), &B64.decode(signature).unwrap())
            .unwrap();
        let claims = B64.decode(signed.split_once('.').unwrap().1).unwrap();
        let claims: serde_json::Value = serde_json::from_slice(&claims).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        assert_eq!(claims["exp"], 1_000 + 12 * 3600);
        // Two alerts never share a key.
        let other = browser.request(&event, "pc", 1_000).unwrap();
        assert_ne!(request.body[..86], other.body[..86]);
    }

    #[test]
    fn accepts_only_known_push_services_and_sound_keys() {
        for endpoint in [
            "https://fcm.googleapis.com/fcm/send/abc",
            "https://updates.push.services.mozilla.com/wpush/v2/abc",
            "https://web.push.apple.com/abc",
            "https://wns2-par02p.notify.windows.com/w/?token=abc",
        ] {
            assert!(browser(endpoint).0.checked().is_ok(), "{endpoint}");
        }
        for endpoint in [
            "http://fcm.googleapis.com/fcm/send/abc",
            "https://fcm.googleapis.com:8443/abc",
            "https://user@fcm.googleapis.com/abc",
            "https://fcm.googleapis.com.example.test/abc",
            "https://evilpush.apple.com.example.test/",
            "https://push.apple.com.example.test/",
            "https://127.0.0.1/abc",
            "https://router.lan/abc",
            "nonsense",
        ] {
            assert!(browser(endpoint).0.checked().is_err(), "{endpoint}");
        }
        let good = browser("https://web.push.apple.com/abc").0;
        for broken in [
            Subscription {
                auth: "short".into(),
                ..good.clone()
            },
            Subscription {
                p256dh: good.auth.clone(),
                ..good.clone()
            },
            // A private key that does not belong to the public one.
            Subscription {
                private: B64.encode([1; 32]),
                ..good.clone()
            },
        ] {
            assert!(broken.checked().is_err());
        }
    }
}
