//! A new, capability-free AppContainer SID for each private
//! copy. The child joins a kill-on-close job at creation, before its first instruction.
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
        Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        SECURITY_CAPABILITIES,
    },
    System::{
        Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE},
        JobObjects::*,
        Threading::*,
    },
};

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
pub fn run(root: &Path, cwd: &Path, command: &str) -> io::Result<i32> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| io::ErrorKind::Other)?;
    let name = wide(&format!("Uuli.Run.{:032x}", u128::from_be_bytes(nonce)));
    struct Profile(Vec<u16>);
    impl Drop for Profile {
        fn drop(&mut self) {
            unsafe {
                DeleteAppContainerProfile(self.0.as_ptr());
            }
        }
    }
    let _profile;
    let mut capabilities = SECURITY_CAPABILITIES::default();
    let mut string = null_mut();
    // SAFETY: profile creation returns a new SID and conversion gives a NUL-terminated string.
    let sid = unsafe {
        if CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            null(),
            0,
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
    // Only the newly copied tree gets the ephemeral SID. No user profile,
    // project ACL, firewall exception, loopback exemption or account is created.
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
    let cmd = wide(
        system32
            .join("cmd.exe")
            .to_str()
            .ok_or(io::ErrorKind::InvalidInput)?,
    );
    let mut line = wide(&format!(r#"cmd.exe /D /S /C "{command}""#));
    let dir = wide(cwd.to_str().ok_or(io::ErrorKind::InvalidInput)?);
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
            &capabilities,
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
        let mut child = PROCESS_INFORMATION::default();
        check(CreateProcessW(
            cmd.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
            null(),
            dir.as_ptr(),
            &start.StartupInfo,
            &mut child,
        ))?;
        DeleteProcThreadAttributeList(list);
        loop {
            match WaitForSingleObject(child.hProcess, 100) {
                WAIT_OBJECT_0 => break,
                WAIT_TIMEOUT if root.join("active").is_file() => continue,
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
