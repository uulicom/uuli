//! Forward sleep and wake in order without waiting for Core on the native event thread.
use crate::server;
use std::sync::{mpsc, OnceLock};

static EVENTS: OnceLock<mpsc::Sender<bool>> = OnceLock::new();

extern "C" fn signal(sleeping: bool) {
    if let Some(events) = EVENTS.get() {
        let _ = events.send(sleeping);
    }
}

fn request(port: u16, key: &str, sleeping: bool) -> String {
    let event = if sleeping { "sleep" } else { "wake" };
    format!("POST /api/remote?power={event} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nCookie: uuli_key_{port}={key}\r\nX-Uuli-Shell: {key}\r\nContent-Length: 0\r\n\r\n")
}

pub fn watch(port: u16) {
    let (tx, rx) = mpsc::channel();
    if EVENTS.set(tx).is_err() {
        return;
    }
    std::thread::spawn(move || {
        for sleeping in rx {
            if !sleeping {
                crate::pty::reconcile();
            }
            if let Some(key) = server::key() {
                let _ = server::request(port, request(port, key, sleeping));
            }
        }
    });
    register();
}

#[cfg(target_os = "macos")]
fn register() {
    extern "C" {
        fn uuli_watch_phone_power(callback: extern "C" fn(bool));
    }
    // The process owns both the observer and its callback for the lifetime of the app.
    unsafe { uuli_watch_phone_power(signal) };
}

#[cfg(test)]
mod tests {
    #[test]
    fn signals_use_the_launch_key_only_in_headers() {
        let wake = super::request(4610, "test-key", false);
        assert!(wake.starts_with("POST /api/remote?power=wake HTTP/1.0\r\n"));
        assert!(wake.contains("Cookie: uuli_key_4610=test-key\r\nX-Uuli-Shell: test-key\r\n"));
        assert!(super::request(4600, "test-key", true).contains("?power=sleep "));
    }
}

#[cfg(windows)]
fn register() {}

// Subclass on the owning UI thread, chain every message and keep no borrowed
// HWND or WebView references beyond dispatch.
#[cfg(windows)]
pub fn attach(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::{
        Foundation::HWND,
        UI::{
            Shell::{DefSubclassProc, SetWindowSubclass},
            WindowsAndMessaging::{
                PBT_APMRESUMEAUTOMATIC, PBT_APMRESUMECRITICAL, PBT_APMSUSPEND, WM_POWERBROADCAST,
            },
        },
    };
    unsafe extern "system" fn power(
        hwnd: HWND,
        msg: u32,
        w: usize,
        l: isize,
        _id: usize,
        _data: usize,
    ) -> isize {
        if msg == WM_POWERBROADCAST {
            match w as u32 {
                PBT_APMSUSPEND => signal(true),
                PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMECRITICAL => signal(false),
                _ => (),
            }
        }
        // SAFETY: forwarded unchanged to the next handler in the subclass chain.
        unsafe { DefSubclassProc(hwnd, msg, w, l) }
    }
    if EVENTS.get().is_none() {
        return;
    }
    let native = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(hwnd) = native.hwnd() {
            // SAFETY: callback lives for the entire process. No context pointer.
            if unsafe { SetWindowSubclass(hwnd.0, Some(power), 1, 0) } == 0 {
                crate::say("power observer unavailable");
            }
        }
    });
}

#[cfg(target_os = "linux")]
fn register() {
    let Ok(bus) = gio::bus_get_sync(gio::BusType::System, None::<&gio::Cancellable>) else {
        crate::say("power observer unavailable");
        return;
    };
    // GIO dispatches this subscription on the GTK loop. The shell and the
    // subscription share a lifetime, exactly like the macOS observers.
    let subscription = bus.subscribe_to_signal(
        Some("org.freedesktop.login1"),
        Some("org.freedesktop.login1.Manager"),
        Some("PrepareForSleep"),
        Some("/org/freedesktop/login1"),
        None,
        gio::DBusSignalFlags::NONE,
        |event| {
            if let Some((sleeping,)) = event.parameters.get::<(bool,)>() {
                signal(sleeping);
            }
        },
    );
    std::mem::forget(subscription);
}
