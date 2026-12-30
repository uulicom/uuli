// User terminals belong to the desktop process. The core signs a short-lived checkout
// grant with this launch's key. Neither the path nor a shell command comes from an agent.
use crate::server;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, KeyInit, Mac};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{
    collections::VecDeque,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::WebviewWindow;

const HISTORY: usize = 2 * 1024 * 1024;
const CHUNK: usize = 128 * 1024;
const LIMIT: usize = 16;
const DENIED: &str = "Check this chat’s project and file access.";
const CLOSED: &str = "The terminal closed.";
const FAILED: &str = "Couldn’t start this shell. Check the installation and project folder.";
type Result<T> = std::result::Result<T, &'static str>;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Deserialize)]
pub struct Grant {
    pub(crate) payload: String,
    signature: String,
}

#[derive(Clone, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Remote {
    binding: String,
    alias: String,
    program: PathBuf,
    args: Vec<String>,
    folder: String,
    open: bool,
}

impl Remote {
    fn shell(&self) -> Shell {
        Shell {
            name: format!("SSH · {}", self.alias),
            path: self.program.clone(),
        }
    }
    fn command(&self) -> CommandBuilder {
        let mut cmd = CommandBuilder::new(&self.program);
        cmd.env_clear();
        for key in [
            "HOME",
            "USER",
            "USERPROFILE",
            "SystemRoot",
            #[cfg(windows)]
            "ProgramData",
            "PATH",
            "SSH_AUTH_SOCK",
            "TMPDIR",
            "TEMP",
            "TMP",
        ] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        cmd.env("SSH_ASKPASS_REQUIRE", "never");
        cmd.env("TERM", "xterm-256color");
        cmd.args(&self.args);
        cmd
    }
}

#[derive(Clone, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Scope {
    remote: Option<Remote>,
    // A phone-created shell has a dedicated scope even on the same checkout.
    phone_start: Option<String>,
    chat: String,
    session: String,
    project_id: String,
    worktree_path: PathBuf,
    identity: String,
    launch: Option<Launch>,
}

#[derive(Clone, Deserialize, Debug, PartialEq, Eq)]
struct Launch {
    name: String,
    cwd: PathBuf,
    command: String,
}

#[derive(Deserialize)]
struct Ticket {
    expires: u64,
    scope: Scope,
}

impl Grant {
    pub(crate) fn authenticate(&self, key: &str, domain: &[u8]) -> Result<()> {
        if self.payload.len() > 32768 || self.signature.len() != 44 {
            return Err(DENIED);
        }
        let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).map_err(|_| DENIED)?;
        mac.update(domain);
        mac.update(self.payload.as_bytes());
        mac.verify_slice(&STANDARD.decode(&self.signature).map_err(|_| DENIED)?)
            .map_err(|_| DENIED)?;
        Ok(())
    }
    fn verify(&self, key: &str, now: u64, path: &str, closing: bool) -> Result<Scope> {
        self.authenticate(key, b"uuli-terminal-v1\0")?;
        let ticket: Ticket = serde_json::from_str(&self.payload).map_err(|_| DENIED)?;
        let dedicated = match &ticket.scope.phone_start {
            Some(id)
                if id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') =>
            {
                true
            }
            Some(_) => return Err(DENIED),
            None => false,
        };
        // A revoked phone grant can still tear down its own PTY. The dedicated
        // runner lives in the main window across navigation between chats.
        if (ticket.expires <= now && !(closing && dedicated))
            || ticket.expires > now + 65_000
            || (!dedicated && path != format!("/chats/{}", ticket.scope.chat))
            || !ticket.scope.worktree_path.is_absolute()
        {
            return Err(DENIED);
        }
        Ok(ticket.scope)
    }
    fn scope(&self, window: &WebviewWindow) -> Result<Scope> {
        let mut scope = self.for_launch(window)?;
        if let Some(host) = &mut scope.remote {
            host.open = false;
        }
        Ok(scope)
    }
    fn for_launch(&self, window: &WebviewWindow) -> Result<Scope> {
        self.window_scope(window, false)
    }
    fn window_scope(&self, window: &WebviewWindow, closing: bool) -> Result<Scope> {
        self.verify(
            server::key().ok_or(DENIED)?,
            now_ms()?,
            dashboard(window)?.path(),
            closing,
        )
    }
}
pub(crate) fn now_ms() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| DENIED)?
        .as_millis() as u64)
}
pub(crate) fn dashboard(window: &WebviewWindow) -> Result<tauri::Url> {
    let url = window.url().map_err(|_| DENIED)?;
    if window.label() != crate::MAIN
        || url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port() != Some(PORT.load(std::sync::atomic::Ordering::Relaxed))
    {
        return Err(DENIED);
    }
    Ok(url)
}

static PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);
pub fn set_server(url: &tauri::Url) {
    PORT.store(
        url.port().unwrap_or_default(),
        std::sync::atomic::Ordering::Relaxed,
    );
}

#[derive(Default)]
struct History {
    bytes: VecDeque<u8>,
    end: u64,
    exit: Option<u32>,
    eof: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    data: String,
    next: u64,
    reset: bool,
    exit_code: Option<u32>,
}
impl History {
    fn push(&mut self, data: &[u8]) {
        self.end += data.len() as u64;
        let count = (self.bytes.len() + data.len()).saturating_sub(HISTORY);
        self.bytes.drain(..count.min(self.bytes.len()));
        self.bytes
            .extend(&data[data.len().saturating_sub(HISTORY)..]);
    }
    fn frame(&self, since: u64) -> Frame {
        let first = self.end - self.bytes.len() as u64;
        let reset = since < first || since > self.end;
        let offset = if reset { first } else { since };
        let data: Vec<_> = self
            .bytes
            .range((offset - first) as usize..)
            .take(CHUNK)
            .copied()
            .collect();
        let next = offset + data.len() as u64;
        Frame {
            data: STANDARD.encode(data),
            next,
            reset,
            exit_code: if self.eof && next == self.end {
                self.exit
            } else {
                None
            },
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    pty_id: String,
    project_id: String,
    worktree_path: PathBuf,
    title: String,
    pid: u32,
    cols: u16,
    rows: u16,
    alive: bool,
    exit_code: Option<u32>,
}

#[derive(Clone)]
struct Shell {
    name: String,
    path: PathBuf,
}

#[cfg(unix)]
fn shells() -> Vec<Shell> {
    let selected = std::env::var_os("SHELL").map(PathBuf::from);
    let fallback = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/bash"
    };
    selected
        .into_iter()
        .chain([PathBuf::from(fallback), PathBuf::from("/bin/sh")])
        .filter(|p| p.is_absolute() && p.is_file())
        .take(1)
        .map(|path| Shell {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            path,
        })
        .collect()
}
#[cfg(windows)]
fn shells() -> Vec<Shell> {
    let mut choices = Vec::new();
    for (name, base, file) in [
        ("PowerShell 7", "ProgramFiles", r"PowerShell\7\pwsh.exe"),
        (
            "Windows PowerShell",
            "SystemRoot",
            r"System32\WindowsPowerShell\v1.0\powershell.exe",
        ),
        ("Git Bash", "ProgramFiles", r"Git\bin\bash.exe"),
        ("Git Bash", "LOCALAPPDATA", r"Programs\Git\bin\bash.exe"),
        ("WSL", "SystemRoot", r"System32\wsl.exe"),
    ] {
        if let Some(dir) = std::env::var_os(base) {
            let path = PathBuf::from(dir).join(file);
            if path.is_absolute()
                && path.is_file()
                && !choices.iter().any(|c: &Shell| c.name == name)
            {
                choices.push(Shell {
                    name: name.to_string(),
                    path,
                });
            }
        }
    }
    choices
}
fn command(shell: &Shell, folder: &Path, action: Option<&str>) -> CommandBuilder {
    let mut command = CommandBuilder::new(&shell.path);
    // Keep shell preferences but never propagate desktop configuration or sign-in material.
    let private: Vec<_> = command
        .iter_full_env_as_str()
        .map(|(k, _)| k.to_owned())
        .filter(|k| k.to_ascii_uppercase().starts_with("UULI_") || k.starts_with("VITE_UULI_"))
        .collect();
    for key in private {
        command.env_remove(key);
    }
    command.cwd(folder);
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command.env("PWD", folder);
    if let Some(task) = action {
        #[cfg(unix)]
        command.args(["-lc", task]);
        #[cfg(windows)]
        command.args(["-NoLogo", "-NoProfile", "-Command", task]);
        return command;
    }
    #[cfg(unix)]
    command.arg(if cfg!(test) { "-i" } else { "-l" });
    #[cfg(windows)]
    match shell.name.as_str() {
        "Git Bash" => {
            command.env("CHERE_INVOKING", "1");
            command.args(["--login", "-i"]);
        }
        "WSL" => {
            command.arg("--cd");
            command.arg(folder);
        }
        _ => {
            command.arg("-NoLogo");
            if cfg!(test) {
                // Test sessions must not write command history or source a user profile.
                command.args([
                    "-NoProfile",
                    "-NoExit",
                    "-Command",
                    "Remove-Module PSReadLine -ErrorAction SilentlyContinue",
                ]);
            }
        }
    }
    command
}

fn dimensions(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 1000),
        rows: rows.clamp(1, 500),
        pixel_width: 0,
        pixel_height: 0,
    }
}
type Process = Box<dyn Child + Send + Sync>;
// Reserve a chat across native spawn and release on exit, including failed
// spawns. A second window or paired phone cannot switch the host underneath it.
struct Lease {
    chat: String,
    id: String,
    binding: Option<String>,
}
impl Lease {
    fn acquire(scope: &Scope) -> Result<Option<Self>> {
        if PORT.load(std::sync::atomic::Ordering::Acquire) == 0 {
            if cfg!(test) {
                return Ok(None);
            }
            return Err(DENIED);
        }
        let lease = Self {
            chat: scope.chat.clone(),
            id: server::new_key().map_err(|_| FAILED)?,
            binding: scope.remote.as_ref().map(|r| r.binding.clone()),
        };
        if lease.notify(true) {
            Ok(Some(lease))
        } else {
            Err(DENIED)
        }
    }
    fn notify(&self, opening: bool) -> bool {
        let port = PORT.load(std::sync::atomic::Ordering::Acquire);
        let Some(key) = server::key() else {
            return false;
        };
        let body=serde_json::json!({"id":self.id,"chat":self.chat,"binding":self.binding,"opening":opening}).to_string();
        let head=format!("POST /api/runtime HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nCookie: uuli_key_{port}={key}\r\nX-Uuli-Shell: {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len());
        matches!(server::request(port, head), Some((200, _)))
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if !STOPPING.load(std::sync::atomic::Ordering::Acquire) {
            let _ = self.notify(false);
        }
    }
}

struct Session {
    lease: Mutex<Option<Lease>>,
    last_contact: Mutex<std::time::Instant>,
    scope: Scope,
    info: Mutex<Tab>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    input: Mutex<Box<dyn Write + Send>>,
    child: Mutex<Option<Process>>,
    output: Arc<(Mutex<History>, Condvar)>,
    #[cfg(windows)]
    job: Mutex<Option<server::Job>>,
}

impl Session {
    fn spawn(mut scope: Scope, shell: Shell, size: PtySize) -> Result<Arc<Self>> {
        if let Some(remote) = &mut scope.remote {
            if scope.phone_start.is_some()
                || scope.launch.is_some()
                || !remote.open
                || !remote.program.is_absolute()
                || remote.args.is_empty()
            {
                return Err(DENIED);
            }
            remote.open = false;
        }
        let lease = Lease::acquire(&scope)?;
        let id = server::new_key().map_err(|_| FAILED)?;
        // Only the signed create ticket carries a command. Attach, input and
        // close remain scoped to the same project and worktree as other tabs.
        let launch = scope.launch.take();
        #[cfg(windows)]
        if launch.is_some() && !matches!(shell.name.as_str(), "Windows PowerShell" | "PowerShell 7")
        {
            return Err(DENIED);
        }
        let folder = launch
            .as_ref()
            .map_or(&scope.worktree_path, |task| &task.cwd);
        if !folder.starts_with(&scope.worktree_path) {
            return Err(DENIED);
        }
        // Recheck the resolved path here too. Never start in a redirected parent
        // or follow a checkout link swapped in after the core granted access.
        let canonical = folder.canonicalize().map_err(|_| DENIED)?;
        #[cfg(windows)]
        let canonical = {
            let s = canonical.to_str().ok_or(DENIED)?;
            PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(s))
        };
        if canonical != *folder || !folder.is_dir() {
            return Err(DENIED);
        }
        let pair = native_pty_system().openpty(size).map_err(|_| FAILED)?;
        let mut read = pair.master.try_clone_reader().map_err(|_| FAILED)?;
        let input = pair.master.take_writer().map_err(|_| FAILED)?;
        #[cfg(windows)]
        let input = {
            // portable-pty 0.9 requests PSEUDOCONSOLE_INHERIT_CURSOR. ConPTY
            // blocks startup on ESC[6n. Each new pane starts at row 1, column 1.
            // Supply that one fixed reply before spawning the shell. Never turn
            // later terminal output or scrollback into input.
            let mut input = input;
            input.write_all(b"\x1b[1;1R").map_err(|_| FAILED)?;
            input
        };
        let mut child = pair
            .slave
            .spawn_command(match &scope.remote {
                Some(remote) => remote.command(),
                None => command(&shell, folder, launch.as_ref().map(|t| t.command.as_str())),
            })
            .map_err(|_| FAILED)?;
        drop(pair.slave);
        let Some(pid) = child.process_id() else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(FAILED);
        };
        #[cfg(windows)]
        let Some(job) = child.as_raw_handle().and_then(server::terminal_job) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(FAILED);
        };
        let output = Arc::new((Mutex::new(History::default()), Condvar::new()));
        let tab = Arc::new(Self {
            lease: Mutex::new(lease),
            info: Mutex::new(Tab {
                pty_id: id,
                project_id: scope.project_id.clone(),
                worktree_path: scope
                    .remote
                    .as_ref()
                    .map(|r| PathBuf::from(&r.folder))
                    .unwrap_or_else(|| scope.worktree_path.clone()),
                title: launch.map_or(shell.name, |task| task.name),
                pid,
                cols: size.cols,
                rows: size.rows,
                alive: true,
                exit_code: None,
            }),
            scope,
            last_contact: Mutex::new(std::time::Instant::now()),
            master: Mutex::new(Some(pair.master)),
            input: Mutex::new(input),
            child: Mutex::new(Some(child)),
            output: output.clone(),
            #[cfg(windows)]
            job: Mutex::new(Some(job)),
        });
        thread::spawn(move || {
            let mut buf = [0; 16384];
            loop {
                match read.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        lock(&output.0).push(&buf[..n]);
                        output.1.notify_all();
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            lock(&output.0).eof = true;
            output.1.notify_all();
        });
        let monitor = Arc::downgrade(&tab);
        thread::spawn(move || {
            while let Some(session) = monitor.upgrade() {
                if session.scope.phone_start.is_some()
                    && lock(&session.last_contact).elapsed() >= Duration::from_secs(90)
                {
                    session.reap(true);
                    lock(&TABS).retain(|tab| !Arc::ptr_eq(tab, &session));
                    break;
                }
                if session.reap(false) && session.scope.phone_start.is_none() {
                    break;
                }
                drop(session);
                thread::sleep(Duration::from_millis(120));
            }
        });
        Ok(tab)
    }
    fn reap(&self, stop: bool) -> bool {
        let mut slot = lock(&self.child);
        let Some(child) = slot.as_mut() else {
            return true;
        };
        let exit = match child.try_wait() {
            Ok(Some(status)) => status.exit_code(),
            Ok(None) if !stop => return false,
            _ => {
                #[cfg(unix)]
                if let Some(pid) = child.process_id() {
                    terminate_session(pid as i32);
                }
                #[cfg(windows)]
                lock(&self.job).take();
                let _ = child.kill();
                child.wait().map_or(1, |s| s.exit_code())
            }
        };
        slot.take();
        #[cfg(windows)]
        lock(&self.job).take();
        lock(&self.master).take();
        let mut info = lock(&self.info);
        info.alive = false;
        info.exit_code = Some(exit);
        drop(info);
        lock(&self.lease).take();
        lock(&self.output.0).exit = Some(exit);
        self.output.1.notify_all();
        true
    }
    fn frame(&self, since: u64) -> Frame {
        let (m, cv) = self.output.as_ref();
        let buffer = lock(m);
        let (buffer, _) = cv
            .wait_timeout_while(buffer, Duration::from_millis(900), |b| {
                b.end == since && !(b.eof && b.exit.is_some())
            })
            .unwrap_or_else(|e| e.into_inner());
        buffer.frame(since)
    }
    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        let size = dimensions(cols, rows);
        let master = lock(&self.master);
        master
            .as_ref()
            .ok_or(CLOSED)?
            .resize(size)
            .map_err(|_| CLOSED)?;
        let mut info = lock(&self.info);
        info.cols = size.cols;
        info.rows = size.rows;
        Ok(())
    }
    fn input(&self, data: String) -> Result<()> {
        if data.len() > 64 * 1024 {
            return Err("Paste a smaller selection.");
        }
        let mut writer = lock(&self.input);
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|_| CLOSED)
    }
}

// A login shell can give each job a different process group. The whole terminal
// session has one SID, held by our unreaped child until after this function returns.
#[cfg(unix)]
fn terminate_session(pid: i32) {
    if pid <= 1 {
        return;
    }
    #[cfg(target_os = "macos")]
    let candidates = {
        let mut pids = vec![0i32; 65536];
        // SAFETY: The output buffer is writable for the given number of bytes.
        let n = unsafe {
            libc::proc_listallpids(
                pids.as_mut_ptr().cast(),
                (pids.len() * size_of::<i32>()) as i32,
            )
        };
        pids.truncate(n.max(0) as usize);
        pids
    };
    #[cfg(target_os = "linux")]
    let candidates = std::fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<i32>().ok());
    for other in candidates {
        // SAFETY: Only signal live members of the PTY's own session.
        unsafe {
            if other > 1 && other != pid && libc::getsid(other) == pid {
                libc::kill(other, libc::SIGKILL);
            }
        }
    }
    // SAFETY: portable-pty makes the child a session leader before exec.
    unsafe {
        if libc::getsid(pid) == pid {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
}

static TABS: Mutex<Vec<Arc<Session>>> = Mutex::new(Vec::new());
// Always lock TABS first. A pending start reserves capacity and its phone token.
static STARTING: Mutex<Vec<Option<String>>> = Mutex::new(Vec::new());
static STOPPING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
// Serialize installer handoff with pty_create. A pending signed grant cannot
// launch another terminal between the confirmation and installer restart.
static RESTARTING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn reserve_restart() -> bool {
    let tabs = lock(&TABS);
    if !lock(&STARTING).is_empty() || tabs.iter().any(|s| lock(&s.info).alive) {
        return false;
    }
    RESTARTING.store(true, std::sync::atomic::Ordering::Release);
    true
}
pub fn cancel_restart() {
    RESTARTING.store(false, std::sync::atomic::Ordering::Release);
}
pub fn active_count() -> usize {
    lock(&TABS)
        .iter()
        .filter(|tab| lock(&tab.info).alive)
        .count()
}
// A close-only reference for this version. Keep PTY handles, paths, grants
// and output inside their ordinary chat-scoped interface.
fn restart_key(version: &str, id: &str) -> String {
    use sha2::Digest;
    STANDARD.encode(Sha256::digest(format!("restart:{version}:{id}")))
}

pub fn restart_tabs(version: &str) -> Vec<serde_json::Value> {
    let tabs = lock(&TABS);
    tabs.iter()
        .enumerate()
        .filter_map(|(index, tab)| {
            let info = lock(&tab.info);
            let kind = if tab.scope.remote.is_some() {
                "remote"
            } else if tab.scope.phone_start.is_some() {
                "phone"
            } else {
                "terminal"
            };
            info.alive.then(|| {
                serde_json::json!({
                    "key": restart_key(version, &info.pty_id),
                    "chat": tab.scope.chat,
                    "number": tab_number(&tabs,index),
                    "kind": kind
                })
            })
        })
        .collect()
}

pub fn end_for_restart(version: &str, keys: &[String]) {
    let tabs = lock(&TABS).clone();
    for tab in tabs {
        let key = restart_key(version, &lock(&tab.info).pty_id);
        if keys.contains(&key) {
            end_tab(tab);
        }
    }
}

// Ask Core about this snapshot only. A failed poll never ends a terminal.
pub fn check_owners() {
    let tabs = lock(&TABS).clone();
    if tabs.is_empty() {
        return;
    }
    let Some(key) = server::key() else {
        return;
    };
    let port = PORT.load(std::sync::atomic::Ordering::Acquire);
    let owners: Vec<_> = tabs.iter().map(|s| &s.scope.chat).collect();
    let body = serde_json::json!({"terminalOwners":owners}).to_string();
    let request=format!("POST /api/runtime HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nCookie: uuli_key_{port}={key}\r\nX-Uuli-Shell: {key}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len());
    if let Some((200, reply)) = server::request(port, request) {
        if let Ok(closed) = serde_json::from_str::<Vec<bool>>(&reply) {
            reap_closed_chats(tabs, closed);
        }
    }
}

fn reap_closed_chats(tabs: Vec<Arc<Session>>, closed: Vec<bool>) {
    if tabs.len() != closed.len() {
        return;
    }
    for (tab, stop) in tabs.into_iter().zip(closed) {
        if stop {
            end_tab(tab);
        }
    }
}

// Keep exited scrollback until a new tab needs the slot.
fn make_room(tabs: &mut Vec<Arc<Session>>, pending: usize) {
    if tabs.len() + pending >= LIMIT {
        if let Some(i) = tabs.iter().position(|t| !lock(&t.info).alive) {
            tabs.remove(i);
        }
    }
}

pub fn reconcile() {
    let tabs = lock(&TABS).clone();
    for tab in tabs {
        tab.reap(false);
    }
}

pub fn shutdown() {
    STOPPING.store(true, std::sync::atomic::Ordering::SeqCst);
    let tabs = std::mem::take(&mut *lock(&TABS));
    for tab in tabs {
        tab.reap(true);
    }
}

fn find(scope: &Scope, id: &str) -> Result<Arc<Session>> {
    let session = lock(&TABS)
        .iter()
        .find(|s| s.scope == *scope && lock(&s.info).pty_id == id)
        .cloned()
        .ok_or(CLOSED)?;
    if scope.phone_start.is_some() {
        *lock(&session.last_contact) = std::time::Instant::now();
    }
    Ok(session)
}
// Outside the owning chat the sidebar only needs one chat ID per live tab.
// Never return command lines, paths, PIDs, grants or terminal data here.
#[derive(Serialize)]
pub struct Activity {
    chat: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<Detail>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Detail {
    pty_id: String,
    title: String,
    number: usize,
    remote: bool,
    phone_start: Option<String>,
}

// Match the drawer, including tabs retained for their exit output.
fn tab_number(tabs: &[Arc<Session>], index: usize) -> usize {
    1 + tabs[..index]
        .iter()
        .filter(|other| other.scope == tabs[index].scope)
        .count()
}

fn activity(tabs: &[Arc<Session>], path: &str) -> Vec<Activity> {
    tabs.iter()
        .enumerate()
        .filter_map(|(index, tab)| {
            let info = lock(&tab.info);
            if !info.alive {
                return None;
            }
            let chat = tab.scope.chat.clone();
            let detail = (path == format!("/chats/{chat}")).then(|| Detail {
                pty_id: info.pty_id.clone(),
                title: info.title.clone(),
                number: tab_number(tabs, index),
                remote: tab.scope.remote.is_some(),
                phone_start: tab.scope.phone_start.clone(),
            });
            Some(Activity { chat, detail })
        })
        .collect()
}

#[tauri::command]
pub async fn pty_activity(window: WebviewWindow) -> Result<Vec<Activity>> {
    let url = dashboard(&window)?;
    blocking(move || Ok(activity(&lock(&TABS), url.path()))).await
}

// A checkout can disappear while its shell is still alive. A fresh end-only
// ticket names a unique tab in this launch, never a PID or a new checkout.
// It cannot attach, read, start or type, and cannot control a phone session.
#[derive(Deserialize)]
struct EndTicket {
    chat: String,
    tab: String,
    expires: u64,
}

fn end_target(
    tabs: &[Arc<Session>],
    grant: &Grant,
    key: &str,
    now: u64,
    path: &str,
) -> Result<Arc<Session>> {
    grant.authenticate(key, b"uuli-terminal-end-v1\0")?;
    let ticket: EndTicket = serde_json::from_str(&grant.payload).map_err(|_| DENIED)?;
    if ticket.expires <= now
        || ticket.expires > now + 65_000
        || path != format!("/chats/{}", ticket.chat)
    {
        return Err(DENIED);
    }
    tabs.iter()
        .find(|s| {
            s.scope.chat == ticket.chat && s.scope.phone_start.is_none() && {
                let info = lock(&s.info);
                info.pty_id == ticket.tab && info.alive
            }
        })
        .cloned()
        .ok_or(CLOSED)
}

#[tauri::command]
pub async fn pty_end(window: WebviewWindow, grant: Grant) -> Result<()> {
    let url = dashboard(&window)?;
    let session = end_target(
        &lock(&TABS),
        &grant,
        server::key().ok_or(DENIED)?,
        now_ms()?,
        url.path(),
    )?;
    close_tab(session).await
}

#[derive(Serialize)]
pub struct Listing {
    tabs: Vec<Tab>,
    shells: Vec<String>,
}

#[tauri::command]
pub async fn pty_list(window: WebviewWindow, grant: Grant) -> Result<Listing> {
    let scope = grant.scope(&window)?;
    Ok(Listing {
        tabs: lock(&TABS)
            .iter()
            .filter(|s| s.scope == scope)
            .map(|s| {
                if scope.phone_start.is_some() {
                    *lock(&s.last_contact) = std::time::Instant::now();
                }
                lock(&s.info).clone()
            })
            .collect(),
        shells: match &scope.remote {
            Some(r) => vec![r.shell().name],
            None => shells().into_iter().map(|s| s.name).collect(),
        },
    })
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| FAILED)?
}

#[tauri::command]
pub async fn pty_create(
    window: WebviewWindow,
    grant: Grant,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<Tab> {
    let scope = grant.for_launch(&window)?;
    blocking(move || {
        if scope.phone_start.is_some() && shell.is_some() {
            return Err(DENIED);
        }
        let shell = match &scope.remote {
            Some(r) => vec![r.shell()],
            None => shells(),
        }
        .into_iter()
        .find(|s| shell.as_ref().is_none_or(|name| *name == s.name))
        .ok_or(FAILED)?;
        let phone = scope.phone_start.clone();
        launch_tab(phone, || {
            Session::spawn(scope, shell, dimensions(cols, rows))
        })
    })
    .await
}

fn launch_tab(phone: Option<String>, spawn: impl FnOnce() -> Result<Arc<Session>>) -> Result<Tab> {
    let stopping = || {
        RESTARTING.load(std::sync::atomic::Ordering::Acquire)
            || STOPPING.load(std::sync::atomic::Ordering::SeqCst)
    };
    {
        let mut tabs = lock(&TABS);
        let mut pending = lock(&STARTING);
        if stopping() {
            return Err(CLOSED);
        }
        if phone.is_some()
            && (pending.contains(&phone) || tabs.iter().any(|t| t.scope.phone_start == phone))
        {
            return Err(DENIED);
        }
        make_room(&mut tabs, pending.len());
        if tabs.len() + pending.len() >= LIMIT {
            return Err("Close a terminal tab before opening another.");
        }
        pending.push(phone.clone());
    }
    let started = spawn();
    let mut tabs = lock(&TABS);
    {
        let mut pending = lock(&STARTING);
        if let Some(index) = pending.iter().position(|p| p == &phone) {
            pending.swap_remove(index);
        }
    }
    let session = started?;
    if stopping() || tabs.len() >= LIMIT {
        drop(tabs);
        session.reap(true);
        return Err(CLOSED);
    }
    let tab = lock(&session.info).clone();
    tabs.push(session);
    Ok(tab)
}

#[tauri::command]
pub async fn pty_attach(
    window: WebviewWindow,
    grant: Grant,
    pty_id: String,
    since: u64,
) -> Result<Frame> {
    let session = find(&grant.scope(&window)?, &pty_id)?;
    blocking(move || Ok(session.frame(since))).await
}

#[tauri::command]
pub async fn pty_resize(
    window: WebviewWindow,
    grant: Grant,
    pty_id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    let session = find(&grant.scope(&window)?, &pty_id)?;
    blocking(move || session.resize(cols, rows)).await
}
#[tauri::command]
pub async fn pty_write(
    window: WebviewWindow,
    grant: Grant,
    pty_id: String,
    data: String,
) -> Result<()> {
    let session = find(&grant.scope(&window)?, &pty_id)?;
    blocking(move || session.input(data)).await
}
#[tauri::command]
pub async fn pty_close(window: WebviewWindow, grant: Grant, pty_id: String) -> Result<()> {
    let mut scope = grant.window_scope(&window, true)?;
    if let Some(remote) = &mut scope.remote {
        remote.open = false;
    }
    close_tab(find(&scope, &pty_id)?).await
}

fn end_tab(session: Arc<Session>) {
    session.reap(true);
    lock(&TABS).retain(|tab| !Arc::ptr_eq(tab, &session));
}

async fn close_tab(session: Arc<Session>) -> Result<()> {
    blocking(move || {
        end_tab(session);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[cfg(windows)]
    #[test]
    fn remote_pty_preserves_the_windows_openssh_system_folder() {
        let remote = Remote {
            binding: "fixture".into(),
            alias: "example".into(),
            program: "ssh.exe".into(),
            args: vec![],
            folder: "~/demo".into(),
            open: true,
        };
        let program_data = std::env::var_os("ProgramData").expect("Windows system data");
        let cmd = remote.command();
        assert_eq!(cmd.get_env("ProgramData"), Some(program_data.as_os_str()));
        assert!(cmd.get_env("CARGO_MANIFEST_DIR").is_none());
    }

    fn sample(path: &Path) -> Scope {
        #[cfg(windows)]
        let path = Path::new(
            path.to_str()
                .unwrap()
                .strip_prefix(r"\\?\")
                .unwrap_or(path.to_str().unwrap()),
        );
        Scope {
            phone_start: None,
            chat: "test".into(),
            remote: None,
            session: "one".into(),
            project_id: "sample".into(),
            worktree_path: path.into(),
            identity: "folder-v1".into(),
            launch: None,
        }
    }
    #[test]
    fn only_the_signed_chat_and_checkout_can_use_a_fresh_grant() {
        let tmp = tempfile::tempdir().unwrap();
        let payload = serde_json::json!({"expires":53000,"scope":{
            "chat":"test","session":"one","projectId":"sample",
            "worktreePath":tmp.path(),"identity":"folder-v1"
        }})
        .to_string();
        let key = server::new_key().unwrap();
        let other = server::new_key().unwrap();
        let mut signer = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
        signer.update(b"uuli-terminal-v1\0");
        signer.update(payload.as_bytes());
        let mut ticket = Grant {
            payload,
            signature: STANDARD.encode(signer.finalize().into_bytes()),
        };
        assert_eq!(
            ticket.verify(&key, 500, "/chats/test", false).unwrap(),
            sample(tmp.path())
        );
        assert!(ticket.verify(&key, 53000, "/chats/test", false).is_err());
        assert!(ticket.verify(&other, 500, "/chats/test", false).is_err());
        assert!(ticket.verify(&key, 500, "/chats/other", false).is_err());
        ticket.payload = ticket.payload.replace("sample", "other");
        assert!(ticket.verify(&key, 500, "/chats/test", false).is_err());
    }
    #[test]
    fn only_a_dedicated_grant_follows_navigation_or_allows_late_cleanup() {
        let tmp = tempfile::tempdir().unwrap();
        let key = server::new_key().unwrap();
        let signed = |start: Option<&str>| {
            let payload = serde_json::json!({"expires":30000,"scope":{
                "phoneStart":start,"chat":"test","session":"one","projectId":"sample",
                "worktreePath":tmp.path(),"identity":"folder-v1"
            }})
            .to_string();
            let mut signer = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
            signer.update(b"uuli-terminal-v1\0");
            signer.update(payload.as_bytes());
            Grant {
                payload,
                signature: STANDARD.encode(signer.finalize().into_bytes()),
            }
        };
        let first = signed(Some("ed2cf212-2bb8-4b30-b6a1-64d6c309a5e7"));
        let other = signed(Some("ed2cf212-2bb8-4b30-b6a1-64d6c309a5e8"));
        let scope = first.verify(&key, 500, "/home", false).unwrap();
        assert_ne!(scope, sample(tmp.path()));
        assert_ne!(scope, other.verify(&key, 500, "/home", false).unwrap());
        assert!(first.verify(&key, 30001, "/home", false).is_err());
        assert_eq!(scope, first.verify(&key, 30001, "/home", true).unwrap());
        assert!(signed(None)
            .verify(&key, 30001, "/chats/test", true)
            .is_err());
        assert!(signed(Some("")).verify(&key, 500, "/home", false).is_err());
    }

    #[test]
    fn overflow_replays_a_bounded_suffix_in_order() {
        let mut h = History::default();
        h.push(&vec![1; HISTORY]);
        h.push(&[2, 3, 4]);
        assert_eq!(h.bytes.len(), HISTORY);
        let first = h.frame(0);
        assert!(first.reset);
        assert_eq!(first.next, 3 + CHUNK as u64);
        let last = h.frame(HISTORY as u64);
        assert_eq!(last.data, STANDARD.encode([2, 3, 4]));
        assert!(!last.reset);
        assert_eq!(h.frame(last.next).data, "");
    }

    #[test]
    fn spawn_does_not_block_activity() {
        let src = include_str!("pty.rs")
            .split("#[cfg(test)]\nmod tests")
            .next()
            .unwrap();
        let create = src
            .split_once("pub async fn pty_create")
            .unwrap()
            .1
            .split_once("pub async fn pty_attach")
            .unwrap()
            .0;
        assert!(!create
            .split_once("Session::spawn")
            .unwrap()
            .0
            .contains("let mut tabs = lock(&TABS);"));
        assert!(src.contains("pub async fn pty_activity"));
        let _serial = lock(&TAB_TEST);
        let phone = Some("fixture".to_string());
        let result = launch_tab(phone.clone(), || {
            assert!(TABS.try_lock().is_ok());
            assert_eq!(active_count(), 0);
            assert!(!reserve_restart());
            assert!(launch_tab(phone.clone(), || panic!("duplicate start")).is_err());
            lock(&STARTING).extend(vec![None; LIMIT - 1]);
            assert!(launch_tab(None, || panic!("over capacity")).is_err());
            lock(&STARTING).truncate(1);
            Err(FAILED)
        });
        assert!(result.is_err());
        assert!(lock(&STARTING).is_empty());
        let tmp = tempfile::tempdir().unwrap();
        let scope = sample(&tmp.path().canonicalize().unwrap());
        let tab = Session::spawn(scope, interactive(), dimensions(80, 20)).unwrap();
        let raced = launch_tab(None, || {
            RESTARTING.store(true, std::sync::atomic::Ordering::Release);
            Ok(tab.clone())
        });
        cancel_restart();
        assert!(raced.is_err());
        assert!(!lock(&tab.info).alive);
    }

    #[test]
    fn exited_tabs_free_capacity_and_closed_chats_are_reaped() {
        let _serial = lock(&TAB_TEST);
        let tmp = tempfile::tempdir().unwrap();
        let mut scope = sample(&tmp.path().canonicalize().unwrap());
        scope.chat = "closing".into();
        let spawn = || Session::spawn(scope.clone(), interactive(), dimensions(80, 20)).unwrap();
        let dead = spawn();
        dead.reap(true);
        lock(&TABS).extend(vec![dead; LIMIT]);
        let live = spawn();
        let other = spawn();
        launch_tab(None, || {
            launch_tab(None, || Ok(other.clone()))?;
            Ok(live.clone())
        })
        .unwrap();
        assert_eq!(lock(&TABS).len(), LIMIT);
        assert_eq!(active_count(), 2);
        let snapshot = lock(&TABS).clone();
        reap_closed_chats(snapshot, vec![true; LIMIT]);
        assert_eq!(active_count(), 0);
        assert!(!lock(&live.info).alive && !lock(&other.info).alive);
        assert!(!lock(&TABS).iter().any(|s| s.scope.chat == "closing"));
    }

    fn interactive() -> Shell {
        #[cfg(unix)]
        return Shell {
            name: "sh".into(),
            path: "/bin/sh".into(),
        };
        #[cfg(windows)]
        return shells()
            .into_iter()
            .find(|s| s.name == "Windows PowerShell")
            .expect("PowerShell");
    }
    #[test]
    fn signed_action_runs_in_a_named_tab_and_reattaches_to_its_project() {
        let tmp = tempfile::tempdir().unwrap();
        let base = sample(&tmp.path().canonicalize().unwrap());
        let mut scope = base.clone();
        scope.launch = Some(Launch {
            name: "Tests".into(),
            cwd: base.worktree_path.clone(),
            command: "echo project-action-ok".into(),
        });
        let tab = Session::spawn(scope, interactive(), dimensions(80, 24)).unwrap();
        assert_eq!(tab.scope, base);
        assert_eq!(lock(&tab.info).title, "Tests");
        await_text(&tab, "project-action-ok");
        tab.reap(true);
    }

    fn await_text(tab: &Session, token: &str) {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut data = Vec::new();
        let mut since = 0;
        while Instant::now() < deadline {
            let f = tab.frame(since);
            since = f.next;
            data.extend(STANDARD.decode(f.data).unwrap());
            if String::from_utf8_lossy(&data).contains(token) {
                return;
            }
            if f.exit_code.is_some() {
                break;
            }
        }
        tab.reap(true);
        panic!("shell output did not contain the expected response");
    }
    #[test]
    fn activity_is_live_only_and_cleanup_is_exact_and_end_only() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap();
        let spawn = || Session::spawn(sample(&path), interactive(), dimensions(80, 20)).unwrap();
        let first = spawn();
        let second = spawn();
        let tabs = [first.clone(), second.clone()];
        let counts = activity(&tabs, "/chats/other");
        assert_eq!(
            serde_json::to_value(counts).unwrap(),
            serde_json::json!([{"chat":"test"},{"chat":"test"}])
        );
        let key = server::new_key().unwrap();
        let signed = |id: &str, chat: &str| {
            let payload = serde_json::json!({"chat":chat,"tab":id,"expires":30000}).to_string();
            let mut signer = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
            signer.update(b"uuli-terminal-end-v1\0");
            signer.update(payload.as_bytes());
            Grant {
                payload,
                signature: STANDARD.encode(signer.finalize().into_bytes()),
            }
        };
        let id = lock(&first.info).pty_id.clone();
        let grant = signed(&id, "test");
        let route = "/chats/test";
        assert!(grant.verify(&key, 500, route, true).is_err());
        assert!(end_target(&tabs, &grant, &key, 500, "/chats/other").is_err());
        assert!(end_target(&tabs, &grant, &key, 30000, route).is_err());
        let other_key = server::new_key().unwrap();
        assert!(end_target(&tabs, &grant, &other_key, 500, route).is_err());
        assert!(end_target(&tabs, &signed(&id, "other"), &key, 500, "/chats/other").is_err());
        assert!(end_target(&tabs, &signed("no such tab", "test"), &key, 500, route).is_err());
        let target = end_target(&tabs, &grant, &key, 500, route).unwrap();
        assert!(Arc::ptr_eq(&target, &first));
        assert!(target.reap(true));
        assert!(end_target(&tabs, &grant, &key, 500, route).is_err());
        let live = activity(&tabs, route);
        assert_eq!(live.len(), 1);
        let detail = live[0].detail.as_ref().unwrap();
        assert_eq!(detail.number, 2);
        assert_eq!(detail.pty_id, lock(&second.info).pty_id);
        assert!(second.reap(true));
        assert!(activity(&tabs, route).is_empty());
    }

    #[test]
    fn tab_echo_resize_reattach_and_close() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap();
        let tab = Session::spawn(sample(&path), interactive(), dimensions(80, 20)).unwrap();
        tab.resize(93, 27).unwrap();
        assert_eq!(lock(&tab.info).rows, 27);
        #[cfg(unix)]
        let write = "printf 'replay%s\\n' '-tested'; stty size; touch terminal-result\r";
        #[cfg(windows)]
        let write = "Set-Content terminal-result ok; Write-Host ('replay'+'-tested')\r";
        #[cfg(windows)]
        await_text(&tab, "PS ");
        tab.input(write.into()).unwrap();
        await_text(&tab, "replay-tested");
        #[cfg(unix)]
        await_text(&tab, "27 93");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !path.join("terminal-result").exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(path.join("terminal-result").exists());
        let initial = STANDARD.decode(tab.frame(0).data).unwrap();
        assert!(STANDARD
            .decode(tab.frame(0).data)
            .unwrap()
            .starts_with(&initial));
        assert!(tab.reap(true));
        assert!(!lock(&tab.info).alive);
        assert!(lock(&tab.child).is_none());
    }
    #[cfg(unix)]
    #[test]
    fn closing_a_tab_ends_its_background_job() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().canonicalize().unwrap();
        let tab = Session::spawn(sample(&path), interactive(), dimensions(80, 20)).unwrap();
        tab.input("sleep 30 & echo $! > job-pid; printf 'ready%s\\n' '-checked'\r".into())
            .unwrap();
        await_text(&tab, "ready-checked");
        let pid: i32 = std::fs::read_to_string(path.join("job-pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // SAFETY: getsid reads the test process's session, without modifying it.
        assert_eq!(unsafe { libc::getsid(pid) }, lock(&tab.info).pid as i32);
        tab.reap(true);
        let until = Instant::now() + Duration::from_secs(4);
        // SAFETY: signal zero only checks the lifetime of our child process.
        while unsafe { libc::kill(pid, 0) } == 0 && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        // SAFETY: signal zero again, after waiting for the OS to reap the process.
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
    }
    static TAB_TEST: Mutex<()> = Mutex::new(());
    #[test]
    fn restart_ends_only_the_reviewed_tab_for_that_package() {
        let _serial = lock(&TAB_TEST);
        let tmp = tempfile::tempdir().unwrap();
        let scope = sample(&tmp.path().canonicalize().unwrap());
        let spawn = || Session::spawn(scope.clone(), interactive(), dimensions(80, 20)).unwrap();
        let first = spawn();
        lock(&TABS).push(first.clone());
        let keys = vec![restart_key("1.2.3", &lock(&first.info).pty_id)];
        let rows = restart_tabs("1.2.3");
        let row = rows.iter().find(|r| r["key"] == keys[0]).unwrap();
        assert_eq!(row.as_object().unwrap().len(), 4);
        assert_eq!(row["number"], 1);
        assert_eq!(row["chat"], "test");
        let later = spawn();
        lock(&TABS).push(later.clone());
        end_for_restart("1.2.4", &keys);
        assert!(lock(&first.info).alive);
        end_for_restart("1.2.3", &keys);
        assert!(!lock(&first.info).alive);
        assert!(lock(&later.info).alive);
        end_tab(later);
    }

    #[test]
    fn natural_exit_is_retained_after_disconnect() {
        let tmp = tempfile::tempdir().unwrap();
        let tab = Session::spawn(
            sample(&tmp.path().canonicalize().unwrap()),
            interactive(),
            dimensions(80, 20),
        )
        .unwrap();
        #[cfg(windows)]
        await_text(&tab, "PS ");
        tab.input("exit 7\r".into()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while lock(&tab.info).alive && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        tab.reap(true);
        assert_eq!(lock(&tab.info).exit_code, Some(7));
    }
}
