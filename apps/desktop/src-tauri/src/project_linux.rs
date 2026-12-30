//! Landlock confines file access and isolates abstract sockets and signals.
//! Seccomp closes networking and kernel interfaces outside ordinary build tools.
use std::ffi::CString;
use std::io;
use std::os::unix::{ffi::OsStrExt, process::CommandExt};
use std::path::Path;
use std::process::Command;

#[repr(C)]
struct Policy {
    fs: u64,
    network: u64,
    scope: u64,
}

#[repr(C, packed)]
struct Beneath {
    access: u64,
    fd: libc::c_int,
}

const READ: u64 = (1 << 0) | (1 << 2) | (1 << 3);
const ALL: u64 = (1 << 16) - 1;
const WORK: u64 = ALL & !((1 << 6) | (1 << 11) | (1 << 15));

fn checked(n: libc::c_long) -> io::Result<libc::c_long> {
    if n == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(n)
    }
}

fn permit(rules: i32, path: &Path, access: u64) -> io::Result<()> {
    let path = CString::new(path.as_os_str().as_bytes())?;
    // SAFETY: path is NUL terminated and the rule stays live through the syscall.
    unsafe {
        let fd = checked(libc::open(path.as_ptr(), libc::O_PATH | libc::O_CLOEXEC) as _)? as i32;
        let result = checked(libc::syscall(
            libc::SYS_landlock_add_rule,
            rules,
            1,
            &Beneath { access, fd },
            0,
        ));
        libc::close(fd);
        result.map(|_| ())
    }
}

fn confine(root: &Path, checkout: Option<&Path>) -> io::Result<()> {
    let policy = Policy {
        fs: ALL,
        network: 3,
        scope: 3,
    };
    // SAFETY: these are fixed Landlock ABI structures. Require ABI 6 for signal scoping.
    let rules = unsafe {
        if checked(libc::syscall(libc::SYS_landlock_create_ruleset, 0, 0, 1))? < 6 {
            return Err(io::ErrorKind::Unsupported.into());
        }
        checked(libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) as _)?;
        checked(libc::syscall(
            libc::SYS_landlock_create_ruleset,
            &policy,
            size_of::<Policy>(),
            0,
        ))? as i32
    };
    permit(rules, root, WORK)?;
    if let Some(path) = checkout {
        permit(rules, path, WORK)?;
    }
    for dir in [
        "/usr/bin",
        "/usr/lib",
        "/usr/lib64",
        "/usr/libexec/gcc",
        "/usr/include",
        "/usr/share",
        "/lib",
        "/lib64",
        "/bin",
    ] {
        if Path::new(dir).exists() {
            permit(rules, Path::new(dir), READ)?;
        }
    }
    for path in [
        "/etc/ld.so.cache",
        "/etc/localtime",
        "/dev/urandom",
        "/dev/zero",
        "/dev/null",
    ] {
        if Path::new(path).exists() {
            permit(
                rules,
                Path::new(path),
                if path.starts_with("/dev/") { 6 } else { 4 },
            )?;
        }
    }
    // SAFETY: the ruleset fd is valid, and never inherited by the command.
    unsafe {
        checked(libc::syscall(libc::SYS_landlock_restrict_self, rules, 0))?;
        libc::close(rules);
    }
    filter()
}

fn filter() -> io::Result<()> {
    #[cfg(target_arch = "aarch64")]
    const ARCH: u32 = 0xc00000b7;
    #[cfg(target_arch = "x86_64")]
    const ARCH: u32 = 0xc000003e;
    const DENY: u32 = 0x50000 | libc::EPERM as u32;
    const ALLOW: u32 = 0x7fff0000;
    let stmt = |code, jt, jf, k| libc::sock_filter { code, jt, jf, k };
    let mut program = vec![
        stmt(0x20, 0, 0, 4), // seccomp_data.arch
        stmt(0x15, 1, 0, ARCH),
        stmt(0x06, 0, 0, 0x80000000),
        stmt(0x20, 0, 0, 0),          // seccomp_data.nr
        stmt(0x35, 0, 1, 0x40000000), // x32 ABI
        stmt(0x06, 0, 0, DENY),
        // futimens(fd, times) uses utimensat with a null path. Cargo
        // timestamps files it has already opened under Landlock. Check
        // both halves of the pointer and still reject every named path.
        stmt(0x15, 0, 6, libc::SYS_utimensat as u32),
        stmt(0x20, 0, 0, 24),
        stmt(0x15, 0, 2, 0),
        stmt(0x20, 0, 0, 28),
        stmt(0x15, 1, 0, 0),
        stmt(0x06, 0, 0, DENY),
        stmt(0x06, 0, 0, ALLOW),
        // Ask libc to use clone, where namespace flags can be checked.
        stmt(0x15, 0, 1, libc::SYS_clone3 as u32),
        stmt(0x06, 0, 0, 0x50000 | libc::ENOSYS as u32),
        stmt(0x15, 0, 3, libc::SYS_clone as u32),
        stmt(0x20, 0, 0, 16),
        stmt(0x45, 0, 1, 0x7e02a000),
        stmt(0x06, 0, 0, DENY),
        stmt(0x20, 0, 0, 0),
    ];
    for number in [
        libc::SYS_socket,
        libc::SYS_connect,
        libc::SYS_bind,
        libc::SYS_listen,
        libc::SYS_accept,
        libc::SYS_accept4,
        // Landlock does not mediate metadata-only operations.
        #[cfg(target_arch = "x86_64")]
        libc::SYS_chmod,
        #[cfg(target_arch = "x86_64")]
        libc::SYS_chown,
        #[cfg(target_arch = "x86_64")]
        libc::SYS_lchown,
        #[cfg(target_arch = "x86_64")]
        libc::SYS_utimes,
        #[cfg(target_arch = "x86_64")]
        libc::SYS_utime,
        libc::SYS_fchmodat,
        452, // fchmodat2
        libc::SYS_fchownat,
        libc::SYS_setxattr,
        libc::SYS_lsetxattr,
        libc::SYS_removexattr,
        libc::SYS_lremovexattr,
        libc::SYS_getxattr,
        libc::SYS_lgetxattr,
        libc::SYS_unshare,
        libc::SYS_setns,
        libc::SYS_setpgid,
        libc::SYS_setsid,
        libc::SYS_ptrace,
        libc::SYS_process_vm_readv,
        libc::SYS_process_vm_writev,
        libc::SYS_pidfd_getfd,
        libc::SYS_pidfd_send_signal,
        libc::SYS_pidfd_open,
        libc::SYS_bpf,
        libc::SYS_perf_event_open,
        libc::SYS_userfaultfd,
        libc::SYS_keyctl,
        libc::SYS_add_key,
        libc::SYS_request_key,
        libc::SYS_mount,
        libc::SYS_umount2,
        libc::SYS_move_mount,
        libc::SYS_open_tree,
        libc::SYS_fsopen,
        libc::SYS_fsmount,
        libc::SYS_fsconfig,
        libc::SYS_fspick,
        libc::SYS_pivot_root,
        libc::SYS_open_by_handle_at,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_io_uring_register,
        libc::SYS_shmget,
        libc::SYS_shmat,
        libc::SYS_shmctl,
        libc::SYS_semget,
        libc::SYS_semctl,
        libc::SYS_msgget,
        libc::SYS_msgsnd,
        libc::SYS_msgrcv,
        libc::SYS_msgctl,
        libc::SYS_mq_open,
        libc::SYS_mq_unlink,
    ] {
        program.push(stmt(0x15, 0, 1, number as u32));
        program.push(stmt(0x06, 0, 0, DENY));
    }
    program.push(stmt(0x06, 0, 0, ALLOW));
    let filter = libc::sock_fprog {
        len: program.len() as _,
        filter: program.as_mut_ptr(),
    };
    // SAFETY: the kernel copies the program during this call.
    unsafe {
        checked(libc::prctl(libc::PR_SET_SECCOMP, 2, &filter, 0, 0) as _)?;
    }
    Ok(())
}

pub fn run(root: &Path, cwd: &Path, command: &str, checkout: Option<&Path>) -> io::Result<i32> {
    std::env::set_current_dir(cwd)?;
    // SAFETY: cap resources and stop the foreground leader if Core exits.
    unsafe {
        checked(libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) as _)?;
        for (kind, cap) in [
            (libc::RLIMIT_CORE, 0),
            (libc::RLIMIT_FSIZE, 256 << 20),
            (libc::RLIMIT_NPROC, 1024),
        ] {
            checked(libc::setrlimit(
                kind,
                &libc::rlimit {
                    rlim_cur: cap,
                    rlim_max: cap,
                },
            ) as _)?;
        }
    }
    confine(root, checkout)?;
    Err(Command::new("/bin/bash")
        .args(["--noprofile", "--norc", "-c", command])
        .exec())
}
