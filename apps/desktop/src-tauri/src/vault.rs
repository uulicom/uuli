//! Keep the installed app's new data directory inside an encrypted APFS image.
use crate::server::{is_key, new_key, private_dir};
use security_framework::passwords::{get_generic_password, set_generic_password};
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

const SERVICE: &str = "ai.uuli.memory";
pub(crate) const LOCKED: &str = "Uuli could not unlock memory. Unlock your login Keychain and try again. Keep the Uuli folder and its Keychain item together.";
const DISK: &str = "Uuli could not open its encrypted disk. Check free space and restart your Mac. Your memory was not reset.";
static ACTIVE: Mutex<Option<PathBuf>> = Mutex::new(None);

#[path = "migration.rs"]
mod migration;
pub use migration::migrate_if_requested;

#[link(name = "LocalAuthentication", kind = "framework")]
extern "C" {}

/// Optional window lock before mounting. Runs on the startup thread, never the UI thread.
/// LAPolicyDeviceOwnerAuthentication permits the Mac password if Touch ID is unavailable.
pub fn allow_launch(dir: &Path) -> bool {
    use objc2::{
        class, msg_send,
        rc::Retained,
        runtime::{AnyObject, Bool},
    };
    use objc2_foundation::ns_string;
    match dir.join("require-unlock").try_exists() {
        Ok(false) => return true,
        Err(_) => return false,
        Ok(true) => {}
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    let answer = block2::RcBlock::new(move |success: Bool, _error: *mut AnyObject| {
        let _ = sender.send(success.as_bool());
    });
    // SAFETY: evaluatePolicy:localizedReason:reply: takes an NSInteger, an NSString
    // and a copied block with the (BOOL, NSError *) reply. No pointer leaves the reply.
    unsafe {
        let context: Retained<AnyObject> = msg_send![class!(LAContext), new];
        let _: () = msg_send![&*context,evaluatePolicy:2isize, localizedReason:ns_string!("Open your Uuli memory"), reply:&*answer];
        receiver
            .recv_timeout(std::time::Duration::from_secs(120))
            .unwrap_or(false)
    }
}

fn image(dir: &Path) -> PathBuf {
    dir.join("Memory.sparsebundle")
}

fn disk(args: &[&str], file: &Path, pass: Option<&[u8]>) -> io::Result<()> {
    let mut child = Command::new("/usr/bin/hdiutil")
        .args(args)
        .arg(file)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let write = if let Some(key) = pass {
        let mut input = child.stdin.take().unwrap();
        input.write_all(key).and_then(|_| input.write_all(&[0]))
    } else {
        drop(child.stdin.take());
        Ok(())
    };
    if !child.wait()?.success() {
        return Err(io::Error::other(DISK));
    }
    write
}

fn mounted(path: &Path) -> bool {
    let Some(root) = path.parent() else {
        return false;
    };
    matches!((root.metadata(),path.symlink_metadata()),(Ok(a),Ok(b)) if b.is_dir() && a.dev()!=b.dev())
}

fn check_mount_point(volume: &Path) -> io::Result<()> {
    match volume.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
        Ok(meta) if !meta.is_dir() => return Err(io::Error::other(DISK)),
        Ok(_) => {}
    }

    // A crash can leave macOS's mount marker behind. Let macOS clean it up on eject.
    for entry in volume.read_dir()? {
        let entry = entry?;
        let meta = entry.metadata()?;
        if entry.file_name() != ".autodiskmounted"
            || !meta.is_file()
            || meta.len() != 0
            || meta.nlink() != 1
        {
            return Err(io::Error::other(DISK));
        }
    }
    Ok(())
}

fn attach(dir: &Path, key: &[u8], fresh: bool) -> io::Result<PathBuf> {
    let volume = dir.join("Unlocked");
    let file = image(dir);
    if fresh {
        if mounted(&volume) {
            return Err(io::Error::other(DISK));
        }
        disk(
            &[
                "create",
                "-size",
                "128g",
                "-type",
                "SPARSEBUNDLE",
                "-fs",
                "APFS",
                "-volname",
                "Uuli Memory",
                "-encryption",
                "AES-256",
                "-stdinpass",
            ],
            &file,
            Some(key),
        )?;
    }
    if !file.symlink_metadata()?.is_dir() {
        return Err(io::Error::other(DISK));
    }
    if !mounted(&volume) {
        check_mount_point(&volume)?;
        disk(
            &[
                "attach",
                "-owners",
                "on",
                "-nobrowse",
                "-noautoopen",
                "-stdinpass",
                "-mountpoint",
                volume.to_str().ok_or_else(|| io::Error::other(DISK))?,
            ],
            &file,
            Some(key),
        )?;
    }
    if !mounted(&volume) {
        return Err(io::Error::other(DISK));
    }
    Ok(volume)
}

fn legacy(dir: &Path) -> io::Result<bool> {
    Ok(dir.join("postgres").try_exists()? || dir.join("db").try_exists()?)
}

pub fn open(dir: &Path) -> Result<PathBuf, &'static str> {
    private_dir(dir).map_err(|_| DISK)?;
    let mut active = ACTIVE.lock().map_err(|_| DISK)?;
    let marker = dir.join("memory-id");
    let pending = dir.join("memory-new-id");
    let starting = !marker.try_exists().map_err(|_| DISK)?;
    let reserved = pending.try_exists().map_err(|_| DISK)?;
    let exists = image(dir).try_exists().map_err(|_| DISK)?;
    if starting && !reserved {
        if exists {
            return Err(LOCKED);
        }
        if legacy(dir).map_err(|_| DISK)? {
            return Ok(dir.to_owned());
        }
    }
    let account = if starting && !reserved {
        let id = new_key().map_err(|_| LOCKED)?;
        let secret = new_key().map_err(|_| LOCKED)?;
        set_generic_password(SERVICE, &id, secret.as_bytes()).map_err(|_| LOCKED)?;
        // Reserve the profile before creating the disk. Never replace a missing key.
        File::create_new(&pending)
            .and_then(|mut f| {
                f.write_all(id.as_bytes())?;
                f.sync_all()
            })
            .map_err(|_| DISK)?;
        id
    } else {
        fs::read_to_string(if starting { &pending } else { &marker }).map_err(|_| LOCKED)?
    };
    if !is_key(&account) {
        return Err(LOCKED);
    }
    let mut key = get_generic_password(SERVICE, &account).map_err(|_| LOCKED)?;
    let already = mounted(&dir.join("Unlocked"));
    let result = attach(dir, &key, starting && !exists);
    key.fill(0);
    let volume = result.map_err(|_| DISK)?;
    if !already {
        *active = Some(volume.clone());
    }
    let stamp = volume.join(".profile");
    if starting
        && !already
        && !stamp.try_exists().map_err(|_| DISK)?
        && !volume.join("Data").try_exists().map_err(|_| DISK)?
    {
        File::create_new(&stamp)
            .and_then(|mut f| f.write_all(account.as_bytes()))
            .map_err(|_| DISK)?;
    }
    if fs::read_to_string(stamp).map_err(|_| DISK)? != account {
        return Err(LOCKED);
    }
    fs::set_permissions(&volume, fs::Permissions::from_mode(0o700)).map_err(|_| DISK)?;
    *active = Some(volume.clone());
    if starting {
        fs::rename(pending, marker).map_err(|_| DISK)?;
    }
    Ok(volume.join("Data"))
}

pub fn check(home: &Path) -> io::Result<()> {
    let active = ACTIVE.lock().map_err(|_| io::Error::other(DISK))?;
    if let Some(path) = active.as_ref() {
        if !mounted(path) || home != path.join("Data") {
            return Err(io::Error::other(DISK));
        }
    }
    Ok(())
}

pub fn close() {
    if let Ok(mut active) = ACTIVE.lock() {
        if let Some(volume) = active.take() {
            for delay in [100, 200, 400, 600, 800, 1000, 1200, 0] {
                if !mounted(&volume) || disk(&["detach"], &volume, None).is_ok() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            eprintln!(
                "Uuli could not unmount memory. Quit any other app using it and eject Uuli Memory."
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_regular_directory_is_never_an_unlocked_volume() {
        let dir = std::env::temp_dir().join(new_key().unwrap());
        private_dir(&dir).unwrap();
        assert!(!mounted(&dir));
        assert!(allow_launch(&dir));
        assert!(!legacy(&dir).unwrap());
        fs::write(dir.join("memory-id"), "incomplete").unwrap();
        assert!(open(&dir).is_err());
        fs::remove_file(dir.join("memory-id")).unwrap();
        private_dir(&dir.join("postgres")).unwrap();
        assert!(legacy(&dir).unwrap());
        assert_eq!(open(&dir).unwrap(), dir);
        assert!(!image(&dir).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_an_empty_mac_mount_marker_can_remain() {
        let dir = std::env::temp_dir().join(new_key().unwrap());
        private_dir(&dir).unwrap();
        let volume = dir.join("Unlocked");
        let marker = volume.join(".autodiskmounted");
        check_mount_point(&volume).unwrap();
        fs::create_dir(&volume).unwrap();
        check_mount_point(&volume).unwrap();
        File::create_new(&marker).unwrap();
        check_mount_point(&volume).unwrap();
        assert!(marker.exists());

        let other = volume.join("other");
        fs::write(&other, b"keep").unwrap();
        assert!(check_mount_point(&volume).is_err());
        assert_eq!(fs::read(&other).unwrap(), b"keep");
        fs::remove_file(other).unwrap();
        fs::write(&marker, b"keep").unwrap();
        assert!(check_mount_point(&volume).is_err());
        assert_eq!(fs::read(&marker).unwrap(), b"keep");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn mount_point_and_marker_cannot_be_links() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(new_key().unwrap());
        private_dir(&dir).unwrap();
        let volume = dir.join("Unlocked");
        let target = dir.join("target");
        symlink(&target, &volume).unwrap();
        assert!(check_mount_point(&volume).is_err());
        fs::create_dir(&target).unwrap();
        assert!(check_mount_point(&volume).is_err());
        fs::remove_file(&volume).unwrap();
        fs::create_dir(&volume).unwrap();

        let marker = volume.join(".autodiskmounted");
        let empty = target.join("empty");
        File::create_new(&empty).unwrap();
        symlink(&empty, &marker).unwrap();
        assert!(check_mount_point(&volume).is_err());
        fs::remove_file(&marker).unwrap();
        fs::hard_link(&empty, &marker).unwrap();
        assert!(check_mount_point(&volume).is_err());
        fs::remove_file(&marker).unwrap();
        fs::create_dir(&marker).unwrap();
        assert!(check_mount_point(&volume).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[ignore = "mounts a disposable encrypted Mac disk, never uses the login Keychain"]
    fn encrypted_round_trip() {
        let dir = std::env::temp_dir().join(new_key().unwrap());
        private_dir(&dir).unwrap();
        let pass = new_key().unwrap();
        let path = attach(&dir, pass.as_bytes(), true).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(attach(&dir, pass.as_bytes(), true).is_err());
        fs::write(path.join("test"), b"invented").unwrap();
        disk(&["detach"], &path, None).unwrap();
        assert!(!mounted(&path));
        assert!(attach(&dir, b"wrong", false).is_err());
        fs::create_dir_all(&path).unwrap();
        File::create_new(path.join(".autodiskmounted")).unwrap();
        let path = attach(&dir, pass.as_bytes(), false).unwrap();
        assert_eq!(fs::read(path.join("test")).unwrap(), b"invented");
        disk(&["detach"], &path, None).unwrap();
        assert!(!mounted(&path));
        fs::remove_dir_all(dir).unwrap();
    }
}
