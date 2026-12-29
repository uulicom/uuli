//! Project AppContainers are offline. Claude and ACP grant only Internet client
//! access. All three join a kill-on-close job before their first instruction.
#[path = "acp_windows.rs"]
pub(super) mod acp;
#[path = "claude_windows.rs"]
mod claude;
use std::io;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, WAIT_OBJECT_0, WAIT_TIMEOUT,
    },
    Security::{
        Authorization::ConvertSidToStringSidW,
        CreateWellKnownSid,
        Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        WinCapabilityInternetClientSid, SECURITY_CAPABILITIES, SECURITY_MAX_SID_SIZE,
        SID_AND_ATTRIBUTES,
    },
    System::{
        Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
        JobObjects::*,
        Threading::*,
    },
};

fn argument_line(name: &str, args: Vec<String>) -> Vec<u16> {
    let mut line = String::from(name);
    for arg in args {
        line.push_str(" \"");
        let mut slashes = 0;
        for c in arg.chars() {
            if c == '\\' {
                slashes += 1;
                continue;
            }
            if c == '"' {
                slashes = slashes * 2 + 1;
            }
            line.extend(std::iter::repeat_n('\\', slashes));
            line.push(c);
            slashes = 0;
        }
        line.extend(std::iter::repeat_n('\\', slashes * 2));
        line.push('"');
    }
    wide(&line)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn attribute<T>(list: LPPROC_THREAD_ATTRIBUTE_LIST, name: u32, value: &T) -> io::Result<()> {
    // SAFETY: the caller holds the list and value until CreateProcessW returns.
    unsafe {
        check(UpdateProcThreadAttribute(
            list,
            0,
            name as usize,
            (value as *const T).cast(),
            size_of::<T>(),
            null_mut(),
            null(),
        ))
    }
}

fn set_limit<T>(job: HANDLE, class: JOBOBJECTINFOCLASS, value: &T) -> io::Result<()> {
    // SAFETY: job is valid and class names the layout of value.
    unsafe {
        check(SetInformationJobObject(
            job,
            class,
            (value as *const T).cast(),
            size_of::<T>() as u32,
        ))
    }
}

// This is a single-use helper. All handles (including the job) and the SID
// belong to this process and are released at exit, including on cancellation.
pub fn run(root: &Path, cwd: &Path, command: &str, checkout: Option<&Path>) -> io::Result<i32> {
    launch(root, cwd, Some(command), checkout)
}

pub fn prepare(root: &Path) -> io::Result<i32> {
    if std::env::args_os().nth(2).is_some_and(|s| s == "--claude") {
        return claude::supervise();
    }
    launch(root, root, None, None)
}

struct Profile(Vec<u16>);
impl Drop for Profile {
    fn drop(&mut self) {
        unsafe {
            DeleteAppContainerProfile(self.0.as_ptr());
        }
    }
}

// Each job has its own AppContainer SID. Remove just this grant on
// shutdown, even when starting cmd fails or another preview is active.
struct CheckoutGrant<'a> {
    tool: std::path::PathBuf,
    path: &'a Path,
    sid: String,
}
impl Drop for CheckoutGrant<'_> {
    fn drop(&mut self) {
        let _ = Command::new(&self.tool)
            .arg(self.path)
            .args(["/remove:g", &self.sid, "/L", "/Q"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status();
    }
}

fn launch(
    root: &Path,
    cwd: &Path,
    command: Option<&str>,
    checkout: Option<&Path>,
) -> io::Result<i32> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| io::ErrorKind::Other)?;
    let purpose = if command.is_none() { "Claude" } else { "Run" };
    let profile_name = format!("Uuli.{purpose}.{:032x}", u128::from_be_bytes(nonce));
    let name = wide(&profile_name);
    if checkout.is_some() {
        // Windows redirects the linker's GetTempPath into the job's
        // package profile beneath our isolated LOCALAPPDATA.
        std::fs::create_dir_all(
            root.join("home/Packages")
                .join(profile_name)
                .join("AC/Temp"),
        )?;
    }
    let _profile;
    let mut capabilities = SECURITY_CAPABILITIES::default();
    let mut string = null_mut();
    let mut internet = [0u32; 17];
    let mut client = SID_AND_ATTRIBUTES::default();
    if command.is_none() {
        let mut size = SECURITY_MAX_SID_SIZE;
        // SAFETY: internet holds a full SID until after CreateProcessW.
        unsafe {
            check(CreateWellKnownSid(
                WinCapabilityInternetClientSid,
                null_mut(),
                internet.as_mut_ptr().cast(),
                &mut size,
            ))?;
        }
        client.Sid = internet.as_mut_ptr().cast();
        client.Attributes = 4; // SE_GROUP_ENABLED
        capabilities.Capabilities = &mut client;
        capabilities.CapabilityCount = 1;
    }
    // SAFETY: profile creation returns a new SID and conversion gives a NUL-terminated string.
    let sid = unsafe {
        if CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            capabilities.Capabilities,
            capabilities.CapabilityCount,
            &mut capabilities.AppContainerSid,
        ) < 0
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        _profile = Profile(name);
        check(ConvertSidToStringSidW(
            capabilities.AppContainerSid,
            &mut string,
        ))?;
        let len = (0..192)
            .find(|n| *string.add(*n) == 0)
            .ok_or(io::ErrorKind::InvalidData)?;
        String::from_utf16(std::slice::from_raw_parts(string, len))
            .map_err(|_| io::ErrorKind::InvalidData)?
    };
    let system = std::env::var("SystemRoot").map_err(|_| io::ErrorKind::NotFound)?;
    let system32 = Path::new(&system).join("System32");
    // The helper grants no network capability or access to the source project.
    let _grant = if let Some(path) = checkout {
        let grant = CheckoutGrant {
            tool: system32.join("icacls.exe"),
            path,
            sid: format!("*{sid}"),
        };
        if !Command::new(&grant.tool)
            .arg(path)
            .args(["/grant", &format!("*{sid}:(OI)(CI)M"), "/L", "/Q"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()?
            .success()
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Some(grant)
    } else {
        None
    };
    let acl = Command::new(system32.join("icacls.exe"))
        .arg(root)
        .args(["/grant", &format!("*{sid}:(OI)(CI)M"), "/L", "/Q"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()?;
    if !acl.success() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let owner;
    let _lease;
    let (cmd, mut line) = if let Some(command) = command {
        owner = None;
        let cmd = wide(
            system32
                .join("cmd.exe")
                .to_str()
                .ok_or(io::ErrorKind::InvalidInput)?,
        );
        (cmd, wide(&format!(r#"cmd.exe /D /S /C "{command}""#)))
    } else {
        owner = Some(claude::Owner::open()?);
        let home = claude::home()?;
        let claimed = std::env::args_os()
            .nth(4)
            .map(std::path::PathBuf::from)
            .ok_or(io::ErrorKind::InvalidInput)?;
        if claimed != home
            || std::env::var_os("CLAUDE_CONFIG_DIR").map(std::path::PathBuf::from)
                != Some(home.join(".claude"))
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let file = home.join(".local/bin/claude.exe");
        let cmd = wide(file.to_str().ok_or(io::ErrorKind::InvalidInput)?);
        let line = claude::arguments()?;
        _lease = claude::Lease::acquire(&home, capabilities.AppContainerSid, &_profile.0)?;
        (cmd, line)
    };
    let dir = wide(cwd.to_str().ok_or(io::ErrorKind::InvalidInput)?);
    let live = || {
        owner
            .as_ref()
            .map_or_else(|| root.join("active").is_file(), claude::Owner::alive)
    };
    spawn(&capabilities, &cmd, &mut line, &dir, live, None)
}

fn spawn(
    capabilities: &SECURITY_CAPABILITIES,
    cmd: &[u16],
    line: &mut [u16],
    dir: &[u16],
    live: impl Fn() -> bool,
    bridge: Option<acp::Bridge>,
) -> io::Result<i32> {
    // SAFETY: input and output buffers have the exact API layouts. Only the
    // three standard pipes are inheritable. No access token is reused.
    unsafe {
        let job = CreateJobObjectW(null(), null());
        if job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_JOB_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = 64;
        limits.JobMemoryLimit = 2 * 1024 * 1024 * 1024;
        set_limit(job, JobObjectExtendedLimitInformation, &limits)?;
        let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS {
            UIRestrictionsClass: 0xff,
        };
        set_limit(job, JobObjectBasicUIRestrictions, &ui)?;
        let mut length = 0;
        InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut length);
        if length == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut bytes = vec![0usize; length.div_ceil(size_of::<usize>())];
        let list = bytes.as_mut_ptr().cast();
        check(InitializeProcThreadAttributeList(list, 3, 0, &mut length))?;
        let pipes = [
            GetStdHandle(STD_INPUT_HANDLE),
            GetStdHandle(STD_OUTPUT_HANDLE),
            GetStdHandle(STD_ERROR_HANDLE),
        ];
        for pipe in pipes {
            check(SetHandleInformation(
                pipe,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
        }
        attribute(
            list,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            capabilities,
        )?;
        attribute(list, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job)?;
        attribute(list, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &pipes)?;
        let mut start = STARTUPINFOEXW::default();
        start.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        start.StartupInfo.hStdInput = pipes[0];
        start.StartupInfo.hStdOutput = pipes[1];
        start.StartupInfo.hStdError = pipes[2];
        start.lpAttributeList = list;
        if !live() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let environment = bridge.map(|bridge| bridge.listen(job)).transpose()?;
        let mut child = PROCESS_INFORMATION::default();
        check(CreateProcessW(
            cmd.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            environment
                .as_ref()
                .map_or(null(), |env| env.as_ptr().cast()),
            dir.as_ptr(),
            &start.StartupInfo,
            &mut child,
        ))?;
        DeleteProcThreadAttributeList(list);
        loop {
            match WaitForSingleObject(child.hProcess, 100) {
                WAIT_OBJECT_0 => break,
                WAIT_TIMEOUT if live() => continue,
                WAIT_TIMEOUT => {
                    TerminateJobObject(job, 1);
                    WaitForSingleObject(child.hProcess, 2000);
                    break;
                }
                _ => return Err(io::Error::last_os_error()),
            }
        }
        let mut code = 0;
        check(GetExitCodeProcess(child.hProcess, &mut code))?;
        TerminateJobObject(job, 1);
        CloseHandle(job);
        Ok(code as i32)
    }
}
