//! Daily Dev only. A headless copy owns the normal supervisor, its stdin pipe
//! and its log reader. The window owns a connection, never a saved PID or key.
use crate::{
    env,
    server::{self, Server},
    startup::Issue,
};
use std::{
    fs::{self, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    os::unix::{
        fs::OpenOptionsExt,
        io::AsRawFd,
        net::{UnixListener, UnixStream},
        process::CommandExt,
    },
    path::Path,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

pub const FLAG: &str = "--daily-dev-runtime";
const PORT: u16 = 4610;
const SOCKET: &str = "runtime.sock";
const IDLE: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_millis(200);
const BUSY: (Issue, &str) = (Issue::Busy, "Dev could not verify the running workspace. Close other Dev builds and check port 4610. No work was replaced.");
const LOST: (Issue, &str) = (
    Issue::Launch,
    "The Dev workspace stopped responding. Reopen Dev to check your work.",
);

fn trusted(stream: &UnixStream) -> bool {
    extern "C" {
        fn uuli_runtime_peer(fd: libc::c_int) -> libc::c_int;
    }
    // SAFETY: the borrowed stream owns this open descriptor throughout the call.
    unsafe { uuli_runtime_peer(stream.as_raw_fd()) == 1 }
}

fn launch() -> io::Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    server::clean_env(&mut cmd);
    env::supervisor_env(&mut cmd);
    let mut child = cmd
        .arg(FLAG)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn attach(home: &Path, ready: impl Fn()) -> Result<(), (Issue, &'static str)> {
    let path = home.join(SOCKET);
    let start = Instant::now();
    let mut launched = false;
    let mut stream = loop {
        match UnixStream::connect(&path) {
            Ok(stream) if trusted(&stream) => break stream,
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {
                if !launched {
                    if server::port_taken(PORT) {
                        return Err(BUSY);
                    }
                    launch().map_err(|_| LOST)?;
                    launched = true;
                }
                if start.elapsed() >= Duration::from_secs(10) {
                    return Err(LOST);
                }
                thread::sleep(TICK);
            }
            _ => return Err(BUSY),
        }
    };
    stream
        .set_read_timeout(Some(Duration::from_secs(105)))
        .map_err(|_| LOST)?;
    let mut bytes = [0; 64];
    stream.read_exact(&mut bytes).map_err(|_| LOST)?;
    let key = std::str::from_utf8(&bytes).map_err(|_| BUSY)?;
    if !server::is_key(key) {
        return Err(BUSY);
    }
    server::set_key(key.to_owned());
    stream.set_read_timeout(None).map_err(|_| LOST)?;
    ready();
    // A new ready byte follows a supervised Node restart.
    while stream.read_exact(&mut [0]).is_ok() {
        ready();
    }
    Err(LOST)
}

fn presence(attached: bool) -> Option<bool> {
    let key = server::key()?;
    let state = if attached { "attached" } else { "detached" };
    let head = format!("POST /api/health?window={state} HTTP/1.0\r\nHost: 127.0.0.1:{PORT}\r\nCookie: uuli_key_{PORT}={key}\r\nX-Uuli-Shell: {key}\r\nContent-Length: 0\r\n\r\n");
    match server::request(PORT, head) {
        Some((200, s)) if s == "busy" => Some(true),
        Some((200, s)) if s == "idle" => Some(false),
        _ => None,
    }
}

fn connected(stream: &mut UnixStream) -> bool {
    matches!(stream.read(&mut [0]), Err(e) if e.kind() == ErrorKind::WouldBlock)
}

#[derive(Default)]
struct Idle {
    since: Option<Instant>,
}
impl Idle {
    // Never treat a missing response or a single quiet poll as permission to stop.
    fn expired(&mut self, now: Instant, busy: Option<bool>) -> bool {
        if busy != Some(false) {
            self.since = None;
            return false;
        }
        now.duration_since(*self.since.get_or_insert(now)) >= IDLE
    }
}

pub fn run() -> io::Result<()> {
    let home = env::home().join("Library/Application Support/Uuli Dev");
    server::private_dir(&home)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(home.join("runtime.lock"))?;
    lock.try_lock().map_err(io::Error::from)?;
    if server::port_taken(PORT) {
        return Err(io::Error::from(ErrorKind::AddrInUse));
    }
    let path = home.join(SOCKET);
    // Only the exclusive owner can retire a stale socket after a crash.
    if let Err(e) = fs::remove_file(&path) {
        if e.kind() != ErrorKind::NotFound {
            return Err(e);
        }
    }
    let listener = UnixListener::bind(&path)?;
    listener.set_nonblocking(true)?;
    let code = crate::dev_path("../../..").ok_or(ErrorKind::NotFound)?;
    let log = env::home().join("Library/Logs/Uuli Dev/core.log");
    let core = Server {
        dev: true,
        node: crate::node_binary().ok_or(ErrorKind::NotFound)?,
        resources: code.clone(),
        code,
        port: PORT,
        path: env::login_path(),
        home,
        log: log.clone(),
    };
    server::set_key(server::new_key().map_err(|_| ErrorKind::Other)?);
    server::on_quit_signal(server::stop);
    let (tx, rx) = mpsc::channel();
    let supervisor = thread::spawn(move || {
        core.supervise(|| {
            let _ = tx.send(());
        })
    });
    let mut client: Option<UnixStream> = None;

    let mut announced = None;
    let mut idle = Idle::default();
    let mut poll = Instant::now();
    while !supervisor.is_finished() {
        if rx.try_recv().is_ok() {
            announced = None;
            poll = Instant::now();
            if let Some(s) = &mut client {
                if s.write_all(&[1]).is_err() {
                    client = None;
                }
            }
        }
        if server::AVAILABLE.load(std::sync::atomic::Ordering::SeqCst) {
            if client.as_mut().is_some_and(|s| !connected(s)) {
                client = None;
            }
            if let Ok((mut stream, _)) = listener.accept() {
                if client.is_none()
                    && trusted(&stream)
                    && stream.set_nonblocking(true).is_ok()
                    && stream.write_all(server::key().unwrap().as_bytes()).is_ok()
                {
                    client = Some(stream);
                }
            }
            let attached = client.is_some();
            if (announced.is_some() && announced != Some(attached))
                || (announced != Some(true) && Instant::now() >= poll)
            {
                let busy = presence(attached);
                if busy.is_some() && announced != Some(attached) {
                    server::note(
                        &log,
                        if attached {
                            "Dev window connected"
                        } else {
                            "Dev window disconnected"
                        },
                    );
                    announced = Some(attached);
                }
                if busy.is_none() {
                    announced = None;
                }
                poll = Instant::now() + Duration::from_secs(3);
                if idle.expired(Instant::now(), if attached { Some(true) } else { busy }) {
                    server::note(&log, "Dev workspace idle, stopping");
                    server::stop();
                    break;
                }
            }
        }
        thread::sleep(TICK);
    }
    let _ = fs::remove_file(path);
    let _ = supervisor.join();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_continuous_confirmed_idle_expires() {
        let now = Instant::now();
        for reset in [None, Some(true)] {
            let mut clock = Idle::default();
            assert!(!clock.expired(now, Some(false)));
            assert!(!clock.expired(now + IDLE, reset));
            assert!(!clock.expired(now + IDLE * 2, Some(false)));
            assert!(clock.expired(now + IDLE * 3, Some(false)));
        }
    }
    #[test]
    fn another_program_cannot_attach_as_the_window() {
        let path = std::env::temp_dir().join(format!("dv-other{}.sock", std::process::id()));
        let listener = UnixListener::bind(&path).unwrap();
        let mut other = Command::new("/usr/bin/nc")
            .arg("-U")
            .arg(&path)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        listener.set_nonblocking(true).unwrap();
        let start = Instant::now();
        let accepted = loop {
            if let Ok((stream, _)) = listener.accept() {
                break !trusted(&stream);
            }
            if start.elapsed() > Duration::from_secs(3) {
                break false;
            }
            thread::sleep(Duration::from_millis(20));
        };
        let _ = other.kill();
        let _ = other.wait();
        fs::remove_file(path).unwrap();
        assert!(accepted);
    }
    #[test]
    fn both_ends_verify_the_peer_and_observe_disconnect() {
        let path = std::env::temp_dir().join(format!("dv{}.sock", std::process::id()));
        let listener = UnixListener::bind(&path).unwrap();
        let client = UnixStream::connect(&path).unwrap();
        let (mut worker, _) = listener.accept().unwrap();
        fs::remove_file(path).unwrap();
        assert!(trusted(&worker));
        assert!(trusted(&client));
        worker.set_nonblocking(true).unwrap();
        assert!(connected(&mut worker));
        drop(client);
        assert!(!connected(&mut worker));
    }
}
