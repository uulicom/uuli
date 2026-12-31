//! LaunchServices can send an early open to the exiting app. Wait for its PID
//! to disappear, then give the Dock a moment to unregister it.
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};

pub(super) fn bundle(exe: &Path) -> Option<&Path> {
    let app = exe.ancestors().nth(3)?;
    (exe.is_absolute()
        && !exe.starts_with("/Volumes")
        && exe.ends_with("Contents/MacOS/uuli")
        && app.extension()? == "app"
        && !exe
            .components()
            .any(|c| c == std::path::Component::ParentDir))
    .then_some(app)
}

pub(super) fn schedule(app: &Path) -> std::io::Result<()> {
    helper(std::process::id(), app, Path::new("/usr/bin/open"), 600)
        .spawn()
        .map(|_| ())
}

fn helper(pid: u32, app: &Path, open: &Path, polls: u32) -> Command {
    // Keep the bundle path out of the shell source. Never force a second instance.
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg(
            r#"
remaining=$4
while kill -0 "$1" 2>/dev/null; do
    [ "$remaining" -gt 0 ] || exit 1
    remaining=$((remaining - 1))
    /bin/sleep 0.05 || exit 1
done
/bin/sleep 0.2 || exit 1
"$3" "$2" && exit 0
/bin/sleep 0.5 || exit 1
exec "$3" "$2"
"#,
        )
        .arg("uuli-relaunch")
        .arg(pid.to_string())
        .arg(app)
        .arg(open)
        .arg(polls.to_string())
        .current_dir("/")
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn only_installed_bundles() {
        let app = Path::new("/Applications/Uuli.app");
        assert_eq!(bundle(&app.join("Contents/MacOS/uuli")), Some(app));
        for path in [
            "Uuli.app/Contents/MacOS/uuli",
            "/Volumes/Disk/Uuli.app/Contents/MacOS/uuli",
            "/Applications/Uuli/Contents/MacOS/uuli",
            "/Applications/Uuli.app/Contents/MacOS/other",
            "/Applications/Uuli.app/MacOS/uuli",
            "/Applications/../Volumes/Uuli.app/Contents/MacOS/uuli",
        ] {
            assert_eq!(bundle(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn waits_for_exit_and_retries_with_one_literal_argument() {
        let dir = std::env::temp_dir().join(format!("uuli-relaunch-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let open = dir.join("open");
        let calls = dir.join("calls");
        fs::write(
            &open,
            r#"#!/bin/sh
[ "$#" = 1 ] && [ "$1" = "$EXPECTED" ] || exit 2
if kill -0 "$WATCH" 2>/dev/null; then echo overlap >> "$CALLS"; fi
if [ -f "$CALLS" ]; then echo retry >> "$CALLS"; exit 0; fi
echo first >> "$CALLS"
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o700)).unwrap();
        let exe = Path::new("/My 'Apps' $HOME $(echo x) `echo y`/Uuli.app/Contents/MacOS/uuli");
        let app = bundle(exe).unwrap();
        let run = |pid, polls| {
            helper(pid, app, &open, polls)
                .env("EXPECTED", app)
                .env("WATCH", pid.to_string())
                .env("CALLS", &calls)
                .spawn()
                .unwrap()
        };
        let timeout = run(std::process::id(), 1).wait().unwrap();
        assert!(!timeout.success());
        assert!(!calls.exists());
        let mut old = Command::new("/bin/sleep").arg("1").spawn().unwrap();
        let mut launcher = run(old.id(), 100);
        old.wait().unwrap();
        assert!(launcher.wait().unwrap().success());
        assert_eq!(fs::read_to_string(calls).unwrap(), "first\nretry\n");
        fs::remove_dir_all(dir).unwrap();
    }
}
