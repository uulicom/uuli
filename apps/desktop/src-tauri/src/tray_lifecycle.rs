// The shell owns terminal lifetime. Counts from the core never include prompt,
// approval, device or terminal content. Closing hides the existing WebView.
use crate::{menu, pty, server};
use serde::Deserialize;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        Mutex, Once,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

static START: Once = Once::new();
static PORT: AtomicU16 = AtomicU16::new(0);
static LATEST: Mutex<Option<Status>> = Mutex::new(None);
static PROMPT: AtomicBool = AtomicBool::new(false);
static CONFIRMED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Default, Deserialize)]
struct Status {
    runs: usize,
    previews: usize,
    approvals: usize,
    phone: bool,
    background: bool,
    #[serde(skip)]
    terminals: usize,
}
impl Status {
    fn active(self) -> bool {
        self.runs > 0 || self.previews > 0 || self.approvals > 0 || self.terminals > 0 || self.phone
    }
    fn summary(self) -> String {
        let mut parts = Vec::new();
        for (count, name, verb) in [
            (self.runs, "agent", "running"),
            (self.approvals, "approval", "waiting"),
            (self.terminals, "terminal", "open"),
            (self.previews, "preview", "running"),
        ] {
            if count > 0 {
                let plural = if count == 1 { "" } else { "s" };
                parts.push(format!("{count} {name}{plural} {verb}"));
            }
        }
        if self.phone {
            parts.push("Phone connected".into());
        }
        if parts.is_empty() {
            "No active work".to_owned()
        } else {
            parts.join(" · ")
        }
    }
}

fn read() -> Option<Status> {
    let port = PORT.load(Ordering::Acquire);
    if port == 0 {
        return None;
    }
    let key = server::key()?;
    let head=format!("GET /api/runtime HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nCookie: uuli_key_{port}={key}\r\nX-Uuli-Shell: {key}\r\n\r\n");
    let (200, body) = server::request(port, head)? else {
        return None;
    };
    serde_json::from_str(&body).ok()
}
fn current() -> Status {
    let latest = read();
    let mut saved = LATEST.lock().unwrap_or_else(|e| e.into_inner());
    if latest.is_some() {
        *saved = latest;
    }
    Status {
        terminals: pty::active_count(),
        ..saved.unwrap_or(Status {
            background: true,
            ..Default::default()
        })
    }
}

pub fn watch(app: AppHandle, port: u16) {
    PORT.store(port, Ordering::Release);
    START.call_once(|| {
        thread::spawn(move || {
            let mut last = String::new();
            loop {
                let summary = current().summary();
                if summary != last {
                    menu::show_counts(&app, &summary);
                    last = summary;
                }
                thread::sleep(Duration::from_secs(5));
            }
        });
    });
}
fn keep(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(crate::MAIN) {
        // GNOME often has no tray host. Keep a way back with Alt+Tab.
        if cfg!(target_os = "linux") || app.tray_by_id(menu::TRAY).is_none() {
            let _ = window.minimize();
        } else {
            let _ = window.hide();
        }
    }
}
#[cfg(not(target_os = "linux"))]
pub fn close(app: AppHandle) {
    thread::spawn(move || {
        if current().background {
            keep(&app);
        } else {
            app.exit(0);
        }
    });
}
pub fn intercept(app: &AppHandle) -> bool {
    if CONFIRMED.load(Ordering::Acquire)
        || PORT.load(Ordering::Acquire) == 0
        || crate::windows_sample()
    {
        return false;
    }
    if PROMPT.swap(true, Ordering::AcqRel) {
        return true;
    }
    let app = app.clone();
    thread::spawn(move || {
        let state = current();
        if !state.active() {
            CONFIRMED.store(true, Ordering::Release);
            app.exit(0);
            return;
        }
        const STOP: &str = "Stop all runs and quit";
        let prompt = app
            .dialog()
            .message(format!(
                "{}. Quitting ends active work and disconnects your phone.",
                state.summary()
            ))
            .title("Quit Uuli?")
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                "Keep running in background".into(),
                STOP.into(),
                "Cancel".into(),
            ));
        prompt.show_with_result(move |reply| {
            match reply {
                MessageDialogResult::No => {
                    CONFIRMED.store(true, Ordering::Release);
                    app.exit(0);
                }
                MessageDialogResult::Custom(label) if label == STOP => {
                    CONFIRMED.store(true, Ordering::Release);
                    app.exit(0);
                }
                MessageDialogResult::Yes => keep(&app),
                MessageDialogResult::Custom(label) if label == "Keep running in background" => {
                    keep(&app)
                }
                _ => (),
            }
            PROMPT.store(false, Ordering::Release);
        });
    });
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counts_are_pluralized_and_include_phone_and_previews() {
        assert!(!Status::default().active());
        let s = Status {
            runs: 2,
            approvals: 1,
            terminals: 3,
            ..Default::default()
        };
        assert_eq!(
            s.summary(),
            "2 agents running · 1 approval waiting · 3 terminals open"
        );
        assert!(Status {
            phone: true,
            ..Default::default()
        }
        .active());
        assert!(Status {
            previews: 1,
            ..Default::default()
        }
        .active());
    }
}
