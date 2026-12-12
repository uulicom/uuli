//! Only the installed Mac app checks for releases. Only the shell sees the
//! signed package. The core can request a check or approve that exact version.
use crate::{env, server};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Once;
use std::thread;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

static START: Once = Once::new();

pub fn enabled() -> bool {
    !cfg!(debug_assertions)
        && std::env::current_exe()
            .is_ok_and(|exe| exe.ends_with("Contents/MacOS/uuli") && !exe.starts_with("/Volumes"))
}

// on_ready can run again if Node restarts.
pub fn watch(app: AppHandle, port: u16) {
    if enabled() {
        START.call_once(|| {
            thread::spawn(move || run(app, port));
        });
    }
}

fn tell(port: u16, phase: &str, version: Option<&str>) -> Option<Value> {
    let body = json!({"phase":phase,"version":version}).to_string();
    let (status, answer) = server::update_request(port, &body)?;
    if status != 200 {
        return None;
    }
    serde_json::from_str(&answer).ok()
}

fn package_url(version: &str, url: &str) -> bool {
    let Some(build)=url.strip_prefix(&format!("https://github.com/uulicom/uuli/releases/download/v{version}/Uuli-{version}-macOS-arm64-"))
        .and_then(|f|f.strip_suffix(".app.tar.gz")) else{return false};
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    build
        .split_once('-')
        .is_some_and(|(run, attempt)| digits(run) && digits(attempt))
}

fn check(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(5))
        .version_comparator(|current, release| {
            release.version.pre.is_empty()
                && release.version.build.is_empty()
                && release.version > current
        })
        .build()
        .map_err(|e| e.to_string())?;
    let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| e.to_string())?;
    if let Some(update) = &found {
        if !package_url(&update.version, update.download_url.as_str()) {
            return Err("unexpected release URL".into());
        }
    }
    Ok(found)
}

// Keep one archive on disk rather than holding the bundled models in memory while the user waits.
// A cache hit must pass verification against the newly fetched manifest, including its version.
fn cached(update: &Update, path: &Path) -> Option<Vec<u8>> {
    let bytes = fs::read(path).ok()?;
    update.verify(&bytes).ok()?;
    Some(bytes)
}

fn prepare(app: &AppHandle, port: u16, path: &Path) -> Result<Option<Update>, String> {
    let Some(mut update) = check(app)? else {
        let _ = fs::remove_file(path);
        return Ok(None);
    };
    if cached(&update, path).is_none() {
        tell(port, "downloading", Some(&update.version));
        update.timeout = Some(Duration::from_secs(15 * 60));
        let bytes = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
            .map_err(|e| e.to_string())?;
        let temp = path.with_extension("part");
        fs::write(&temp, bytes)
            .and_then(|()| fs::rename(&temp, path))
            .map_err(|e| {
                let _ = fs::remove_file(&temp);
                e.to_string()
            })?;
    }
    Ok(Some(update))
}

fn run(app: AppHandle, port: u16) {
    let log = env::log_file();
    let path: PathBuf = env::uuli_home().join("mac-update.tar.gz");
    let mut ready: Option<Update> = None;
    let mut phase = "idle";
    loop {
        let reply = tell(port, phase, ready.as_ref().map(|u| u.version.as_str()));
        if let Some(reply) = reply {
            if reply["check"] == true {
                match prepare(&app, port, &path) {
                    Ok(update) => {
                        ready = update;
                        phase = if ready.is_some() { "ready" } else { "current" };
                    }
                    Err(reason) => {
                        server::note(&log, &format!("update check failed: {reason}"));
                        phase = "failed";
                        ready = None;
                    }
                }
                continue;
            }
            if let Some(update) = &ready {
                if reply["install"].as_str() == Some(update.version.as_str()) {
                    let Some(bytes) = cached(update, &path) else {
                        ready = None;
                        phase = "failed";
                        continue;
                    };
                    // Check consent and idle state again after reading the large archive.
                    if tell(port, "confirm", Some(&update.version))
                        .is_some_and(|a| a["install"].as_str() == Some(update.version.as_str()))
                    {
                        server::note(
                            &log,
                            &format!(
                                "installing Uuli {} over {}",
                                update.version, update.current_version
                            ),
                        );
                        server::stop();
                        // Tauri verifies the signature once more before touching the bundle.
                        match update.install(&bytes) {
                            Ok(()) => {
                                let _ = fs::remove_file(&path);
                            }
                            Err(e) => {
                                server::note(&log, &format!("update installation failed: {e}"));
                                crate::alert(&app,tauri_plugin_dialog::MessageDialogKind::Error,"Uuli couldn’t install the update. It will reopen so you can try again.");
                            }
                        }
                        app.restart();
                    }
                }
            }
        }
        thread::sleep(Duration::from_secs(4));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricts_updates_to_the_right_release_and_architecture() {
        let url="https://github.com/uulicom/uuli/releases/download/v1.0.2/Uuli-1.0.2-macOS-arm64-123-2.app.tar.gz";
        assert!(package_url("1.0.2", url));
        assert!(!package_url("1.0.1", url));
        for changed in [
            url.replace("github.com", "example.org"),
            url.replace("arm64", "x64"),
            url.replace("123-2", "../other"),
            url.replace("123-2", "1-2-3"),
        ] {
            assert!(!package_url("1.0.2", &changed));
        }
        assert!(!enabled());
    }
}
