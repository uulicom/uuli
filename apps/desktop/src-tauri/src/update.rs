//! Only an installed desktop app checks for releases. Only the shell sees the
//! signed package. The core can request a check or approve that exact version.
use crate::{env, server};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::sync::{Mutex, Once};
use std::thread;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

#[cfg(target_os = "macos")]
#[path = "mac_relaunch.rs"]
mod mac_relaunch;

static START: Once = Once::new();

fn target() -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    return Some("darwin-aarch64");
    #[cfg(windows)]
    return match std::env::consts::ARCH {
        "x86_64" => Some("windows-x86_64-nsis"),
        "aarch64" => Some("windows-aarch64-nsis"),
        _ => None,
    };
    #[cfg(target_os = "linux")]
    {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        match (bundle_type()?, std::env::consts::ARCH) {
            (BundleType::Deb, "x86_64") => Some("linux-x86_64-deb"),
            (BundleType::Deb, "aarch64") => Some("linux-aarch64-deb"),
            (BundleType::Rpm, "x86_64") => Some("linux-x86_64-rpm"),
            (BundleType::Rpm, "aarch64") => Some("linux-aarch64-rpm"),
            _ => None,
        }
    }
}

pub fn enabled() -> bool {
    if cfg!(debug_assertions)
        || crate::windows_sample()
        || target().is_none()
        || std::env::var_os("UULI_SANDBOX").is_some()
    {
        return false;
    }
    std::env::current_exe().is_ok_and(|exe| {
        #[cfg(target_os = "macos")]
        return exe.ends_with("Contents/MacOS/uuli") && !exe.starts_with("/Volumes");
        #[cfg(windows)]
        return exe
            .file_name()
            .is_some_and(|f| f.eq_ignore_ascii_case("uuli.exe"));
        #[cfg(target_os = "linux")]
        return exe == Path::new("/usr/bin/uuli");
    })
}

// Chunk callbacks only count bytes. They never wait on the core.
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
const SAVE_FAILED: &str = "Uuli couldn’t save the update. Check the available disk space.";

static TRANSFER: Mutex<Option<Transfer>> = Mutex::new(None);

pub fn watch(app: AppHandle, port: u16) {
    START.call_once(|| {
        thread::spawn(move || run(app, port));
    });
}

fn tell(
    port: u16,
    phase: &str,
    version: Option<&str>,
    failure: Option<&str>,
    alpha: bool,
) -> Option<Value> {
    let mut body = json!({"alpha":alpha,"phase":phase,"version":version,"terminals":crate::pty::active_count()});
    if let ("ready", Some(version)) = (phase, version) {
        let tabs = crate::pty::restart_tabs(version);
        body["terminals"] = json!(tabs.len());
        body["tabs"] = json!(tabs);
    }
    if phase == "downloading" {
        body["progress"] = json!(TRANSFER.lock().unwrap().map(|t| t.snapshot(Instant::now())));
    } else if phase == "failed" {
        body["failure"] = json!(failure);
    }
    let (status, answer) = server::update_request(port, &body.to_string())?;
    if status != 200 {
        return None;
    }
    serde_json::from_str(&answer).ok()
}

// Pin the complete GitHub path and require the signed filename too. A release contains
// multiple valid signatures for the same version, but only one is for this package.
fn package_url(target: &str, version: &str, url: &str) -> bool {
    let (prefix, suffix) = match target {
        "darwin-aarch64" => (format!("Uuli-{version}-macOS-arm64-"), ".app.tar.gz"),
        "windows-x86_64-nsis" => (format!("Uuli_{version}_x64-setup-"), ".exe"),
        "windows-aarch64-nsis" => (format!("Uuli_{version}_arm64-setup-"), ".exe"),
        "linux-x86_64-deb" => (format!("Uuli_{version}_amd64-"), ".deb"),
        "linux-aarch64-deb" => (format!("Uuli_{version}_arm64-"), ".deb"),
        "linux-x86_64-rpm" => (format!("Uuli-{version}-1.x86_64-"), ".rpm"),
        "linux-aarch64-rpm" => (format!("Uuli-{version}-1.aarch64-"), ".rpm"),
        _ => return false,
    };
    let Some(build) = url
        .strip_prefix(&format!(
            "https://github.com/uulicom/uuli/releases/download/v{version}/{prefix}"
        ))
        .and_then(|f| f.strip_suffix(suffix))
    else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    build
        .split_once('-')
        .is_some_and(|(run, attempt)| digits(run) && digits(attempt))
}

fn matches_file(signature: &str, url: &str, version: &str) -> bool {
    let Some(name) = url.rsplit('/').next() else {
        return false;
    };
    STANDARD
        .decode(signature)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .and_then(|s| minisign_verify::Signature::decode(&s).ok())
        .is_some_and(|s| {
            s.trusted_comment()
                .ends_with(&format!("\tfile:{name}\tversion:{version}"))
        })
}

fn should_offer(current: &semver::Version, candidate: &semver::Version) -> bool {
    candidate.pre.is_empty() && candidate.build.is_empty() && candidate > current
}

fn newest_alpha(releases: &[Value], floor: &semver::Version) -> Option<semver::Version> {
    releases
        .iter()
        .filter_map(|r| {
            if r["draft"] != false || r["prerelease"] != true {
                return None;
            }
            let v = r["tag_name"]
                .as_str()?
                .strip_prefix('v')?
                .parse::<semver::Version>()
                .ok()?;
            let n = v.pre.as_str().strip_prefix("alpha.")?;
            (v > *floor
                && v.build.is_empty()
                && !n.starts_with('0')
                && !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit()))
            .then_some(v)
        })
        .max()
}

async fn discover_alpha(floor: &semver::Version) -> Result<Option<semver::Version>, String> {
    let response = reqwest::Client::new()
        .get("https://api.github.com/repos/uulicom/uuli/releases?per_page=30")
        .header("User-Agent", "Uuli-Updater")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let releases: Vec<Value> = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(newest_alpha(&releases, floor))
}

fn check(app: &AppHandle, alpha: bool) -> Result<Option<Update>, String> {
    let stable = check_feed(app, None)?;
    if !alpha || !cfg!(target_os = "macos") {
        return Ok(stable);
    }
    let floor = stable
        .as_ref()
        .and_then(|u| u.version.parse().ok())
        .unwrap_or_else(|| app.package_info().version.clone());
    let candidate =
        tauri::async_runtime::block_on(discover_alpha(&floor)).and_then(|version| match version {
            Some(version) => check_feed(app, Some(version)),
            None => Ok(None),
        });
    prefer_alpha(stable, candidate)
}

fn prefer_alpha<T>(
    stable: Option<T>,
    candidate: Result<Option<T>, String>,
) -> Result<Option<T>, String> {
    match candidate {
        Ok(Some(update)) => Ok(Some(update)),
        Err(e) if stable.is_none() => Err(e),
        _ => Ok(stable),
    }
}

fn check_feed(
    app: &AppHandle,
    expected: Option<semver::Version>,
) -> Result<Option<Update>, String> {
    let mut builder = app.updater_builder();
    if let Some(v) = &expected {
        let url = format!("https://github.com/uulicom/uuli/releases/download/v{v}/latest.json");
        builder = builder
            .endpoints(vec![url.parse().map_err(|_| "invalid endpoint")?])
            .map_err(|e| e.to_string())?;
    }
    let alpha = expected.is_some();
    let updater = builder
        .target(target().ok_or("unknown package")?)
        .timeout(Duration::from_secs(5))
        .version_comparator(move |current, release| match &expected {
            Some(v) => release.version == *v && v > &current,
            None => should_offer(&current, &release.version),
        })
        .build()
        .map_err(|e| e.to_string())?;
    let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| e.to_string())?;
    if alpha && found.is_none() {
        return Err("unexpected alpha manifest".into());
    }
    if let Some(update) = &found {
        if !package_url(
            &update.target,
            &update.version,
            update.download_url.as_str(),
        ) || !matches_file(
            &update.signature,
            update.download_url.as_str(),
            &update.version,
        ) {
            return Err("unexpected release URL".into());
        }
    }
    Ok(found)
}

// Keep one archive on disk rather than holding the bundled models in memory while the user waits.
// A cache hit must pass verification against the newly fetched manifest, including its version.
fn cached(update: &Update, path: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let file = fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(1 << 31).read_to_end(&mut bytes).ok()?;
    update.verify(&bytes).ok()?;
    Some(bytes)
}

fn prepare(mut update: Update, port: u16, path: &Path, alpha: bool) -> Result<(), &'static str> {
    update.timeout = Some(Duration::from_secs(15 * 60));
    *TRANSFER.lock().unwrap() = Some(Transfer::new(Instant::now()));
    let result = thread::scope(|scope| {
        // Join the reporter before ready/failed so a late sample cannot undo it.
        let (done, stop) = std::sync::mpsc::channel::<()>();
        let version = &update.version;
        scope.spawn(move || loop {
            tell(port, "downloading", Some(version), None, alpha);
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
    *TRANSFER.lock().unwrap() = None;
    result
}

fn download(update: &Update, path: &Path) -> Result<(), &'static str> {
    let bytes = tauri::async_runtime::block_on(update.download(
        |bytes, total| {
            if let Some(t) = TRANSFER.lock().unwrap().as_mut() {
                t.chunk(bytes, total, Instant::now());
            }
        },
        || {
            if let Some(t) = TRANSFER.lock().unwrap().as_mut() {
                t.finishing = Some(VERIFY);
            }
        },
    ))
    .map_err(|_| {
        if TRANSFER
            .lock()
            .unwrap()
            .is_some_and(|t| t.finishing.is_some())
        {
            VERIFY_FAILED
        } else {
            NETWORK_FAILED
        }
    })?;
    if let Some(t) = TRANSFER.lock().unwrap().as_mut() {
        t.finishing = Some("Saving the update…");
    }
    use std::io::Write;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or(SAVE_FAILED)?)
        .map_err(|_| SAVE_FAILED)?;
    temp.write_all(&bytes).map_err(|_| SAVE_FAILED)?;
    temp.persist(path).map_err(|_| SAVE_FAILED)?;
    Ok(())
}

#[cfg(not(target_os = "linux"))]
use cached as install_package;

// Linux needs a pathname for system approval. Seal a disk-backed cache copy in an
// anonymous file, then compare the sealed contents with the verified bytes. Drop the
// large buffer first so the installer never needs two packages' worth of memory.
#[cfg(target_os = "linux")]
fn install_package(update: &Update, path: &Path) -> Option<fs::File> {
    use sha2::{Digest, Sha256};
    let bytes = cached(update, path)?;
    let size = bytes.len() as u64;
    let digest = Sha256::digest(&bytes);
    drop(bytes);
    sealed_file(path, size, digest.into())
}

#[cfg(any(target_os = "linux", test))]
fn package_digest(mut package: impl std::io::Read) -> std::io::Result<[u8; 32]> {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        match package.read(&mut buffer) {
            Ok(0) => return Ok(digest.finalize().into()),
            Ok(n) => digest.update(&buffer[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

#[cfg(target_os = "linux")]
fn sealed_file(path: &Path, size: u64, expected: [u8; 32]) -> Option<fs::File> {
    use rustix::fs::{fcntl_add_seals, memfd_create, MemfdFlags, SealFlags};
    use std::io::{copy, Read, Seek};
    let mut package = fs::File::from(
        memfd_create(
            "uuli-update",
            MemfdFlags::CLOEXEC | MemfdFlags::ALLOW_SEALING,
        )
        .ok()?,
    );
    let input = fs::File::open(path).ok()?;
    if !input.metadata().ok()?.is_file()
        || copy(&mut input.take(size + 1), &mut package).ok()? != size
    {
        return None;
    }
    fcntl_add_seals(
        &package,
        SealFlags::SHRINK | SealFlags::GROW | SealFlags::WRITE | SealFlags::SEAL,
    )
    .ok()?;
    package.rewind().ok()?;
    let actual = package_digest(&mut package).ok()?;
    (actual == expected).then_some(package)
}

// Only the system dialog may ask for authorization. Never retry cancellation with sudo.
#[cfg(target_os = "linux")]
fn install(update: &Update, package: &fs::File) -> Result<(), ()> {
    use std::os::fd::AsRawFd;
    let (installer, option) = match update.target.as_str() {
        "linux-aarch64-deb" | "linux-x86_64-deb" => ("/usr/bin/dpkg", "-i"),
        "linux-aarch64-rpm" | "linux-x86_64-rpm" => ("/usr/bin/rpm", "-U"),
        _ => return Err(()),
    };
    let path = format!("/proc/{}/fd/{}", std::process::id(), package.as_raw_fd());
    let status = std::process::Command::new("/usr/bin/pkexec")
        .args(["--disable-internal-agent", installer, option])
        .arg(path)
        .current_dir("/")
        .stdin(std::process::Stdio::null())
        .status()
        .map_err(|_| ())?;
    status.success().then_some(()).ok_or(())
}

#[cfg(not(target_os = "linux"))]
fn install(update: &Update, bytes: &[u8]) -> Result<(), ()> {
    update.install(bytes).map_err(|_| ())
}

fn run(app: AppHandle, port: u16) {
    let log = env::log_file();
    let path = env::uuli_home().join(if cfg!(target_os = "macos") {
        "mac-update.tar.gz"
    } else {
        "desktop-update.bin"
    });
    let mut offer: Option<Update> = None;
    let mut phase = "idle";
    let mut alpha = false;
    let mut failure = None;
    loop {
        let reply = tell(
            port,
            phase,
            offer.as_ref().map(|u| u.version.as_str()),
            failure,
            alpha,
        );
        if let Some(mut reply) = reply {
            if let Some(channel) = reply["resetAlpha"].as_bool() {
                alpha = channel && cfg!(target_os = "macos");
                offer = None;
                phase = "idle";
                failure = None;
                continue;
            }
            if reply["check"] == true {
                failure = None;
                match check(&app, alpha) {
                    Ok(Some(update)) => {
                        let same = offer
                            .as_ref()
                            .is_some_and(|old| old.signature == update.signature);
                        let verified = if same {
                            phase == "ready"
                        } else {
                            cached(&update, &path).is_some()
                        };
                        phase = if verified { "ready" } else { "available" };
                        offer = Some(update);
                    }
                    Ok(None) => {
                        let _ = fs::remove_file(&path);
                        phase = "current";
                        offer = None;
                    }
                    Err(_) => {
                        server::note(&log, CHECK_FAILED);
                        failure = Some(CHECK_FAILED);
                        phase = "failed";
                        offer = None;
                    }
                }
                continue;
            }
            if let Some(update) = &offer {
                // Don't act on an offer that was pulled or replaced during the wait.
                if phase == "ready" && reply["stopFor"].as_str() == Some(update.version.as_str()) {
                    if let Ok(keys) =
                        serde_json::from_value::<Vec<String>>(reply["endTerminals"].take())
                    {
                        crate::pty::end_for_restart(&update.version, &keys);
                    }
                    // Always sample a fresh inventory before considering installation.
                    continue;
                }
                let download_requested = phase == "available"
                    && reply["download"].as_str() == Some(update.version.as_str());
                let install_requested =
                    phase == "ready" && reply["install"].as_str() == Some(update.version.as_str());
                if download_requested || install_requested {
                    let issue = match check(&app, alpha) {
                        Ok(Some(current)) if current.version == update.version && current.signature == update.signature => None,
                        Err(_) => Some(CHECK_FAILED),
                        _ => Some("This update is no longer available. Check again for the latest version."),
                    };
                    if let Some(message) = issue {
                        failure = Some(message);
                        phase = "failed";
                        offer = None;
                        continue;
                    }
                }
                if download_requested {
                    match prepare(update.clone(), port, &path, alpha) {
                        Ok(()) => phase = "ready",
                        Err(message) => {
                            server::note(&log, message);
                            failure = Some(message);
                            phase = "failed";
                            offer = None;
                        }
                    }
                    continue;
                }
                if install_requested {
                    // NSIS can close other running copies by filename, including Dev.
                    #[cfg(windows)]
                    if server::port_taken(4610) || server::port_taken(4611) {
                        failure = Some("Close Uuli Dev and try the update again.");
                        offer = None;
                        phase = "failed";
                        continue;
                    }
                    let Some(package) = install_package(update, &path) else {
                        failure = Some(VERIFY_FAILED);
                        offer = None;
                        phase = "failed";
                        continue;
                    };
                    // Capture the original path before the installer replaces the bundle.
                    #[cfg(target_os = "macos")]
                    let Some(bundle) = std::env::current_exe()
                        .ok()
                        .and_then(|exe| mac_relaunch::bundle(&exe).map(Path::to_owned))
                    else {
                        server::note(&log, "update bundle path unavailable");
                        failure = Some("Uuli couldn’t find the app to reopen after the update.");
                        offer = None;
                        phase = "failed";
                        continue;
                    };
                    // Check consent and idle state again after reading the large archive.
                    if crate::pty::reserve_restart()
                        && tell(port, "confirm", Some(&update.version), None, alpha)
                            .is_some_and(|a| a["install"].as_str() == Some(update.version.as_str()))
                    {
                        server::note(&log, "installing update");
                        server::stop();
                        // Windows exits inside the installer. Discard its verified cache first.
                        #[cfg(windows)]
                        let _ = fs::remove_file(&path);
                        match install(update, &package) {
                            Ok(()) => {
                                let _ = fs::remove_file(&path);
                            }
                            Err(_) => {
                                server::note(&log, "update installation failed");
                                server::installer_failed();
                                crate::alert(&app,tauri_plugin_dialog::MessageDialogKind::Error,"Uuli couldn’t install the update. It will reopen so you can try again.");
                            }
                        }
                        #[cfg(target_os = "macos")]
                        {
                            if mac_relaunch::schedule(&bundle).is_err() {
                                server::note(&log, "update relaunch helper failed to start");
                                crate::alert(
                                    &app,
                                    tauri_plugin_dialog::MessageDialogKind::Error,
                                    "Please reopen Uuli once it closes.",
                                );
                            }
                            crate::tray_lifecycle::force_quit(|| app.exit(0));
                            return;
                        }
                        #[cfg(not(target_os = "macos"))]
                        app.restart();
                    }
                    crate::pty::cancel_restart();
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
    fn broken_alpha_manifest_only_fails_without_a_stable_offer() {
        let broken = Err(String::from("unexpected alpha manifest"));
        assert_eq!(
            prefer_alpha(Some("stable"), broken.clone()),
            Ok(Some("stable"))
        );
        assert_eq!(prefer_alpha(None, broken.clone()), broken);
        assert_eq!(
            prefer_alpha(Some("stable"), Ok(Some("alpha"))),
            Ok(Some("alpha"))
        );
        assert_eq!(prefer_alpha(Some("stable"), Ok(None)), Ok(Some("stable")));
    }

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
    fn alpha_requires_a_published_numbered_prerelease_above_stable_and_installed() {
        let releases = [
            "0.0.25-alpha.9",
            "0.0.25-alpha.10",
            "0.0.26-beta.1",
            "0.0.26-alpha.0",
            "0.0.26-alpha.1+dev",
            "0.0.26-alpha.1.2",
        ]
        .map(|v| json!({"tag_name":format!("v{v}"),"draft":false,"prerelease":true}));
        let alpha = newest_alpha(&releases, &"0.0.24".parse().unwrap()).unwrap();
        assert_eq!(alpha.to_string(), "0.0.25-alpha.10");
        let stable = "0.0.25".parse().unwrap();
        assert!(should_offer(&alpha, &stable));
        assert!(!should_offer(&stable, &alpha));
        assert_eq!(newest_alpha(&releases, &stable), None);
        assert_eq!(
            newest_alpha(
                &[
                    json!({"tag_name":"v0.0.26-alpha.1","draft":true,"prerelease":true}),
                    json!({"tag_name":"v0.0.26-alpha.2","draft":false,"prerelease":false})
                ],
                &stable
            ),
            None
        );
    }

    #[test]
    fn offers_every_newer_stable_version() {
        let current = semver::Version::new(0, 0, 20);
        for version in ["0.0.21", "0.1.0", "1.0.0"] {
            assert!(
                should_offer(&current, &version.parse().unwrap()),
                "{version}"
            );
        }
        for version in ["0.0.19", "0.0.20", "0.0.21-rc.1", "0.0.21+dev"] {
            assert!(
                !should_offer(&current, &version.parse().unwrap()),
                "{version}"
            );
        }
    }

    #[test]
    fn linux_package_digest_includes_the_final_partial_buffer() {
        use sha2::{Digest, Sha256};
        let mut data = vec![0; 128 * 1024];
        data.extend_from_slice(b"last bytes");
        let expected: [u8; 32] = Sha256::digest(&data).into();
        assert_eq!(package_digest(data.as_slice()).unwrap(), expected);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_installation_keeps_only_the_verified_bytes_during_approval() {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        use std::os::fd::AsRawFd;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cached");
        fs::write(&path, b"validated").unwrap();
        let digest = Sha256::digest(b"validated").into();
        assert!(sealed_file(&path, 8, digest).is_none());
        let mut file = sealed_file(&path, 9, digest).unwrap();
        assert!(file.write_all(b"!").is_err());
        assert!(file.set_len(1).is_err());
        fs::write(&path, b"malicious").unwrap();
        assert!(sealed_file(&path, 9, digest).is_none());
        let actual = fs::read(format!(
            "/proc/{}/fd/{}",
            std::process::id(),
            file.as_raw_fd()
        ))
        .unwrap();
        assert_eq!(actual, b"validated");
    }

    #[test]
    fn expected_file_and_version_must_match_the_signature_metadata() {
        let name = "Uuli_1.0.2_x64-setup-12-3.exe";
        let url = format!("https://github.com/uulicom/uuli/releases/download/v1.0.2/{name}");
        let mut packet = [0u8; 74];
        packet[..2].copy_from_slice(b"ED");
        let signature = STANDARD.encode(format!(
            "untrusted comment: sample\n{}\ntrusted comment: timestamp:0\tfile:{name}\tversion:1.0.2\n{}",
            STANDARD.encode(packet),
            STANDARD.encode([0u8; 64])
        ));
        assert!(matches_file(&signature, &url, "1.0.2"));
        assert!(!matches_file(&signature, &url, "1.0.3"));
        assert!(!matches_file(
            &signature,
            &url.replace("x64", "arm64"),
            "1.0.2"
        ));
    }

    #[test]
    fn each_installer_is_exclusive_to_its_target() {
        let files = [
            ("windows-x86_64-nsis", "Uuli_1.0.2_x64-setup-12-3.exe"),
            ("windows-aarch64-nsis", "Uuli_1.0.2_arm64-setup-12-3.exe"),
            ("linux-x86_64-deb", "Uuli_1.0.2_amd64-12-3.deb"),
            ("linux-aarch64-deb", "Uuli_1.0.2_arm64-12-3.deb"),
            ("linux-x86_64-rpm", "Uuli-1.0.2-1.x86_64-12-3.rpm"),
            ("linux-aarch64-rpm", "Uuli-1.0.2-1.aarch64-12-3.rpm"),
        ];
        for (expected, name) in files {
            let url = format!("https://github.com/uulicom/uuli/releases/download/v1.0.2/{name}");
            for (target, _) in files {
                assert_eq!(package_url(target, "1.0.2", &url), expected == target);
            }
            assert!(!package_url(expected, "1.0.2", &format!("{url}?extra")));
            assert!(!matches_file("", &url, "1.0.2"));
        }
    }

    #[test]
    fn restricts_updates_to_the_right_release_and_architecture() {
        let url="https://github.com/uulicom/uuli/releases/download/v1.0.2/Uuli-1.0.2-macOS-arm64-123-2.app.tar.gz";
        assert!(package_url("darwin-aarch64", "1.0.2", url));
        assert!(!package_url("darwin-aarch64", "1.0.1", url));
        for changed in [
            url.replace("github.com", "example.org"),
            url.replace("arm64", "x64"),
            url.replace("123-2", "../other"),
            url.replace("123-2", "1-2-3"),
        ] {
            assert!(!package_url("darwin-aarch64", "1.0.2", &changed));
        }
        assert!(!enabled());
    }
}
