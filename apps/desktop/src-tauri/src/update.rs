//! Only the installed Mac app checks for releases. Only the shell sees the
//! signed package. The core can request a check or approve that exact version.
use crate::{env, server};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

static START: Once = Once::new();

pub fn enabled() -> bool {
    !cfg!(debug_assertions)
        && std::env::current_exe()
            .is_ok_and(|exe| exe.ends_with("Contents/MacOS/uuli") && !exe.starts_with("/Volumes"))
}

#[derive(Clone, Copy, PartialEq, Debug, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Waiting,
    Checking,
    Offer,
    Downloading,
    Installing,
    Failed,
    Open,
}

struct Launch {
    phase: Phase,
    version: String,
    last_poll: Option<Instant>,
}

impl Launch {
    const fn new() -> Self {
        Self {
            phase: Phase::Waiting,
            version: String::new(),
            last_poll: None,
        }
    }

    fn offer(&mut self, version: &str) {
        if self.phase == Phase::Checking {
            self.version = version.to_owned();
            self.phase = Phase::Offer;
        }
    }

    fn choose(&mut self, action: &str, version: Option<&str>) {
        match action {
            "open" if !matches!(self.phase, Phase::Waiting | Phase::Installing) => {
                self.phase = Phase::Open
            }
            "install" if self.phase == Phase::Offer && version == Some(self.version.as_str()) => {
                self.phase = Phase::Downloading
            }
            _ => {}
        }
    }

    fn finish(&mut self) {
        self.phase = match self.phase {
            Phase::Downloading | Phase::Installing | Phase::Offer | Phase::Failed => Phase::Failed,
            _ => Phase::Open,
        };
    }
}

static LAUNCH: Mutex<Launch> = Mutex::new(Launch::new());

// Only the local loading window has this command. No release URL or package
// ever comes from the page, and a late choice cannot authorize another version.
#[tauri::command]
pub fn launch_update(action: String, version: Option<String>) -> Value {
    let mut launch = LAUNCH.lock().unwrap();
    launch.last_poll = Some(Instant::now());
    launch.choose(&action, version.as_deref());
    json!({"phase": launch.phase, "version": launch.version})
}

// Keep the supervisor free to reap Node during installation. A core restart
// while the offer is visible must not create a second window or updater.
pub fn watch(app: AppHandle, port: u16, open: impl FnOnce(AppHandle) + Send + 'static) {
    let mut first = false;
    START.call_once(|| {
        first = true;
        LAUNCH.lock().unwrap().phase = Phase::Checking;
        let worker = app.clone();
        thread::spawn(move || run(worker, port));
    });
    if first {
        thread::spawn(move || {
            wait_for_launch(&app);
            open(app);
        });
    } else if LAUNCH.lock().unwrap().phase == Phase::Open {
        open(app);
    }
}

const POLL: Duration = Duration::from_millis(100);

fn wait_for_launch(app: &AppHandle) {
    let start = Instant::now();
    loop {
        let closed = app.get_webview_window(crate::LOADING).is_none();
        {
            let mut launch = LAUNCH.lock().unwrap();
            // Don't hold the app hostage to the network or a missing splash script.
            if closed
                || (start.elapsed() >= Duration::from_secs(5)
                    && (launch.phase == Phase::Checking
                        || launch
                            .last_poll
                            .is_none_or(|t| t.elapsed() >= Duration::from_secs(5))))
            {
                launch.choose("open", None);
            }
            if launch.phase == Phase::Open {
                return;
            }
        }
        thread::sleep(POLL);
    }
}

// Once the signed archive is ready, wait only if the offer is still on screen.
// Opening Uuli during the download withdraws the choice before it reaches Node.
fn launch_install() -> bool {
    loop {
        {
            let mut launch = LAUNCH.lock().unwrap();
            match launch.phase {
                Phase::Offer => (),
                Phase::Downloading => {
                    launch.phase = Phase::Installing;
                    return true;
                }
                _ => return false,
            }
        }
        thread::sleep(POLL);
    }
}

fn tell(port: u16, phase: &str, version: Option<&str>, launch: bool) -> Option<Value> {
    let body = json!({"phase":phase,"version":version,"launch":launch}).to_string();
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
    LAUNCH.lock().unwrap().offer(&update.version);
    if cached(&update, path).is_none() {
        tell(port, "downloading", Some(&update.version), false);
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
        let launch = ready.is_some() && launch_install();
        let reply = tell(
            port,
            phase,
            ready.as_ref().map(|u| u.version.as_str()),
            launch,
        );
        if let Some(reply) = reply {
            if reply["check"] == true {
                match prepare(&app, port, &path) {
                    Ok(update) => {
                        ready = update;
                        if ready.is_none() {
                            LAUNCH.lock().unwrap().finish();
                        }
                        phase = if ready.is_some() { "ready" } else { "current" };
                    }
                    Err(_) => {
                        LAUNCH.lock().unwrap().finish();
                        server::note(&log, "update check failed");
                        phase = "failed";
                        ready = None;
                    }
                }
                continue;
            }
            if let Some(update) = &ready {
                if reply["install"].as_str() == Some(update.version.as_str()) {
                    let Some(bytes) = cached(update, &path) else {
                        LAUNCH.lock().unwrap().finish();
                        ready = None;
                        phase = "failed";
                        continue;
                    };
                    // Check consent and idle state again after reading the large archive.
                    if tell(port, "confirm", Some(&update.version), launch)
                        .is_some_and(|a| a["install"].as_str() == Some(update.version.as_str()))
                    {
                        server::note(&log, "installing update");
                        server::stop();
                        // Tauri verifies the signature once more before touching the bundle.
                        match update.install(&bytes) {
                            Ok(()) => {
                                let _ = fs::remove_file(&path);
                            }
                            Err(_) => {
                                server::note(&log, "update installation failed");
                                server::installer_failed();
                                crate::alert(&app,tauri_plugin_dialog::MessageDialogKind::Error,"Uuli couldn’t install the update. It will reopen so you can try again.");
                            }
                        }
                        app.restart();
                    }
                }
            }
        }
        LAUNCH.lock().unwrap().finish();
        thread::sleep(Duration::from_secs(4));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opening_during_a_check_or_download_revokes_the_offer() {
        let mut launch = Launch::new();
        launch.phase = Phase::Checking;
        launch.choose("open", None);
        launch.offer("1.2.3");
        assert_eq!(launch.phase, Phase::Open);
        launch.phase = Phase::Checking;
        launch.offer("1.2.3");
        launch.choose("install", Some("1.2.4"));
        assert_eq!(launch.phase, Phase::Offer);
        launch.choose("install", Some("1.2.3"));
        assert_eq!(launch.phase, Phase::Downloading);
        launch.choose("open", None);
        launch.choose("install", Some("1.2.3"));
        assert_eq!(launch.phase, Phase::Open);
    }

    #[test]
    fn a_failed_check_continues_but_a_failed_install_explains() {
        let mut launch = Launch::new();
        launch.phase = Phase::Checking;
        launch.finish();
        assert_eq!(launch.phase, Phase::Open);
        launch.phase = Phase::Installing;
        launch.choose("open", None);
        assert_eq!(launch.phase, Phase::Installing);
        launch.finish();
        assert_eq!(launch.phase, Phase::Failed);
        launch.choose("open", None);
        assert_eq!(launch.phase, Phase::Open);
    }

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
