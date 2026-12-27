//! Windows: how the shell stops Node, and how it makes sure Node never outlives it.
//!
//! Windows has no SIGTERM. Under `UULI_APP=1` the core quits when its stdin closes
//! (`apps/core/src/hooks.server.ts`), so asking Node to quit is closing that pipe, and forcing it
//! is `TerminateProcess`. Node also runs in a job object that ends it when the job's last handle
//! closes. Only the shell holds that handle, so Node goes when the shell does, even when the
//! shell is ended from Task Manager. The Unix side of this file is the signal code in
//! `server.rs`; the two are kept apart so the Mac code stays as it shipped.

use std::io;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::{Mutex, OnceLock};
use std::thread::{self, sleep};
use std::time::{Duration, Instant};

use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, TRUE};
use windows_sys::Win32::System::Console::{SetConsoleCtrlHandler, CTRL_BREAK_EVENT, CTRL_C_EVENT};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, TerminateProcess, CREATE_NO_WINDOW, PROCESS_TERMINATE,
};

use super::{wait_gone, GONE, NODE_PID, QUITTING, STOP_TIMEOUT};

/// Node's stdin while it runs. Closing it asks Node to quit.
static STDIN: Mutex<Option<ChildStdin>> = Mutex::new(None);
/// The job every Node joins, or the error that kept it from being made. Never closed by the
/// shell: the system closes it when the shell ends, and that ends Node.
static JOB: OnceLock<Result<Job, i32>> = OnceLock::new();
/// What the first Ctrl+C or console close runs.
static QUIT: Mutex<Option<Box<dyn FnOnce() + Send>>> = Mutex::new(None);

pub(crate) struct Job(HANDLE);
impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: This object owns the job handle for its entire lifetime.
        unsafe { CloseHandle(self.0) };
    }
}

pub(crate) fn terminal_job(process: HANDLE) -> Option<Job> {
    let job = make_job().ok()?;
    // SAFETY: The PTY still owns this process and the job was just created.
    (unsafe { AssignProcessToJobObject(job.0, process) } != 0).then_some(job)
}

// SAFETY: a job handle is a kernel handle; any thread may use it.
unsafe impl Send for Job {}
// SAFETY: as above; the shell only reads the handle after it is made.
unsafe impl Sync for Job {}

/// Node is a console program. Without this, a release build (which has no console of its own)
/// would open a console window for it.
pub fn no_console(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

/// Takes Node's stdin, so `stop` can close it, and puts Node in the shell's job.
pub fn adopt(child: &mut Child) -> io::Result<()> {
    *STDIN.lock().unwrap_or_else(|e| e.into_inner()) = child.stdin.take();
    let job = match JOB.get_or_init(make_job) {
        Ok(job) => job,
        Err(code) => return Err(io::Error::from_raw_os_error(*code)),
    };
    // SAFETY: both handles are live: the job is never closed, and `child` owns its process handle.
    if unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn make_job() -> Result<Job, i32> {
    let last_error = || io::Error::last_os_error().raw_os_error().unwrap_or(0);
    // SAFETY: no attributes and no name are valid arguments.
    let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if handle.is_null() {
        return Err(last_error());
    }
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: `limits` is the struct this information class names, and its size is passed.
    let set = unsafe {
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if set == 0 {
        let code = last_error();
        // SAFETY: the handle was made above and nothing else holds it.
        unsafe { CloseHandle(handle) };
        return Err(code);
    }
    Ok(Job(handle))
}

/// Asks Node to quit by closing its stdin, up to 10 seconds to go, then ends it. Blocks until
/// Node is gone. The Unix `stop` in `server.rs` does the same with SIGTERM and SIGKILL.
pub fn stop() {
    let (pid, stdin) = {
        let _guard = GONE.0.lock().unwrap_or_else(|e| e.into_inner());
        QUITTING.store(true, SeqCst);
        let stdin = STDIN.lock().unwrap_or_else(|e| e.into_inner()).take();
        (NODE_PID.load(SeqCst), stdin)
    };
    if pid <= 0 {
        return;
    }
    drop(stdin);
    if !wait_gone(STOP_TIMEOUT) {
        kill(pid);
        wait_gone(Duration::from_secs(2));
    }
}

/// Ends Node at once. The pid cannot have been reused: the supervisor's `Child` holds Node's
/// process handle until `mark_gone`, and Windows keeps a pid while any handle to it is open.
fn kill(pid: i32) {
    // SAFETY: OpenProcess has no memory-safety preconditions; a null result is checked.
    let process = unsafe { OpenProcess(PROCESS_TERMINATE, FALSE, pid as u32) };
    if process.is_null() {
        return;
    }
    // SAFETY: `process` is the live handle just opened, closed once here.
    unsafe {
        TerminateProcess(process, 1);
        CloseHandle(process);
    }
}

/// Closes Node's stdin, up to 10 seconds, then `Child::kill`, for a child this thread owns.
pub fn terminate(child: &mut Child) {
    drop(STDIN.lock().unwrap_or_else(|e| e.into_inner()).take());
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

/// When the console the shell runs in (`npm run shell`, a debug build) gets Ctrl+C, Ctrl+Break
/// or is closed, run `quit` once, so it quits the way the menu does and Node gets its 10
/// seconds. A second Ctrl+C goes to the default handler, which ends the shell outright.
pub fn on_quit_signal(quit: impl FnOnce() + Send + 'static) {
    unsafe extern "system" fn on_ctrl(kind: u32) -> BOOL {
        let quit = QUIT.lock().unwrap_or_else(|e| e.into_inner()).take();
        let Some(quit) = quit else {
            return FALSE;
        };
        quit();
        // Windows ends the process as soon as this returns from a close, log-off or shut-down
        // event, so hold this thread until the app's own exit ends it.
        if kind != CTRL_C_EVENT && kind != CTRL_BREAK_EVENT {
            loop {
                thread::park();
            }
        }
        TRUE
    }
    *QUIT.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(quit));
    // SAFETY: `on_ctrl` is a valid handler for the life of the process.
    unsafe {
        SetConsoleCtrlHandler(Some(on_ctrl), TRUE);
    }
}
