// Closing the sender ends the hold even if the page disappeared. Keep all
// playback work off the shortcut, recording and UI threads.
use std::{
    io::{Read, Write},
    os::fd::AsRawFd,
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};

pub(super) struct Hold {
    _release: mpsc::Sender<()>,
}

pub(super) fn start() -> Option<Hold> {
    let (_release, held) = mpsc::channel();
    thread::Builder::new()
        .name("dictation-media".into())
        .spawn(move || control(held))
        .ok()?;
    Some(Hold { _release })
}

fn control(held: mpsc::Receiver<()>) {
    // A second hold must not race the previous one's resume.
    static PLAYER: Mutex<()> = Mutex::new(());
    let deadline = Instant::now() + Duration::from_secs(120);
    let Ok(_guard) = PLAYER.lock() else { return };
    if !matches!(held.try_recv(), Err(mpsc::TryRecvError::Empty)) {
        return;
    }
    let Ok(mut child) = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", include_str!("playback.js")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let mut response = child.stdout.take();
    if let (Some(mut input), Some(output)) = (child.stdin.take(), response.as_mut()) {
        let mut ready = libc::pollfd {
            fd: output.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        let mut byte = [0];
        // SAFETY: the single descriptor stays open for the whole poll.
        if unsafe { libc::poll(&mut ready, 1, 1500) } > 0
            && output.read_exact(&mut byte).is_ok()
            && byte == *b"R"
            && matches!(held.try_recv(), Err(mpsc::TryRecvError::Empty))
            && input.write_all(b"P").is_ok()
        {
            let _ = held.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        }
        // EOF signals release, cancellation, timeout or shell exit.
    }
    // Allow a short hold to finish checking Pause and confirm Play.
    for _ in 0..150 {
        if let Ok(Some(status)) = child.try_wait() {
            if cfg!(debug_assertions) {
                let mut reason = String::new();
                if let Some(output) = response {
                    let _ = output.take(32).read_to_string(&mut reason);
                }
                report(if status.success() {
                    reason.trim()
                } else {
                    "failed"
                });
            }
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
    report("timeout");
}

// Keep player and track identifiers out of Dev logs, even on a script error.
fn report(reason: &str) {
    if !cfg!(debug_assertions) || reason.is_empty() {
        return;
    }
    let home = crate::env::home();
    let daily = home.join("Library/Application Support/Uuli Dev/pill.json");
    if super::state().as_ref().is_none_or(|s| s.file != daily) {
        return;
    }
    let reason = match reason {
        "before-changed" | "player-changed" | "item-changed" | "state-changed"
        | "pause-rejected" | "pause-unconfirmed" | "play-rejected" | "play-unconfirmed"
        | "unavailable" | "resumed" | "timeout" => reason,
        _ => "failed",
    };
    crate::server::note(
        &home.join("Library/Logs/Uuli Dev/core.log"),
        &format!("dictation playback {reason}"),
    );
}
