//! The core server: Node running the SvelteKit build. The shell starts it,
//! waits for it to answer, restarts it when it dies, and stops it on quit.
//!
//! The shell makes a new key at each launch (`new_key`) and gives it to Node
//! as the first line on its stdin, never in its environment, where `ps -E`
//! shows it to every program of this user. The windows open through the
//! core's `/sign-in` with it (`sign_in`), and the shell's own requests send
//! it as the cookie (`get`). Node starts with a cleaned environment and
//! `--disable-sigusr1`, so no other program can load code into it or open its
//! inspector. docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering::SeqCst};
use std::sync::{Condvar, Mutex, OnceLock};
#[cfg(unix)]
use std::thread;
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::startup::{self, Issue, Step};
use tauri::Url;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::terminate;
#[cfg(windows)]
pub use windows::{on_quit_signal, stop};
#[cfg(windows)]
pub(crate) use windows::{terminal_job, Job};

/// The server's entry point, relative to the staged code.
pub const ENTRY: &str = "apps/core/build/index.js";
/// The folder Node runs in, relative to the staged code.
const CWD: &str = "apps/core";

const READY_TIMEOUT: Duration = Duration::from_secs(90);
const STOP_TIMEOUT: Duration = Duration::from_secs(10);
/// Seconds to wait before the first, second, and every later restart.
const BACKOFF: [u64; 3] = [1, 5, 30];
const MAX_RESTARTS: usize = 5;
const RESTART_WINDOW: Duration = Duration::from_secs(600);
/// The log moves aside to `core.log.1` past this size, when Node starts.
const LOG_LIMIT: u64 = 10 * 1024 * 1024;
/// A reply from the core, head and body, is cut here. The health check and
/// the menu bar lines are a few hundred bytes; the cap keeps a wrong reply
/// from growing the shell's memory.
const REPLY_LIMIT: u64 = 8 * 1024;

/// The variables Node keeps from the shell's environment on the Mac, besides
/// the ones `spawn` sets and every `LC_*`. Names and folders only: nothing
/// that makes Node or a program it starts load code, such as `NODE_OPTIONS`.
#[cfg(unix)]
const PASSED: [&str; 20] = [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "LANG",
    "TZ",
    "__CF_USER_TEXT_ENCODING",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
];

/// The window's key for this launch: 64 hex characters, set once.
static KEY: OnceLock<String> = OnceLock::new();

/// Node's pid while it runs, 0 otherwise.
static NODE_PID: AtomicI32 = AtomicI32::new(0);
#[cfg(all(target_os = "macos", debug_assertions))]
pub(crate) static AVAILABLE: AtomicBool = AtomicBool::new(false);
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Held while Node starts or the shell begins to quit, so the two never race.
/// The supervisor notifies it when Node is gone.
static GONE: (Mutex<()>, Condvar) = (Mutex::new(()), Condvar::new());
/// The write end of the pipe a quit signal wakes. -1 until it exists.
#[cfg(unix)]
static SIGNAL_PIPE: AtomicI32 = AtomicI32::new(-1);

pub struct Server {
    /// The Linux preview can override the base version in its package config.
    #[cfg(target_os = "linux")]
    pub version: String,
    pub dev: bool,
    pub node: PathBuf,
    /// The staged server folder, `<resources>/server`.
    pub code: PathBuf,
    /// The app's resources folder, passed as `UULI_RESOURCES`.
    pub resources: PathBuf,
    pub port: u16,
    pub path: String,
    pub home: PathBuf,
    pub log: PathBuf,
}

enum Ready {
    Answered,
    Exited(ExitStatus),
    TimedOut,
}

#[cfg(target_os = "macos")]
pub fn macos_version() -> Option<String> {
    let out = Command::new("/usr/bin/sw_vers")
        .arg("-productVersion")
        .output()
        .ok()?;
    let value = String::from_utf8(out.stdout).ok()?;
    let v = value.trim();
    if v.is_empty() || v.len() > 20 || !v.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
        return None;
    }
    Some(if v.matches('.').count() == 1 {
        format!("{v}.0")
    } else {
        v.to_string()
    })
}

impl Server {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Runs Node until the shell quits. Calls `on_ready` each time the server
    /// answers, the first time and after every restart. Returns the message
    /// to show the owner when it gives up.
    pub fn supervise(&self, on_ready: impl Fn()) -> Result<(), (Issue, String)> {
        let mut restarts: VecDeque<Instant> = VecDeque::new();
        let mut previous = None;
        loop {
            let mut child = {
                let _guard = GONE.0.lock().unwrap_or_else(|e| e.into_inner());
                if QUITTING.load(SeqCst) {
                    return Ok(());
                }
                startup::step(Step::Starting);
                self.spawn(restarts.len(), previous).map_err(|e| {
                    (
                        Issue::Launch,
                        format!("Uuli could not start its server: {e}"),
                    )
                })?
            };
            note(&self.log, &format!("started node, pid {}", child.id()));
            // Hold Node's stdin here, open until this loop moves on:
            // `Child::wait` closes a stdin it still holds, and the server
            // quits when its stdin closes. On Windows `spawn` has already
            // moved it to where `stop` can close it, so this is `None`.
            let _stdin = child.stdin.take();

            let started = Instant::now();
            let status = match wait_ready(&mut child, self.port) {
                Ready::Answered => {
                    note(
                        &self.log,
                        &format!("core answered after {} ms", started.elapsed().as_millis()),
                    );
                    #[cfg(all(target_os = "macos", debug_assertions))]
                    AVAILABLE.store(true, SeqCst);
                    on_ready();
                    let status = child.wait();
                    #[cfg(all(target_os = "macos", debug_assertions))]
                    AVAILABLE.store(false, SeqCst);
                    status
                }
                Ready::Exited(status) => Ok(status),
                Ready::TimedOut => {
                    terminate(&mut child);
                    mark_gone();
                    return Err((
                        Issue::TimedOut,
                        format!(
                            "Uuli did not wake up within 90 seconds.\n\n{}",
                            self.log_location()
                        ),
                    ));
                }
            };
            mark_gone();
            if QUITTING.load(SeqCst) {
                return Ok(());
            }
            if let Ok(exit) = &status {
                crate::telemetry::unexpected_exit(&self.home, exit);
            }
            previous = status.as_ref().ok().and_then(|s| s.code());
            let status = previous.map_or_else(|| "signal".to_string(), |code| code.to_string());
            note(&self.log, &format!("node stopped: {status}"));

            startup::retry(previous);
            restarts.retain(|t| t.elapsed() < RESTART_WINDOW);
            if restarts.len() >= MAX_RESTARTS {
                return Err((Issue::Restarts,format!(
                    "Uuli's core stopped {MAX_RESTARTS} times in 10 minutes, so Uuli gave up.\n\n{}",
                    self.log_location()
                )));
            }
            let delay = BACKOFF[restarts.len().min(BACKOFF.len() - 1)];
            restarts.push_back(Instant::now());
            note(&self.log, &format!("restarting node in {delay}s"));
            sleep(Duration::from_secs(delay));
        }
    }

    fn spawn(&self, attempt: usize, previous: Option<i32>) -> io::Result<Child> {
        let log = open_log(&self.log)?;
        #[cfg(target_os = "macos")]
        crate::vault::check(&self.home)?;
        private_dir(&self.home)?;
        let port = self.port.to_string();
        let mut command = Command::new(&self.node);
        #[cfg(windows)]
        windows::no_console(&mut command);
        clean_env(&mut command);
        #[cfg(unix)]
        crate::env::developer_env(&mut command);
        // Let macOS reclaim large temporary buffers after Core startup.
        #[cfg(target_os = "macos")]
        command.env("MallocLargeCache", "0");
        if self.dev {
            if let Ok(url) = std::env::var("UULI_TELEMETRY_URL") {
                if crate::telemetry::loopback(&url) {
                    command.env("UULI_TELEMETRY_URL", url);
                }
            }
        }
        command.env("UULI_RESTARTS", attempt.to_string());
        if let Some(code) = previous {
            command.env("UULI_PREVIOUS_EXIT", code.to_string());
        }
        #[cfg(target_os = "linux")]
        command.env("UULI_DIAGNOSTIC_VERSION", &self.version);
        #[cfg(not(target_os = "linux"))]
        command.env(
            "UULI_DIAGNOSTIC_VERSION",
            serde_json::from_str::<serde_json::Value>(include_str!("../tauri.conf.json")).unwrap()
                ["version"]
                .as_str()
                .unwrap(),
        );
        #[cfg(target_os = "macos")]
        if let Some(v) = macos_version() {
            command.env("UULI_MACOS", v);
        }
        command.env_remove("UULI_UPDATER");
        if !self.dev && crate::update::enabled() {
            #[cfg(target_os = "linux")]
            command.env("UULI_UPDATER", &self.version);
            #[cfg(not(target_os = "linux"))]
            command.env(
                "UULI_UPDATER",
                serde_json::from_str::<serde_json::Value>(include_str!("../tauri.conf.json"))
                    .unwrap()["version"]
                    .as_str()
                    .unwrap(),
            );
        }
        #[cfg(target_os = "linux")]
        if crate::renderer::no_audio_output() {
            command.env("UULI_NO_AUDIO_OUTPUT", "1");
        }
        #[cfg(any(windows, target_os = "linux"))]
        command.env("UULI_PROJECT_HELPER", std::env::current_exe()?);
        let entry = if self.dev {
            command.env("UULI_NO_WATCH", "1").env(
                "VITE_UULI_DESKTOP_DEV",
                if self.port == 4611 { "fresh" } else { "daily" },
            );
            self.code.join("apps/desktop/scripts/dev-server.mjs")
        } else {
            self.code.join(ENTRY)
        };
        let mut child = command
            // No inspector on SIGUSR1 (on Windows, on its remote request): no
            // other program of this user can attach to Node and borrow
            // Uuli's permissions.
            .arg("--disable-sigusr1")
            .arg(entry)
            .current_dir(self.code.join(CWD))
            .env("PORT", &port)
            .env("UULI_PORT", &port)
            .env("HOST", "127.0.0.1")
            .env("ORIGIN", self.url())
            .env("UULI_HOME", &self.home)
            .env("UULI_RESOURCES", &self.resources)
            // Tells the server to quit when this stdin closes.
            .env("UULI_APP", "1")
            .env("UULI_DIAGNOSTICS", "1")
            // Voice clips are posted to the core.
            .env("BODY_SIZE_LIMIT", "50M")
            // On quit, close the page's open connections after a second
            // instead of the default 30.
            .env("SHUTDOWN_TIMEOUT", "1")
            .env("PATH", &self.path)
            // A pipe the shell holds open. It closes when the shell dies by
            // any means, so the server can treat its end as "quit".
            .stdin(Stdio::piped())
            // Third-party code and database clients may write private data to either stream.
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        if let Some(errors) = child.stderr.take() {
            std::thread::spawn(move || diagnostics(errors, log));
        }
        // The key first, before the job object takes stdin on Windows. The
        // core waits for this line before it serves anything.
        if let (Some(stdin), Some(key)) = (child.stdin.as_mut(), key()) {
            if crate::telemetry::send_key(stdin, key, self.dev).is_err() {
                note(&self.log, "could not give the core its key");
            }
        }
        #[cfg(windows)]
        let child = {
            let mut child = child;
            if windows::adopt(&mut child).is_err() {
                // Node still quits when the shell's end of its stdin closes.
                note(&self.log, "node is not in the shell's job object");
            }
            child
        };
        NODE_PID.store(child.id() as i32, SeqCst);
        Ok(child)
    }

    fn log_location(&self) -> String {
        format!("Diagnostics: {}", self.log.display())
    }
}

/// Keeps this launch's key. The first call wins; later ones change nothing.
pub fn set_key(key: String) {
    let _ = KEY.set(key);
}

/// This launch's key, once set.
pub fn key() -> Option<&'static str> {
    KEY.get().map(String::as_str)
}

/// A new key: 32 bytes from the system's random source, as hex.
pub fn new_key() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// True for a key as the core takes it: 64 lowercase hex characters.
pub fn is_key(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The address that opens `to` on the core in a window: through `/sign-in`
/// with this launch's key, which sets the window's cookie and goes on to
/// `to`, the fragment kept. With no key, `to` itself.
pub fn sign_in(server: &Url, to: &str, fragment: Option<&str>) -> Url {
    sign_in_with(server, key(), to, fragment)
}

fn sign_in_with(server: &Url, key: Option<&str>, to: &str, fragment: Option<&str>) -> Url {
    let mut url = server.clone();
    url.set_query(None);
    match key {
        Some(key) => {
            url.set_path("/sign-in");
            url.query_pairs_mut()
                .append_pair("key", key)
                .append_pair("to", to);
        }
        None => url.set_path(to),
    }
    url.set_fragment(fragment);
    url
}

/// Node keeps only names and folders from the shell's environment on the Mac
/// (`PASSED`); `spawn` sets the rest. Nothing in it can load code into Node,
/// such as `NODE_OPTIONS`, even one set for every app with `launchctl setenv`.
#[cfg(unix)]
pub(crate) fn clean_env(command: &mut Command) {
    command.env_clear();
    for (name, value) in std::env::vars_os() {
        if name.to_str().is_some_and(passes) {
            command.env(name, value);
        }
    }
}

#[cfg(unix)]
fn passes(name: &str) -> bool {
    // Desktop portals, the keyring and graphical tools use this user's session.
    #[cfg(target_os = "linux")]
    if matches!(
        name,
        "DISPLAY"
            | "WAYLAND_DISPLAY"
            | "XAUTHORITY"
            | "DBUS_SESSION_BUS_ADDRESS"
            | "XDG_DATA_DIRS"
            | "XDG_RUNTIME_DIR"
            | "XDG_CURRENT_DESKTOP"
            | "XDG_SESSION_TYPE"
            | "XDG_SESSION_ID"
    ) {
        return true;
    }
    PASSED.contains(&name) || name.starts_with("LC_")
}

/// Windows programs need much of the environment, so it stays, less every
/// `NODE_*` variable: `NODE_OPTIONS`, `NODE_PATH`, `NODE_REPL_EXTERNAL_MODULE`
/// and the rest change what Node loads or trusts.
#[cfg(windows)]
fn clean_env(command: &mut Command) {
    for (name, _) in std::env::vars_os() {
        if name
            .to_str()
            .is_some_and(|n| n.to_ascii_uppercase().starts_with("NODE_"))
        {
            command.env_remove(name);
        }
    }
}

/// True when anything listens on the port.
pub fn port_taken(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok()
}

/// Asks Node to quit: SIGTERM, up to 10 seconds to go, then SIGKILL. Blocks
/// until Node is gone.
#[cfg(unix)]
pub fn stop() {
    let pid = {
        let _guard = GONE.0.lock().unwrap_or_else(|e| e.into_inner());
        QUITTING.store(true, SeqCst);
        NODE_PID.load(SeqCst)
    };
    if pid <= 0 {
        return;
    }
    signal(pid, libc::SIGTERM);
    if !wait_gone(STOP_TIMEOUT) {
        signal(pid, libc::SIGKILL);
        wait_gone(Duration::from_secs(2));
    }
}

/// When the shell itself gets SIGTERM, SIGINT or SIGHUP, run `quit` on a
/// thread, so a `kill` or a Ctrl-C quits the same way the menu does and Node
/// gets its 10 seconds and then SIGKILL. A second signal kills the shell
/// outright.
#[cfg(unix)]
pub fn on_quit_signal(quit: impl FnOnce() + Send + 'static) {
    extern "C" fn on_signal(sig: libc::c_int) {
        let fd = SIGNAL_PIPE.load(SeqCst);
        let byte = 0u8;
        // SAFETY: signal and write are async-signal-safe, and `byte` outlives
        // the write.
        unsafe {
            libc::signal(sig, libc::SIG_DFL);
            libc::write(fd, (&raw const byte).cast(), 1);
        }
    }
    let mut fds = [0; 2];
    // SAFETY: pipe writes two fds into an array of two.
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return;
    }
    let [read_fd, write_fd] = fds;
    SIGNAL_PIPE.store(write_fd, SeqCst);
    thread::spawn(move || {
        let mut byte = 0u8;
        // SAFETY: reads one byte into `byte`, which outlives the call.
        if unsafe { libc::read(read_fd, (&raw mut byte).cast(), 1) } == 1 {
            quit();
        }
    });
    let handler = on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t;
    for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        // SAFETY: the handler only calls async-signal-safe functions.
        unsafe {
            libc::signal(sig, handler);
        }
    }
}

fn wait_ready(child: &mut Child, port: u16) -> Ready {
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return Ready::Exited(status);
        }
        if healthy(port) {
            return Ready::Answered;
        }
        sleep(Duration::from_millis(500));
    }
    Ready::TimedOut
}

/// True when `GET /api/health` answers 200.
fn healthy(port: u16) -> bool {
    matches!(get(port, "/api/health"), Some((200, _)))
}

/// Asks the core on this Mac for `path` and returns the status and the body,
/// or None when nothing answers in time or the reply is not HTTP.
///
/// HTTP/1.0, so the core closes the connection after one reply and never
/// sends a chunked body. The Host header must name 127.0.0.1 and the port, or
/// the core's Host check answers 403; the cookie carries this launch's key, or
/// the core answers 401.
pub fn get(port: u16, path: &str) -> Option<(u16, String)> {
    request(port, request_head(port, path, key()))
}

pub fn update_request(port: u16, body: &str) -> Option<(u16, String)> {
    let k = key()?;
    request(port,format!("POST /api/updates HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nCookie: uuli_key_{port}={k}\r\nX-Uuli-Shell: {k}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()))
}

pub(crate) fn request(port: u16, head: String) -> Option<(u16, String)> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500)).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .ok()?;
    stream.write_all(head.as_bytes()).ok()?;
    let mut reply = Vec::new();
    stream.take(REPLY_LIMIT).read_to_end(&mut reply).ok()?;
    let reply = String::from_utf8_lossy(&reply);
    let (head, body) = reply.split_once("\r\n\r\n").unwrap_or((&reply, ""));
    let mut status_line = head.lines().next()?.split(' ');
    if !status_line.next()?.starts_with("HTTP/") {
        return None;
    }
    let status = status_line.next()?.parse().ok()?;
    Some((status, body.to_string()))
}

/// The request `get` sends: the Host the core checks and, with a key, the
/// window's cookie, named for the port as the core names it.
fn request_head(port: u16, path: &str, key: Option<&str>) -> String {
    let cookie = key.map_or_else(String::new, |k| format!("Cookie: uuli_key_{port}={k}\r\n"));
    format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n{cookie}\r\n")
}

/// SIGTERM, up to 10 seconds, then SIGKILL, for a child this thread owns.
#[cfg(unix)]
fn terminate(child: &mut Child) {
    signal(child.id() as i32, libc::SIGTERM);
    let deadline = Instant::now() + STOP_TIMEOUT;
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(unix)]
fn signal(pid: i32, sig: libc::c_int) {
    // SAFETY: kill has no memory-safety preconditions.
    unsafe {
        libc::kill(pid, sig);
    }
}

fn mark_gone() {
    let _guard = GONE.0.lock().unwrap_or_else(|e| e.into_inner());
    NODE_PID.store(0, SeqCst);
    GONE.1.notify_all();
}

fn wait_gone(timeout: Duration) -> bool {
    let guard = GONE.0.lock().unwrap_or_else(|e| e.into_inner());
    let (_guard, result) = GONE
        .1
        .wait_timeout_while(guard, timeout, |_| NODE_PID.load(SeqCst) != 0)
        .unwrap_or_else(|e| e.into_inner());
    !result.timed_out()
}

/// Makes `dir` if it is missing and leaves it open to this login alone (0700), so another
/// account on the Mac cannot list or read what Uuli keeps, even where `~/Library` is not locked.
pub fn private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Opens a log to append to, readable by this login alone (0600).
fn private_append(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(path)?;
    // A log made before Uuli kept it to this login is narrowed too.
    #[cfg(unix)]
    file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
    Ok(file)
}

fn open_log(path: &Path) -> io::Result<File> {
    if let Some(dir) = path.parent() {
        private_dir(dir)?;
    }
    if fs::metadata(path).is_ok_and(|m| m.len() > LOG_LIMIT) {
        let _ = fs::rename(path, path.with_extension("log.1"));
    }
    private_append(path)
}

/// Writes one line of the shell's own to the log.
pub fn note(path: &Path, line: &str) {
    if let Some(dir) = path.parent() {
        let _ = private_dir(dir);
    }
    if let Ok(mut file) = private_append(path) {
        let _ = writeln!(file, "uuli: {line}");
    }
}

/// Only fixed categories may reach disk. Bound even an unterminated provider error.
fn diagnostics(mut stream: impl Read, mut log: impl Write) {
    let mut buf = [0u8; 4096];
    let mut line = Vec::with_capacity(64);
    loop {
        let n = match stream.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        for &b in &buf[..n] {
            if b != b'\n' {
                if line.len() < 64 {
                    line.push(b);
                }
                continue;
            }
            if line.starts_with(b"uuli: launch ") || line == b"uuli: startup failed" {
                startup::signal(&line);
            }
            let category = match line.as_slice() {
                b"uuli: provider failed" => "provider failed",
                b"uuli: provider timeout" => "provider timeout",
                b"uuli: provider claude sign-in" => "provider claude sign-in",
                b"uuli: provider claude limit" => "provider claude limit",
                b"uuli: provider claude unavailable" => "provider claude unavailable",
                b"uuli: provider claude verified" => "provider claude verified",
                b"uuli: provider claude recovered" => "provider claude recovered",
                b"uuli: provider codex sign-in" => "provider codex sign-in",
                b"uuli: provider codex limit" => "provider codex limit",
                b"uuli: provider codex unavailable" => "provider codex unavailable",
                b"uuli: provider codex verified" => "provider codex verified",
                b"uuli: provider codex recovered" => "provider codex recovered",
                b"uuli: ledger failed" => "ledger failed",
                b"uuli: run failed" => "run failed",
                b"uuli: request failed" => "request failed",
                b"uuli: startup failed" => "startup failed",
                _ => {
                    line.clear();
                    continue;
                }
            };
            if category.starts_with("provider claude ") || category.starts_with("provider codex ") {
                let at = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                let _ = writeln!(log, "uuli: {category} at {at}");
            } else {
                let _ = writeln!(log, "uuli: {category}");
            }
            line.clear();
        }
    }
}

#[test]
fn diagnostics_keep_only_provider_transitions_with_a_local_timestamp() {
    let input = b"uuli: provider claude sign-in\nuuli: provider claude sign-in private\nuuli: provider codex recovered\n";
    let mut out = Vec::new();
    diagnostics(&input[..], &mut out);
    let output = String::from_utf8(out).unwrap();
    let lines = output.lines().collect::<Vec<_>>();
    assert_eq!(lines.len(), 2);
    for (line, prefix) in lines.iter().zip([
        "uuli: provider claude sign-in at ",
        "uuli: provider codex recovered at ",
    ]) {
        assert!(line.strip_prefix(prefix).unwrap().parse::<u64>().is_ok());
    }
}

#[test]
fn diagnostics_drop_unknown_and_multiline_output() {
    let mut input = vec![b'x'; 65536];
    input.extend_from_slice(b"\nuuli: provider failed: private message\nquery params: secret\nuuli: ledger failed\nuuli: request failed\nprivate path");
    let mut out = Vec::new();
    diagnostics(input.as_slice(), &mut out);
    assert_eq!(out, b"uuli: ledger failed\nuuli: request failed\n");
}

/// The core is gone during installation and after a panic. Leave one private marker for next launch.
fn pending(offsets: Option<&[u32]>) {
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    let build = option_env!("UULI_BUILD_SHA")
        .or(option_env!("GITHUB_SHA"))
        .and_then(|s| s.get(..12))
        .filter(|s| {
            s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        });
    let (event, data) = match offsets {
        Some(frames) => (
            "shell.panic",
            serde_json::json!({"offsets":frames, "sourceBuild": build}),
        ),
        None => (
            "update.installFailed",
            serde_json::json!({"sourceBuild": build}),
        ),
    };
    let path = crate::env::log_file().with_file_name(format!("{event}.pending"));
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    options.mode(0o600);
    if let Ok(mut file) = options.write(true).create_new(true).open(path) {
        let _ = writeln!(file, "{data}");
    }
}

pub fn installer_failed() {
    pending(None);
}

#[cfg(target_os = "macos")]
pub fn observe_panics() {
    std::panic::set_hook(Box::new(|_| {
        let mut pointers = [std::ptr::null_mut(); 64];
        let mut offsets = Vec::<u32>::new();
        // Only locations in this executable, relative to its load address. No stack text or pointers.
        unsafe {
            let mut app: libc::Dl_info = std::mem::zeroed();
            if libc::dladdr(observe_panics as *const () as *const libc::c_void, &mut app) != 0 {
                let count = libc::backtrace(pointers.as_mut_ptr(), pointers.len() as i32);
                for address in pointers.iter().take(count.max(0) as usize) {
                    let mut frame: libc::Dl_info = std::mem::zeroed();
                    if libc::dladdr(*address, &mut frame) != 0 && frame.dli_fbase == app.dli_fbase {
                        if let Ok(offset) = u32::try_from(
                            (*address as usize).saturating_sub(app.dli_fbase as usize),
                        ) {
                            offsets.push(offset);
                        }
                        if offsets.len() == 16 {
                            break;
                        }
                    }
                }
            }
        }
        pending(Some(&offsets));
    }));
}

#[cfg(test)]
mod tests {
    use super::{get, is_key, new_key, request_head, sign_in_with, REPLY_LIMIT};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;
    use tauri::Url;

    /// A one-reply server on an ephemeral port. Returns the port and a
    /// receiver for the request it saw.
    fn stub(reply: Vec<u8>) -> (u16, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen, request) = mpsc::channel();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut head = Vec::new();
            let mut byte = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).unwrap() == 1 {
                head.push(byte[0]);
            }
            let _ = seen.send(String::from_utf8_lossy(&head).into_owned());
            // The peer may stop reading at the cap and close first.
            let _ = stream.write_all(&reply);
        });
        (port, request)
    }

    #[cfg(unix)]
    #[test]
    fn uuli_folders_open_to_this_login_alone() {
        use super::private_dir;
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("uuli-private-{}", std::process::id()));
        let dir = root.join("home");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        private_dir(&dir).unwrap();
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "an older folder is locked down too");
        let fresh = root.join("logs");
        private_dir(&fresh).unwrap();
        assert_eq!(
            std::fs::metadata(&fresh).unwrap().permissions().mode() & 0o777,
            0o700
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn get_returns_the_status_and_body_and_names_the_host_the_core_checks() {
        let body = "1 promise slipping: Halden deck\nNext meeting: Design review, 9:30";
        let reply = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        let (port, request) = stub(reply.into_bytes());
        assert_eq!(get(port, "/api/menu"), Some((200, body.to_string())));
        assert_eq!(
            request.recv().unwrap(),
            format!("GET /api/menu HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n")
        );
    }

    #[test]
    fn the_request_carries_the_key_as_the_cookie_the_core_names_for_its_port() {
        let key = "ab".repeat(32);
        assert_eq!(
            request_head(4610, "/api/menu", Some(&key)),
            format!(
                "GET /api/menu HTTP/1.0\r\nHost: 127.0.0.1:4610\r\nCookie: uuli_key_4610={key}\r\n\r\n"
            )
        );
        assert_eq!(
            request_head(4600, "/api/health", None),
            "GET /api/health HTTP/1.0\r\nHost: 127.0.0.1:4600\r\n\r\n"
        );
    }

    #[test]
    fn a_new_key_is_64_hex_characters_and_new_each_time() {
        let a = new_key().unwrap();
        let b = new_key().unwrap();
        assert!(is_key(&a), "{a}");
        assert_ne!(a, b);
        assert!(!is_key(&a.to_uppercase()));
        assert!(!is_key(&a[1..]));
    }

    #[test]
    fn a_window_opens_through_the_sign_in_with_its_page_and_fragment() {
        let server = Url::parse("http://127.0.0.1:4600").unwrap();
        let key = "0f".repeat(32);
        let url = sign_in_with(&server, Some(&key), "/panel", Some("c=e30"));
        assert_eq!(
            url.as_str(),
            format!("http://127.0.0.1:4600/sign-in?key={key}&to=%2Fpanel#c=e30")
        );
        assert_eq!(url.origin(), server.origin());
        let home = sign_in_with(&server, Some(&key), "/", None);
        assert_eq!(
            home.as_str(),
            format!("http://127.0.0.1:4600/sign-in?key={key}&to=%2F")
        );
        // With no key, the page itself.
        assert_eq!(
            sign_in_with(&server, None, "/panel", Some("c=e30")).as_str(),
            "http://127.0.0.1:4600/panel#c=e30"
        );
    }

    #[cfg(unix)]
    #[test]
    fn node_keeps_names_and_folders_never_what_loads_code() {
        use super::passes;
        #[cfg(target_os = "linux")]
        for name in [
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XDG_RUNTIME_DIR",
            "DBUS_SESSION_BUS_ADDRESS",
        ] {
            assert!(passes(name), "{name}");
        }
        for name in [
            "HOME",
            "USER",
            "TMPDIR",
            "LANG",
            "LC_ALL",
            "LC_CTYPE",
            "https_proxy",
        ] {
            assert!(passes(name), "{name}");
        }
        for name in [
            "NODE_OPTIONS",
            "NODE_PATH",
            "NODE_REPL_EXTERNAL_MODULE",
            "NODE_EXTRA_CA_CERTS",
            "DYLD_INSERT_LIBRARIES",
            "LD_PRELOAD",
            "LD_LIBRARY_PATH",
            "GTK_MODULES",
            "PYTHONPATH",
            "PATH",
            "UULI_SCAN_HELPER",
            "CLAUDE_CONFIG_DIR",
        ] {
            assert!(!passes(name), "{name}");
        }
    }

    #[test]
    fn get_passes_a_refusal_through_as_its_status() {
        let (port, _) = stub(b"HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n".to_vec());
        assert_eq!(get(port, "/api/menu"), Some((403, String::new())));
    }

    #[test]
    fn get_gives_none_when_the_reply_is_not_http() {
        // Shaped like HTTP, with a status, but another protocol.
        let (port, _) = stub(b"RTSP/1.0 200 OK\r\nCSeq: 1\r\n\r\n".to_vec());
        assert_eq!(get(port, "/api/menu"), None);
    }

    #[test]
    fn get_gives_none_when_nothing_listens() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        assert_eq!(get(port, "/api/menu"), None);
    }

    #[test]
    fn get_cuts_a_long_reply_at_the_cap() {
        let head = b"HTTP/1.0 200 OK\r\n\r\n";
        let mut reply = head.to_vec();
        reply.extend(std::iter::repeat_n(b'a', 64 * 1024));
        let (port, _) = stub(reply);
        let (status, body) = get(port, "/api/menu").unwrap();
        assert_eq!(status, 200);
        assert_eq!(body.len() as u64, REPLY_LIMIT - head.len() as u64);
    }
}
