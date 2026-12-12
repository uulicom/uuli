//! What the shell hands the core server: its port, its home, and a real PATH.

use std::env;
#[cfg(unix)]
use std::io::Read;
use std::path::PathBuf;
#[cfg(unix)]
use std::process::{Command, Stdio};
#[cfg(unix)]
use std::thread::sleep;
#[cfg(unix)]
use std::time::{Duration, Instant};

/// The core's port when `UULI_PORT` is not set.
const DEFAULT_PORT: u16 = 4600;
/// How long the login shell gets to print its PATH.
#[cfg(unix)]
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);
/// The variable that names the owner's home folder.
#[cfg(unix)]
const HOME: &str = "HOME";
#[cfg(windows)]
const HOME: &str = "USERPROFILE";

/// `UULI_PORT` from the shell's own environment, or 4600.
pub fn port() -> u16 {
    env::var("UULI_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

/// Whether a shell on `port` keeps to one Uuli (Windows only; macOS keeps one copy of an app
/// opened from the Finder itself). True on the default port, where every person's Uuli runs. A
/// developer who sets another `UULI_PORT` runs a second Uuli beside the first on purpose, and
/// the port check in `start` (src/main.rs) still stops a third on that port.
#[cfg(windows)]
pub fn one_instance(port: u16) -> bool {
    port == DEFAULT_PORT
}

/// The owner's home folder.
pub fn home() -> PathBuf {
    env::var_os(HOME).map_or_else(|| PathBuf::from("/"), PathBuf::from)
}

/// Where the database and settings live: `UULI_HOME` from the shell's own
/// environment, or the platform's place for an app's data. The core uses the
/// same folders.
pub fn uuli_home() -> PathBuf {
    env::var_os("UULI_HOME").map_or_else(data_dir, PathBuf::from)
}

/// `~/Library/Application Support/Uuli`.
#[cfg(target_os = "macos")]
fn data_dir() -> PathBuf {
    home().join("Library/Application Support/Uuli")
}

/// `%APPDATA%\Uuli`.
#[cfg(windows)]
fn data_dir() -> PathBuf {
    folder_from("APPDATA", &["AppData", "Roaming"]).join("Uuli")
}

/// `${XDG_DATA_HOME:-~/.local/share}/Uuli`.
#[cfg(all(unix, not(target_os = "macos")))]
fn data_dir() -> PathBuf {
    folder_from("XDG_DATA_HOME", &[".local", "share"]).join("Uuli")
}

/// Where Node's output goes: `~/Library/Logs/Uuli/core.log`.
#[cfg(target_os = "macos")]
pub fn log_file() -> PathBuf {
    home().join("Library/Logs/Uuli/core.log")
}

/// Where Node's output goes: `%LOCALAPPDATA%\Uuli\Logs\core.log`.
#[cfg(windows)]
pub fn log_file() -> PathBuf {
    folder_from("LOCALAPPDATA", &["AppData", "Local"])
        .join("Uuli")
        .join("Logs")
        .join("core.log")
}

/// Where Node's output goes: `${XDG_STATE_HOME:-~/.local/state}/Uuli/core.log`.
#[cfg(all(unix, not(target_os = "macos")))]
pub fn log_file() -> PathBuf {
    folder_from("XDG_STATE_HOME", &[".local", "state"]).join("Uuli/core.log")
}

/// The folder `var` names, or `fallback` under the home folder when it is
/// unset or empty, the way a shell reads `${VAR:-fallback}`.
#[cfg(not(target_os = "macos"))]
fn folder_from(var: &str, fallback: &[&str]) -> PathBuf {
    match env::var_os(var) {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir),
        _ => fallback.iter().fold(home(), |dir, part| dir.join(part)),
    }
}

/// The PATH the owner's Terminal would have. An app opened from the Finder
/// starts with `/usr/bin:/bin:/usr/sbin:/sbin`, and the core runs the owner's
/// `claude` and `codex`, so ask the login shell once and then add the usual
/// install folders it may have missed.
#[cfg(unix)]
pub fn login_path() -> String {
    let home = home();
    let base = read_login_path(true)
        .or_else(|| read_login_path(false))
        .unwrap_or_else(|| env::var("PATH").unwrap_or_default());
    let mut dirs: Vec<String> = base
        .split(':')
        .filter(|d| d.starts_with('/'))
        .map(String::from)
        .collect();
    let extras = [
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        home.join(".local/bin").display().to_string(),
        home.join(".claude/local").display().to_string(),
        home.join(".grok/bin").display().to_string(),
        "/usr/bin".to_string(),
        "/bin".to_string(),
        "/usr/sbin".to_string(),
        "/sbin".to_string(),
    ];
    for dir in extras {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs.join(":")
}

/// The PATH for Node on Windows. There is no login shell to ask: a Windows
/// app starts with the owner's full PATH from the system. Add the folders
/// where `claude` and npm's global tools install, when missing.
#[cfg(windows)]
pub fn login_path() -> String {
    let base = env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = env::split_paths(&base).collect();
    let extras = [
        home().join(".local").join("bin"),
        folder_from("APPDATA", &["AppData", "Roaming"]).join("npm"),
        home().join(".claude").join("local"),
    ];
    for dir in extras {
        // Windows paths ignore case.
        let known = dirs
            .iter()
            .any(|d| d.as_os_str().eq_ignore_ascii_case(dir.as_os_str()));
        if !known {
            dirs.push(dir);
        }
    }
    // A folder with a `"` in its name cannot be joined; keep the PATH as it was.
    env::join_paths(dirs)
        .unwrap_or(base)
        .to_string_lossy()
        .into_owned()
}

/// Interactive login also reads .zshrc, where version managers often set PATH.
#[cfg(unix)]
fn read_login_path(interactive: bool) -> Option<String> {
    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut command = Command::new(shell);
    command.arg("-l");
    if interactive {
        command.arg("-i");
    }
    let mut child = command
        .args(["-c", r#"printf "UULI_PATH_START%sUULI_PATH_END" "$PATH""#])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = String::new();
        if stdout.take(1024 * 1024).read_to_string(&mut out).is_ok() {
            let _ = send.send(out);
        }
    });
    let deadline = Instant::now() + LOGIN_SHELL_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) if Instant::now() < deadline => sleep(Duration::from_millis(50)),
            Ok(Some(_)) => return None,
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = receive
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .ok()?;
    marked_path(&out)
}

#[cfg(unix)]
fn marked_path(out: &str) -> Option<String> {
    let path = out
        .split_once("UULI_PATH_START")?
        .1
        .split_once("UULI_PATH_END")?
        .0;
    (!path.contains(['\n', '\r']) && path.split(':').any(|d| d.starts_with('/')))
        .then(|| path.to_owned())
}

#[cfg(all(test, unix))]
#[test]
fn ignores_profile_noise() {
    assert_eq!(
        marked_path("welcome\nUULI_PATH_START/tools:/binUULI_PATH_ENDbye").as_deref(),
        Some("/tools:/bin")
    );
    assert!(marked_path("welcome").is_none());
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_shell_on_the_default_port_keeps_to_one_uuli_and_one_on_another_port_runs_beside_it() {
        assert!(one_instance(DEFAULT_PORT));
        assert!(!one_instance(4610));
    }
}
