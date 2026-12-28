// Only the Daily debug shell reads this mailbox. There is no network listener,
// shell key on disk, executable command or process-name based shutdown.
use crate::{env, server, AppHandle};
use std::{fs, thread, time::Duration};

#[cfg(windows)]
pub fn windows_node() -> Option<std::path::PathBuf> {
    let id = std::env::var("UULI_DEV_NODE_ID").ok()?;
    let (base, build) = id.split_once('-')?;
    if base.len() != 8
        || build.len() != 10
        || !base
            .bytes()
            .chain(build.bytes())
            .all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let path = env::home()
        .join(".uuli-dev-all/bin")
        .join(id)
        .join("node.exe");
    path.is_file().then_some(path)
}

pub fn watch(app: AppHandle) {
    let root = env::home().join(".uuli-dev-all");
    let Ok(instance) = server::new_key() else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if !root.is_dir() {
        return;
    }
    let info = serde_json::json!({
        "pid": std::process::id(),
        "exe": exe,
        "profile": "daily",
        "port": 4610,
        "instance": instance
    });
    if fs::write(root.join("session.json"), info.to_string()).is_err() {
        return;
    }
    thread::spawn(move || {
        let request = root.join(format!("request-{instance}"));
        loop {
            thread::sleep(Duration::from_millis(500));
            let Ok(action) = fs::read_to_string(&request) else {
                continue;
            };
            if fs::remove_file(&request).is_err() {
                continue;
            }
            if action == "focus" {
                crate::show(&app);
                continue;
            }
            if action != "quit" {
                continue;
            }
            let Some(key) = server::key() else { continue };
            let head = format!("POST /api/health?window=replace HTTP/1.0\r\nHost: 127.0.0.1:4610\r\nCookie: uuli_key_4610={key}\r\nX-Uuli-Shell: {key}\r\nContent-Length: 0\r\n\r\n");
            if crate::pty::active_count() == 0
                && matches!(server::request(4610, head), Some((200, body)) if body == "idle")
            {
                // The tray can still cancel a quit. Keep listening until the process exits.
                app.exit(0);
                continue;
            }
            let _ = fs::write(root.join(format!("busy-{instance}")), "busy");
        }
    });
}
