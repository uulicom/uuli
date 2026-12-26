//! Windows and Linux floating controls. No window content is collected on open.
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[path = "hud_frame.rs"]
pub(crate) mod frame;
#[cfg(target_os = "linux")]
#[path = "gnome_setup.rs"]
mod gnome_setup;
#[path = "hud_picture.rs"]
mod picture;
use frame::{Placement, Rect, Shape};

static PLACEMENT: Mutex<Placement> = Mutex::new(Placement::NEW);
const HUD: &str = "hud";
const DICTATE: &str = "Control+Alt+KeyD";
static CORE: OnceLock<Url> = OnceLock::new();
static BOUND: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
static ACTIVE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
#[cfg(windows)]
fn cancel(id: u32) {
    if id != 0
        && ACTIVE
            .compare_exchange(id, 0, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    {
        crate::hud_windows::cancel_dictation(id);
    }
}

pub fn set_server(server: &Url) {
    let _ = CORE.set(server.clone());
}

fn trusted(window: &WebviewWindow, label: &str) -> bool {
    window.label() == label
        && window.url().is_ok_and(|u| {
            CORE.get().is_some_and(|core| u.origin() == core.origin())
                && (label != HUD || u.path() == "/hud")
        })
}

pub fn shortcut(app: &AppHandle, action: &'static str) {
    if let Some(w) = app.get_webview_window(HUD).filter(|w| trusted(w, HUD)) {
        #[cfg(windows)]
        if action == "dictate" && ACTIVE.load(Ordering::Acquire) == 0 {
            // Only a real shortcut edge creates a one-use paste ticket.
            static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
            let id = SEQ.fetch_add(1, Ordering::Relaxed).max(1);
            ACTIVE.store(id, Ordering::Release);
            crate::hud_windows::begin_dictation(id);
            if w.eval(format!(
                "window.dispatchEvent(new CustomEvent('hud-key',{{detail:{id}}}))"
            ))
            .is_err()
            {
                cancel(id);
            }
            return;
        }
        let _ = w.eval(format!(
            "window.dispatchEvent(new CustomEvent('hud-key',{{detail:{}}}))",
            json!(action)
        ));
    }
}

#[cfg(target_os = "linux")]
pub fn portal_status(app: &AppHandle, status: &'static str) {
    if let Some(main) = app.get_webview_window(crate::MAIN) {
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('hud-shortcuts',{{detail:{}}}))",
            json!(status)
        ));
    }
}

fn resize(w: &WebviewWindow, shape: Shape, initial: bool) -> tauri::Result<()> {
    let Some(monitor) = w.current_monitor()?.or(w.primary_monitor()?) else {
        let (width, height) = shape.logical();
        return w.set_size(tauri::LogicalSize::new(width, height));
    };
    let area = monitor.work_area();
    let screen = Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width as i32,
        height: area.size.height as i32,
    };
    let scale = monitor.scale_factor();
    let mut placement = PLACEMENT.lock().unwrap_or_else(|e| e.into_inner());
    if initial {
        *placement = Placement::NEW;
    }
    let moved = if placement.dragging {
        let pos = w.outer_position()?;
        let old = w.outer_size()?;
        Some(Rect {
            x: pos.x,
            y: pos.y,
            width: old.width as i32,
            height: old.height as i32,
        })
    } else {
        None
    };
    let frame = placement.next(screen, scale, shape, moved);
    #[cfg(windows)]
    {
        crate::hud_windows::place(w, frame.x, frame.y, frame.width, frame.height)
    }
    #[cfg(target_os = "linux")]
    {
        crate::hud_linux::place(w, frame)
    }
}

fn create(app: &AppHandle) -> Result<(), ()> {
    let core = CORE.get().ok_or(())?;
    let url = crate::server::sign_in(core, "/hud", None);
    let (width, height) = Shape::Compact.logical();
    let builder = WebviewWindowBuilder::new(app, HUD, WebviewUrl::External(url))
        .title("Uuli HUD")
        .visible(false)
        .focused(false)
        .focusable(!cfg!(windows))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .inner_size(width, height)
        .resizable(cfg!(target_os = "linux"))
        .always_on_top(true)
        .on_navigation(move |url| {
            url.origin() == core.origin() && matches!(url.path(), "/hud" | "/sign-in")
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    #[cfg(target_os = "linux")]
    let builder = builder.on_permission_request(crate::microphone::permission);
    let w = builder.build().map_err(|_| ())?;
    #[cfg(target_os = "linux")]
    crate::hud_linux::configure(&w);
    let _ = resize(&w, Shape::Compact, true);
    #[cfg(windows)]
    let result = crate::hud_windows::show(&w);
    #[cfg(target_os = "linux")]
    let result = w.show().map_err(|_| ());
    if result.is_err() {
        let _ = w.destroy();
    }
    result
}

fn bind(app: &AppHandle, enabled: bool) -> Result<(), ()> {
    if !crate::overlay::supports_shortcut() {
        return Ok(());
    }
    if enabled && !BOUND.load(Ordering::Acquire) {
        app.global_shortcut()
            .on_shortcut(DICTATE, |app, _, event| {
                static DOWN: AtomicBool = AtomicBool::new(false);
                let pressed = event.state() == ShortcutState::Pressed;
                if !DOWN.swap(pressed, Ordering::AcqRel) && pressed {
                    shortcut(app, "dictate");
                }
            })
            .map_err(|_| ())?;
        BOUND.store(true, Ordering::Release);
    } else if !enabled && BOUND.load(Ordering::Acquire) {
        app.global_shortcut().unregister(DICTATE).map_err(|_| ())?;
        BOUND.store(false, Ordering::Release);
    }
    Ok(())
}

// WebView2 must create secondary windows outside the synchronous IPC handler.
#[tauri::command]
pub async fn hud_settings(
    window: WebviewWindow,
    enabled: bool,
    keys: bool,
    setup: bool,
    ink: Option<String>,
) -> Result<Value, ()> {
    if !trusted(&window, crate::MAIN) || crate::windows_sample() {
        return Err(());
    }
    if let Some(action) = ink {
        #[cfg(target_os = "linux")]
        return tauri::async_runtime::spawn_blocking(move || gnome_setup::run(&action))
            .await
            .map_err(|_| ())?;
        #[cfg(windows)]
        {
            let _ = action;
            return Err(());
        }
    }
    let app = window.app_handle();
    let current = app.get_webview_window(HUD);
    if enabled {
        if current.is_none() {
            create(app)?;
        }
        #[cfg(target_os = "linux")]
        if setup && !crate::overlay::supports_shortcut() {
            crate::hud_linux::install(app);
        }
        #[cfg(windows)]
        let _ = setup;
    } else {
        #[cfg(target_os = "linux")]
        crate::hud_linux::uninstall();
        #[cfg(windows)]
        cancel(ACTIVE.load(Ordering::Acquire));
        if let Some(w) = current {
            #[cfg(windows)]
            let _ = crate::hud_windows::hide(&w);
            w.destroy().map_err(|_| ())?;
        }
    }
    bind(app, enabled && keys)?;
    Ok(json!({"portal":!crate::overlay::supports_shortcut()}))
}

#[tauri::command]
pub async fn hud_action(
    window: WebviewWindow,
    action: String,
    id: Option<u32>,
    text: Option<String>,
    target: Option<String>,
) -> Result<Value, ()> {
    if !trusted(&window, HUD) {
        return Err(());
    }
    if action == "supports-ink" {
        #[cfg(windows)]
        return Ok(json!(true));
        #[cfg(target_os = "linux")]
        return tauri::async_runtime::spawn_blocking(|| {
            let running = gnome_setup::run("check")
                .is_ok_and(|state| matches!(state.as_str(), Some("ready" | "updating")));
            Ok(json!(running))
        })
        .await
        .map_err(|_| ())?;
    }
    let app = window.app_handle();
    #[cfg(not(windows))]
    let _ = id;
    if matches!(
        action.as_str(),
        "front"
            | "pin-window"
            | "include-front"
            | "mark"
            | "replay"
            | "clear-ink"
            | "windows"
            | "capture"
    ) {
        return tauri::async_runtime::spawn_blocking(move || picture::request(&action, target))
            .await
            .map_err(|_| ())?;
    }
    match action.as_str() {
        "ready" => {
            #[cfg(windows)]
            cancel(ACTIVE.load(Ordering::Acquire));
            resize(&window, Shape::Compact, false).map_err(|_| ())
        }
        "drag" => {
            window.start_dragging().map_err(|_| ())?;
            PLACEMENT.lock().map_err(|_| ())?.dragging = true;
            Ok(())
        }
        "canvas" | "expand" | "collapse" | "listen" | "hover" | "notify" => {
            let focus = matches!(action.as_str(), "expand" | "canvas");
            let shape = match action.as_str() {
                "canvas" => Shape::Canvas,
                "collapse" => Shape::Compact,
                "notify" => Shape::Notify,
                "hover" => Shape::Hover,
                _ => Shape::Panel,
            };
            resize(&window, shape, false).map_err(|_| ())?;
            #[cfg(windows)]
            crate::hud_windows::focus(&window, focus)?;
            #[cfg(target_os = "linux")]
            crate::hud_linux::interactive(&window, focus).map_err(|_| ())?;
            #[cfg(windows)]
            if focus {
                window.set_focus().map_err(|_| ())?;
            }
            Ok(())
        }
        "main" | "chat" => {
            let main = app.get_webview_window(crate::MAIN).ok_or(())?;
            if action == "chat" {
                let chat = text
                    .filter(|s| {
                        s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                    })
                    .ok_or(())?;
                let target = target.as_deref().unwrap_or("review");
                if target.len() > 160
                    || !target
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_:".contains(&b))
                {
                    return Err(());
                }
                main.eval(format!(
                    "window.dispatchEvent(new CustomEvent('uuli-open-chat',{{detail:{}}}))",
                    json!({"id":chat,"target":target})
                ))
                .map_err(|_| ())?;
            }
            crate::bring_forward(&main).map_err(|_| ())
        }
        #[cfg(windows)]
        "cancel" => {
            cancel(id.ok_or(())?);
            Ok(())
        }
        #[cfg(windows)]
        "paste" => {
            if crate::hud_windows::paste_dictation(id.ok_or(())?, text.ok_or(())?).await == "pasted"
            {
                Ok(())
            } else {
                Err(())
            }
        }
        _ => Err(()),
    }
    .map(|()| Value::Null)
}
