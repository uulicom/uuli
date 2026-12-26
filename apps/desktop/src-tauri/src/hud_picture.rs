//! A window picker scoped to the trusted HUD. Never accept a desktop handle
//! from the page. A choice expires, can be used once, and must still match.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

#[cfg(windows)]
#[path = "hud_picture_windows.rs"]
mod native;
#[cfg(target_os = "linux")]
#[path = "hud_picture_linux.rs"]
mod native;

#[derive(PartialEq, Eq)]
struct Target {
    handle: usize,
    pid: u32,
    program: String,
    title: String,
}

fn allowed(t: &Target) -> bool {
    let name = t.program.to_lowercase();
    let title = t.title.to_lowercase();
    t.pid != 0
        && t.pid != std::process::id()
        && !name.is_empty()
        && !title.trim().is_empty()
        && ![
            "password",
            "1password",
            "keepass",
            "bitwarden",
            "dashlane",
            "lastpass",
            "keychain",
            "credential",
            "keyring",
            "enpass",
            "proton pass",
            "protonpass",
            "authenticator",
            "settings",
            "control center",
            "control-center",
            "seahorse",
            "vaultwarden",
            "nordpass",
            "kwallet",
            "systemsettings",
            "applicationframehost",
            "logonui",
            "consent.exe",
            "uuli.exe",
        ]
        .iter()
        .any(|key| name.contains(key) || title.contains(key))
}

// Keep a short-lived fingerprint rather than retaining private window titles.
fn fingerprint(t: &Target) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::new()
        .chain_update(t.handle.to_le_bytes())
        .chain_update(t.pid.to_le_bytes())
        .chain_update(t.program.as_bytes())
        .chain_update([0])
        .chain_update(t.title.as_bytes())
        .finalize()
        .into()
}
type Picks = Vec<(String, [u8; 32])>;
static PICKS: Mutex<Option<(Instant, Picks)>> = Mutex::new(None);
static BUSY: Mutex<()> = Mutex::new(());

pub(super) fn request(action: &str, token: Option<String>) -> Result<Value, ()> {
    let _busy = BUSY.try_lock().map_err(|_| ())?;
    let old = PICKS.lock().map_err(|_| ())?.take();
    match action {
        "front" => return native::front(),
        "include-front" => return native::include_front(token.as_deref().ok_or(())?),
        "mark" => return native::mark(),
        "clear-ink" => return native::clear().map(|_| Value::Null),
        "replay" => {
            let payload = token.ok_or(())?;
            if payload.len() > 8_000_000 {
                return Err(());
            }
            let obj: Value = serde_json::from_str(&payload).map_err(|_| ())?;
            native::replay(obj["key"].as_str().ok_or(())?, &obj["shapes"])?;
            return Ok(Value::Null);
        }
        _ => {}
    }
    if action == "windows" {
        let mut choices = vec![];
        let mut picks = vec![];
        for t in native::list()?.into_iter().filter(allowed).take(32) {
            let mut key = [0u8; 16];
            getrandom::fill(&mut key).map_err(|_| ())?;
            let key = STANDARD.encode(key);
            choices.push(json!({"key":key,"app":t.program,"title":t.title.chars().take(120).collect::<String>()}));
            picks.push((key, fingerprint(&t)));
        }
        *PICKS.lock().map_err(|_| ())? = Some((Instant::now(), picks));
        return Ok(json!(choices));
    }
    let (when, picks) = old.ok_or(())?;
    if when.elapsed() > Duration::from_secs(60) {
        return Err(());
    }
    let expected = picks
        .into_iter()
        .find(|(k, _)| Some(k) == token.as_ref())
        .ok_or(())?
        .1;
    let target = native::list()?
        .into_iter()
        .find(|t| allowed(t) && fingerprint(t) == expected)
        .ok_or(())?;
    #[cfg(windows)]
    if action == "pin-window" {
        return native::pin_selected(&target);
    }
    if action != "capture" {
        return Err(());
    }
    let (width, height, bytes) = native::capture(&target)?;
    encode(width, height, bytes, 1568.)
}

// Six RGBA frames, base64 and stroke data must fit the desktop request limit.
fn picture(width: usize, height: usize, bytes: Vec<u8>) -> Result<Value, ()> {
    encode(width, height, bytes, 1152.)
}
fn encode(width: usize, height: usize, bytes: Vec<u8>, side: f64) -> Result<Value, ()> {
    // Return opaque RGBA at the same resolution used for review, ink and OCR.
    if !valid_size(width, height) || bytes.len() != width * height * 4 {
        return Err(());
    }
    let ratio = (width.max(height) as f64 / side).max(1.);
    let w = ((width as f64 / ratio).round() as usize).max(1);
    let h = ((height as f64 / ratio).round() as usize).max(1);
    let mut pixels = Vec::with_capacity(w * h * 4);
    for y in 0..h {
        for x in 0..w {
            let i = ((y * height / h) * width + x * width / w) * 4;
            pixels.extend_from_slice(&[bytes[i + 2], bytes[i + 1], bytes[i], 255]);
        }
    }
    if pixels.chunks_exact(4).all(|p| p == &pixels[..4]) {
        return Err(());
    }
    Ok(json!({"width":w,"height":h,"rgba":STANDARD.encode(pixels)}))
}

fn valid_size(w: usize, h: usize) -> bool {
    (16..=8192).contains(&w) && (16..=8192).contains(&h) && w * h <= 16_777_216
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exclusions_and_bounds() {
        let mut t = Target {
            handle: 1,
            pid: 12345,
            program: "editor".into(),
            title: "notes".into(),
        };
        assert!(allowed(&t));
        for app in [
            "Bitwarden.exe",
            "KeePassXC",
            "gnome-control-center",
            "SystemSettings.exe",
            "1Password",
            "ApplicationFrameHost.exe",
        ] {
            t.program = app.into();
            assert!(!allowed(&t));
        }
        assert!(!valid_size(8192, 8192));
        assert!(valid_size(3840, 2160));
    }
}
