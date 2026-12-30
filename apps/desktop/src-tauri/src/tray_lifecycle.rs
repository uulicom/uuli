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
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

static START: Once = Once::new();
static PORT: AtomicU16 = AtomicU16::new(0);
static LATEST: Mutex<Option<Status>> = Mutex::new(None);
static REVIEW: Mutex<Option<Review>> = Mutex::new(None);
struct Review {
    id: String,
    shown: bool,
}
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
        self.runs > 0 || self.previews > 0 || self.approvals > 0 || self.terminals > 0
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
                pty::check_owners();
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
fn quit(app: &AppHandle) {
    force_quit(|| app.exit(0));
}

pub fn force_quit(exit: impl FnOnce()) {
    CONFIRMED.store(true, Ordering::Release);
    exit();
}

fn answer(pending: &mut Option<Review>, id: &str, action: &str) -> bool {
    let Some(review) = pending.as_mut().filter(|r| r.id == id) else {
        return false;
    };
    if action == "shown" {
        review.shown = true;
        return true;
    }
    if !review.shown || !matches!(action, "cancel" | "keep" | "quit") {
        return false;
    }
    *pending = None;
    true
}

// Only a pending request issued by the shell can be answered. A stale page or a
// different WebView must never be able to close a new session.
#[tauri::command]
pub fn quit_review(window: WebviewWindow, id: String, action: String) -> bool {
    if window.label() != crate::MAIN
        || !window.url().is_ok_and(|url| {
            url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1")
                && url.port() == Some(PORT.load(Ordering::Acquire))
        })
    {
        return false;
    }
    let mut pending = REVIEW.lock().unwrap_or_else(|e| e.into_inner());
    if !answer(&mut pending, &id, &action) {
        return false;
    }
    if action == "shown" {
        return true;
    }
    drop(pending);
    match action.as_str() {
        "keep" => keep(window.app_handle()),
        "quit" => quit(window.app_handle()),
        _ => (),
    }
    true
}

pub fn intercept(app: &AppHandle) -> bool {
    if CONFIRMED.load(Ordering::Acquire)
        || PORT.load(Ordering::Acquire) == 0
        || crate::windows_sample()
    {
        return false;
    }
    let app = app.clone();
    thread::spawn(move || {
        let state = current();
        if !state.active() {
            quit(&app);
            return;
        }
        let Ok(id) = server::new_key() else {
            return fallback(app, state);
        };
        {
            let mut pending = REVIEW.lock().unwrap_or_else(|e| e.into_inner());
            if pending.as_ref().is_some_and(|r| !r.shown) {
                return;
            }
            *pending = Some(Review {
                id: id.clone(),
                shown: false,
            });
        }
        if let Some(window) = app.get_webview_window(crate::MAIN) {
            let data = serde_json::json!({"id":id, "summary":state.summary()});
            crate::show(&app);
            if window
                .eval(format!(
                    "window.dispatchEvent(new CustomEvent('uuli-quit',{{detail:{data}}}))"
                ))
                .is_ok()
            {
                thread::sleep(Duration::from_secs(3));
            }
        }
        let mut pending = REVIEW.lock().unwrap_or_else(|e| e.into_inner());
        if pending.as_ref().is_some_and(|r| r.id == id && !r.shown) {
            *pending = None;
            drop(pending);
            fallback(app, state);
        }
    });
    true
}

// Keep a way to quit with a crashed or unavailable renderer.
fn fallback(app: AppHandle, state: Status) {
    const STOP: &str = "Quit Uuli";
    let prompt = app
        .dialog()
        .message(format!("{}. Quitting stops this work.", state.summary()))
        .title("Quit Uuli?")
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            "Keep running in background".into(),
            STOP.into(),
            "Cancel".into(),
        ));
    prompt.show_with_result(move |reply| match reply {
        MessageDialogResult::No => quit(&app),
        MessageDialogResult::Custom(label) if label == STOP => quit(&app),
        MessageDialogResult::Yes => keep(&app),
        MessageDialogResult::Custom(label) if label == "Keep running in background" => keep(&app),
        _ => (),
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signal_quit_bypasses_review_even_with_active_work() {
        let state = Status {
            terminals: 1,
            ..Status::default()
        };
        assert!(state.active() && !CONFIRMED.load(Ordering::Acquire));
        let main = include_str!("main.rs");
        let handler = main
            .split_once("server::on_quit_signal(")
            .unwrap()
            .1
            .split_once(';')
            .unwrap()
            .0;
        assert!(handler.contains("tray_lifecycle::force_quit"));
        force_quit(|| assert!(CONFIRMED.load(Ordering::Acquire)));
        CONFIRMED.store(false, Ordering::Release);
    }

    #[test]
    fn only_a_shown_current_review_can_be_consumed_once() {
        for action in ["keep", "cancel", "quit"] {
            let mut pending = Some(Review {
                id: "current".into(),
                shown: false,
            });
            assert!(!answer(&mut pending, "current", action));
            assert!(!answer(&mut pending, "old", "shown"));
            assert!(answer(&mut pending, "current", "shown"));
            assert!(!answer(&mut pending, "old", action));
            assert!(!answer(&mut pending, "current", "unknown"));
            assert!(answer(&mut pending, "current", action));
            assert!(!answer(&mut pending, "current", action));
        }
    }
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
        let connected = Status {
            phone: true,
            ..Default::default()
        };
        assert!(!connected.active());
        assert_eq!(connected.summary(), "Phone connected");
        for status in [
            Status {
                runs: 1,
                ..connected
            },
            Status {
                approvals: 1,
                ..connected
            },
            Status {
                terminals: 1,
                ..connected
            },
            Status {
                previews: 1,
                ..connected
            },
        ] {
            assert!(status.active());
            assert!(status.summary().ends_with("Phone connected"));
        }
        assert!(Status {
            previews: 1,
            ..Default::default()
        }
        .active());
    }
}
