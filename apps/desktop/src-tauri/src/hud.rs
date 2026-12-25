//! Windows and Linux floating controls. No window content is collected on open.
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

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

fn resize(w: &WebviewWindow, expanded: bool, initial: bool) -> tauri::Result<()> {
    let width = if expanded { 380.0 } else { 168.0 };
    let height = if expanded { 324.0 } else { 48.0 };
    let size = LogicalSize::new(width, height);
    if let Some(m) = w.current_monitor()?.or(w.primary_monitor()?) {
        let area = m.work_area();
        let scale = m.scale_factor();
        let new = size.to_physical::<i32>(scale);
        let left = area.position.x;
        let top = area.position.y;
        let right = left + area.size.width as i32;
        let bottom = top + area.size.height as i32;
        let (cx, by) = if initial {
            ((left + right) / 2, bottom - (22.0 * scale) as i32)
        } else {
            let pos = w.outer_position()?;
            let old = w.outer_size()?;
            (pos.x + old.width as i32 / 2, pos.y + old.height as i32)
        };
        w.set_position(PhysicalPosition::new(
            (cx - new.width / 2).clamp(left, (right - new.width).max(left)),
            (by - new.height).clamp(top, (bottom - new.height).max(top)),
        ))?;
    }
    // A non-resizable GTK window locks to the empty webview's 200px natural size.
    // Update both bounds together so the compositor cannot lock the previous shape.
    #[cfg(target_os = "linux")]
    {
        let x = Some(tauri::PixelUnit::Logical(tauri::LogicalUnit::new(width)));
        let y = Some(tauri::PixelUnit::Logical(tauri::LogicalUnit::new(height)));
        w.set_size_constraints(tauri::WindowSizeConstraints {
            min_width: x,
            max_width: x,
            min_height: y,
            max_height: y,
        })?;
    }
    w.set_size(size)
}

fn create(app: &AppHandle) -> Result<(), ()> {
    let core = CORE.get().ok_or(())?;
    let url = crate::server::sign_in(core, "/hud", None);
    let builder = WebviewWindowBuilder::new(app, HUD, WebviewUrl::External(url))
        .title("Uuli HUD")
        .visible(false)
        .focused(false)
        .focusable(!cfg!(windows))
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .inner_size(168., 48.)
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
    let _ = resize(&w, false, true);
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
) -> Result<Value, ()> {
    if !trusted(&window, crate::MAIN) || crate::windows_sample() {
        return Err(());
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
) -> Result<(), ()> {
    if !trusted(&window, HUD) {
        return Err(());
    }
    let app = window.app_handle();
    #[cfg(not(windows))]
    let _ = id;
    match action.as_str() {
        "ready" => {
            #[cfg(windows)]
            cancel(ACTIVE.load(Ordering::Acquire));
            resize(&window, false, false).map_err(|_| ())
        }
        "drag" => window.start_dragging().map_err(|_| ()),
        "expand" | "collapse" | "listen" => {
            let focus = action == "expand";
            resize(&window, action != "collapse", false).map_err(|_| ())?;
            #[cfg(windows)]
            crate::hud_windows::focus(&window, focus)?;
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
}
