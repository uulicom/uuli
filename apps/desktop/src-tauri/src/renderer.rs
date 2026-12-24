//! The WebKit page is a separate process. Its exit can leave a frozen
//! picture while the core, storage and the native window are still healthy.
use std::cell::Cell;
use std::os::unix::fs::FileTypeExt;
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use gtk::{gdk_pixbuf, prelude::*};
use tauri::{AppHandle, Manager, State, Url, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

use crate::{microphone, say, server, MAIN};

const BUFFER_SETTING: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const COMPOSITING_SETTING: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";

// Some Wayland compositors have no primary monitor and will place an
// oversized initial window partly off screen. Leave room for GTK's frame.
pub fn initial_size(app: &AppHandle) -> (f64, f64) {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| app.available_monitors().ok()?.into_iter().next());
    let Some(monitor) = monitor else {
        return (1280.0, 820.0);
    };
    let size = monitor.work_area().size;
    let scale = monitor.scale_factor();
    fit_screen(size.width, size.height, scale)
}

fn fit_screen(width: u32, height: u32, scale: f64) -> (f64, f64) {
    if width == 0 || height == 0 || !scale.is_finite() || scale <= 0.0 {
        return (1280.0, 820.0);
    }
    let width = (f64::from(width) / scale).floor();
    let height = (f64::from(height) / scale).floor();
    (
        (width - 24.0).clamp(320.0, 1280.0),
        (height - 92.0).clamp(300.0, 820.0),
    )
}

pub struct FirstFrame(Mutex<SyncSender<()>>);

impl FirstFrame {
    pub fn new() -> (Self, Receiver<()>) {
        let (tx, rx) = sync_channel(1);
        (Self(Mutex::new(tx)), rx)
    }

    fn restoring(&self) -> Receiver<()> {
        let (tx, rx) = sync_channel(1);
        if let Ok(mut sender) = self.0.lock() {
            *sender = tx;
        }
        rx
    }

    fn ready(&self) {
        if let Ok(sender) = self.0.lock() {
            let _ = sender.try_send(());
        }
    }
}

// Only the main window can finish startup or a pending recovery. A later
// visit to Home has no waiting receiver and never opens a window.
#[tauri::command]
pub fn window_ready(window: WebviewWindow, frame: State<'_, FirstFrame>) {
    if window.label() == MAIN {
        frame.ready();
    }
}

// A hidden WebKit view only paints at its final size once GTK maps it.
// Keep a native progress indicator visible over the first blank frame.
fn cover(window: &gtk::ApplicationWindow, message: &str) -> Option<gtk::EventBox> {
    let child = window.child()?;
    let layers = child.downcast::<gtk::Overlay>().unwrap_or_else(|child| {
        let layers = gtk::Overlay::new();
        window.remove(&child);
        layers.add(&child);
        window.add(&layers);
        layers
    });
    let panel = gtk::EventBox::new();
    panel.style_context().add_class("background");
    let row = gtk::Box::new(gtk::Orientation::Vertical, 12);
    row.set_halign(gtk::Align::Center);
    row.set_valign(gtk::Align::Center);
    // Use the same mark as the small loading window. The text also works
    // on minimal installations with no SVG support.
    let mark: &[u8] = include_bytes!("../../loading/uuli-mark.svg");
    if let Ok(icon) = gdk_pixbuf::Pixbuf::from_read(mark) {
        if let Some(icon) = icon.scale_simple(72, 40, gdk_pixbuf::InterpType::Bilinear) {
            row.add(&gtk::Image::from_pixbuf(Some(&icon)));
        }
    }
    let title = gtk::Label::new(None);
    title.set_markup(&format!(
        "<span size=\"large\" weight=\"semibold\">{message}</span>"
    ));
    row.add(&title);
    panel.add(&row);
    layers.add_overlay(&panel);
    layers.show_all();
    panel.set_no_show_all(true);
    Some(panel)
}

fn uncover(panel: &gtk::EventBox) {
    if let Some(parent) = panel
        .parent()
        .and_then(|p| p.downcast::<gtk::Overlay>().ok())
    {
        parent.remove(panel);
    }
}

fn after_paint(view: &webkit2gtk::WebView, panel: gtk::EventBox) {
    view.call_async_javascript_function(
        "await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return true",
        None,
        None,
        None,
        None::<&gio::Cancellable>,
        move |result| {
            if result.is_ok() {
                uncover(&panel);
            }
        },
    );
}

pub fn show_first_screen(window: &WebviewWindow) -> tauri::Result<()> {
    let parent = window.clone();
    window.with_webview(move |host| {
        let main = parent.label() == MAIN;
        let panel = parent
            .gtk_window()
            .ok()
            .and_then(|w| cover(&w, "Opening Uuli…"));
        if let Some(timer) = panel.clone() {
            // Slow software renderers can take several seconds to paint the
            // full window after mapping. Only fall back if WebKit never replies.
            let limit = Duration::from_secs(if main { 12 } else { 4 });
            gtk::glib::timeout_add_local_once(limit, move || uncover(&timer));
        }
        if parent.show().is_err() {
            if main {
                crate::startup::stop(crate::startup::Issue::Window);
            }
            return;
        }
        if main {
            crate::window_opened(parent.app_handle());
        }
        if let Some(panel) = panel {
            after_paint(&host.inner(), panel);
        }
    })
}

fn needs_fallback(arm64: bool, wayland: bool, version: (u32, u32, u32)) -> bool {
    arm64 && wayland && version == (2, 48, 3)
}

fn parallels_buffers(
    arm64: bool,
    version: (u32, u32, u32),
    vendor: impl FnOnce() -> String,
) -> bool {
    arm64 && version == (2, 54, 2) && vendor().trim() == "Parallels International GmbH."
}

fn software_x11(x64: bool, x11: bool, version: (u32, u32, u32), dri: bool) -> bool {
    x64 && x11 && version == (2, 50, 6) && !dri
}

// On desktops where ALSA forwards to PipeWire, a failed fallback to ALSA
// can block the web process in snd_pcm_pipewire while opening a voice clip.
// A guest with neither a sound device nor a running service can also spend
// the whole setup retrying ALSA. Respect custom routes and direct ALSA.
static SILENT: OnceLock<bool> = OnceLock::new();

fn silent_session(pipewire_default: bool, direct: bool, custom: bool, service: bool) -> bool {
    (pipewire_default || !direct) && !custom && !service
}

pub fn no_audio_output() -> bool {
    *SILENT.get_or_init(|| {
        let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
        let pipewire = std::env::var_os("PIPEWIRE_RUNTIME_DIR")
            .map(PathBuf::from)
            .or_else(|| runtime.clone());
        let socket = |dir: Option<PathBuf>, name: &str| {
            dir.is_some_and(|d| {
                d.join(name)
                    .metadata()
                    .is_ok_and(|m| m.file_type().is_socket())
            })
        };
        let custom = [
            "PIPEWIRE_REMOTE",
            "PULSE_SERVER",
            "PULSE_CLIENTCONFIG",
            "ALSA_CONFIG_PATH",
            "GST_PLUGIN_FEATURE_RANK",
            "GST_AUDIO_SINK",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
            || std::env::var_os("HOME").is_some_and(|home| {
                let home = PathBuf::from(home);
                home.join(".asoundrc").is_file() || home.join(".config/pulse/client.conf").is_file()
            });
        silent_session(
            std::path::Path::new("/etc/alsa/conf.d/99-pipewire-default.conf").is_file(),
            // Fedora ships asound.conf even when ALSA depends on PipeWire.
            std::path::Path::new("/dev/snd").is_dir()
                || std::path::Path::new("/etc/asound.conf").is_file(),
            custom,
            socket(pipewire, "pipewire-0") || socket(runtime, "pulse/native"),
        )
    })
}

/// Before Tauri and its threads. Ubuntu's ARM64 WebKitGTK 2.48.3 repeatedly
/// lost its renderer during the canvas reveal on Wayland. The same scene
/// completes with its alternate buffer path. Leave newer engines alone.
pub fn prepare() {
    if no_audio_output() {
        std::env::set_var("GST_PLUGIN_FEATURE_RANK", "alsasink:NONE");
    }
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland");
    // SAFETY: These three argument-free functions return the linked library's
    // version numbers. They do not require a web view or GTK initialization.
    let version = unsafe {
        use webkit2gtk::ffi::*;
        (
            webkit_get_major_version(),
            webkit_get_minor_version(),
            webkit_get_micro_version(),
        )
    };
    // WebKitGTK 2.54.2 in Parallels can decode frames but leave the displayed surfaces blank.
    if (needs_fallback(cfg!(target_arch = "aarch64"), wayland, version)
        || parallels_buffers(cfg!(target_arch = "aarch64"), version, || {
            std::fs::read_to_string("/sys/class/dmi/id/sys_vendor").unwrap_or_default()
        }))
        && std::env::var_os(BUFFER_SETTING).is_none()
    {
        std::env::set_var(BUFFER_SETTING, "1");
    }
    // Debian's software-only X11 guest intermittently lost WebKit at the
    // same reveal scene. Leave GPU desktops and explicit overrides alone.
    if software_x11(
        cfg!(target_arch = "x86_64"),
        !wayland && std::env::var_os("DISPLAY").is_some(),
        version,
        std::path::Path::new("/dev/dri").is_dir(),
    ) && std::env::var_os(COMPOSITING_SETTING).is_none()
    {
        std::env::set_var(COMPOSITING_SETTING, "1");
    }
}

const RETRY_AFTER: Duration = Duration::from_secs(60);

fn automatic(previous: Option<Instant>, now: Instant) -> bool {
    previous.is_none_or(|last| now.saturating_duration_since(last) >= RETRY_AFTER)
}

fn reopen(app: &AppHandle, core: &Url) {
    // Re-enter through the same local sign-in as a new window. Never replay a
    // URL from the crashed page, an action, a form, or a chat submission.
    if let Some(window) = app.get_webview_window(MAIN) {
        // A fresh WebKit process can take seconds to paint. Give it its own
        // signal so no startup timer can remove the recovery notice.
        let rx = app.state::<FirstFrame>().restoring();
        let parent = window.clone();
        let _ = window.with_webview(move |host| {
            let Some(panel) = parent
                .gtk_window()
                .ok()
                .and_then(|w| cover(&w, "Restoring Uuli…"))
            else {
                return;
            };
            let timer = panel.clone();
            gtk::glib::timeout_add_local_once(Duration::from_secs(15), move || uncover(&timer));
            let view = host.inner();
            gtk::glib::timeout_add_local(Duration::from_millis(80), move || {
                use gtk::glib::ControlFlow;
                if panel.parent().is_none() {
                    return ControlFlow::Break;
                }
                match rx.try_recv() {
                    Ok(()) => after_paint(&view, panel.clone()),
                    Err(std::sync::mpsc::TryRecvError::Empty) => return ControlFlow::Continue,
                    Err(_) => uncover(&panel),
                }
                ControlFlow::Break
            });
        });
        crate::telemetry::renderer_exit(true);
        if window.navigate(server::sign_in(core, "/", None)).is_err() {
            super::fail(app, "Uuli couldn’t restore its window. Please reopen Uuli.");
        }
    }
}

// GTK can abort the whole app if it cannot decode the print controls, even
// the missing-icon fallback. Test a fixed SVG with the same loader first.
fn print_icons_ready() -> bool {
    // Minimal GTK installations use the built-in bitmap icons. A missing
    // optional SVG loader is safe. A registered loader that fails is not.
    if !gdk_pixbuf::Pixbuf::formats()
        .iter()
        .any(|format| format.name().as_deref() == Some("svg"))
    {
        return true;
    }
    const ICON: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>"#;
    gdk_pixbuf::Pixbuf::from_read(ICON).is_ok()
}

pub fn watch(window: &WebviewWindow, core: &Url) {
    let app = window.app_handle().clone();
    let core = core.clone();
    let result = window.with_webview(move |host| {
        host.inner().connect_print(|view, _| {
            if print_icons_ready() {
                return false;
            }
            say("print dialog unavailable");
            view.evaluate_javascript(
                "window.dispatchEvent(new Event('uuli-print-unavailable'))",
                None,
                None,
                None::<&gio::Cancellable>,
                |_| {},
            );
            true
        });
        let last = Cell::new(None);
        host.inner().connect_web_process_terminated(move |_, reason| {
            if reason == WebProcessTerminationReason::TerminatedByApi {
                return;
            }
            let now = Instant::now();
            let retry = automatic(last.replace(Some(now)), now);
            let app = app.clone();
            let core = core.clone();
            if let Some(gate) = app.try_state::<microphone::Gate>() {
                gate.clear_press();
            }
            // Never block GTK in its termination callback, including for a dialog.
            std::thread::spawn(move || {
                say("window renderer stopped");
                if !retry {
                    let Some(parent) = app.get_webview_window(MAIN) else { return; };
                    let reload = app.dialog()
                        .message("Uuli’s window stopped responding again. Unsaved text may be lost. Reload the window or quit Uuli?")
                        .title("Restore Uuli")
                        .kind(MessageDialogKind::Warning)
                        .buttons(MessageDialogButtons::OkCancelCustom("Reload".into(), "Quit Uuli".into()))
                        .parent(&parent)
                        .blocking_show();
                    if !reload {
                        crate::telemetry::renderer_exit(false);
                        app.exit(1);
                        return;
                    }
                }
                reopen(&app, &core);
            });
        });
    });
    if result.is_err() {
        say("window recovery unavailable");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_fits_small_and_scaled_displays() {
        assert_eq!(fit_screen(800, 600, 1.0), (776.0, 508.0));
        assert_eq!(fit_screen(1600, 1200, 2.0), (776.0, 508.0));
        assert_eq!(fit_screen(1366, 768, 1.0), (1280.0, 676.0));
        assert_eq!(fit_screen(1920, 1080, 1.0), (1280.0, 820.0));
        assert_eq!(fit_screen(0, 0, 0.0), (1280.0, 820.0));
    }

    #[test]
    fn recovery_waits_for_its_own_frame_and_supersedes_an_earlier_wait() {
        use std::sync::mpsc::TryRecvError::{Disconnected, Empty};
        let (frame, first) = FirstFrame::new();
        frame.ready();
        frame.ready();
        assert_eq!(first.try_recv(), Ok(()));
        let interrupted = frame.restoring();
        assert_eq!(first.try_recv(), Err(Disconnected));
        let current = frame.restoring();
        assert_eq!(interrupted.try_recv(), Err(Disconnected));
        assert_eq!(current.try_recv(), Err(Empty));
        frame.ready();
        assert_eq!(current.try_recv(), Ok(()));
    }

    #[test]
    fn skip_playback_when_alsa_points_to_an_absent_service() {
        assert!(silent_session(true, true, false, false));
        assert!(!silent_session(false, true, false, false));
        assert!(!silent_session(true, true, true, false));
        assert!(!silent_session(true, true, false, true));
    }

    #[test]
    fn a_guest_without_sound_hardware_can_still_use_a_service_or_custom_output() {
        assert!(silent_session(false, false, false, false));
        assert!(!silent_session(false, false, true, false));
        assert!(!silent_session(false, false, false, true));
    }

    #[test]
    fn buffer_workaround_is_scoped_to_the_affected_runtime() {
        assert!(needs_fallback(true, true, (2, 48, 3)));
        assert!(!needs_fallback(false, true, (2, 48, 3)));
        assert!(!needs_fallback(true, false, (2, 48, 3)));
        assert!(!needs_fallback(true, true, (2, 48, 4)));
        assert!(!needs_fallback(true, true, (2, 54, 0)));
    }

    #[test]
    fn parallels_buffer_fallback_is_limited_to_the_affected_guest() {
        let version = (2, 54, 2);
        assert!(parallels_buffers(true, version, || {
            "Parallels International GmbH.\n".into()
        }));
        assert!(!parallels_buffers(true, version, String::new));
        assert!(!parallels_buffers(true, version, || "Other".into()));
        assert!(!parallels_buffers(false, version, || unreachable!()));
        assert!(!parallels_buffers(true, (2, 54, 3), || unreachable!()));
    }

    #[test]
    fn only_use_the_x11_fallback_for_the_affected_software_renderer() {
        let version = (2, 50, 6);
        assert!(software_x11(true, true, version, false));
        assert!(!software_x11(false, true, version, false));
        assert!(!software_x11(true, false, version, false));
        assert!(!software_x11(true, true, version, true));
        assert!(!software_x11(true, true, (2, 50, 7), false));
    }

    #[test]
    fn consecutive_exits_need_a_choice_instead_of_a_reload_loop() {
        let now = Instant::now();
        assert!(automatic(None, now));
        assert!(!automatic(Some(now), now));
        assert!(!automatic(Some(now), now + Duration::from_secs(59)));
        assert!(automatic(Some(now), now + RETRY_AFTER));
    }
}
