//! Uuli desktop. A Tauri shell that runs the core server (Node, as a
//! sidecar) and shows it in a window. What it does, step by step, is in
//! `apps/desktop/CLAUDE.md`.

// A release build on Windows is a windowed app, so it opens no console window of its own.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app_preview;
#[cfg(any(target_os = "macos", windows))]
mod appearance;
#[cfg(target_os = "macos")]
mod artifact;
#[cfg(windows)]
#[path = "artifact_windows.rs"]
mod artifact;
#[cfg(target_os = "linux")]
#[path = "artifact_linux.rs"]
mod artifact;
mod artifact_store;
mod awake;
#[cfg(any(test, not(target_os = "macos")))]
mod desktop_frame;
mod env;
#[cfg(any(target_os = "linux", windows))]
mod hud;
#[cfg(target_os = "linux")]
mod hud_linux;
#[cfg(windows)]
mod hud_windows;
#[cfg(any(test, windows, target_os = "linux"))]
mod lifecycle;
mod menu;
#[cfg(target_os = "linux")]
mod microphone;
mod overlay;
#[cfg(target_os = "macos")]
mod page_zoom;
mod phone_power;
#[cfg(target_os = "macos")]
mod pill;
#[cfg(any(windows, target_os = "linux"))]
mod preview_inspect;
#[cfg(any(windows, target_os = "linux"))]
mod project_box;
mod pty;
#[cfg(target_os = "linux")]
mod renderer;
#[cfg(all(target_os = "macos", debug_assertions))]
mod runtime;
mod server;
#[cfg(target_os = "macos")]
mod spelling;
mod startup;
mod telemetry;
mod tray_lifecycle;
use startup::{Issue, Step};
mod update;
#[cfg(target_os = "macos")]
mod vault;
#[cfg(target_os = "macos")]
mod window_controls;
#[cfg(target_os = "macos")]
mod window_frame;

#[cfg(not(target_os = "linux"))]
use std::env::consts::EXE_SUFFIX;
use std::path::PathBuf;
use std::thread;

use tauri::image::Image;
use tauri::tray::TrayIconBuilder;
use tauri::webview::NewWindowResponse;
#[cfg(not(target_os = "macos"))]
use tauri::window::Color;
use tauri::{
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent, Wry,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use server::Server;

const MAIN: &str = "main";
const LOADING: &str = "loading";
// Let AppKit paint the window in the current appearance until the page is ready.
#[cfg(not(target_os = "macos"))]
const BACKGROUND: Color = Color(0x12, 0x16, 0x1f, 0xff);

#[cfg(debug_assertions)]
mod dev_control;

// Only the locally built Dev launcher has this identifier. Release builds always use
// the bundled server, even if the environment of the calling shell is different.
fn desktop_dev(app: &AppHandle) -> bool {
    cfg!(debug_assertions) && app.config().identifier == "ai.uuli.desktop.dev"
}

// The garden sample has its own port and data. Leave the tray, selection
// shortcut and background work to the user's normal copy of Uuli.
fn windows_sample() -> bool {
    cfg!(windows)
        && ["UULI_WINDOWS_SAMPLE", "UULI_NO_WATCH", "UULI_SANDBOX"]
            .iter()
            .all(|name| std::env::var(*name).as_deref() == Ok("1"))
        && ["UULI_HOME", "UULI_SCAN_HOME"]
            .iter()
            .all(|name| std::env::var_os(*name).is_some_and(|v| !v.is_empty()))
}

#[cfg(target_os = "macos")]
static CLOSING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(target_os = "macos")]
static CLEANUP: std::sync::Once = std::sync::Once::new();

#[cfg(target_os = "macos")]
fn close_services() {
    CLEANUP.call_once(|| {
        let log = shell_log();
        let start = std::time::Instant::now();
        pty::shutdown();
        server::stop();
        let core = start.elapsed();
        let unmount = std::time::Instant::now();
        vault::close();
        server::note(
            log,
            &format!(
                "shutdown core_ms={} vault_ms={}",
                core.as_millis(),
                unmount.elapsed().as_millis()
            ),
        );
    });
}

fn hide_windows(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    window_frame::save(app);
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
}

static SHELL_LOG: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

fn shell_log() -> &'static std::path::Path {
    SHELL_LOG.get_or_init(env::log_file)
}

fn main() {
    #[cfg(any(windows, target_os = "linux"))]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--uuli-preview-inspect")
    {
        std::process::exit(if preview_inspect::run().is_some() {
            0
        } else {
            1
        });
    }
    #[cfg(windows)]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--uuli-acp-tools")
    {
        project_box::acp_tools();
    }
    #[cfg(any(windows, target_os = "linux"))]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--uuli-project-box")
    {
        project_box::enter();
    }
    #[cfg(target_os = "linux")]
    renderer::prepare();
    #[cfg(all(target_os = "macos", debug_assertions))]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == runtime::FLAG)
    {
        if runtime::run().is_err() {
            std::process::exit(1);
        }
        return;
    }
    let builder = tauri::Builder::<Wry>::default();
    // A second Uuli on Windows or Linux brings the running one's window forward and quits, before it
    // starts anything of its own (apps/desktop/CLAUDE.md, step 1). macOS keeps one copy of an
    // app opened from the Finder itself. First, so no other plugin sets up in the copy that quits.
    #[cfg(any(windows, target_os = "linux"))]
    let builder = if env::one_instance(env::port()) {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show(app)
        }))
    } else {
        builder
    };
    let builder = builder.plugin(tauri_plugin_dialog::init());
    // The shortcut plugin uses X11. A Wayland session may have no X server.
    let builder = if overlay::supports_shortcut() {
        builder.plugin(tauri_plugin_global_shortcut::Builder::new().build())
    } else {
        builder
    };
    // The silent notice for a promise due soon, posted from Rust by the menu thread
    // (src/menu.rs). No capability grants the page the plugin's commands.
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_notification::init());
    let builder = builder
        .manage(awake::AwakeManager::new())
        .setup(|app| {
            let handle = app.handle().clone();
            if desktop_dev(&handle) {
                let fresh = std::env::args_os().any(|arg| arg == "--fresh");
                let name = if fresh { "fresh.log" } else { "core.log" };
                let folder = if cfg!(target_os = "macos") {
                    "Library/Logs/Uuli Dev"
                } else {
                    ".uuli-dev-all/logs"
                };
                let _ = SHELL_LOG.set(env::home().join(folder).join(name));
            }
            #[cfg(target_os = "macos")]
            appearance::restore(&handle);
            #[cfg(target_os = "macos")]
            if let Err(e) = spelling::install(&handle) {
                say(&format!("could not add spelling controls: {e}"));
            }
            #[cfg(target_os = "macos")]
            if let Err(e) = page_zoom::install(&handle) {
                say(&format!("could not add zoom controls: {e}"));
            }
            if !windows_sample() && std::env::var_os("UULI_SERVER_URL").is_none() {
                if !desktop_dev(&handle) {
                    phone_power::watch(env::port());
                } else if !std::env::args_os().any(|arg| arg == "--fresh") {
                    phone_power::watch(4610);
                }
            }
            let quitting = handle.clone();
            server::on_quit_signal(move || tray_lifecycle::force_quit(|| quitting.exit(0)));
            if desktop_dev(&handle) || windows_sample() {
                if !windows_sample() && !std::env::args_os().any(|arg|arg=="--fresh") && tray(&handle).is_err(){
                    say("desktop tray unavailable");
                }
                thread::spawn(move || start(&handle));
                return Ok(());
            }
            #[cfg(target_os = "macos")]
            server::observe_panics();
            #[cfg(target_os = "linux")]
            if tray(&handle).is_err() {
                say("desktop tray unavailable");
            }
            #[cfg(not(target_os = "linux"))]
            tray(&handle)?;
            // Registered here, not by the plugin's builder: there a shortcut another program
            // holds fails the plugin, and with it the whole app.
            if overlay::supports_shortcut() {
                if let Err(e) =
                    handle
                        .global_shortcut()
                        .on_shortcut(overlay::SHORTCUT, |app, _, event| {
                            if event.state() == ShortcutState::Pressed {
                                ask(app);
                            }
                        })
                {
                    say(&format!(
                        "the panel shortcut could not be registered ({e}); the Uuli menu still works"
                    ));
                }
            }
            thread::spawn(move || start(&handle));
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing Uuli hides it. The core keeps running, so its MCP
            // server still answers the owner's AI.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    #[cfg(not(target_os = "macos"))]
                    desktop_frame::save(window.app_handle());
                    #[cfg(target_os = "macos")]
                    window_frame::save(window.app_handle());
                }
                if window.label() == LOADING && startup::stopped() {
                    window.app_handle().exit(1);
                }
                if window.label() == MAIN {
                    api.prevent_close();
                    #[cfg(target_os = "linux")]
                    lifecycle::close(window.app_handle());
                    #[cfg(not(target_os = "linux"))]
                    if windows_sample() || std::env::args_os().any(|arg|arg=="--fresh") {
                        window.app_handle().exit(0);
                    } else {
                        tray_lifecycle::close(window.app_handle().clone());
                    }
                }
            }
        });
    #[cfg(target_os = "linux")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        renderer::window_ready,
        lifecycle::desktop_startup,
        hud::hud_settings,
        hud::hud_action,
        microphone::voice_inputs,
        tray_lifecycle::quit_review,
        pty::pty_list,
        pty::pty_activity,
        pty::pty_end,
        pty::pty_create,
        pty::pty_attach,
        pty::pty_write,
        pty::pty_resize,
        pty::pty_close,
        awake::awake_status,
        awake::awake_start,
        awake::awake_extend,
        awake::awake_update,
        awake::awake_stop,
        artifact::artifact,
        startup::launch_update,
        startup::startup_export
    ]);
    // "Put it in" on Windows: the shell pastes, because only the program in front may bring
    // another window forward (src/overlay/win32.rs).
    #[cfg(windows)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        tray_lifecycle::quit_review,
        pty::pty_list,
        pty::pty_activity,
        pty::pty_end,
        pty::pty_create,
        pty::pty_attach,
        pty::pty_write,
        pty::pty_resize,
        pty::pty_close,
        awake::awake_status,
        awake::awake_start,
        awake::awake_extend,
        awake::awake_update,
        awake::awake_stop,
        lifecycle::desktop_startup,
        hud::hud_settings,
        hud::hud_action,
        overlay::win32::paste_draft,
        appearance::set_appearance,
        artifact::artifact,
        startup::launch_update,
        startup::startup_export
    ]);
    // The pill's page and the stage ask the shell to place, drag and mark (src/pill.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        tray_lifecycle::quit_review,
        pty::pty_list,
        pty::pty_activity,
        pty::pty_end,
        pty::pty_create,
        pty::pty_attach,
        pty::pty_write,
        pty::pty_resize,
        pty::pty_close,
        awake::awake_status,
        awake::awake_start,
        awake::awake_extend,
        awake::awake_update,
        awake::awake_stop,
        startup::launch_update,
        startup::startup_export,
        appearance::set_appearance,
        artifact::artifact,
        pill::pill_settings,
        pill::pill_open,
        pill::pill_chat,
        pill::audio::pill_audio,
        pill::audio::pill_warp,
        pill::audio::pill_launch,
        pill::audio::pill_window,
        pill::audio::voice_inputs,
        spelling::sync_spelling,
        pill::pill_ready,
        pill::pill_spoken,
        pill::pill_size,
        pill::pill_drag,
        pill::pill_pick,
        pill::pill_annotate,
        pill::pill_compose,
        pill::pill_release,
        pill::pill_keys,
        pill::pill_cancel_key,
        pill::pill_cloak,
        pill::pill_title,
        pill::pill_drawing_target,
        pill::stage_done
    ]);
    // A failure here is logged, not a panic: a windowed app's panic message goes nowhere.
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(e) => {
            say(&format!("Uuli could not start: {e}"));
            std::process::exit(1);
        }
    };

    app.run(|app, event| match event {
        RunEvent::ExitRequested {
            code: Some(0), api, ..
        } if tray_lifecycle::intercept(app) => api.prevent_exit(),
        // The last window closed. The menu bar item keeps the app alive.
        RunEvent::ExitRequested {
            code: None, api, ..
        } if !desktop_dev(app) && !windows_sample() => api.prevent_exit(),
        #[cfg(not(target_os = "macos"))]
        RunEvent::ExitRequested { .. } => desktop_frame::save(app),
        // Keep AppKit responsive until the core has stopped and the vault is closed.
        // Tauri restarts cannot be deferred. They use the final Exit fallback below.
        #[cfg(target_os = "macos")]
        RunEvent::ExitRequested { code, api, .. }
            if code != Some(tauri::RESTART_EXIT_CODE) && !CLEANUP.is_completed() =>
        {
            api.prevent_exit();
            if !CLOSING.swap(true, std::sync::atomic::Ordering::SeqCst) {
                app.state::<awake::AwakeManager>().stop_all();
                hide_windows(app);
                let handle = app.clone();
                thread::spawn(move || {
                    say("quitting");
                    close_services();
                    handle.exit(code.unwrap_or(0));
                });
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => show(app),
        #[cfg(target_os = "macos")]
        RunEvent::Exit if !CLEANUP.is_completed() => {
            app.state::<awake::AwakeManager>().stop_all();
            hide_windows(app);
            say("quitting");
            close_services();
        }
        #[cfg(not(target_os = "macos"))]
        RunEvent::Exit => {
            app.state::<awake::AwakeManager>().stop_all();
            hide_windows(app);
            say("quitting");
            pty::shutdown();
            server::stop();
        }
        _ => {}
    });
}

/// Runs on its own thread: picks the server, starts it, and opens the window.
fn start(app: &AppHandle) {
    // Development: open a server that already runs, such as vite dev. Its key
    // is the one that core made and kept in its data folder, which
    // `npm run shell` passes as UULI_KEY (scripts/shell.ts).
    let dev = desktop_dev(app);
    let fresh = dev && std::env::args_os().any(|arg| arg == "--fresh");
    if let Some(url) = std::env::var("UULI_SERVER_URL").ok().filter(|_| !dev) {
        match Url::parse(&url) {
            Ok(url) => {
                say(&format!(
                    "UULI_SERVER_URL is set, opening {url} without Node"
                ));
                match std::env::var("UULI_KEY") {
                    Ok(key) if server::is_key(&key) => server::set_key(key),
                    _ => say(
                        "UULI_KEY is not a key, so the core will refuse the window: start the core first, then the shell",
                    ),
                }
                overlay::set_server(&url);
                #[cfg(any(target_os = "linux", windows))]
                hud::set_server(&url);
                open_main(app, &url);
                #[cfg(target_os = "macos")]
                pill::open(app, &url, None);
                if let Some(port) = url.port_or_known_default() {
                    menu::start(app.clone(), port);
                }
            }
            Err(e) => fail(app, &format!("UULI_SERVER_URL is not a URL: {e}")),
        }
        return;
    }

    let port = if fresh {
        4611
    } else if dev {
        4610
    } else {
        env::port()
    };
    startup::step(Step::Checking);
    show_loading(app);
    let shared_runtime = cfg!(target_os = "macos") && dev && !fresh;
    if !shared_runtime && server::port_taken(port) {
        return startup_error(
            app,
            Issue::Busy,
            "Another app may be using Uuli’s connection. Quit other copies of Uuli and try again.",
        );
    }
    startup::step(Step::Files);
    #[cfg(not(target_os = "linux"))]
    let node = node_binary();
    // Keep our Node private to Uuli even when another Node is installed in /usr/bin.
    #[cfg(target_os = "linux")]
    let node = if dev {
        // A debug launcher must use the Node staged beside that exact executable.
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|dir| dir.join("node")))
    } else {
        resources(app).map(|dir| dir.join("node"))
    }
    .filter(|path| path.is_file());
    let Some(node) = node else {
        return startup_error(
            app,
            Issue::MissingFiles,
            "Uuli cannot find its copy of Node. Reinstall Uuli.",
        );
    };
    let paths = if dev {
        if cfg!(target_os = "macos") {
            dev_path("../../..")
        } else {
            let root = env::home().join(".uuli-dev-all/src");
            root.join("apps/desktop/scripts/dev-server.mjs")
                .is_file()
                .then_some(root)
        }
        .map(|repo| (repo.clone(), repo))
    } else {
        resources(app).map(|dir| (dir.join("server"), dir))
    };
    let Some((code, resources)) = paths else {
        return startup_error(
            app,
            Issue::MissingFiles,
            "Uuli cannot find its core server. Reinstall Uuli.",
        );
    };

    // Daily Windows builds reuse the launcher's hash-checked Node copy so
    // native rebuilds keep the same firewall identity.
    #[cfg(all(windows, debug_assertions))]
    let node = if dev {
        dev_control::windows_node().unwrap_or(node)
    } else {
        node
    };

    // A new key for this launch: the windows sign in with it, and Node gets it
    // on its stdin.
    if !shared_runtime {
        match server::new_key() {
            Ok(key) => server::set_key(key),
            Err(_) => {
                return startup_error(app, Issue::Key, "Uuli could not create a sign-in key.")
            }
        }
    }
    let (home, log) = if dev {
        let home = if fresh {
            let Ok(id) = server::new_key() else {
                return startup_error(app, Issue::Profile, "Cannot create a fresh Dev profile.");
            };
            std::env::temp_dir().join(format!("uuli-dev-{id}"))
        } else {
            env::home().join(if cfg!(target_os = "macos") {
                "Library/Application Support/Uuli Dev"
            } else {
                ".uuli-dev-all/Uuli Dev"
            })
        };
        (home, shell_log().to_path_buf())
    } else {
        (env::uuli_home(), env::log_file())
    };
    #[cfg(target_os = "macos")]
    let home = if dev {
        home
    } else {
        startup::step(Step::Unlock);
        if !vault::allow_launch(&home) {
            return startup_error(
                app,
                Issue::Locked,
                "Uuli stayed locked. Open it again and use Touch ID or your Mac password.",
            );
        }
        startup::step(Step::Encryption);
        match vault::migrate_if_requested(&home) {
            Ok(Some(message)) => alert(app, MessageDialogKind::Info, message),
            Ok(None) => (),
            Err(message) => return startup_error(app, Issue::Encryption, message),
        }
        startup::step(Step::Storage);
        match vault::open(&home) {
            Ok(path) => path,
            Err(vault::LOCKED) => return startup_error(app, Issue::Keychain, vault::LOCKED),
            Err(message) => return startup_error(app, Issue::Storage, message),
        }
    };
    telemetry::watch_panics(home.clone());
    startup::step(Step::Environment);
    let server = Server {
        #[cfg(target_os = "linux")]
        version: app.package_info().version.to_string(),
        dev,
        node,
        code,
        resources,
        port,
        path: if shared_runtime {
            String::new()
        } else {
            env::login_path()
        },
        home,
        log,
    };
    let Ok(url) = Url::parse(&server.url()) else {
        return startup_error(app, Issue::Launch, "Uuli built a bad URL for its server.");
    };
    overlay::set_server(&url);
    #[cfg(any(target_os = "linux", windows))]
    hud::set_server(&url);
    say(&format!(
        "starting the core on {url}, log in {}",
        server.log.display()
    ));
    // The menu's lines start once the core first answers, so the first ask
    // finds it awake.
    let on_ready = || {
        if startup::stopped() {
            return;
        }
        if !dev && update::enabled() {
            update::watch(app.clone(), port);
        }
        open_main(app, &url);
        #[cfg(target_os = "macos")]
        pill::open(app, &url, dev.then_some(server.home.as_path()));
        if !dev && !windows_sample() {
            menu::start(app.clone(), port);
        }
    };
    #[cfg(all(target_os = "macos", debug_assertions))]
    if dev && !fresh {
        startup::step(Step::Starting);
        if let Err((issue, message)) = runtime::attach(&server.home, on_ready) {
            startup_error(app, issue, message);
        }
        return;
    }
    if let Err((issue, message)) = server.supervise(on_ready) {
        startup_error(app, issue, &message);
    }
}

/// Node sits beside the shell: `Contents/MacOS/node` on the Mac, `node.exe`
/// beside `uuli.exe` on Windows. A debug build without the bundle falls back
/// to the copy the stage script leaves in `binaries/`, named for the target
/// the way Tauri names a sidecar.
#[cfg(not(target_os = "linux"))]
fn node_binary() -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()?
        .parent()?
        .join(format!("node{EXE_SUFFIX}"));
    if beside.is_file() {
        return Some(beside);
    }
    dev_path(&format!(
        "binaries/node-{}{EXE_SUFFIX}",
        env!("TAURI_ENV_TARGET_TRIPLE")
    ))
}

/// The folder that holds `server/`: `Contents/Resources` in the app. A debug
/// build without the bundle falls back to `apps/desktop/stage`.
fn resources(app: &AppHandle) -> Option<PathBuf> {
    let has_server = |dir: &PathBuf| dir.join("server").join(server::ENTRY).is_file();
    if let Ok(dir) = app.path().resource_dir() {
        if has_server(&dir) {
            return Some(dir);
        }
    }
    dev_path("../stage").filter(has_server)
}

/// Debug builds only, so a release never carries the builder's source folder.
#[cfg(debug_assertions)]
fn dev_path(relative: &str) -> Option<PathBuf> {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(relative)
        .canonicalize()
        .ok()
}

#[cfg(not(debug_assertions))]
fn dev_path(_relative: &str) -> Option<PathBuf> {
    None
}

/// The small window that says "Uuli is waking up".
fn show_loading(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LOADING) {
        let _ = window.show();
        return;
    }
    let builder = WebviewWindowBuilder::new(app, LOADING, WebviewUrl::App("index.html".into()))
        .title("Uuli")
        .inner_size(420.0, 300.0)
        .resizable(false)
        .center();
    #[cfg(target_os = "linux")]
    let builder = builder.visible(false).on_page_load(|window, load| {
        if matches!(load.event(), tauri::webview::PageLoadEvent::Finished)
            && renderer::show_first_screen(&window).is_err()
        {
            let _ = window.show();
        }
    });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.background_color(BACKGROUND);
    #[cfg(target_os = "macos")]
    let builder = builder
        .visible(false)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(windows)]
    let builder = builder.visible(false);
    if let Ok(_loading) = builder.build() {
        #[cfg(not(target_os = "macos"))]
        desktop_frame::restore(&_loading, true);
        #[cfg(windows)]
        let _ = _loading.show();
        #[cfg(target_os = "macos")]
        window_frame::show(&_loading, true);
    }
}

/// Opens the core in the main window, or reloads it after a restart, each
/// time through the core's sign-in, so the window holds this launch's key.
fn open_main(app: &AppHandle, url: &Url) {
    pty::set_server(url);
    if !windows_sample()
        && std::env::var_os("UULI_SERVER_URL").is_none()
        && !std::env::args_os().any(|arg| arg == "--fresh")
    {
        if let Some(port) = url.port() {
            tray_lifecycle::watch(app.clone(), port);
        }
    }
    let home = server::sign_in(url, "/", None);
    if let Some(window) = app.get_webview_window(MAIN) {
        say("the core restarted, reloading the window");
        let _ = window.navigate(home);
        return;
    }
    startup::step(Step::Window);
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(home))
        // Let the chat receive dropped files through WebKit, just like the file picker.
        .disable_drag_drop_handler()
        .title(if desktop_dev(app) {
            "Uuli Dev"
        } else if windows_sample() {
            "Uuli | Garden club sample"
        } else {
            "Uuli"
        });
    #[cfg(target_os = "linux")]
    let builder = {
        let (width, height) = renderer::initial_size(app);
        builder
            .inner_size(width, height)
            .min_inner_size(width.min(860.0), height.min(620.0))
            .maximized(width < 860.0 || height < 620.0)
            .center()
    };
    #[cfg(not(target_os = "linux"))]
    let builder = builder
        .inner_size(1280.0, 820.0)
        .min_inner_size(860.0, 620.0)
        .center();
    #[cfg(not(target_os = "macos"))]
    let builder = builder.background_color(BACKGROUND);
    let builder = keep_on_core(builder, url);
    #[cfg(target_os = "linux")]
    let (builder, frame) = {
        app.manage(microphone::Gate::new(url));
        let (frame, rx) = renderer::FirstFrame::new();
        app.manage(frame);
        let splash = app.get_webview_window(LOADING).is_some();
        (
            builder
                .on_permission_request(microphone::permission)
                .visible(!splash),
            splash.then_some(rx),
        )
    };
    #[cfg(target_os = "macos")]
    let builder = builder
        .visible(false)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    #[cfg(windows)]
    let builder = builder.visible(false);
    let built = builder.build();
    match built {
        Ok(window) => {
            #[cfg(not(target_os = "macos"))]
            desktop_frame::restore(&window, false);
            #[cfg(windows)]
            {
                phone_power::attach(&window);
                let _ = window.show();
            }
            #[cfg(debug_assertions)]
            if desktop_dev(app) && url.port() == Some(4610) {
                dev_control::watch(app.clone());
            }
            #[cfg(target_os = "macos")]
            if desktop_dev(app) {
                let _ = window.set_badge_label(Some("DEV".into()));
            }
            install_window_controls(&window);
            #[cfg(target_os = "linux")]
            {
                lifecycle::install_quit(&window);
                renderer::watch(&window, url);
            }
            #[cfg(target_os = "macos")]
            window_frame::show(&window, false);
            // The core can answer before the UI draws. Keep the progress
            // window up until setup or Home is ready, including on slow VMs.
            #[cfg(target_os = "linux")]
            if let Some(frame) = frame {
                thread::spawn(move || {
                    let _ = frame.recv_timeout(std::time::Duration::from_secs(12));
                    if renderer::show_first_screen(&window).is_err() {
                        startup::stop(Issue::Window);
                    }
                });
                return;
            }
            window_opened(app);
        }
        Err(e) => startup_error(
            app,
            Issue::Window,
            &format!("Uuli could not open its window: {e}"),
        ),
    }
}

fn window_opened(app: &AppHandle) {
    startup::opened();
    if let Some(loading) = app.get_webview_window(LOADING) {
        let _ = loading.close();
    }
    say("opened the window");
}

#[cfg(target_os = "macos")]
fn install_window_controls(window: &WebviewWindow) {
    window_controls::install(window);
}

#[cfg(not(target_os = "macos"))]
fn install_window_controls(_window: &WebviewWindow) {}

/// The guard on both of the core's windows, the main one and the panel: the
/// core's own origin stays in the window, and every other link and every new
/// window goes to the default browser.
fn keep_on_core<'a>(
    builder: WebviewWindowBuilder<'a, Wry, AppHandle>,
    home: &Url,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let home = home.clone();
    builder
        .on_navigation(move |to| stay_or_open(&home, to))
        .on_new_window(|to, _| {
            open_in_browser(&to);
            NewWindowResponse::Deny
        })
}

/// The core's own origin stays in the window. Links anywhere else open in the
/// default browser. Other schemes (about:, data:, blob:) stay put.
fn stay_or_open(home: &Url, to: &Url) -> bool {
    match to.scheme() {
        "http" | "https" if to.origin() == home.origin() => true,
        "http" | "https" | "mailto" | "tel" => {
            open_in_browser(to);
            false
        }
        _ => true,
    }
}

/// Hands the link to the system: `/usr/bin/open` on the Mac, waited for on a
/// thread of its own so the window never waits; `ShellExecuteExW` on Windows.
fn open_in_browser(url: &Url) {
    if !matches!(url.scheme(), "http" | "https" | "mailto" | "tel") {
        return;
    }
    let url = url.to_string();
    thread::spawn(move || {
        if let Err(e) = open::that_detached(&url) {
            say(&format!("could not open a link in the browser: {e}"));
        }
    });
}

/// Brings the main window forward, or the loading window while it starts.
fn show(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if CLOSING.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let window = app
        .get_webview_window(MAIN)
        .or_else(|| app.get_webview_window(LOADING));
    if let Some(window) = window {
        let _ = bring_forward(&window);
    }
}

fn bring_forward(window: &WebviewWindow) -> tauri::Result<()> {
    window.show()?;
    window.unminimize()?;
    window.set_focus()
}

/// The menu bar item "Ask Uuli about this app" and Control Option U. On the Mac they open the
/// pill's line; with the pill switched off, and everywhere else, the panel.
fn ask(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if pill::ask(app) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || overlay::open(&app));
}

/// The menu bar item. Its menu (`menu.rs`) starts with no brief lines; the
/// menu thread adds them once the core answers.
fn tray(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if !desktop_dev(app) {
        // "Open Uuli when I log in" is on by default, once (docs/decisions/2026-12-10_switches-that-send-nothing-start-on.md).
        let home = env::uuli_home();
        let set = server::private_dir(&home)
            .map_err(|e| e.to_string())
            .and_then(|()| menu::login::on_by_default(&home.join("login-item-set")));
        if let Err(why) = set {
            say(&format!("the login item was not turned on: {why}"));
        }
    }
    let menu = menu::build(app, &[], menu::login::status())?;
    TrayIconBuilder::with_id(menu::TRAY)
        .icon_templated(tray_image(app)?)
        .tooltip(if desktop_dev(app) { "Uuli Dev" } else { "Uuli" })
        .menu(&menu)
        .build(app)?;
    // The menu thread replaces the menu with `set_menu`. Tauri keeps menu
    // handlers in one list for the whole app that `set_menu` leaves alone, so
    // this one handler serves every menu the thread builds.
    app.on_menu_event(|app, event| match event.id().as_ref() {
        id if id.starts_with(menu::LINE) => show(app),
        menu::ASK => ask(app),
        #[cfg(target_os = "macos")]
        menu::PILL => pill::toggle(app),
        menu::OPEN => show(app),
        #[cfg(target_os = "macos")]
        menu::LOGIN => {
            let app = app.clone();
            thread::spawn(move || menu::toggle_login(&app));
        }
        menu::QUIT => app.exit(0),
        _ => {}
    });
    Ok(())
}

/// The menu bar picture. On the Mac, the Uuli mark as a template the system colours for a light
/// or dark bar: 27 by 15 points inside the 18 point height the tray draws at, in the pixels of
/// the main display. Elsewhere, the app icon.
fn tray_image(app: &AppHandle) -> tauri::Result<Image<'static>> {
    let bytes: &[u8] = if cfg!(not(target_os = "macos")) {
        include_bytes!("../icons/32x32.png")
    } else if app
        .primary_monitor()
        .ok()
        .flatten()
        .is_some_and(|m| m.scale_factor() < 1.5)
    {
        include_bytes!("../icons/tray.png")
    } else {
        include_bytes!("../icons/tray@2x.png")
    };
    Image::from_bytes(bytes)
}

/// One line of the shell's own, to stderr and the log.
fn say(line: &str) {
    // A shell message can carry paths, URLs or a system error. Persist only fixed categories.
    let category = match line {
        "quitting"
        | "opened the window"
        | "window renderer stopped"
        | "print dialog unavailable"
        | "window recovery unavailable"
        | "the core restarted, reloading the window"
        | "the pill is ready"
        | "could not save the pill setting" => line,
        _ if line.starts_with("starting the core on ") => "starting the core",
        _ if line.starts_with("the pill could not open:") => "pill failed",
        _ if line.starts_with("the panel shortcut could not") => "panel shortcut unavailable",
        _ if line.starts_with("registered the ") => "shortcut registered",
        _ if line.starts_with("the login item") => "login item failed",
        _ => "shell event",
    };
    eprintln!("uuli: {category}");
    server::note(shell_log(), category);
}

/// Shows a message. Only call it off the main thread: it waits for OK.
fn alert(app: &AppHandle, kind: MessageDialogKind, message: &str) {
    app.dialog()
        .message(message)
        .title("Uuli")
        .kind(kind)
        .blocking_show();
}

// Once the splash is gone, keep the existing fallback for a later crash.
fn startup_error(app: &AppHandle, issue: Issue, message: &str) {
    if app.get_webview_window(LOADING).is_some() {
        startup::stop(issue);
    } else {
        fail(app, message);
    }
}

fn fail(app: &AppHandle, message: &str) {
    say(message);
    alert(app, MessageDialogKind::Error, message);
    app.exit(1);
}
