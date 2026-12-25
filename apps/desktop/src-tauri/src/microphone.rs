//! Linux chat and Settings share the input gate. The first press asks for this
//! session only. A fresh press after the dialog arms one WebKit request.
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{Manager, State, Url, Webview, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::MAIN;

#[derive(Default)]
struct Consent {
    accepted: bool,
    pressed: Option<Instant>,
    caller: String,
}

impl Consent {
    fn take(&mut self, now: Instant) -> bool {
        self.accepted
            && self
                .pressed
                .take()
                .is_some_and(|press| now.saturating_duration_since(press) < Duration::from_secs(5))
    }
}

pub struct Gate {
    core: Url,
    consent: Mutex<Consent>,
}

impl Gate {
    pub fn new(core: &Url) -> Self {
        Self {
            core: core.clone(),
            consent: Mutex::default(),
        }
    }

    // A replacement page needs a new press, even during the five-second window.
    pub fn clear_press(&self) {
        if let Ok(mut consent) = self.consent.try_lock() {
            consent.pressed = None;
        }
    }

    fn chat(&self, label: &str, page: &Url) -> bool {
        page.scheme() == "http"
            && page.host_str() == Some("127.0.0.1")
            && page.origin() == self.core.origin()
            && ((label == "hud" && page.path() == "/hud")
                || (label == MAIN
                    && (page.path().starts_with("/chats/")
                        || matches!(
                            page.path(),
                            "/agents" | "/agents/" | "/settings" | "/settings/"
                        ))))
    }

    fn press(&self, window: &WebviewWindow) -> &'static str {
        if !window.is_focused().unwrap_or(false)
            || !window
                .url()
                .is_ok_and(|page| self.chat(window.label(), &page))
        {
            return "denied";
        }
        // A second request while the dialog is open must never queue a grant.
        let Ok(mut consent) = self.consent.try_lock() else {
            return "denied";
        };
        if consent.accepted {
            consent.caller = window.label().to_owned();
            consent.pressed = Some(Instant::now());
            return "allowed";
        }
        consent.accepted = window.dialog()
            .message("Use your microphone to dictate in Uuli until you quit? Speech is transcribed on this computer. After allowing, press the microphone again to record.")
            .title("Microphone access")
            .buttons(MessageDialogButtons::OkCancelCustom("Allow".into(), "Cancel".into()))
            .parent(window)
            .blocking_show();
        if consent.accepted {
            "ready"
        } else {
            "denied"
        }
    }
}

// Keep the blocking native dialog off the main thread.
#[tauri::command(async)]
pub fn voice_inputs(window: WebviewWindow, gate: State<'_, Gate>) -> serde_json::Value {
    serde_json::json!({"inputs": [], "selected": null, "permission": gate.press(&window)})
}

pub fn permission(view: Webview, kind: PermissionKind) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone => {
            let gate = view.state::<Gate>();
            let allowed = gate
                .consent
                .try_lock()
                .is_ok_and(|mut c| c.caller == view.label() && c.take(Instant::now()));
            if allowed && view.url().is_ok_and(|url| gate.chat(view.label(), &url)) {
                PermissionResponse::Allow
            } else {
                PermissionResponse::Deny
            }
        }
        PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_renderer_restart_disarms_a_pending_press() {
        let gate = Gate::new(&Url::parse("http://127.0.0.1:4681").unwrap());
        let now = Instant::now();
        *gate.consent.lock().unwrap() = Consent {
            accepted: true,
            caller: MAIN.to_owned(),
            pressed: Some(now),
        };
        gate.clear_press();
        let mut consent = gate.consent.lock().unwrap();
        assert!(consent.accepted);
        assert!(!consent.take(now));
    }

    #[test]
    fn only_the_current_core_composers_and_settings_in_main() {
        let home = Url::parse("http://127.0.0.1:4681").unwrap();
        let gate = Gate::new(&home);
        let chat = home.join("/chats/one?new").unwrap();
        assert!(gate.chat(MAIN, &chat));
        let hud = home.join("/hud").unwrap();
        assert!(gate.chat("hud", &hud));
        assert!(!gate.chat(MAIN, &hud));
        assert!(!gate.chat("hud", &chat));
        assert!(!gate.chat("hud", &Url::parse("http://127.0.0.1:4682/hud").unwrap()));
        assert!(gate.chat(MAIN, &home.join("/agents").unwrap()));
        assert!(gate.chat(MAIN, &home.join("/settings#microphone").unwrap()));
        assert!(!gate.chat("loading", &chat));
        for url in [
            "/",
            "/agents-extra",
            "/settings-extra",
            "/api/chats/one",
            "http://127.0.0.1:4682/chats/one",
            "https://example.org/chats/one",
            "data:text/plain,hello",
        ] {
            assert!(!gate.chat(MAIN, &home.join(url).unwrap()));
        }
    }

    #[test]
    fn initial_permission_is_silent_and_a_new_press_is_short_lived() {
        let now = Instant::now();
        let mut c = Consent::default();
        assert!(!c.take(now));
        c.accepted = true;
        assert!(!c.take(now));
        c.pressed = Some(now);
        assert!(c.take(now));
        assert!(!c.take(now));
        c.pressed = Some(now);
        assert!(!c.take(now + Duration::from_secs(5)));
        assert!(!c.take(now));
    }
}
