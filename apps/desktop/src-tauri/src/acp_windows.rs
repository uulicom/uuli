//! A reviewed standalone agent gets a throwaway AppContainer and its own MCP
//! transport. No host profile, credential grants, worktree or localhost server.
use super::{argument_line, check, claude, spawn, wide};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle},
        process::CommandExt,
    },
    path::Path,
    process::{Command, Stdio},
    ptr::null_mut,
    thread,
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        CreateWellKnownSid, GetTokenInformation,
        Isolation::CreateAppContainerProfile,
        TokenElevation, TokenIsAppContainer, TokenUser, WinCapabilityInternetClientSid, PSID,
        SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES, SECURITY_MAX_SID_SIZE, SID_AND_ATTRIBUTES,
        TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::*,
    System::{JobObjects::IsProcessInJob, Pipes::*, Threading::*},
};

fn denied() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}

fn id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_uppercase()
            }
        })
}
fn secret(name: &str) -> io::Result<String> {
    env::var(name)
        .ok()
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
        .ok_or_else(denied)
}

fn sid_string(sid: PSID) -> io::Result<String> {
    let mut ptr = null_mut();
    // SAFETY: caller supplies a live SID. Conversion allocates a NUL terminated string.
    unsafe {
        check(ConvertSidToStringSidW(sid, &mut ptr))?;
        let size = (0..192).find(|i| *ptr.add(*i) == 0).ok_or_else(denied)?;
        let value = String::from_utf16(std::slice::from_raw_parts(ptr, size)).map_err(|_| denied());
        LocalFree(ptr.cast());
        value
    }
}

fn identity(boxed: bool) -> io::Result<String> {
    let mut token = null_mut();
    let mut info = [0usize; 64];
    let mut length = 0;
    let mut elevated = 0u32;
    let mut isolated = 0u32;
    // SAFETY: each query has the size of its output and token remains open
    // across queries. The user SID is inside the aligned local buffer.
    unsafe {
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let result = (|| {
            check(GetTokenInformation(
                token,
                TokenIsAppContainer,
                (&raw mut isolated).cast(),
                4,
                &mut length,
            ))?;
            check(GetTokenInformation(
                token,
                TokenElevation,
                (&raw mut elevated).cast(),
                4,
                &mut length,
            ))?;
            if (isolated != 0) != boxed || elevated != 0 {
                return Err(denied());
            }
            check(GetTokenInformation(
                token,
                TokenUser,
                info.as_mut_ptr().cast(),
                size_of_val(&info) as u32,
                &mut length,
            ))?;
            sid_string((*info.as_ptr().cast::<TOKEN_USER>()).User.Sid)
        })();
        CloseHandle(token);
        result
    }
}

fn security<T>(
    sddl: &str,
    create: impl FnOnce(&SECURITY_ATTRIBUTES) -> io::Result<T>,
) -> io::Result<T> {
    let mut sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        ..Default::default()
    };
    // SAFETY: all SDDL comes from the OS and fixed literals. The descriptor lives
    // until the object has been created. No inheritable handle is requested.
    unsafe {
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(sddl).as_ptr(),
            SDDL_REVISION_1,
            &mut sa.lpSecurityDescriptor,
            null_mut(),
        ))?;
        let result = create(&sa);
        LocalFree(sa.lpSecurityDescriptor);
        result
    }
}

fn path(p: &Path) -> io::Result<&str> {
    p.to_str().ok_or_else(denied)
}

fn copy(source: &Path, dest: &Path, expected: Option<&str>) -> io::Result<File> {
    if !source.is_absolute()
        || !source
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        || !matches!(source.components().next(),Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),std::path::Prefix::Disk(_)))
        || path(source)?[2..].contains(':')
    {
        return Err(denied());
    }
    let mut input = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(source)?;
    let meta = input.metadata()?;
    if !meta.is_file()
        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || meta.len() > 1024 * 1024 * 1024
    {
        return Err(denied());
    }
    let mut out = OpenOptions::new()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(dest)?;
    io::copy(&mut input, &mut out)?;
    drop(out);
    // Pin the verified bytes through child exit. No ACL changes on the user's executable.
    let mut executable = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(dest)?;
    if let Some(hash) = expected {
        let mut h = Sha256::new();
        let mut buf = [0u8; 32768];
        loop {
            let n = executable.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n])
        }
        if h.finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
            != hash
        {
            return Err(denied());
        }
    }
    Ok(executable)
}

fn clean_environment(dir: &str) -> io::Result<Vec<u16>> {
    let system = env::var("SystemRoot").map_err(|_| denied())?;
    let mut env = Vec::new();
    for entry in [
        format!("APPDATA={dir}"),
        format!("HOME={dir}"),
        format!("LOCALAPPDATA={dir}"),
        format!("PATH={system}\\System32"),
        format!("SystemRoot={system}"),
        format!("TEMP={dir}"),
        format!("TMP={dir}"),
        format!("USERPROFILE={dir}"),
        format!("windir={system}"),
    ] {
        env.extend(wide(&entry));
    }
    env.push(0);
    Ok(env)
}

// Node can terminate its child immediately on cancel. The inner launcher owns
// the disposable profile and observes both the outer wrapper and Core, so it
// can terminate the job and delete the profile even if the wrapper was killed.
pub(crate) fn supervise() -> io::Result<i32> {
    identity(false)?;
    let status = Command::new(env::current_exe()?)
        .args(["--uuli-project-box", "--acp-child"])
        .args(env::args_os().skip(3))
        .env("UULI_ACP_WRAPPER", std::process::id().to_string())
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .creation_flags(CREATE_NO_WINDOW)
        .status()?;
    Ok(status.code().unwrap_or(125))
}

pub(crate) fn run(root: &Path) -> io::Result<i32> {
    let user = identity(false)?;
    let mut args = env::args_os().skip(3);
    let exe = args.next().ok_or_else(denied)?;
    let key = args
        .next()
        .and_then(|a| a.into_string().ok())
        .filter(|s| id(s))
        .ok_or_else(denied)?;
    let args = args
        .map(|a| a.into_string().map_err(|_| denied()))
        .collect::<io::Result<_>>()?;
    let hash = secret("UULI_ACP_SHA256")?;
    let token = secret("UULI_ACP_TOKEN")?;
    let pid = env::var("UULI_ACP_OWNER")
        .ok()
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|p| *p > 0)
        .ok_or_else(denied)?;
    let wrapper = env::var("UULI_ACP_WRAPPER")
        .ok()
        .and_then(|v| v.parse().ok())
        .ok_or_else(denied)?;
    let owner = claude::Owner::from_pid(pid)?;
    let wrapper = claude::Owner::from_pid(wrapper)?;
    if !owner.alive()
        || !wrapper.alive()
        || !root
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix("uuli-ai-"))
            .is_some_and(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
        || root.read_dir()?.next().is_some()
    {
        return Err(denied());
    }
    let _parent = claude::pinned(root, true)?;
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| denied())?;
    let name = wide(&format!("Uuli.Acp.{:032x}", u128::from_be_bytes(nonce)));
    let mut capabilities = SECURITY_CAPABILITIES::default();
    let mut internet = [0u32; 17];
    let mut size = SECURITY_MAX_SID_SIZE;
    // SAFETY: the operating system fills the SID buffers, both live through spawn.
    unsafe {
        check(CreateWellKnownSid(
            WinCapabilityInternetClientSid,
            null_mut(),
            internet.as_mut_ptr().cast(),
            &mut size,
        ))?;
    }
    let mut client = SID_AND_ATTRIBUTES {
        Sid: internet.as_mut_ptr().cast(),
        Attributes: 4,
    };
    capabilities.CapabilityCount = 1;
    capabilities.Capabilities = &mut client;
    // SAFETY: the generated name, client capability and output SID remain valid through spawn.
    unsafe {
        if CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            capabilities.Capabilities,
            capabilities.CapabilityCount,
            &mut capabilities.AppContainerSid,
        ) < 0
        {
            return Err(denied());
        }
    }
    let _profile = super::Profile(name);
    let sid = sid_string(capabilities.AppContainerSid)?;
    let dir = root.join("box");
    let cwd = path(&dir)?;
    let dir_w = wide(cwd);
    // Only a newly created directory receives this SID. A preexisting or redirected
    // destination is fatal, including on retry. The parent never opens child data.
    security(
        &format!("D:P(A;OICI;GA;;;{user})(A;OICI;0x1301bf;;;{sid})S:(ML;OICI;NW;;;LW)"),
        |sa| {
            // SAFETY: CreateDirectoryW fails on conflict, using our live security descriptor.
            unsafe { check(CreateDirectoryW(dir_w.as_ptr(), sa)) }
        },
    )?;
    let _box = claude::pinned(&dir, true)?;
    let agent = dir.join("agent.exe");
    let _exe = copy(Path::new(&exe), &agent, Some(&hash))?;
    let _tool = copy(&env::current_exe()?, &dir.join("uuli-acp-tools.exe"), None)?;
    let pipe = listener(&key, &sid, &user)?;
    let bridge = Bridge {
        key,
        pipe,
        token,
        pid,
        environment: clean_environment(cwd)?,
    };
    spawn(
        &capabilities,
        &wide(path(&agent)?),
        &mut argument_line("agent.exe", args),
        &dir_w,
        || owner.alive() && wrapper.alive(),
        Some(bridge),
    )
}

fn endpoint(key: &str) -> String {
    format!(r"\\.\pipe\uuli-acp-{key}")
}
fn listener(key: &str, sid: &str, user: &str) -> io::Result<File> {
    security(
        &format!("D:P(A;;GA;;;{user})(A;;GRGW;;;{sid})S:(ML;;NW;;;LW)"),
        |sa| {
            // SAFETY: one local, non-inheritable duplex byte pipe, with its own DACL.
            unsafe {
                let h = CreateNamedPipeW(
                    wide(&endpoint(key)).as_ptr(),
                    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
                    PIPE_REJECT_REMOTE_CLIENTS,
                    1,
                    65536,
                    65536,
                    0,
                    sa,
                );
                if h == INVALID_HANDLE_VALUE {
                    return Err(io::Error::last_os_error());
                }
                Ok(File::from_raw_handle(h))
            }
        },
    )
}
fn connect(name: &str) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_ANONYMOUS)
        .open(name)
}

// Both ends are byte pipes, with at most one reader. Peek avoids holding a
// synchronous Windows pipe handle in a pending read while its peer waits for a reply.
fn forward(input: &mut File, out: &mut File) -> io::Result<usize> {
    let mut ready = 0;
    // SAFETY: PeekNamedPipe only fills the byte count. The handle is live.
    unsafe {
        check(PeekNamedPipe(
            input.as_raw_handle(),
            null_mut(),
            0,
            null_mut(),
            &mut ready,
            null_mut(),
        ))?
    }
    if ready == 0 {
        return Ok(0);
    }
    let mut buf = [0u8; 16384];
    let n = usize::min(ready as usize, buf.len());
    input.read_exact(&mut buf[..n])?;
    out.write_all(&buf[..n])?;
    Ok(n)
}

pub(super) struct Bridge {
    pipe: File,
    key: String,
    token: String,
    pid: u32,
    environment: Vec<u16>,
}
impl Bridge {
    pub(super) fn listen(self, job: HANDLE) -> io::Result<Vec<u16>> {
        let Self {
            key,
            token,
            pid,
            mut pipe,
            environment,
        } = self;
        let job = job as usize;
        thread::Builder::new().spawn(move || {
            // SAFETY: this isolated launcher owns the single pipe instance and
            // the kill-on-close job until process termination.
            unsafe {
                let h = pipe.as_raw_handle();
                while ConnectNamedPipe(h, null_mut()) != 0
                    || io::Error::last_os_error().raw_os_error()
                        == Some(ERROR_PIPE_CONNECTED as i32)
                {
                    let _ = relay(&mut pipe, job as HANDLE, &key, pid, &token);
                    if DisconnectNamedPipe(h) == 0 {
                        break;
                    }
                }
            }
        })?;
        Ok(environment)
    }
}
fn relay(pipe: &mut File, job: HANDLE, key: &str, pid: u32, token: &str) -> io::Result<()> {
    let mut peer = 0;
    let mut member = 0;
    // SAFETY: query only. No token impersonation. A same-user process outside
    // this exact job must not gain authority to submit MCP requests.
    unsafe {
        check(GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut peer))?;
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, peer);
        if process.is_null() {
            return Err(denied());
        }
        let result = check(IsProcessInJob(process, job, &mut member));
        CloseHandle(process);
        result?;
        if member == 0 {
            return Err(denied());
        }
    }
    let mut host = connect(&format!(r"\\.\pipe\uuli-acp-host-{key}"))?;
    // SAFETY: the pipe is still live. Authenticate only to the owning Core.
    unsafe { check(GetNamedPipeServerProcessId(host.as_raw_handle(), &mut peer))? }
    if peer != pid {
        return Err(denied());
    }
    writeln!(host, "{token}")?;
    loop {
        if forward(pipe, &mut host)? + forward(&mut host, pipe)? == 0 {
            thread::sleep(Duration::from_millis(8))
        }
    }
}

pub(crate) fn tools() -> io::Result<()> {
    identity(true)?;
    let key = env::args().nth(2).filter(|s| id(s)).ok_or_else(denied)?;
    let mut pipe = connect(&endpoint(&key))?;
    // SAFETY: the one-shot helper takes ownership of its inherited standard pipes.
    let (mut input, mut output) = unsafe {
        use windows_sys::Win32::System::Console::{
            GetStdHandle, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
        };
        let i = GetStdHandle(STD_INPUT_HANDLE);
        let o = GetStdHandle(STD_OUTPUT_HANDLE);
        if [i, o]
            .iter()
            .any(|h| h.is_null() || *h == INVALID_HANDLE_VALUE)
            || i == o
        {
            return Err(denied());
        }
        (File::from_raw_handle(i), File::from_raw_handle(o))
    };
    loop {
        if forward(&mut input, &mut pipe)? + forward(&mut pipe, &mut output)? == 0 {
            thread::sleep(Duration::from_millis(8))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pipe_identity_is_a_single_uuid() {
        let key = "48f49997-39ba-4d2e-9b17-03aeedeb9345";
        assert!(id(key));
        for invalid in [
            "",
            "48f49997-39ba-4d2e-9b17-03aeedeb934/",
            "../app",
            &format!("{key}\\child"),
        ] {
            assert!(!id(invalid));
        }
    }

    #[test]
    fn only_matching_executable_bytes_can_start() {
        let tmp = tempfile::tempdir().unwrap();
        let input = tmp.path().join("fixture.exe");
        let dest = tmp.path().join("candidate.exe");
        std::fs::write(&input, b"abc").unwrap();
        let reviewed = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let pinned = copy(&input, &dest, Some(reviewed)).unwrap();
        assert!(std::fs::write(&dest, b"overwrite").is_err());
        drop(pinned);
        std::fs::write(&input, b"changed").unwrap();
        assert!(copy(&input, &tmp.path().join("changed.exe"), Some(reviewed)).is_err());
        assert!(copy(&input, &dest, Some(reviewed)).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), b"abc");
    }
}
