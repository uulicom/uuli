//! Only the core can name a live preview. Reuse the desktop grant verifier
//! with a separate domain, a short validity window and the current chat.
use crate::{pty, server};
use serde::Deserialize;
use tauri::{Url, WebviewWindow};

#[derive(Deserialize)]
pub(crate) struct Target {
    pub proof: Option<String>,
    chat: String,
    pub url: String,
    expires: u64,
}

pub fn origin(raw: &str) -> Option<String> {
    let url = Url::parse(raw).ok()?;
    let port = url.port()?;
    let root = format!("http://127.0.0.1:{port}");
    if port < 1024
        || matches!(port, 4600 | 4610 | 4611)
        || raw != url.as_str()
        || !raw.starts_with(&(root.clone() + "/"))
        || url.query().is_some()
        || url.fragment().is_some()
        || !url
            .path()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.~-".contains(&b))
    {
        return None;
    }
    Some(root)
}

fn verify(ticket: &str, key: &str, now: u64, host: &Url) -> Result<Target, ()> {
    if ticket.len() > 4096 {
        return Err(());
    }
    let grant: pty::Grant = serde_json::from_str(ticket).map_err(|_| ())?;
    grant
        .authenticate(key, b"uuli-preview-v1\0")
        .map_err(|_| ())?;
    let target: Target = serde_json::from_str(&grant.payload).map_err(|_| ())?;
    if target.expires <= now
        || target.expires > now + 15_000
        || host.path() != format!("/chats/{}", target.chat)
        || origin(&target.url).ok_or(())? == host.origin().ascii_serialization()
    {
        return Err(());
    }
    if let Some(proof) = &target.proof {
        if proof.len() > 256
            || !proof
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(());
        }
    }
    Ok(target)
}

#[cfg(not(target_os = "macos"))]
pub fn redeem(window: &WebviewWindow, ticket: String) -> Result<String, ()> {
    Ok(redeem_target(window, ticket)?.url)
}

pub(crate) fn redeem_target(window: &WebviewWindow, ticket: String) -> Result<Target, ()> {
    verify(
        &ticket,
        server::key().ok_or(())?,
        pty::now_ms().map_err(|_| ())?,
        &pty::dashboard(window).map_err(|_| ())?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use hmac::{Hmac, KeyInit, Mac};
    use sha2::Sha256;

    #[test]
    fn only_current_chat_and_verified_local_server() {
        let host = Url::parse("http://127.0.0.1:4810/chats/a").unwrap();
        let ticket = |url: &str| {
            let payload = serde_json::json!({"url":url, "chat":"a", "expires":4000}).to_string();
            let mut mac = Hmac::<Sha256>::new_from_slice(b"test").unwrap();
            mac.update(b"uuli-preview-v1\0");
            mac.update(payload.as_bytes());
            serde_json::json!({"payload":payload,"signature":STANDARD.encode(mac.finalize().into_bytes())}).to_string()
        };
        let url = "http://127.0.0.1:3000/app/";
        let valid = ticket(url);
        assert_eq!(verify(&valid, "test", 2000, &host).unwrap().url, url);
        assert!(verify(&valid, "wrong", 2000, &host).is_err());
        assert!(verify(&valid, "test", 4000, &host).is_err());
        assert!(verify(&valid, "test", 2000, &host.join("b").unwrap()).is_err());
        for bad in [
            "http://127.0.0.1:4810/",
            "http://127.0.0.1:4610/",
            "http://127.0.0.1:3000@localhost/",
            "https://example.org/",
            "http://127.0.0.1:3000/?key=x",
            "file:///example",
        ] {
            assert!(verify(&ticket(bad), "test", 2000, &host).is_err());
        }
    }
}
