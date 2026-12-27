//! The menu bar item's menu: up to three lines from the core's morning brief,
//! then Ask, Open, "Open Uuli when I log in" and Quit. A thread asks the core
//! for the lines once a minute and rebuilds the menu when they or the login
//! item change. On the Mac the same thread then asks for a notice to post
//! (`notice`).

use std::sync::{Mutex, Once};
use std::thread::{self, sleep};
use std::time::Duration;

#[cfg(target_os = "macos")]
use tauri::menu::CheckMenuItem;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Wry};

use crate::server;
use login::Login;

/// The menu bar item's id.
pub const TRAY: &str = "uuli";
/// Each brief line's id is this plus its place, `line-0` to `line-2`.
pub const LINE: &str = "line-";
pub const ASK: &str = "ask";
/// "Show Uuli over my apps": the pill, on the Mac.
#[cfg(target_os = "macos")]
pub const PILL: &str = "pill";
pub const OPEN: &str = "open";
#[cfg(target_os = "macos")]
pub const LOGIN: &str = "login";
pub const QUIT: &str = "quit";

/// The core already cleans each line and sends at most this many; the shell
/// keeps the bound so a wrong reply cannot fill the menu.
const MAX_LINES: usize = 3;
const MENU_PATH: &str = "/api/menu";
/// Fresh enough for a morning brief, so no hook runs when the menu opens.
const REFRESH: Duration = Duration::from_secs(60);

/// What the menu shows now, so a refresh rebuilds it only on a change.
#[derive(PartialEq)]
struct Shown {
    lines: Vec<String>,
    login: Login,
}

static SHOWN: Mutex<Option<Shown>> = Mutex::new(None);

/// The brief's lines from the core's reply: one per line break, trimmed,
/// empty ones dropped, at most three.
pub fn parse_lines(body: &str) -> Vec<String> {
    body.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(MAX_LINES)
        .map(String::from)
        .collect()
}

static COUNTS: Mutex<(Option<MenuItem<Wry>>, String)> = Mutex::new((None, String::new()));
pub fn show_counts(app: &AppHandle, summary: &str) {
    let item = {
        let mut state = COUNTS.lock().unwrap_or_else(|e| e.into_inner());
        state.1 = summary.into();
        state.0.clone()
    };
    if let Some(item) = item {
        let _ = item.set_text(summary);
    }
    if let Some(tray) = app.tray_by_id(TRAY) {
        let name = if crate::desktop_dev(app) {
            "Uuli Dev"
        } else {
            "Uuli"
        };
        let _ = tray.set_tooltip(Some(format!("{name} · {summary}")));
    }
}

/// The whole menu. Each brief line opens Uuli when clicked.
pub fn build(app: &AppHandle, lines: &[String], _login: Login) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    let status = MenuItem::with_id(app, "activity", "Checking activity…", false, None::<&str>)?;
    let summary = {
        let mut state = COUNTS.lock().unwrap_or_else(|e| e.into_inner());
        state.0 = Some(status.clone());
        state.1.clone()
    };
    if !summary.is_empty() {
        status.set_text(&summary)?;
    }
    menu.append(&status)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    if crate::desktop_dev(app) {
        menu.append(&MenuItem::with_id(
            app,
            OPEN,
            "Show Uuli Dev",
            true,
            None::<&str>,
        )?)?;
        menu.append(&MenuItem::with_id(
            app,
            QUIT,
            "Quit Uuli Dev",
            true,
            None::<&str>,
        )?)?;
        return Ok(menu);
    }
    for (place, line) in lines.iter().enumerate() {
        let id = format!("{LINE}{place}");
        menu.append(&MenuItem::with_id(app, id, line, true, None::<&str>)?)?;
    }
    if !lines.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    #[cfg(target_os = "macos")]
    let item = _login.item();
    menu.append_items(&[&MenuItem::with_id(
        app,
        ASK,
        if cfg!(target_os = "linux") {
            "Ask Uuli"
        } else {
            "Ask Uuli about this app"
        },
        true,
        crate::overlay::supports_shortcut().then_some("Ctrl+Alt+U"),
    )?])?;
    #[cfg(target_os = "macos")]
    menu.append(&CheckMenuItem::with_id(
        app,
        PILL,
        "Show Uuli over my apps",
        true,
        crate::pill::shown(),
        None::<&str>,
    )?)?;
    menu.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, OPEN, "Show Uuli", true, None::<&str>)?,
        #[cfg(target_os = "macos")]
        &CheckMenuItem::with_id(
            app,
            LOGIN,
            item.label,
            item.enabled,
            item.checked,
            None::<&str>,
        )?,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, QUIT, "Quit Uuli", true, None::<&str>)?,
    ])?;
    Ok(menu)
}

/// Starts the thread that refreshes the lines and, on macOS and Linux, posts notices.
/// Safe to call each time the core answers; only the first call starts it.
pub fn start(app: AppHandle, port: u16) {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        thread::spawn(move || loop {
            refresh(&app, port);
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            notice::poll(&app, port);
            sleep(REFRESH);
        });
    });
}

/// Turns the login item on or off, then shows its real state. macOS may
/// refuse; the menu then shows what macOS says, and the log says why.
#[cfg(target_os = "macos")]
pub fn toggle_login(app: &AppHandle) {
    let (result, login) = login::toggle();
    if let Err(why) = result {
        crate::say(&format!("the login item did not change: {why}"));
    }
    // Taking what is shown forces the rebuild: the click has already
    // toggled the item's check mark, whatever macOS did.
    let lines = SHOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .map(|shown| shown.lines)
        .unwrap_or_default();
    update(app, lines, login);
}

/// Builds the menu again with the lines it shows: a click has toggled a check mark.
#[cfg(target_os = "macos")]
pub fn rebuild(app: &AppHandle) {
    let lines = SHOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .map(|shown| shown.lines)
        .unwrap_or_default();
    update(app, lines, login::status());
}

fn refresh(app: &AppHandle, port: u16) {
    let lines = match server::get(port, MENU_PATH) {
        Some((200, body)) => parse_lines(&body),
        // A refusal is a bug in the shell or the core, so it is logged. A
        // core that does not answer is restarting, and the supervisor logs
        // that. Either way the menu shows no lines rather than old ones.
        Some((status, _)) => {
            crate::say(&format!("{MENU_PATH} answered {status}"));
            Vec::new()
        }
        None => Vec::new(),
    };
    update(app, lines, login::status());
}

fn update(app: &AppHandle, lines: Vec<String>, login: Login) {
    let next = Shown { lines, login };
    let mut shown = SHOWN.lock().unwrap_or_else(|e| e.into_inner());
    if shown.as_ref() == Some(&next) {
        return;
    }
    let Some(tray) = app.tray_by_id(TRAY) else {
        return;
    };
    match build(app, &next.lines, next.login).and_then(|menu| tray.set_menu(Some(menu))) {
        Ok(()) => *shown = Some(next),
        Err(e) => crate::say(&format!("the menu bar menu was not rebuilt: {e}")),
    }
}

/// The silent desktop notification for a promise due soon. The core decides when
/// one is due, counts the daily cap and holds the switch; the shell only posts.
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod notice {
    use serde::Deserialize;
    use tauri::{AppHandle, Manager};
    #[cfg(target_os = "macos")]
    use tauri_plugin_notification::NotificationExt;

    use crate::server;

    const NOTIFY_PATH: &str = "/api/notify";

    /// One notice as the core sends it. `silent` is not read: the shell never
    /// gives a notification a sound.
    #[derive(Debug, PartialEq, Eq, Deserialize)]
    pub struct Notice {
        pub title: String,
        /// The promise in the user's own words, if they wrote it.
        pub body: Option<String>,
    }

    /// Asks the core for a notice and posts it, while Uuli's window is not in
    /// front. A refused or broken reply, or a post the desktop refuses, is logged.
    pub fn poll(app: &AppHandle, port: u16) {
        let result = poll_with(
            in_front(app),
            || server::get(port, NOTIFY_PATH),
            |notice| post(app, notice),
        );
        if let Err(why) = result {
            crate::say(&why);
        }
    }

    /// One poll, testable without a real core or notification. While the window
    /// is in front the core is not asked: each notice counts against the cap,
    /// and one posted then would go unseen. The error to log never carries the
    /// notice's words.
    pub(super) fn poll_with(
        in_front: bool,
        ask: impl FnOnce() -> Option<(u16, String)>,
        post: impl FnOnce(Notice) -> Result<(), String>,
    ) -> Result<(), String> {
        if in_front {
            return Ok(());
        }
        match ask() {
            Some((200, body)) => match parse(&body)? {
                Some(notice) => post(notice),
                None => Ok(()),
            },
            Some((status, _)) => Err(format!("{NOTIFY_PATH} answered {status}")),
            // Restarting; the supervisor logs that.
            None => Ok(()),
        }
    }

    /// The core's reply: `null`, or `{ title, body, silent }` with `body` a
    /// string or `null`. The error drops serde's message, which may quote the reply.
    fn parse(body: &str) -> Result<Option<Notice>, String> {
        serde_json::from_str(body)
            .map_err(|_| format!("{NOTIFY_PATH} answered something that is not a notice"))
    }

    /// True when Uuli's main window has the keyboard. When the shell cannot
    /// tell, it counts as in front, so no notice is used up.
    fn in_front(app: &AppHandle) -> bool {
        app.get_webview_window(crate::MAIN)
            .is_some_and(|window| window.is_focused().unwrap_or(true))
    }

    /// Posts the notice with no sound. It opens and focuses nothing; macOS brings
    /// Uuli forward only if the user clicks it.
    #[cfg(target_os = "macos")]
    fn post(app: &AppHandle, notice: Notice) -> Result<(), String> {
        let builder = app.notification().builder().title(notice.title);
        let builder = match notice.body {
            Some(body) => builder.body(body),
            None => builder,
        };
        builder
            .show()
            .map_err(|e| format!("the notification was not shown: {e}"))
    }

    // org.freedesktop.Notifications uses (susssasa{sv}i). The desktop can
    // forward or retain a notification. Keep the promise text inside Uuli.
    #[cfg(target_os = "linux")]
    fn message(title: &str) -> gio::glib::Variant {
        use gio::glib::variant::ToVariant;
        let hints = std::collections::BTreeMap::from([
            ("suppress-sound", true.to_variant()),
            ("transient", true.to_variant()),
            ("desktop-entry", "Uuli".to_variant()),
        ]);
        (
            "Uuli",
            0_u32,
            "Uuli",
            title,
            "",
            Vec::<String>::new(),
            hints,
            -1_i32,
        )
            .to_variant()
    }

    #[cfg(target_os = "linux")]
    fn post(_: &AppHandle, notice: Notice) -> Result<(), String> {
        const SERVICE: &str = "org.freedesktop.Notifications";
        let cancel = gio::Cancellable::NONE;
        gio::bus_get_sync(gio::BusType::Session, cancel)
            .and_then(|bus| {
                bus.call_sync(
                    Some(SERVICE),
                    "/org/freedesktop/Notifications",
                    SERVICE,
                    "Notify",
                    Some(&message(&notice.title)),
                    None,
                    gio::DBusCallFlags::NONE,
                    2000,
                    cancel,
                )
            })
            .map(|_| ())
            .map_err(|_| "the desktop did not accept the reminder".to_owned())
    }

    #[cfg(all(test, target_os = "linux"))]
    #[test]
    fn linux_reminders_are_silent_transient_and_have_no_body() {
        let args = message("A promise is due soon.");
        assert_eq!(args.type_().as_str(), "(susssasa{sv}i)");
        assert_eq!(args.child_value(4).str(), Some(""));
        let hints = args
            .child_value(6)
            .get::<std::collections::HashMap<String, gio::glib::Variant>>()
            .unwrap();
        for name in ["suppress-sound", "transient"] {
            assert_eq!(hints[name].get::<bool>(), Some(true));
        }
    }
}

// No login switch in the Windows tray. A disabled “in the installed app”
// would send someone already running the installed app looking for another one.
#[cfg(not(target_os = "macos"))]
pub mod login {
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub struct Login;

    pub fn status() -> Login {
        Login
    }
}

/// "Open Uuli when I log in", through macOS's own login items
/// (`SMAppService`), so Uuli writes no LaunchAgent of its own.
#[cfg(target_os = "macos")]
pub mod login {
    use std::path::Path;

    #[cfg(target_os = "macos")]
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    const LABEL: &str = "Open Uuli when I log in";
    const LABEL_UNAVAILABLE: &str = "Open Uuli when I log in (in the installed app)";
    const LABEL_NEEDS_APPROVAL: &str =
        "Open Uuli when I log in (allow it in System Settings, Login Items)";

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    #[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
    pub enum Login {
        On,
        Off,
        /// Registered, and macOS waits for the user to allow it in System
        /// Settings. Uuli never opens System Settings itself.
        NeedsApproval,
        /// Not inside Uuli.app, as in `npm run shell`: macOS has no app to
        /// register.
        Unavailable,
    }

    /// How the menu item shows a state.
    #[derive(Debug, PartialEq, Eq)]
    pub struct Item {
        pub label: &'static str,
        /// Checked when the user's switch is on, approved or not, so a
        /// click turns it off.
        pub checked: bool,
        pub enabled: bool,
    }

    impl Login {
        pub fn item(self) -> Item {
            match self {
                Login::On => Item {
                    label: LABEL,
                    checked: true,
                    enabled: true,
                },
                Login::Off => Item {
                    label: LABEL,
                    checked: false,
                    enabled: true,
                },
                Login::NeedsApproval => Item {
                    label: LABEL_NEEDS_APPROVAL,
                    checked: true,
                    enabled: true,
                },
                Login::Unavailable => Item {
                    label: LABEL_UNAVAILABLE,
                    checked: false,
                    enabled: false,
                },
            }
        }
    }

    /// True when the shell runs as `<name>.app/Contents/MacOS/<binary>`.
    #[cfg(any(test, target_os = "macos"))]
    fn in_app_bundle(exe: &Path) -> bool {
        let Some(macos) = exe.parent() else {
            return false;
        };
        macos.ends_with("Contents/MacOS")
            && macos
                .parent()
                .and_then(Path::parent)
                .is_some_and(|app| app.extension().is_some_and(|ext| ext == "app"))
    }

    /// What the login logic needs from macOS. The shell passes the real
    /// `SMAppService`; the tests pass a fake, so no test ever registers Uuli
    /// with macOS or raises its approval prompt.
    #[cfg(target_os = "macos")]
    trait Service {
        /// True inside Uuli.app, the only place macOS can register.
        fn installed(&self) -> bool;
        fn status(&self) -> SMAppServiceStatus;
        fn register(&self) -> Result<(), String>;
        fn unregister(&self) -> Result<(), String>;
    }

    /// The real one: Uuli.app's own entry in macOS's login items.
    #[cfg(target_os = "macos")]
    struct MainApp;

    #[cfg(target_os = "macos")]
    impl Service for MainApp {
        fn installed(&self) -> bool {
            std::env::current_exe().is_ok_and(|exe| in_app_bundle(&exe))
        }

        fn status(&self) -> SMAppServiceStatus {
            // SAFETY: plain ServiceManagement calls with no arguments, safe on
            // any thread.
            unsafe { SMAppService::mainAppService().status() }
        }

        fn register(&self) -> Result<(), String> {
            // SAFETY: as in `status`; failure comes back as an NSError.
            unsafe { SMAppService::mainAppService().registerAndReturnError() }
                .map_err(|e| e.to_string())
        }

        fn unregister(&self) -> Result<(), String> {
            // SAFETY: as in `status`; failure comes back as an NSError.
            unsafe { SMAppService::mainAppService().unregisterAndReturnError() }
                .map_err(|e| e.to_string())
        }
    }

    #[cfg(target_os = "macos")]
    fn status_of(service: &impl Service) -> Login {
        if !service.installed() {
            return Login::Unavailable;
        }
        match service.status() {
            SMAppServiceStatus::Enabled => Login::On,
            SMAppServiceStatus::RequiresApproval => Login::NeedsApproval,
            // NotRegistered. macOS 13 can also say NotFound for an app it
            // has never registered; Register still works there, so it is
            // Off, never Unavailable.
            _ => Login::Off,
        }
    }

    /// A click flips what the item shows, then reads macOS again, because
    /// macOS may refuse or wait for the user's approval. Returns why it did
    /// not change, if it did not, and the state to show.
    #[cfg(target_os = "macos")]
    fn toggle_with(service: &impl Service) -> (Result<(), String>, Login) {
        let on = !status_of(service).item().checked;
        let result = if !service.installed() {
            Err("not running from Uuli.app".to_string())
        } else if on {
            service.register()
        } else {
            service.unregister()
        };
        (result, status_of(service))
    }

    /// On by default: the first time Uuli.app runs, it adds itself to the
    /// login items, once. The marker file keeps a later Off the user's: Uuli
    /// never turns it back on. Outside Uuli.app nothing is marked, so the
    /// installed app still does this on its own first run.
    #[cfg(target_os = "macos")]
    fn on_by_default_with(service: &impl Service, marker: &Path) -> Result<(), String> {
        if marker.exists() || !service.installed() {
            return Ok(());
        }
        let result = match status_of(service) {
            Login::Off => service.register(),
            _ => Ok(()),
        };
        std::fs::write(marker, "").map_err(|e| format!("the marker was not kept: {e}"))?;
        result
    }

    #[cfg(target_os = "macos")]
    pub fn on_by_default(marker: &Path) -> Result<(), String> {
        on_by_default_with(&MainApp, marker)
    }

    #[cfg(target_os = "macos")]
    pub fn status() -> Login {
        status_of(&MainApp)
    }

    #[cfg(target_os = "macos")]
    pub fn toggle() -> (Result<(), String>, Login) {
        toggle_with(&MainApp)
    }

    #[cfg(test)]
    mod tests {
        use super::{in_app_bundle, Item, Login};
        use std::path::Path;

        #[test]
        fn the_login_item_shows_each_state_in_the_designers_words() {
            let shown = |login: Login| {
                let Item {
                    label,
                    checked,
                    enabled,
                } = login.item();
                (label, checked, enabled)
            };
            assert_eq!(shown(Login::On), ("Open Uuli when I log in", true, true));
            assert_eq!(shown(Login::Off), ("Open Uuli when I log in", false, true));
            assert_eq!(
                shown(Login::NeedsApproval),
                (
                    "Open Uuli when I log in (allow it in System Settings, Login Items)",
                    true,
                    true
                )
            );
            assert_eq!(
                shown(Login::Unavailable),
                (
                    "Open Uuli when I log in (in the installed app)",
                    false,
                    false
                )
            );
        }

        #[test]
        fn only_a_binary_inside_an_app_bundle_counts_as_installed() {
            assert!(in_app_bundle(Path::new(
                "/Applications/Uuli.app/Contents/MacOS/uuli"
            )));
            assert!(!in_app_bundle(Path::new(
                "/repo/apps/desktop/src-tauri/target/debug/uuli"
            )));
            assert!(!in_app_bundle(Path::new("/tmp/Contents/MacOS/uuli")));
            assert!(!in_app_bundle(Path::new(
                "/Applications/Uuli.app/Contents/Resources/uuli"
            )));
            assert!(!in_app_bundle(Path::new("uuli")));
        }

        /// The login logic run on a fake macOS: it records each call and
        /// answers the statuses and errors a test chooses. No test calls the
        /// real `SMAppService`.
        #[cfg(target_os = "macos")]
        mod with_a_fake_macos {
            use super::super::{on_by_default_with, status_of, toggle_with, Login, Service};
            use objc2_service_management::SMAppServiceStatus;
            use std::cell::RefCell;
            use std::collections::VecDeque;

            struct Fake {
                installed: bool,
                /// What each status read answers, in order.
                statuses: RefCell<VecDeque<SMAppServiceStatus>>,
                /// What register and unregister answer.
                refusal: Option<&'static str>,
                calls: RefCell<Vec<&'static str>>,
            }

            impl Fake {
                fn new(statuses: &[SMAppServiceStatus]) -> Fake {
                    Fake {
                        installed: true,
                        statuses: RefCell::new(statuses.iter().copied().collect()),
                        refusal: None,
                        calls: RefCell::new(Vec::new()),
                    }
                }

                fn answer(&self, call: &'static str) -> Result<(), String> {
                    self.calls.borrow_mut().push(call);
                    self.refusal.map_or(Ok(()), |why| Err(why.to_string()))
                }
            }

            impl Service for Fake {
                fn installed(&self) -> bool {
                    self.installed
                }

                fn status(&self) -> SMAppServiceStatus {
                    self.calls.borrow_mut().push("status");
                    self.statuses
                        .borrow_mut()
                        .pop_front()
                        .expect("macOS was asked for the status more often than the test expects")
                }

                fn register(&self) -> Result<(), String> {
                    self.answer("register")
                }

                fn unregister(&self) -> Result<(), String> {
                    self.answer("unregister")
                }
            }

            #[test]
            fn the_first_run_of_the_app_turns_it_on_once_and_a_later_off_stays_off() {
                let dir = std::env::temp_dir().join(format!("uuli-login-{}", std::process::id()));
                std::fs::create_dir_all(&dir).unwrap();
                let marker = dir.join("login-item-set");
                let _ = std::fs::remove_file(&marker);

                let mac = Fake::new(&[SMAppServiceStatus::NotRegistered]);
                assert_eq!(on_by_default_with(&mac, &marker), Ok(()));
                assert_eq!(*mac.calls.borrow(), ["status", "register"]);
                assert!(marker.exists());

                // The user turned it off since: the next launch leaves it off.
                let later = Fake::new(&[]);
                assert_eq!(on_by_default_with(&later, &marker), Ok(()));
                assert!(later.calls.borrow().is_empty());

                // Outside Uuli.app nothing is registered or marked.
                std::fs::remove_file(&marker).unwrap();
                let mut dev = Fake::new(&[]);
                dev.installed = false;
                assert_eq!(on_by_default_with(&dev, &marker), Ok(()));
                assert!(dev.calls.borrow().is_empty());
                assert!(!marker.exists());
                let _ = std::fs::remove_dir_all(&dir);
            }

            #[test]
            fn a_click_when_off_registers_and_shows_what_macos_says_next() {
                let mac = Fake::new(&[
                    SMAppServiceStatus::NotRegistered,
                    SMAppServiceStatus::Enabled,
                ]);
                assert_eq!(toggle_with(&mac), (Ok(()), Login::On));
                assert_eq!(*mac.calls.borrow(), ["status", "register", "status"]);
            }

            #[test]
            fn a_click_when_on_unregisters() {
                let mac = Fake::new(&[
                    SMAppServiceStatus::Enabled,
                    SMAppServiceStatus::NotRegistered,
                ]);
                assert_eq!(toggle_with(&mac), (Ok(()), Login::Off));
                assert_eq!(*mac.calls.borrow(), ["status", "unregister", "status"]);
            }

            #[test]
            fn a_click_while_macos_waits_for_approval_unregisters_because_the_item_is_checked() {
                let mac = Fake::new(&[
                    SMAppServiceStatus::RequiresApproval,
                    SMAppServiceStatus::NotRegistered,
                ]);
                assert_eq!(toggle_with(&mac), (Ok(()), Login::Off));
                assert_eq!(*mac.calls.borrow(), ["status", "unregister", "status"]);
            }

            #[test]
            fn outside_uuli_app_nothing_asks_macos_and_a_click_says_why() {
                let mac = Fake {
                    installed: false,
                    ..Fake::new(&[])
                };
                assert_eq!(status_of(&mac), Login::Unavailable);
                assert_eq!(
                    toggle_with(&mac),
                    (
                        Err("not running from Uuli.app".to_string()),
                        Login::Unavailable
                    )
                );
                assert!(mac.calls.borrow().is_empty());
            }

            #[test]
            fn a_refused_register_comes_back_in_macos_words_and_the_state_is_read_again() {
                let mac = Fake {
                    refusal: Some("Operation not permitted"),
                    ..Fake::new(&[
                        SMAppServiceStatus::NotRegistered,
                        SMAppServiceStatus::RequiresApproval,
                    ])
                };
                assert_eq!(
                    toggle_with(&mac),
                    (
                        Err("Operation not permitted".to_string()),
                        Login::NeedsApproval
                    )
                );
                assert_eq!(*mac.calls.borrow(), ["status", "register", "status"]);
            }

            #[test]
            fn each_macos_status_shows_the_designers_label() {
                let shown = |status| {
                    let login = status_of(&Fake::new(&[status]));
                    (login, login.item().label)
                };
                assert_eq!(
                    shown(SMAppServiceStatus::Enabled),
                    (Login::On, "Open Uuli when I log in")
                );
                assert_eq!(
                    shown(SMAppServiceStatus::NotRegistered),
                    (Login::Off, "Open Uuli when I log in")
                );
                assert_eq!(
                    shown(SMAppServiceStatus::NotFound),
                    (Login::Off, "Open Uuli when I log in")
                );
                assert_eq!(
                    shown(SMAppServiceStatus::RequiresApproval),
                    (
                        Login::NeedsApproval,
                        "Open Uuli when I log in (allow it in System Settings, Login Items)"
                    )
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse_lines;

    #[test]
    fn parse_lines_keeps_each_line_in_order_trimmed() {
        let body = "1 promise slipping: Halden deck\r\n  Next meeting: Design review, 9:30 \n3 waiting on you";
        assert_eq!(
            parse_lines(body),
            [
                "1 promise slipping: Halden deck",
                "Next meeting: Design review, 9:30",
                "3 waiting on you",
            ]
        );
    }

    #[test]
    fn parse_lines_drops_empty_lines_and_keeps_at_most_three() {
        let body = "\none\n\n  \ntwo\nthree\nfour\n";
        assert_eq!(parse_lines(body), ["one", "two", "three"]);
    }

    #[test]
    fn parse_lines_shows_the_nothing_waiting_line_as_one_line() {
        assert_eq!(
            parse_lines("Nothing needs you right now."),
            ["Nothing needs you right now."]
        );
        assert!(parse_lines("").is_empty());
    }
}

/// The notice logic with a fake window state, core reply and poster.
#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod notice_tests {
    use super::notice::{poll_with, Notice};
    use std::cell::RefCell;

    const DUE: &str =
        r#"{"title":"A promise is due soon.","body":"Send Mara the deck","silent":true}"#;

    /// One poll: whether the core was asked, what was posted, and what the shell would log.
    fn poll(in_front: bool, reply: Option<(u16, &str)>) -> (bool, Vec<Notice>, Result<(), String>) {
        let asked = RefCell::new(false);
        let posted = RefCell::new(Vec::new());
        let result = poll_with(
            in_front,
            || {
                *asked.borrow_mut() = true;
                reply.map(|(status, body)| (status, body.to_string()))
            },
            |notice| {
                posted.borrow_mut().push(notice);
                Ok(())
            },
        );
        (asked.into_inner(), posted.into_inner(), result)
    }

    #[test]
    fn a_notice_due_posts_its_title_and_body_while_the_window_is_not_in_front() {
        let (asked, posted, result) = poll(false, Some((200, DUE)));
        assert!(asked);
        assert_eq!(
            posted,
            [Notice {
                title: "A promise is due soon.".to_string(),
                body: Some("Send Mara the deck".to_string()),
            }]
        );
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn while_the_window_is_in_front_the_core_is_not_asked_so_no_banner_is_used_up() {
        let (asked, posted, result) = poll(true, Some((200, DUE)));
        assert!(!asked);
        assert!(posted.is_empty());
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn a_null_answer_posts_nothing() {
        let (asked, posted, result) = poll(false, Some((200, "null")));
        assert!(asked);
        assert!(posted.is_empty());
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn a_notice_with_no_body_posts_the_title_alone() {
        let (_, posted, _) = poll(
            false,
            Some((
                200,
                r#"{"title":"A promise is due soon.","body":null,"silent":true}"#,
            )),
        );
        assert_eq!(
            posted,
            [Notice {
                title: "A promise is due soon.".to_string(),
                body: None,
            }]
        );
    }

    #[test]
    fn a_core_that_does_not_answer_posts_nothing_and_logs_nothing() {
        let (asked, posted, result) = poll(false, None);
        assert!(asked);
        assert!(posted.is_empty());
        assert_eq!(result, Ok(()));
    }

    #[test]
    fn a_refusal_or_a_reply_that_is_not_a_notice_posts_nothing_and_is_logged_without_its_words() {
        for (status, body) in [
            (500, DUE),
            (200, "Send Mara the deck"),
            (200, r#"{"body":"Send Mara the deck","silent":true}"#),
        ] {
            let (_, posted, result) = poll(false, Some((status, body)));
            assert!(posted.is_empty(), "{status} {body}");
            let why = result.expect_err(body);
            assert!(why.starts_with("/api/notify "), "{why}");
            assert!(!why.contains("Mara"), "{why}");
        }
    }

    #[test]
    fn a_post_that_fails_is_logged() {
        let result = poll_with(
            false,
            || Some((200, DUE.to_string())),
            |_| Err("the notification was not shown: no".to_string()),
        );
        assert_eq!(
            result,
            Err("the notification was not shown: no".to_string())
        );
    }
}
