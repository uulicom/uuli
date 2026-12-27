//! No network in the shell. Only pass release credentials on the private
//! startup pipe, and leave a bounded, content-free marker on unexpected exit.
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitStatus;

pub fn loopback(url: &str) -> bool {
    let Some((host, port)) = url.rsplit_once(':') else {
        return false;
    };
    matches!(
        host,
        "http://127.0.0.1" | "http://localhost" | "http://[::1]"
    ) && port.bytes().all(|byte| byte.is_ascii_digit())
        && !port.starts_with('0')
        && port.parse::<u16>().is_ok()
}

fn hex(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(target_os = "macos")]
fn verified(signer: &str) -> bool {
    extern "C" {
        fn uuli_telemetry_verified(team: *const std::ffi::c_char) -> i32;
    }
    if signer.len() != 10
        || !signer
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return false;
    }
    let Ok(team) = std::ffi::CString::new(signer) else {
        return false;
    };
    // SAFETY: validated NUL-terminated ASCII lives through this synchronous call.
    unsafe { uuli_telemetry_verified(team.as_ptr()) == 1 }
}

#[cfg(windows)]
fn verified(signer: &str) -> bool {
    extern "C" {
        fn uuli_telemetry_verified(publisher: *const u16) -> i32;
    }
    // Azure issues short-lived signing certificates. Match the same publisher
    // the installer job verifies, on the leaf returned by WinVerifyTrust.
    if signer != "New Altitude, Inc." {
        return false;
    }
    let publisher: Vec<u16> = signer.encode_utf16().chain([0]).collect();
    // SAFETY: the verifier borrows this NUL-terminated string for this call only.
    unsafe { uuli_telemetry_verified(publisher.as_ptr()) == 1 }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn verified(_: &str) -> bool {
    // Linux package verification is performed at installation.
    cfg!(target_os = "linux")
}

fn release() -> Option<(&'static str, &'static str, &'static str)> {
    let token = option_env!("UULI_TELEMETRY_BUILD_TOKEN")?;
    let build = option_env!("UULI_TELEMETRY_BUILD")?;
    let version = option_env!("UULI_TELEMETRY_VERSION")?;
    let signer = option_env!("UULI_TELEMETRY_SIGNER").unwrap_or_default();
    if !hex(token, 64)
        || !hex(build, 12)
        || option_env!("UULI_TELEMETRY_PLATFORM")? != std::env::consts::OS
        || version.split('.').count() != 3
        || !version
            .split('.')
            .all(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
        || !verified(signer)
    {
        return None;
    }
    Some((token, build, version))
}

pub fn send_key(mut stdin: impl Write, key: &str, dev: bool) -> io::Result<()> {
    if !dev && !cfg!(debug_assertions) {
        if let Some((token, build, version)) = release() {
            return writeln!(stdin, "{key} {token} {build} {version}");
        }
    }
    writeln!(stdin, "{key}")
}

fn file_id(file: &str) -> Option<String> {
    let normalized = file.replace('\\', "/");
    let local = normalized
        .strip_prefix("apps/desktop/src-tauri/")
        .unwrap_or(&normalized);
    if !local.starts_with("src/")
        || !local.ends_with(".rs")
        || local.split('/').any(|part| matches!(part, "" | "." | ".."))
    {
        return None;
    }
    let hash = Sha256::digest(format!("apps/desktop/src-tauri/{local}").as_bytes());
    Some(hash[..6].iter().map(|byte| format!("{byte:02x}")).collect())
}

fn marker(
    home: &Path,
    code: i32,
    reason: &str,
    recovery: &str,
    location: Option<(&str, u32)>,
) -> io::Result<()> {
    let mut random = [0u8; 6];
    getrandom::fill(&mut random).map_err(|_| io::ErrorKind::Other)?;
    let reference: String = random.iter().map(|b| format!("{b:02X}")).collect();
    let hashed = location.and_then(|(file, _)| file_id(file));
    let line = if hashed.is_some() {
        location.map_or(0, |(_, n)| n.min(i32::MAX as u32))
    } else {
        0
    };
    let tmp = home.join(format!(".telemetry-{reference}.tmp"));
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp)?;
    let result = serde_json::to_writer(
        &mut file,
        &serde_json::json!({
            "reason":reason,"recovery":recovery,"signalOrCode":code,"hashedFile":hashed,"line":line,"reference":reference
        }),
    );
    drop(file);
    let saved = result.map_err(io::Error::other).and_then(|_| {
        fs::rename(
            &tmp,
            home.join(if reason == "renderer-exit" {
                "telemetry-renderer.json"
            } else {
                "telemetry-crash.json"
            }),
        )
    });
    if saved.is_err() {
        let _ = fs::remove_file(tmp);
    }
    saved
}

pub fn unexpected_exit(home: &Path, exit: &ExitStatus) {
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        exit.signal().map(|s| -s)
    };
    #[cfg(not(unix))]
    let signal = None;
    let reason = match signal {
        // The core handles SIGINT and SIGTERM by exiting cleanly. The
        // supervisor has already excluded shutdowns requested by the app.
        None if exit.success() => "interrupted",
        #[cfg(windows)]
        None if exit.code() == Some(0xC000_013A_u32 as i32) => "interrupted", // STATUS_CONTROL_C_EXIT
        Some(-15 | -2 | -1) => "interrupted",
        Some(_) => "backend-signal",
        None => "backend-exit",
    };
    let _ = marker(
        home,
        exit.code().or(signal).unwrap_or(-1),
        reason,
        "unknown",
        None,
    );
}
#[cfg(target_os = "linux")]
static MARKER_HOME: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
#[cfg(target_os = "linux")]
pub fn renderer_exit(reload: bool) {
    let Some(home) = MARKER_HOME.get() else {
        return;
    };
    let _ = marker(
        home,
        0,
        "renderer-exit",
        if reload { "reload-requested" } else { "quit" },
        None,
    );
}

pub fn watch_panics(home: PathBuf) {
    #[cfg(target_os = "linux")]
    let _ = MARKER_HOME.set(home.clone());
    static INSTALL: std::sync::Once = std::sync::Once::new();
    INSTALL.call_once(move || {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let _ = marker(
                &home,
                -1,
                "native-panic",
                "unknown",
                info.location().map(|l| (l.file(), l.line())),
            );
            previous(info);
        }));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_handshake_stays_key_only() {
        assert!(loopback("http://127.0.0.1:8787"));
        assert!(!loopback("http://localhost:8787@example.org:80"));
        assert!(!loopback("http://localhost:65536"));
        let mut pipe = Vec::new();
        send_key(&mut pipe, "key", true).unwrap();
        assert_eq!(pipe, b"key\n");
        assert!(!hex(&"A".repeat(64), 64));
        #[cfg(any(windows, target_os = "macos"))]
        assert!(!verified(""));
    }
    #[cfg(unix)]
    #[test]
    fn unexpected_shutdown_is_distinct_from_a_backend_fault() {
        use std::os::unix::process::ExitStatusExt;
        let home = std::env::temp_dir().join(crate::server::new_key().unwrap());
        fs::create_dir(&home).unwrap();
        for (status, code, reason) in [
            (0, 0, "interrupted"),
            (15, -15, "interrupted"),
            (2, -2, "interrupted"),
            (1, -1, "interrupted"),
            (9, -9, "backend-signal"),
            (1 << 8, 1, "backend-exit"),
        ] {
            unexpected_exit(&home, &ExitStatus::from_raw(status));
            let value: serde_json::Value =
                serde_json::from_slice(&fs::read(home.join("telemetry-crash.json")).unwrap())
                    .unwrap();
            assert_eq!(value["reason"], reason);
            assert_eq!(value["signalOrCode"], code);
            assert_eq!(value["recovery"], "unknown");
        }
        fs::remove_dir_all(&home).unwrap();
    }
    #[test]
    fn marker_has_only_closed_fields_and_no_external_paths() {
        let home = std::env::temp_dir().join(crate::server::new_key().unwrap());
        fs::create_dir(&home).unwrap();
        let read = || -> serde_json::Value {
            serde_json::from_slice(&fs::read(home.join("telemetry-crash.json")).unwrap()).unwrap()
        };
        marker(
            &home,
            -1,
            "native-panic",
            "unknown",
            Some(("src\\main.rs", 25)),
        )
        .unwrap();
        let value = read();
        assert_eq!(value.as_object().unwrap().len(), 6);
        assert_eq!(value["reason"], "native-panic");
        assert_eq!(value["line"], 25);
        assert_eq!(
            value["hashedFile"],
            file_id("apps/desktop/src-tauri/src/main.rs").unwrap()
        );
        assert_eq!(value["hashedFile"], "981e94b5aacd");
        assert_eq!(value["reference"].as_str().unwrap().len(), 12);
        marker(
            &home,
            -9,
            "backend-signal",
            "unknown",
            Some(("/Users/private/file.rs", 40)),
        )
        .unwrap();
        let value = read();
        assert_eq!(value["signalOrCode"], -9);
        assert!(value["hashedFile"].is_null());
        assert_eq!(value["line"], 0);
        fs::remove_dir_all(&home).unwrap();
    }
}
