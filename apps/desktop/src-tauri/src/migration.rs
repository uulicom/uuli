//! Offline migration of an existing, standard installed Mac profile. The plaintext
//! folder is never the destination. Switch directories in one APFS operation.
use super::*;
use std::ffi::CString;
use std::io::Read;
use std::os::unix::ffi::OsStrExt;

const FAILED: &str = "Uuli could not verify and switch to encrypted memory. It did not replace your original folder. Check free space, quit other copies of Uuli and reopen, then retry in Settings.";
const DONE: &str = "Memory is encrypted. Your verified backup is under ~/Library/Application Support/Uuli Backups. Keep its password safe and copy the backup to another disk.";
const LEFT: &str = "Memory is encrypted. The old unencrypted folder could not be fully removed. Check the Uuli Migration folder in ~/Library/Application Support. Your verified backup is in Uuli Backups.";
const ASK: &str = r#"
set p to text returned of (display dialog "Protect a full backup before encrypting Uuli memory. Choose at least 12 characters. Keep this password safe. Cancel to leave memory unchanged." with title "Uuli" default answer "" with hidden answer)
if (length of p) < 12 then error "Password too short"
set q to text returned of (display dialog "Enter the backup password again to verify it and encrypt your memory." with title "Uuli" default answer "" with hidden answer buttons {"Cancel", "Encrypt"} default button "Encrypt" cancel button "Cancel")
considering case, diacriticals
if p is not q then error "Passwords differ"
end considering
return p
"#;

pub fn migrate_if_requested(dir: &Path) -> Result<Option<&'static str>, &'static str> {
    let request = dir.join("encrypt-on-start");
    if dir != crate::env::home().join("Library/Application Support/Uuli")
        || !request.is_file()
        || !legacy(dir).map_err(|_| FAILED)?
    {
        return Ok(None);
    }
    fs::remove_file(request).map_err(|_| FAILED)?;
    if !dir.symlink_metadata().map_err(|_| FAILED)?.is_dir()
        || dir.join("memory-id").exists()
        || image(dir).exists()
        || dir.join("memory-new-id").exists()
    {
        return Err(FAILED);
    }
    let mut answer = Command::new("/usr/bin/osascript")
        .args(["-e", ASK])
        .output()
        .map_err(|_| FAILED)?;
    if !answer.status.success() {
        return Ok(Some("Encryption cancelled. Choose matching passwords of at least 12 characters when you retry in Settings."));
    }
    let key = &mut answer.stdout;
    if key.last() == Some(&b'\n') {
        key.pop();
    }
    if key.len() < 12 || key.contains(&0) || key.contains(&b'\n') || key.contains(&b'\r') {
        key.fill(0);
        return Err(FAILED);
    }
    let result = migrate(dir, key, open, close);
    key.fill(0);
    result.map(Some).map_err(|_| FAILED)
}

// Refuse links, devices, other volumes and a running database. Verify every
// regular file, including hidden files and the database's write-ahead log.
fn tree(from: &Path, to: &Path, copy: bool) -> io::Result<()> {
    let device = from.metadata()?.dev();
    if copy {
        fs::create_dir(to)?;
        fs::set_permissions(to, from.metadata()?.permissions())?;
    }
    if !to.symlink_metadata()?.is_dir() {
        return Err(io::Error::other(FAILED));
    }
    let mut count = 0;
    for entry in from.read_dir()? {
        let entry = entry?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        let meta = src.symlink_metadata()?;
        if meta.dev() != device || entry.file_name() == "postmaster.pid" {
            return Err(io::Error::other(FAILED));
        }
        if meta.is_dir() {
            tree(&src, &dst, copy)?;
        } else if meta.is_file() {
            if copy {
                fs::copy(&src, &dst)?;
            } else {
                let other = dst.symlink_metadata()?;
                if !other.is_file() || meta.len() != other.len() {
                    return Err(io::Error::other(FAILED));
                }
                let mut a = File::open(src)?;
                let mut b = File::open(dst)?;
                let (mut x, mut y) = (vec![0; 65536], vec![0; 65536]);
                loop {
                    let n = a.read(&mut x)?;
                    if n == 0 {
                        break;
                    }
                    b.read_exact(&mut y[..n])?;
                    if x[..n] != y[..n] {
                        return Err(io::Error::other(FAILED));
                    }
                }
            }
        } else {
            return Err(io::Error::other(FAILED));
        }
        count += 1;
    }
    if !copy && to.read_dir()?.count() != count {
        return Err(io::Error::other(FAILED));
    }
    Ok(())
}

fn backup(dir: &Path, store: &Path, password: &[u8]) -> io::Result<()> {
    let volume = attach(store, password, true)?;
    let copied = tree(dir, &volume.join("Data"), true);
    disk(&["detach"], &volume, None)?;
    copied?;
    let reopened = attach(store, password, false)?;
    let verified = tree(dir, &reopened.join("Data"), false);
    disk(&["detach"], &reopened, None)?;
    verified
}

fn migrate(
    dir: &Path,
    password: &[u8],
    unlock: impl Fn(&Path) -> Result<PathBuf, &'static str>,
    lock: impl Fn(),
) -> io::Result<&'static str> {
    let parent = dir.parent().ok_or_else(|| io::Error::other(FAILED))?;
    let backups = parent.join("Uuli Backups");
    if backups.exists() && !backups.symlink_metadata()?.is_dir() {
        return Err(io::Error::other(FAILED));
    }
    private_dir(&backups)?;
    let name = new_key().map_err(|_| io::Error::other(FAILED))?;
    let store = backups.join(&name);
    fs::create_dir(&store)?;
    private_dir(&store)?;
    backup(dir, &store, password)?;
    let stage = parent.join(format!("Uuli Migration {name}"));
    fs::create_dir(&stage)?;
    private_dir(&stage)?;
    for copy in [true, false] {
        let destination = unlock(&stage).map_err(io::Error::other)?;
        let result = tree(dir, &destination, copy);
        lock();
        result?;
        if mounted(&stage.join("Unlocked")) {
            return Err(io::Error::other(FAILED));
        }
    }
    let a = CString::new(dir.as_os_str().as_bytes())?;
    let b = CString::new(stage.as_os_str().as_bytes())?;
    // SAFETY: both C strings are valid for this call. Swap or do nothing.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // Only after both encrypted copies have been reopened and compared.
    if fs::remove_dir_all(stage).is_err() {
        return Ok(LEFT);
    }
    Ok(DONE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_links_and_detects_same_length_corruption() {
        let root = std::env::temp_dir().join(new_key().unwrap());
        let a = root.join("source");
        let b = root.join("copy");
        private_dir(&a).unwrap();
        fs::write(a.join("text"), b"app").unwrap();
        tree(&a, &b, true).unwrap();
        fs::write(b.join("text"), b"bad").unwrap();
        assert!(tree(&a, &b, false).is_err());
        std::os::unix::fs::symlink(&a, a.join("link")).unwrap();
        assert!(tree(&a, &root.join("next"), true).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "mounts disposable images and never uses the login Keychain"]
    fn migrates_only_after_verified_backup() {
        let root = std::env::temp_dir().join(new_key().unwrap());
        let dir = root.join("Uuli");
        private_dir(&dir.join("postgres")).unwrap();
        let original = dir.join("postgres/invented");
        fs::write(&original, b"test").unwrap();
        let pass = new_key().unwrap();
        let secret = new_key().unwrap();
        let unlock = |p: &Path| {
            let v = attach(p, secret.as_bytes(), !image(p).exists()).unwrap();
            *ACTIVE.lock().unwrap() = Some(v.clone());
            Ok(v.join("Data"))
        };
        assert_eq!(migrate(&dir, pass.as_bytes(), unlock, close).unwrap(), DONE);
        assert!(!original.exists());
        let store = root
            .join("Uuli Backups")
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        for (folder, key) in [(&store, &pass), (&dir, &secret)] {
            let v = attach(folder, key.as_bytes(), false).unwrap();
            assert_eq!(fs::read(v.join("Data/postgres/invented")).unwrap(), b"test");
            disk(&["detach"], &v, None).unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }
}
