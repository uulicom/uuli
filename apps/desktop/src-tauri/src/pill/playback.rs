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
    if let (Some(mut input), Some(mut output)) = (child.stdin.take(), child.stdout.take()) {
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
    for _ in 0..75 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    let _ = child.wait();
}
