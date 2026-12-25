//! Launch settings belong to the signed-in OS user. The webview supplies
//! only a switch value. Paths and startup commands come from the shell.
use std::io;

#[cfg(any(target_os = "linux", windows))]
use tauri::{Manager, WebviewWindow};
#[cfg(any(target_os = "linux", windows))]
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[cfg(any(target_os = "linux", windows))]
#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Setting {
    Login,
    #[cfg(target_os = "linux")]
    Background,
}

#[cfg(any(target_os = "linux", windows))]
#[derive(serde::Serialize)]
pub struct Preferences {
    login: Option<bool>,
    installed: bool,
    #[cfg(target_os = "linux")]
    background: Option<bool>,
}

#[cfg(any(target_os = "linux", windows))]
#[tauri::command(async)]
pub fn desktop_startup(
    window: WebviewWindow,
    change: Option<(Setting, bool)>,
) -> Result<Preferences, ()> {
    use std::sync::Mutex;
    static EDIT: Mutex<()> = Mutex::new(());
    let app = window.app_handle();
    let dev = crate::desktop_dev(app);
    let page = window.url().map_err(|_| ())?;
    if window.label() != crate::MAIN
        || page.scheme() != "http"
        || page.host_str() != Some("127.0.0.1")
        || page.port() != Some(if dev { 4610 } else { crate::env::port() })
        || !matches!(page.path(), "/settings" | "/settings/")
        || crate::windows_sample()
        || std::env::args_os().any(|arg| arg == "--fresh")
    {
        return Err(());
    }
    let installed = !cfg!(debug_assertions)
        && app.config().identifier == "ai.uuli.desktop"
        && crate::env::one_instance(crate::env::port())
        && std::env::var_os("UULI_SERVER_URL").is_none();
    if let Some((setting, enabled)) = change {
        let _guard = EDIT.try_lock().map_err(|_| ())?;
        if !window.is_focused().unwrap_or(false) {
            return Err(());
        }
        match setting {
            Setting::Login if installed => {
                if !enabled
                    || window
                        .dialog()
                        .message("Open Uuli automatically whenever you sign in to this computer?")
                        .title("Open at login")
                        .buttons(MessageDialogButtons::OkCancelCustom(
                            "Open at login".into(),
                            "Cancel".into(),
                        ))
                        .parent(&window)
                        .blocking_show()
                {
                    login::set(enabled).map_err(|_| ())?;
                }
            }
            Setting::Login => return Err(()),
            #[cfg(target_os = "linux")]
            Setting::Background => linux::remember(app, enabled).map_err(|_| ())?,
        }
    }
    Ok(Preferences {
        installed,
        login: if installed {
            login::status().ok()
        } else {
            None
        },
        #[cfg(target_os = "linux")]
        background: linux::preference(app),
    })
}

#[cfg(any(windows, test))]
fn windows_command(exe: &str) -> io::Result<String> {
    let path = exe.strip_prefix(r"\\?\").unwrap_or(exe);
    let command = format!("\"{path}\"");
    if command.encode_utf16().count() > 260
        || path.contains(['"', '\0', '\n', '\r'])
        || !path.to_ascii_lowercase().ends_with(r"\uuli.exe")
        || path.as_bytes().get(1..3) != Some(b":\\")
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(command)
}

#[cfg(windows)]
mod login {
    use std::io;
    use winreg::{enums::*, RegKey};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME: &str = "ai.uuli.desktop";

    fn command() -> io::Result<String> {
        let exe = std::env::current_exe()?;
        super::windows_command(exe.to_str().ok_or(io::ErrorKind::InvalidInput)?)
    }

    pub fn status() -> io::Result<bool> {
        let expected = command()?;
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let current = user
            .open_subkey(RUN)
            .and_then(|key| key.get_value::<String, _>(NAME));
        match current {
            Ok(value) if value == expected => Ok(true),
            Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub fn set(on: bool) -> io::Result<()> {
        if status()? != on {
            let user = RegKey::predef(HKEY_CURRENT_USER);
            if on {
                user.create_subkey(RUN)?.0.set_value(NAME, &command()?)?;
            } else {
                user.open_subkey_with_flags(RUN, KEY_SET_VALUE)?
                    .delete_value(NAME)?;
            }
        }
        Ok(())
    }
}

#[cfg(any(target_os = "linux", all(test, unix)))]
mod entry {
    use std::os::unix::fs::OpenOptionsExt;
    use std::{
        fs,
        io::{self, Write},
        path::Path,
    };

    // TryExec also keeps the entry inert after a package removal.
    const CONTENTS: &[u8] = b"[Desktop Entry]\nType=Application\nName=Uuli\nTryExec=/usr/bin/uuli\nExec=/usr/bin/uuli\nTerminal=false\n";

    pub fn status(path: &Path) -> io::Result<bool> {
        match fs::symlink_metadata(path) {
            Ok(info)
                if info.is_file()
                    && info.len() == CONTENTS.len() as u64
                    && fs::read(path)? == CONTENTS =>
            {
                Ok(true)
            }
            Ok(_) => Err(io::ErrorKind::AlreadyExists.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub fn set(path: &Path, on: bool) -> io::Result<()> {
        if status(path)? == on {
            return Ok(());
        }
        if !on {
            return fs::remove_file(path);
        }
        fs::create_dir_all(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)?;
        if let Err(error) = file.write_all(CONTENTS) {
            let _ = fs::remove_file(path);
            return Err(error);
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod login {
    use std::{io, path::PathBuf};

    fn path() -> io::Result<PathBuf> {
        if std::env::current_exe()? != std::path::Path::new("/usr/bin/uuli") {
            return Err(io::ErrorKind::Unsupported.into());
        }
        let dir = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|dir| dir.is_absolute())
            .unwrap_or_else(|| crate::env::home().join(".config"));
        Ok(dir.join("autostart/ai.uuli.desktop.desktop"))
    }
    pub fn status() -> io::Result<bool> {
        super::entry::status(&path()?)
    }
    pub fn set(on: bool) -> io::Result<()> {
        super::entry::set(&path()?, on)
    }
}

#[cfg(any(target_os = "linux", all(test, unix)))]
mod background {
    use std::{
        fs,
        io::{self, Write},
        os::unix::fs::OpenOptionsExt,
        path::Path,
    };

    pub fn read(file: &Path) -> Option<bool> {
        let info = fs::symlink_metadata(file).ok()?;
        if !info.is_file() || info.len() != 1 {
            return None;
        }
        match fs::read(file).ok()?.as_slice() {
            b"1" => Some(true),
            b"0" => Some(false),
            _ => None,
        }
    }

    pub fn write(file: &Path, enabled: bool) -> io::Result<()> {
        fs::create_dir_all(file.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        let temp = file.with_extension(format!("{}.tmp", std::process::id()));
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&temp)?;
        let result = out
            .write_all(if enabled { b"1" } else { b"0" })
            .and_then(|_| fs::rename(&temp, file));
        if result.is_err() {
            let _ = fs::remove_file(temp);
        }
        result
    }
}

#[cfg(target_os = "linux")]
pub use linux::{close, install_quit};

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::{
        path::PathBuf,
        sync::atomic::{AtomicBool, Ordering},
    };
    use tauri::AppHandle;
    use tauri_plugin_dialog::MessageDialogResult;

    static ASKING: AtomicBool = AtomicBool::new(false);
    const KEEP: &str = "Keep running";
    const QUIT: &str = "Quit Uuli";

    fn path(app: &AppHandle) -> io::Result<PathBuf> {
        let dir = if crate::desktop_dev(app) {
            crate::env::home().join(".uuli-dev-all")
        } else {
            app.path()
                .app_local_data_dir()
                .map_err(|_| io::ErrorKind::NotFound)?
        };
        Ok(dir.join("background-on-close"))
    }

    pub fn preference(app: &AppHandle) -> Option<bool> {
        super::background::read(&path(app).ok()?)
    }

    pub fn remember(app: &AppHandle, enabled: bool) -> io::Result<()> {
        super::background::write(&path(app)?, enabled)
    }

    fn apply(app: &AppHandle, keep: bool) {
        if !keep {
            app.exit(0);
        } else if let Some(window) = app.get_webview_window(crate::MAIN) {
            // GNOME can lack a tray. Never hide the last way back to Uuli.
            if window.minimize().is_err() {
                crate::say("could not minimize the main window");
            }
        }
    }

    pub fn close(app: &AppHandle) {
        if std::env::args_os().any(|a| a == "--fresh") {
            app.exit(0);
            return;
        }
        if let Some(keep) = preference(app) {
            return apply(app, keep);
        }
        let Some(window) = app.get_webview_window(crate::MAIN) else {
            app.exit(0);
            return;
        };
        if ASKING.swap(true, Ordering::AcqRel) {
            return;
        }
        let handle = app.clone();
        app.dialog().message("Keep Uuli running when you close the window? It will minimize so work can continue. Return with Alt+Tab or press Ctrl+Q in Uuli to quit. Change this anytime in Settings.")
            .title("Closing Uuli")
            .buttons(MessageDialogButtons::YesNoCancelCustom(KEEP.into(), QUIT.into(), "Cancel".into()))
            .parent(&window)
            .show_with_result(move |result| {
                ASKING.store(false, Ordering::Release);
                let keep = match result {
                    MessageDialogResult::Yes => true,
                    MessageDialogResult::No => false,
                    MessageDialogResult::Custom(label) if label == KEEP => true,
                    MessageDialogResult::Custom(label) if label == QUIT => false,
                    _ => return,
                };
                if remember(&handle, keep).is_err() {
                    crate::say("could not remember the window preference");
                }
                apply(&handle, keep);
            });
    }

    // A local shortcut, also available on Wayland without a tray host.
    pub fn install_quit(window: &WebviewWindow) {
        use gtk::{
            gdk::{keys::constants::q, ModifierType as Keys},
            glib::Propagation,
            prelude::*,
        };
        let parent = window.clone();
        let _ = window.with_webview(move |_| {
            let Ok(native) = parent.gtk_window() else {
                return;
            };
            let app = parent.app_handle().clone();
            native.connect_key_press_event(move |_, key| {
                let modifiers = key.state()
                    & (Keys::CONTROL_MASK | Keys::SHIFT_MASK | Keys::MOD1_MASK | Keys::SUPER_MASK);
                if modifiers == Keys::CONTROL_MASK && key.keyval().to_lower() == q {
                    app.exit(0);
                    Propagation::Stop
                } else {
                    Propagation::Proceed
                }
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_uses_one_quoted_local_executable_without_arguments() {
        let exe = r"C:\Program Files\Uuli\uuli.exe";
        assert_eq!(windows_command(exe).unwrap(), format!("\"{exe}\""));
        assert_eq!(
            windows_command(&format!(r"\\?\{exe}")).unwrap(),
            format!("\"{exe}\"")
        );
        for path in [
            r"\\server\uuli.exe",
            r"uuli.exe",
            r"C:\app.exe",
            r#"C:\bad" args\uuli.exe"#,
        ] {
            assert!(windows_command(path).is_err());
        }
        assert!(windows_command(&format!(r"C:\{}\uuli.exe", "x".repeat(260))).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn close_asks_before_the_first_choice_and_remembers_either_answer() {
        let root = std::env::temp_dir().join(format!("uuli-close-{}", std::process::id()));
        let path = root.join("choice");
        assert_eq!(background::read(&path), None);
        for answer in [true, false] {
            background::write(&path, answer).unwrap();
            assert_eq!(background::read(&path), Some(answer));
        }
        std::fs::write(&path, "invalid").unwrap();
        assert_eq!(background::read(&path), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn autostart_is_opt_in_reversible_and_preserves_other_entries() {
        use std::{fs, os::unix::fs::symlink};
        let root = std::env::temp_dir().join(format!("uuli-autostart-{}", std::process::id()));
        let path = root.join("autostart/ai.uuli.desktop.desktop");
        assert!(!entry::status(&path).unwrap());
        entry::set(&path, false).unwrap();
        assert!(!root.exists());
        entry::set(&path, true).unwrap();
        assert!(entry::status(&path).unwrap());
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("\nExec=/usr/bin/uuli\n"));
        entry::set(&path, false).unwrap();
        assert!(!path.exists());
        fs::write(&path, "other app").unwrap();
        assert!(entry::set(&path, true).is_err());
        assert!(entry::set(&path, false).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "other app");
        fs::remove_file(&path).unwrap();
        symlink(root.join("other"), &path).unwrap();
        assert!(entry::set(&path, true).is_err());
        assert!(!root.join("other").exists());
        fs::remove_dir_all(root).unwrap();
    }
}
