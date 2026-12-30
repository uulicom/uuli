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

// Only accept a linked Uuli team checkout. Verify both directions of
// registration before granting any access. Its Git database stays outside.
fn team_root(path: &Path) -> io::Result<()> {
    use std::fs;
    let invalid = io::ErrorKind::InvalidInput;
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(invalid)?;
    let slug = if cfg!(windows) {
        name
    } else {
        name.strip_prefix('.').ok_or(invalid)?
    };
    let (prefix, id) = slug.rsplit_once('-').ok_or(invalid)?;
    if !path.is_absolute()
        || path.parent().and_then(Path::file_name) != Some("Uuli Worktrees".as_ref())
        || prefix.is_empty()
        || prefix.len() > 48
        || !prefix
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        || id.len() != 12
        || !id.bytes().all(|c| c.is_ascii_hexdigit())
        || !fs::symlink_metadata(path)?.is_dir()
    {
        return Err(invalid.into());
    }
    let read = |file: &Path| -> io::Result<String> {
        let meta = fs::symlink_metadata(file)?;
        if !meta.is_file() || meta.len() > 8192 {
            return Err(invalid.into());
        }
        Ok(fs::read_to_string(file)?.trim_end().to_string())
    };
    let marker = path.join(".git");
    let entry = read(&marker)?;
    let reg = Path::new(entry.strip_prefix("gitdir: ").ok_or(invalid)?);
    let head = read(&reg.join("HEAD"))?;
    let branch = head.strip_prefix("ref: refs/heads/uuli/").ok_or(invalid)?;
    if !reg.is_absolute()
        || reg.parent().and_then(Path::file_name) != Some("worktrees".as_ref())
        || read(&reg.join("commondir"))? != "../.."
        || Path::new(&read(&reg.join("gitdir"))?).canonicalize()? != marker.canonicalize()?
        || branch.split('/').count() != 2
        || !branch.split('/').all(|part| {
            !part.is_empty()
                && part.len() <= 32
                && part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-')
        })
    {
        return Err(invalid.into());
    }
    Ok(())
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

    let command = args.next().and_then(|s| s.into_string().ok());
    let Some(command) = command else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    let checkout = args.next().map(std::path::PathBuf::from);
    if let Some(path) = checkout.as_deref() {
        team_root(path)?;
    }
    let project = checkout.clone().unwrap_or_else(|| root.join("project"));
    let cwd = project.join(&relative);
    if Path::new(&relative).is_absolute()
        || args.next().is_some()
        || !root
            .file_name()
            .is_some_and(|s| s.to_string_lossy().starts_with("uuli-check-"))
        || !cwd.canonicalize()?.starts_with(project.canonicalize()?)
        || !cwd.is_dir()
        || !Path::new("tools").is_dir()
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    platform::run(&root, &cwd, &command, checkout.as_deref())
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
