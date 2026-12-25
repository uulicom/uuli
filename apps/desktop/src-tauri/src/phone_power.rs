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
