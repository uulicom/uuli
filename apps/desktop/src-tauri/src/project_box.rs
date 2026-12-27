//! The signed shell doubles as a one-shot launcher. No webview, profile or
//! sign-in service is initialized in this process. A failed restriction is fatal.
use std::{env, io, path::Path};

#[cfg(target_os = "linux")]
#[path = "project_linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "project_windows.rs"]
mod platform;

#[cfg(windows)]
pub fn acp_tools() -> ! {
    std::process::exit(platform::acp::tools().map_or(125, |_| 0))
}

fn launch() -> io::Result<i32> {
    let root = env::current_dir()?;
    let mut args = env::args_os().skip(2);
    let Some(relative) = args.next() else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    #[cfg(windows)]
    if relative == "--acp" {
        return platform::acp::supervise();
    }
    #[cfg(windows)]
    if relative == "--acp-child" {
        return platform::acp::run(&root);
    }
    #[cfg(windows)]
    if relative == "--claude" || relative == "--claude-child" {
        if !cfg!(debug_assertions) || env::var("VITE_UULI_DESKTOP_DEV").as_deref() != Ok("daily") {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if !root.file_name().is_some_and(|name| {
            name.to_str()
                .and_then(|name| name.strip_prefix("uuli-ai-"))
                .is_some_and(|suffix| {
                    suffix.len() == 6 && suffix.bytes().all(|c| c.is_ascii_alphanumeric())
                })
        }) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        return platform::prepare(&root);
    }
    let cwd = root.join("project").join(relative);
    let command = args.next().and_then(|s| s.into_string().ok());
    let Some(command) = command else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    if args.next().is_some()
        || !root
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("uuli-check-"))
        || !cwd
            .canonicalize()?
            .starts_with(root.join("project").canonicalize()?)
        || !cwd.is_dir()
        || !Path::new("tools").is_dir()
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    platform::run(&root, &cwd, &command)
}

pub fn enter() -> ! {
    std::process::exit(launch().unwrap_or_else(|e| {
        eprintln!(
            "Uuli could not isolate this run ({})",
            e.raw_os_error().unwrap_or(0)
        );
        125
    }))
}
