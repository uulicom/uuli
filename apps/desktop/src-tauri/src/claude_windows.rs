//! A single native Windows Claude prewarm. Uuli never reads a credential or
//! exports one to the environment. Only the installed CLI opens its login.
use super::{check, wide};
use std::{
    env,
    fs::{File, OpenOptions},
    io::{self, Read, Seek, Write},
    os::windows::process::CommandExt,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    process::{Command, Stdio},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, HANDLE, WAIT_TIMEOUT},
    Security::{
        Authorization::{
            BuildTrusteeWithSidW, GetSecurityInfo, SetEntriesInAclW, EXPLICIT_ACCESS_W,
            GRANT_ACCESS, REVOKE_ACCESS, SE_FILE_OBJECT,
        },
        EqualSid, GetSecurityDescriptorControl, GetTokenInformation,
        Isolation::{DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName},
        SetKernelObjectSecurity, TokenUser, ACL, DACL_SECURITY_INFORMATION,
        OWNER_SECURITY_INFORMATION, PSID, SECURITY_DESCRIPTOR, SE_DACL_AUTO_INHERITED,
        SE_DACL_AUTO_INHERIT_REQ, SE_DACL_DEFAULTED, SE_DACL_PRESENT, SE_DACL_PROTECTED,
        TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_EXECUTE,
        FILE_GENERIC_READ, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL,
        WRITE_DAC,
    },
    System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, WaitForSingleObject, CREATE_NO_WINDOW,
        PROCESS_SYNCHRONIZE,
    },
};

fn denied() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}
fn status(result: u32) -> io::Result<()> {
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(result as i32))
    }
}

fn owner(owner: PSID) -> io::Result<()> {
    let mut token = null_mut();
    let mut user = [0usize; 64];
    let mut size = 0;
    // SAFETY: the token is held through the query. The aligned buffer covers
    // TOKEN_USER and the full SID. A short buffer is a failed verification.
    unsafe {
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let result = check(GetTokenInformation(
            token,
            TokenUser,
            user.as_mut_ptr().cast(),
            size_of_val(&user) as u32,
            &mut size,
        ));
        CloseHandle(token);
        result?;
        if owner.is_null() || EqualSid(owner, (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid) == 0 {
            return Err(denied());
        }
    }
    Ok(())
}

// SetSecurityInfo can recompute inheritance from the parent directory, even
// converting existing explicit ACEs to inherited ones. Submit just the DACL
// directly to the pinned file with its original inheritance controls.
unsafe fn set_acl(file: &File, acl: *mut ACL, control: u16) -> io::Result<()> {
    let mut flags = SE_DACL_PRESENT | (control & (SE_DACL_PROTECTED | SE_DACL_DEFAULTED));
    if control & SE_DACL_AUTO_INHERITED != 0 {
        // Windows requires both bits to retain auto-inherited state.
        flags |= SE_DACL_AUTO_INHERITED | SE_DACL_AUTO_INHERIT_REQ;
    }
    let mut security = SECURITY_DESCRIPTOR {
        Revision: 1,
        Control: flags,
        Dacl: acl,
        ..Default::default()
    };
    // SAFETY: caller keeps the ACL alive through this synchronous call.
    unsafe {
        check(SetKernelObjectSecurity(
            file.as_raw_handle(),
            DACL_SECURITY_INFORMATION,
            std::ptr::from_mut(&mut security).cast(),
        ))
    }
}

// Change only the exact SID on a pinned, owned regular file. Never replace the
// current ACL with a stale snapshot or apply a rule to a parent directory.
fn update(file: &File, sid: PSID, access: u32) -> io::Result<()> {
    let handle = file.as_raw_handle();
    let mut previous = null_mut();
    let mut descriptor = null_mut();
    let mut user = null_mut();
    // SAFETY: the owner and ACL point into descriptor until it is freed.
    unsafe {
        status(GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION,
            &mut user,
            null_mut(),
            &mut previous,
            null_mut(),
            &mut descriptor,
        ))?;
        let result = (|| {
            owner(user)?;
            if previous.is_null() {
                return Err(denied());
            }
            let mut control = 0;
            let mut revision = 0;
            check(GetSecurityDescriptorControl(
                descriptor,
                &mut control,
                &mut revision,
            ))?;
            let mut grant = EXPLICIT_ACCESS_W {
                grfAccessPermissions: access,
                grfAccessMode: if access == 0 {
                    REVOKE_ACCESS
                } else {
                    GRANT_ACCESS
                },
                ..Default::default()
            };
            BuildTrusteeWithSidW(&mut grant.Trustee, sid);
            let mut next = null_mut();
            status(SetEntriesInAclW(1, &grant, previous, &mut next))?;
            let result = set_acl(file, next, control);
            LocalFree(next.cast());
            result
        })();
        LocalFree(descriptor);
        result
    }
}

fn pinned(path: &Path, directory: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .access_mode(if directory {
            FILE_READ_ATTRIBUTES
        } else {
            READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES
        })
        .share_mode(if directory {
            FILE_SHARE_READ | FILE_SHARE_WRITE
        } else {
            FILE_SHARE_READ
        })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file is open, and info is writable for the whole call.
    unsafe {
        check(GetFileInformationByHandle(file.as_raw_handle(), &mut info))?;
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (!directory && info.nNumberOfLinks != 1)
        || file.metadata()?.is_dir() != directory
    {
        return Err(denied());
    }
    Ok(file)
}

// Accept only the OS account home, never a preferred path from the webview.
pub fn home() -> io::Result<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::UI::Shell::GetUserProfileDirectoryW;
    let mut token = null_mut();
    let mut buf = [0u16; 1024];
    let mut size = buf.len() as u32;
    // SAFETY: the profile buffer is writable for size characters including NUL.
    unsafe {
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let ok = check(GetUserProfileDirectoryW(token, buf.as_mut_ptr(), &mut size));
        CloseHandle(token);
        ok?;
    }
    if size < 2 || size as usize > buf.len() {
        return Err(denied());
    }
    let home = std::path::PathBuf::from(std::ffi::OsString::from_wide(&buf[..size as usize - 1]));
    if home.as_os_str().as_encoded_bytes().get(1) != Some(&b':') {
        return Err(denied());
    }
    Ok(home)
}

pub struct Lease {
    _dirs: Vec<File>,
    cli: File,
    login: File,
    sid: PSID,
    marker: File,
}
impl Lease {
    fn revoke(&mut self) -> io::Result<()> {
        let cli = update(&self.cli, self.sid, 0);
        update(&self.login, self.sid, 0)?;
        cli?;
        self.marker.set_len(0)
    }
    fn open(home: &Path) -> io::Result<Self> {
        let mut dirs = Vec::new();
        for ancestor in home
            .ancestors()
            .filter(|p| p.parent().is_some())
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            dirs.push(pinned(ancestor, true)?)
        }
        for child in [
            ".local",
            ".local/bin",
            ".claude",
            "AppData",
            "AppData/Local",
        ] {
            dirs.push(pinned(&home.join(child), true)?)
        }
        let cli = pinned(&home.join(".local/bin/claude.exe"), false)?;
        let login = pinned(&home.join(".claude/.credentials.json"), false)?;
        // An exclusive, user-local journal contains only a random SID name.
        // Repair after a power loss before allowing any new grant.
        let mut marker = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(home.join("AppData/Local/Uuli-Claude.lock"))?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: marker is open for this metadata check and cannot be replaced.
        unsafe {
            check(GetFileInformationByHandle(
                marker.as_raw_handle(),
                &mut info,
            ))?;
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.nNumberOfLinks != 1 {
            return Err(denied());
        }
        let mut old = String::new();
        (&mut marker).take(128).read_to_string(&mut old)?;
        if !old.is_empty() {
            if !old
                .strip_prefix("Uuli.Claude.")
                .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err(denied());
            }
            let stale = wide(&old);
            let mut orphan = null_mut();
            // SAFETY: the name is NUL terminated. This helper owns the SID until exit.
            unsafe {
                if DeriveAppContainerSidFromAppContainerName(stale.as_ptr(), &mut orphan) < 0 {
                    return Err(denied());
                }
                update(&login, orphan, 0)?;
                update(&cli, orphan, 0)?;
                DeleteAppContainerProfile(stale.as_ptr());
            }
        }
        marker.set_len(0)?;
        Ok(Self {
            _dirs: dirs,
            cli,
            login,
            sid: null_mut(),
            marker,
        })
    }
    pub fn acquire(home: &Path, sid: PSID, profile: &[u16]) -> io::Result<Self> {
        let mut lease = Self::open(home)?;
        let marker = &mut lease.marker;
        marker.rewind()?;
        marker.write_all(
            String::from_utf16(&profile[..profile.len() - 1])
                .map_err(|_| denied())?
                .as_bytes(),
        )?;
        marker.sync_all()?;
        lease.sid = sid;
        update(&lease.cli, sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE)?;
        update(&lease.login, sid, FILE_GENERIC_READ)?;
        Ok(lease)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if !self.sid.is_null() {
            let _ = self.revoke();
        }
    }
}

// The SDK may kill its child without notice. A second process owns the lease
// and waits for either the CLI or this wrapper to exit.
pub fn supervise() -> io::Result<i32> {
    let status = Command::new(env::current_exe()?)
        .args([
            "--uuli-project-box",
            "--claude-child",
            &std::process::id().to_string(),
        ])
        .args(env::args_os().skip(3))
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .creation_flags(CREATE_NO_WINDOW)
        .status()?;
    // Clean up if the helper itself was stopped and could not run Drop.
    if !status.success() {
        let _ = Lease::open(&home()?);
    }
    Ok(status.code().unwrap_or(125))
}
pub struct Owner(HANDLE);
impl Owner {
    pub fn open() -> io::Result<Self> {
        let pid = env::args()
            .nth(3)
            .and_then(|value| value.parse().ok())
            .ok_or_else(denied)?;
        // SAFETY: only waiting is allowed on this handle, owned until helper exit.
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return Err(denied());
        }
        Ok(Self(handle))
    }
    pub fn alive(&self) -> bool {
        unsafe { WaitForSingleObject(self.0, 0) == WAIT_TIMEOUT }
    }
}

pub fn arguments() -> io::Result<Vec<u16>> {
    let args: Vec<_> = env::args().skip(5).collect();
    if !valid(&args) {
        return Err(denied());
    }
    let mut line = String::from("claude.exe");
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
    Ok(wide(&line))
}

// No user text, profile switches or settings can enter the launch arguments.
fn valid(args: &[String]) -> bool {
    let required = [
        "--output-format",
        "stream-json",
        "--verbose",
        "--input-format",
        "stream-json",
        "--permission-prompt-tool=stdio",
        "--tools=AskUserQuestion,ToolSearch",
        "--setting-sources=",
        "--strict-mcp-config",
        "--permission-mode=default",
        "--include-partial-messages",
        "--no-session-persistence",
        "--await-claim",
    ];
    let optional = ["--effort=", "--model=", "--json-schema="];
    let mut base = args
        .iter()
        .filter(|arg| !optional.iter().any(|prefix| arg.starts_with(prefix)));
    required
        .iter()
        .all(|expected| base.next().map(String::as_str) == Some(*expected))
        && base.next().is_none()
        && optional
            .iter()
            .all(|prefix| args.iter().filter(|arg| arg.starts_with(prefix)).count() <= 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_empty_spare_can_start() {
        let mut args="--output-format stream-json --verbose --input-format stream-json --model=sonnet --permission-prompt-tool=stdio --tools=AskUserQuestion,ToolSearch --setting-sources= --strict-mcp-config --permission-mode=default --include-partial-messages --no-session-persistence --await-claim".split_whitespace().map(str::to_owned).collect::<Vec<_>>();
        assert!(valid(&args));
        for extra in [
            "--settings=elsewhere",
            "--prompt=none",
            "a message",
            "--model=other",
        ] {
            args.push(extra.to_string());
            assert!(!valid(&args));
            args.pop();
        }
        args.pop();
        assert!(!valid(&args));
    }

    // A file can have explicit ACEs even when inheritance isn't protected.
    // Recreate this layout without re-inheriting from the temporary directory.
    fn fixture_control(path: &Path, clear_protection: bool) -> io::Result<u16> {
        let file = pinned(path, false)?;
        let mut acl = null_mut();
        let mut descriptor = null_mut();
        let mut control = 0;
        let mut revision = 0;
        // SAFETY: the file and returned descriptor stay live through set_acl.
        unsafe {
            status(GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                null_mut(),
                &mut acl,
                null_mut(),
                &mut descriptor,
            ))?;
            let result = check(GetSecurityDescriptorControl(
                descriptor,
                &mut control,
                &mut revision,
            ))
            .and_then(|()| {
                if clear_protection && !acl.is_null() {
                    set_acl(&file, acl, SE_DACL_AUTO_INHERITED)
                } else {
                    Ok(())
                }
            });
            LocalFree(descriptor);
            result?;
        }
        Ok(control)
    }

    #[test]
    fn only_the_synthetic_login_and_cli_gain_temporary_access() -> io::Result<()> {
        use std::fs;
        let mut nonce = [0; 16];
        getrandom::fill(&mut nonce).map_err(|_| io::ErrorKind::Other)?;
        let name = format!("Uuli.Claude.{:032x}", u128::from_ne_bytes(nonce));
        let temp = env::temp_dir().join(&name);
        let cli = temp.join(".local/bin/claude.exe");
        let login = temp.join(".claude/.credentials.json");
        let other = temp.join(".claude/settings.json");
        fs::create_dir_all(temp.join(".local/bin"))?;
        fs::create_dir_all(temp.join(".claude"))?;
        fs::create_dir_all(temp.join("AppData/Local"))?;
        for path in [&cli, &login, &other] {
            fs::write(path, "fiction")?;
        }
        // Elevated Windows runners can assign new files to Administrators.
        // Model the user-owned installation explicitly without relaxing owner().
        let system32 = Path::new(&env::var_os("SystemRoot").unwrap()).join("System32");
        let status = Command::new(system32.join("WindowsPowerShell/v1.0/powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(
                r#"
                $ErrorActionPreference = 'Stop'
                $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
                foreach ($file in $env:TEST_CLI, $env:TEST_LOGIN) {
                    $acl = [IO.File]::GetAccessControl($file)
                    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $user) {
                        $acl.SetOwner($user)
                        [IO.File]::SetAccessControl($file, $acl)
                    }
                }
                # Exercise inherited and protected (explicit) grants in the same lease.
                foreach ($file in $env:TEST_CLI, $env:TEST_LOGIN) {
                    $acl = [IO.File]::GetAccessControl($file)
                    $acl.SetAccessRuleProtection(($file -eq $env:TEST_LOGIN), $true)
                    [IO.File]::SetAccessControl($file, $acl)
                }
            "#,
            )
            .env("TEST_CLI", &cli)
            .env("TEST_LOGIN", &login)
            .creation_flags(CREATE_NO_WINDOW)
            .status()?;
        assert!(status.success(), "could not prepare user-owned fixtures");
        let permissions = |path: &Path| -> io::Result<Vec<u8>> {
            let output = Command::new(system32.join("icacls.exe"))
                .arg(path)
                .creation_flags(CREATE_NO_WINDOW)
                .output()?;
            assert!(output.status.success());
            Ok(output.stdout)
        };
        let original = [
            permissions(&cli)?,
            permissions(&login)?,
            permissions(&other)?,
        ];
        assert!(!original[1].windows(3).any(|s| s == b"(I)"));
        let controls = || -> io::Result<[u16; 2]> {
            Ok([
                fixture_control(&cli, false)?,
                fixture_control(&login, false)?,
            ])
        };
        let initial = controls()?;
        assert_ne!(initial[1] & SE_DACL_PROTECTED, 0);
        let profile = wide(&name);
        let mut sid = null_mut();
        // SAFETY: profile is a terminated, random name. No real profile is used.
        unsafe {
            assert!(DeriveAppContainerSidFromAppContainerName(profile.as_ptr(), &mut sid) >= 0);
        }
        {
            let _lease = Lease::acquire(&temp, sid, &profile)?;
            assert_ne!(permissions(&cli)?, original[0]);
            assert_ne!(permissions(&login)?, original[1]);
            assert_eq!(permissions(&other)?, original[2]);
            assert!(Lease::open(&temp).is_err());
        }
        assert_eq!(permissions(&cli)?, original[0]);
        assert_eq!(permissions(&login)?, original[1]);
        assert_eq!(controls()?, initial);
        fixture_control(&login, true)?;
        let unprotected = controls()?;
        assert_eq!(unprotected[1] & SE_DACL_PROTECTED, 0);
        assert_eq!(permissions(&login)?, original[1]);
        // Simulate an interrupted lease and require recovery on next startup.
        let mut lease = Lease::acquire(&temp, sid, &profile)?;
        lease.sid = null_mut();
        drop(lease);
        drop(Lease::open(&temp)?);
        assert_eq!(permissions(&cli)?, original[0]);
        assert_eq!(permissions(&login)?, original[1]);
        assert_eq!(controls()?, unprotected);
        fs::hard_link(&login, temp.join("other"))?;
        assert!(Lease::acquire(&temp, sid, &profile).is_err());
        assert_eq!(permissions(&cli)?, original[0]);
        fs::remove_dir_all(temp)
    }
}
