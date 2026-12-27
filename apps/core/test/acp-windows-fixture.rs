// Build with rustc --edition=2021 acp-fixture.rs on Windows. Synthetic fixture only.
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Write},
    process::Command,
};
#[cfg(windows)]
fn pipes() -> io::Result<(fs::File, fs::File)> {
    use std::{ffi::c_void, os::windows::io::FromRawHandle, ptr::null_mut};
    #[link(name = "kernel32")]
    extern "system" {
        fn CreatePipe(
            read: *mut *mut c_void,
            write: *mut *mut c_void,
            security: *mut c_void,
            capacity: u32,
        ) -> i32;
    }
    let (mut r, mut w) = (null_mut(), null_mut());
    // SAFETY: If the call succeeds, ownership of both new anonymous handles
    // transfers to the Files. Command duplicates only the two child ends.
    unsafe {
        if CreatePipe(&mut r, &mut w, null_mut(), 0) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((fs::File::from_raw_handle(r), fs::File::from_raw_handle(w)))
    }
}
#[cfg(not(windows))]
fn pipes() -> io::Result<(fs::File, fs::File)> {
    unimplemented!()
}
fn line(r: &mut impl BufRead, expected: &str) -> String {
    let mut s = String::new();
    r.read_line(&mut s).unwrap();
    assert!(
        s.contains(expected),
        "Missing expected response: {}",
        expected
    );
    s
}
fn msg(id: u32, result: &str) {
    println!(r#"{{"jsonrpc":"2.0","id":{},"result":{}}}"#, id, result);
    io::stdout().flush().unwrap();
}
fn main() -> io::Result<()> {
    let marker = env::args().nth(1).unwrap();
    let stall = env::args().nth(2).as_deref() == Some("stall");
    for k in [
        "UULI_ACP_OWNER",
        "UULI_ACP_SHA256",
        "UULI_ACP_TOKEN",
        "FAKE_SECRET",
    ] {
        assert!(env::var_os(k).is_none());
    }
    assert!(fs::read(&marker).is_err());
    assert!(fs::write(&marker, b"changed").is_err());
    fs::write("canary", b"ok")?;
    let port: u16 = env::args().nth(3).unwrap().parse().unwrap();
    assert!(std::net::TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        std::time::Duration::from_secs(2)
    )
    .is_err());
    let mut input = io::stdin().lock();
    line(&mut input, "initialize");
    msg(1, r#"{"protocolVersion":1,"agentCapabilities":{}}"#);
    let session = line(&mut input, "session/new");
    let cwd = env::current_dir()?;
    let tool = cwd.join("uuli-acp-tools.exe");
    assert!(session.contains(&tool.to_string_lossy().replace('\\', "\\\\")));
    assert!(
        !session.contains("authorization")
            && !session.contains("Bearer")
            && !session.contains("http://")
    );
    let key = session
        .split(r#""--uuli-acp-tools",""#)
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap();
    assert!(key.len() == 36 && key.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
    let (stdin, mut out) = pipes()?;
    let (read, stdout) = pipes()?;
    let mut worker = Command::new(tool)
        .args(["--uuli-acp-tools", key])
        .stdin(stdin)
        .stdout(stdout)
        .spawn()?;
    fs::write(
        "fixture-pids",
        format!("{} {}", std::process::id(), worker.id()),
    )?;
    let mut responses = BufReader::new(read);
    for (id, method, params, expected) in [
        (
            1,
            "initialize",
            r#"{"protocolVersion":"2025-06-18"}"#,
            "capabilities",
        ),
        (2, "tools/list", "{}", "echo"),
        (3, "resources/list", "{}", "error"),
        (
            5,
            "tools/call",
            r#"{"name":"not_permitted","arguments":{}}"#,
            "error",
        ),
        (
            4,
            "tools/call",
            r#"{"name":"echo","arguments":{"value":"success"}}"#,
            "success",
        ),
    ] {
        writeln!(
            out,
            r#"{{"jsonrpc":"2.0","id":{id},"method":"{method}","params":{params}}}"#
        )?;
        out.flush()?;
        line(&mut responses, expected);
        if id == 2 {
            msg(2, r#"{"sessionId":"s"}"#);
            line(&mut input, "session/prompt");
        }
    }
    if stall {
        std::thread::sleep(std::time::Duration::from_secs(90));
        return Err(io::Error::other("expected forced teardown"));
    }
    msg(3, r#"{"stopReason":"end_turn"}"#);
    line(&mut input, "session/close");
    drop(out);
    let _ = worker.kill();
    let _ = worker.wait();
    Ok(())
}
