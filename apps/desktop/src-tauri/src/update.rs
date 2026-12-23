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

// Both the local splash and Settings read the same snapshot. Chunk callbacks
// only count bytes. They never wait on the core or send a request per chunk.
#[derive(Clone, Copy)]
struct Transfer {
    received: u64,
    total: Option<u64>,
    last: Instant,
    sample: Instant,
    baseline: u64,
    speed: u64,
    finishing: Option<&'static str>,
}

impl Transfer {
    fn new(now: Instant) -> Self {
        Self {
            received: 0,
            total: None,
            last: now,
            sample: now,
            baseline: 0,
            speed: 0,
            finishing: None,
        }
    }

    fn chunk(&mut self, bytes: usize, total: Option<u64>, now: Instant) {
        if bytes == 0 {
            return;
        }
        self.last = now;
        self.received += bytes as u64;
        self.total = total.filter(|&n| n >= self.received);
        let elapsed = now.duration_since(self.sample).as_secs_f64();
        if elapsed >= 1.0 {
            self.speed = ((self.received - self.baseline) as f64 / elapsed) as u64;
            self.sample = now;
            self.baseline = self.received;
        }
    }

    fn snapshot(&self, now: Instant) -> Value {
        let idle = now.duration_since(self.last).as_secs();
        let percent = self
            .total
            .map(|n| ((self.received as u128 * 100 / n as u128) as u64).min(100));
        let mut detail = size(self.received);
        if let Some(total) = self.total {
            detail.push_str(&format!(" of {}", size(total)));
        }
        let note = if let Some(stage) = self.finishing {
            stage
        } else if idle >= 10 {
            "No data for 10+ seconds. Check your connection."
        } else if self.received == 0 {
            "Connecting to the download server…"
        } else {
            if self.speed > 0 && idle < 3 {
                detail.push_str(&format!(" · {}/s", size(self.speed)));
            }
            ""
        };
        json!({"percent":percent, "detail":detail, "note":note})
    }
}

fn size(bytes: u64) -> String {
    match bytes {
        0..1000 => format!("{bytes} B"),
        1000..1_000_000 => format!("{:.1} KB", bytes as f64 / 1000.0),
        _ => format!("{:.1} MB", bytes as f64 / 1_000_000.0),
    }
}

const VERIFY: &str = "Verifying the update…";
const CHECK_FAILED: &str = "Uuli couldn’t check for updates. Try again later.";
const NETWORK_FAILED: &str =
    "Uuli couldn’t download the update. Check your connection and try again.";
const VERIFY_FAILED: &str = "Uuli couldn’t verify the update. Nothing was installed.";
const SAVE_FAILED: &str = "Uuli couldn’t save the update. Check the available space on your Mac.";

struct Launch {
    transfer: Option<Transfer>,
    failure: Option<&'static str>,
    phase: Phase,
    version: String,
    last_poll: Option<Instant>,
}

impl Launch {
    const fn new() -> Self {
        Self {
            phase: Phase::Waiting,
            transfer: None,
            failure: None,
            version: String::new(),
            last_poll: None,
        }
    }

    fn progress(&self) -> Option<Value> {
        self.transfer.map(|t| t.snapshot(Instant::now()))
    }

    fn status(&self) -> Value {
        let progress = self.progress();
        json!({"phase":self.phase,"version":self.version,"progress":progress,"failure":self.failure})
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
pub fn launch_update(action: String, version: Option<String>) -> Value {
    let mut launch = LAUNCH.lock().unwrap();
    launch.last_poll = Some(Instant::now());
    launch.choose(&action, version.as_deref());
    launch.status()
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
    let mut body = json!({"phase":phase,"version":version,"launch":launch});
    if phase == "downloading" {
        body["progress"] = json!(LAUNCH.lock().unwrap().progress());
    } else if phase == "failed" {
        body["failure"] = json!(LAUNCH.lock().unwrap().failure);
    }
    let body = body.to_string();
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

fn prepare(app: &AppHandle, port: u16, path: &Path) -> Result<Option<Update>, &'static str> {
    LAUNCH.lock().unwrap().failure = None;
    let Some(mut update) = check(app).map_err(|_| CHECK_FAILED)? else {
        let _ = fs::remove_file(path);
        return Ok(None);
    };
    LAUNCH.lock().unwrap().offer(&update.version);
    if cached(&update, path).is_none() {
        update.timeout = Some(Duration::from_secs(15 * 60));
        LAUNCH.lock().unwrap().transfer = Some(Transfer::new(Instant::now()));
        let result = thread::scope(|scope| {
            // Join the reporter before ready/failed so a late sample cannot undo it.
            let (done, stop) = std::sync::mpsc::channel::<()>();
            let version = &update.version;
            scope.spawn(move || loop {
                tell(port, "downloading", Some(version), false);
                if !matches!(
                    stop.recv_timeout(Duration::from_millis(600)),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                ) {
                    break;
                }
            });
            let result = download(&update, path);
            drop(done);
            result
        });
        LAUNCH.lock().unwrap().transfer = None;
        result?;
    }
    Ok(Some(update))
}

fn download(update: &Update, path: &Path) -> Result<(), &'static str> {
    let bytes = tauri::async_runtime::block_on(update.download(
        |bytes, total| {
            if let Some(t) = LAUNCH.lock().unwrap().transfer.as_mut() {
                t.chunk(bytes, total, Instant::now());
            }
        },
        || {
            if let Some(t) = LAUNCH.lock().unwrap().transfer.as_mut() {
                t.finishing = Some(VERIFY);
            }
        },
    ))
    .map_err(|_| {
        if LAUNCH
            .lock()
            .unwrap()
            .transfer
            .is_some_and(|t| t.finishing.is_some())
        {
            VERIFY_FAILED
        } else {
            NETWORK_FAILED
        }
    })?;
    if let Some(t) = LAUNCH.lock().unwrap().transfer.as_mut() {
        t.finishing = Some("Saving the update…");
    }
    let temp = path.with_extension("part");
    fs::write(&temp, bytes)
        .and_then(|()| fs::rename(&temp, path))
        .map_err(|_| {
            let _ = fs::remove_file(&temp);
            SAVE_FAILED
        })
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
                    Err(message) => {
                        let mut state = LAUNCH.lock().unwrap();
                        state.failure = Some(message);
                        state.finish();
                        drop(state);
                        server::note(&log, message);
                        phase = "failed";
                        ready = None;
                    }
                }
                continue;
            }
            if let Some(update) = &ready {
                if reply["install"].as_str() == Some(update.version.as_str()) {
                    let Some(bytes) = cached(update, &path) else {
                        let mut state = LAUNCH.lock().unwrap();
                        state.failure = Some(VERIFY_FAILED);
                        state.finish();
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
    fn counts_chunks_tracks_speed_and_does_not_guess_missing_totals() {
        let start = Instant::now();
        let mut t = Transfer::new(start);
        let at = |seconds| start + Duration::from_secs(seconds);
        assert_eq!(t.snapshot(start)["percent"], Value::Null);
        t.chunk(100_000_000, Some(200_000_000), at(0));
        t.chunk(28_000_000, Some(200_000_000), at(2));
        assert_eq!(
            t.snapshot(at(2)),
            json!({
                "percent":64,"detail":"128.0 MB of 200.0 MB · 64.0 MB/s","note":""
            })
        );
        t.chunk(0, None, at(11));
        assert_eq!(t.snapshot(at(11))["note"], "");
        let stalled = t.snapshot(at(12));
        assert_eq!(stalled["percent"], 64);
        assert_eq!(stalled["detail"], "128.0 MB of 200.0 MB");
        assert!(stalled["note"].as_str().unwrap().contains("No data"));
        t.chunk(1_000_000, None, at(13));
        let resumed = t.snapshot(at(13));
        assert_eq!(resumed["note"], "");
        assert_eq!(resumed["percent"], Value::Null);
        assert!(resumed["detail"].as_str().unwrap().starts_with("129.0 MB"));
        t.chunk(1, Some(1), at(14));
        assert_eq!(t.snapshot(at(14))["percent"], Value::Null);
        t.finishing = Some(VERIFY);
        assert_eq!(t.snapshot(at(30))["note"], VERIFY);
    }

    #[test]
    fn a_splash_choice_does_not_restart_the_transfer() {
        let mut launch = Launch::new();
        launch.phase = Phase::Checking;
        launch.offer("1.2.3");
        let mut t = Transfer::new(Instant::now());
        t.chunk(10, Some(40), Instant::now());
        launch.transfer = Some(t);
        assert_eq!(launch.status()["progress"]["percent"], 25);
        launch.choose("install", Some("1.2.3"));
        assert_eq!(launch.status()["progress"]["percent"], 25);
        launch.choose("open", None);
        assert_eq!(launch.phase, Phase::Open);
    }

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
