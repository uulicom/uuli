//! The pill (docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md): a small Uuli
//! that stays over every app and Space while Uuli runs: the mark alone. Pointing at it opens the
//! microphone and a line to type. The core's `/pill` page draws it and asks
//! the questions; the shell places it, follows the app in front, and runs the two things a page
//! cannot: dragging it to one of twenty spots, and marking a region of the screen.
//!
//! - The window is a panel that never makes Uuli the app in front (`native.rs`), so the person's
//!   app stays as it was while they type to Uuli.
//! - A page in a window that is not in front hears no pointer, so the shell watches the pointer
//!   itself and tells the page when it is over the pill, and when a press lands anywhere else.
//! - The `stage` window (`loading/stage.html`, the shell's own page) covers one screen while the
//!   pill is dragged (the spots) or a region is marked (the drag), and is hidden otherwise.
//! - The shell reads no screen. It gives the page the region's place and size in points; the core
//!   takes the picture.

mod native;
pub mod place;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, Once};
use std::thread;
use std::time::Duration;

use objc2::MainThreadMarker;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

use native::{Front, Window};
use place::{Anchor, Edge, Rect, ROW};

pub const PILL: &str = "pill";
pub const STAGE: &str = "stage";
/// The pill's size until its page has measured itself.
const CLOSED: (f64, f64) = (240.0, ROW + 16.0);
/// The box a landing spot's marker is centred in: narrow, and as tall as a closed pill.
const MARKER: (f64, f64) = (64.0, ROW + 16.0);
/// The smallest region worth a picture, in points a side.
const SMALLEST: f64 = 8.0;
/// How often the pointer and the app in front are read: at rest, and while dragging or marking.
const AT_REST: Duration = Duration::from_millis(120);
const MOVING: Duration = Duration::from_millis(16);

/// What is kept between launches, in `pill.json` in Uuli's data folder.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Kept {
    #[serde(flatten)]
    anchor: Anchor,
    display: u32,
    shown: bool,
}

enum Mode {
    Rest,
    /// The pill follows the pointer: where in the pill it was grabbed, and the spot it is near.
    Drag {
        grab: (f64, f64),
        near: Option<(u32, Anchor)>,
    },
    /// The stage waits for a region on this display.
    Pick {
        display: u32,
        origin: (f64, f64),
    },
}

struct State {
    anchor: Anchor,
    display: u32,
    shown: bool,
    size: (f64, f64),
    placed: Option<Rect>,
    hover: bool,
    /// The count of mouse presses at the last look, to tell a press somewhere else.
    presses: u32,
    front: Option<Front>,
    mode: Mode,
    pill: Option<Window>,
    stage: Option<Window>,
    /// Whether the window became a panel; a plain window still works, but takes the focus.
    panel: bool,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
/// True while dragging or marking, so the watcher reads the pointer every frame.
static BUSY: AtomicBool = AtomicBool::new(false);

fn state() -> MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn kept_file() -> PathBuf {
    crate::env::uuli_home().join("pill.json")
}

fn read_kept() -> Kept {
    std::fs::read_to_string(kept_file())
        .ok()
        .and_then(|text| serde_json::from_str::<Kept>(&text).ok())
        .map(|k| Kept {
            anchor: k.anchor.checked(),
            ..k
        })
        .unwrap_or(Kept {
            anchor: Anchor::DEFAULT,
            display: 0,
            shown: true,
        })
}

fn keep(s: &State) {
    let kept = Kept {
        anchor: s.anchor,
        display: s.display,
        shown: s.shown,
    };
    if let Ok(text) = serde_json::to_string(&kept) {
        if let Err(e) = std::fs::write(kept_file(), text) {
            crate::say(&format!("the pill's place was not kept: {e}"));
        }
    }
}

/// Whether the pill is switched on, for the menu's check mark.
pub fn shown() -> bool {
    state()
        .as_ref()
        .map_or_else(|| read_kept().shown, |s| s.shown)
}

/// Runs one of the page's own functions: `window.__uuliPill.<call>` or `window.__uuliStage.<call>`.
fn tell(app: &AppHandle, window: &str, call: &str) {
    let object = if window == PILL {
        "__uuliPill"
    } else {
        "__uuliStage"
    };
    if let Some(w) = app.get_webview_window(window) {
        let _ = w.eval(format!("window.{object}&&window.{object}.{call}"));
    }
}

fn edge_name(edge: Edge) -> &'static str {
    match edge {
        Edge::Top => "top",
        Edge::Right => "right",
        Edge::Bottom => "bottom",
        Edge::Left => "left",
    }
}

/// The app in front as the page hears it. Uuli itself is `own`: there is no other app to ask about.
fn front_json(front: Option<&Front>) -> Value {
    match front {
        Some(f) => json!({
            "app": f.name,
            "bundle": f.bundle,
            "own": f.pid == std::process::id() as i32,
        }),
        None => Value::Null,
    }
}

/// Opens the pill on the core's `/pill` page, or loads it again after the core restarted. Call it
/// off the main thread, once the core answers.
pub fn open(app: &AppHandle, server: &Url) {
    let url = crate::server::sign_in(server, "/pill", None);
    if let Some(pill) = app.get_webview_window(PILL) {
        let _ = pill.navigate(url);
        return;
    }
    let kept = read_kept();
    let pill = WebviewWindowBuilder::new(app, PILL, WebviewUrl::External(url))
        .title("Uuli")
        .inner_size(CLOSED.0, CLOSED.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false);
    let pill = crate::keep_on_core(pill, server).build();
    let stage = WebviewWindowBuilder::new(app, STAGE, WebviewUrl::App("stage.html".into()))
        .title("Uuli")
        .inner_size(400.0, 300.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false)
        .build();
    let (pill, stage) = match (pill, stage) {
        (Ok(pill), Ok(stage)) => (pill, stage),
        (Err(e), _) | (_, Err(e)) => {
            crate::say(&format!("the pill could not open: {e}"));
            return;
        }
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let (Ok(pill), Ok(stage)) = (pill.ns_window(), stage.ns_window()) else {
            return;
        };
        // SAFETY: both windows live as long as the app: nothing closes them.
        let (pill, stage) = unsafe { (Window::new(pill), Window::new(stage)) };
        let panel = pill.become_panel(mtm);
        stage.become_panel(mtm);
        if !panel {
            crate::say(
                "the pill is a plain window on this macOS, so a click on it brings Uuli forward",
            );
        }
        *state() = Some(State {
            anchor: kept.anchor,
            display: kept.display,
            shown: kept.shown,
            size: CLOSED,
            placed: None,
            hover: false,
            presses: native::presses(),
            front: None,
            mode: Mode::Rest,
            pill: Some(pill),
            stage: Some(stage),
            panel,
        });
        tick(&handle);
        if kept.shown {
            pill.show(mtm);
        }
    });
    watch(app.clone());
}

/// The thread that has the main thread read the pointer and the app in front.
fn watch(app: AppHandle) {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        thread::spawn(move || loop {
            thread::sleep(if BUSY.load(Ordering::Relaxed) {
                MOVING
            } else {
                AT_REST
            });
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || tick(&handle));
        });
    });
}

/// Where each spot's closed pill would sit on a screen, from the screen's own top left.
fn spots(screen: &place::Screen) -> String {
    // A marker, not the pill's outline: the stage draws a small capsule in the middle of each.
    let size = MARKER;
    let rects: Vec<Rect> = Anchor::all()
        .map(|at| {
            let f = place::frame(screen, at, size);
            Rect {
                x: f.x - screen.frame.x,
                y: f.y - screen.frame.y,
                ..f
            }
        })
        .collect();
    serde_json::to_string(&rects).unwrap_or_else(|_| "[]".into())
}

/// One look at the pointer and the app in front, on the main thread.
fn tick(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let mut says: Vec<(&str, String)> = Vec::new();
    {
        let mut guard = state();
        let Some(s) = guard.as_mut() else {
            return;
        };
        let (Some(pill), Some(stage)) = (s.pill, s.stage) else {
            return;
        };
        let screens = native::screens(mtm);
        let at = native::pointer(mtm);

        let presses = native::presses();
        let pressed = presses != s.presses;
        s.presses = presses;

        let front = native::front();
        if front != s.front {
            says.push((PILL, format!("front({})", front_json(front.as_ref()))));
            s.front = front;
        }

        match std::mem::replace(&mut s.mode, Mode::Rest) {
            Mode::Drag { grab, near } => {
                let Some(screen) = place::screen_at(&screens, at) else {
                    return;
                };
                let nearest = place::nearest(screen, at);
                if native::pressing() {
                    pill.set_frame(
                        mtm,
                        Rect {
                            x: at.0 - grab.0,
                            y: at.1 - grab.1,
                            w: s.size.0,
                            h: s.size.1,
                        },
                    );
                    if near.map(|(display, _)| display) != Some(screen.id) {
                        stage.set_frame(mtm, screen.frame);
                        says.push((STAGE, format!("spots({})", spots(screen))));
                    }
                    if near != Some((screen.id, nearest)) {
                        let index = Anchor::all().position(|a| a == nearest).unwrap_or(0);
                        says.push((STAGE, format!("near({index})")));
                    }
                    s.mode = Mode::Drag {
                        grab,
                        near: Some((screen.id, nearest)),
                    };
                } else {
                    // Dropped: it lands on the nearest spot of the screen it is over.
                    s.anchor = nearest;
                    s.display = screen.id;
                    s.placed = None;
                    BUSY.store(false, Ordering::Relaxed);
                    stage.hide(mtm);
                    says.push((STAGE, "rest()".into()));
                    keep(s);
                }
            }
            Mode::Pick { display, origin } => {
                // Until the drag starts, the stage follows the pointer to another screen.
                let screen = place::screen_at(&screens, at)
                    .filter(|screen| screen.id != display && !native::pressing());
                s.mode = match screen {
                    Some(screen) => {
                        stage.set_frame(mtm, screen.frame);
                        Mode::Pick {
                            display: screen.id,
                            origin: (screen.frame.x, screen.frame.y),
                        }
                    }
                    None => Mode::Pick { display, origin },
                };
            }
            Mode::Rest => {}
        }

        if matches!(s.mode, Mode::Rest) && s.shown {
            if let Some(screen) = place::screen_of(&screens, s.display) {
                let target = place::frame(screen, s.anchor, s.size);
                if s.placed != Some(target) {
                    pill.set_frame(mtm, target);
                    let first = s.placed.is_none();
                    s.placed = Some(target);
                    if first {
                        says.push((
                            PILL,
                            format!(
                                "anchor({},{})",
                                json!(edge_name(s.anchor.edge)),
                                s.anchor.slot
                            ),
                        ));
                    }
                }
                let over = target.contains(at);
                if over != s.hover {
                    s.hover = over;
                    says.push((PILL, format!("hover({over})")));
                }
                // A press anywhere else: the person went back to their work, so the pill folds.
                if pressed && !over {
                    says.push((PILL, "away()".into()));
                }
            }
        }
    }
    for (window, call) in says {
        tell(app, window, &call);
    }
}

/// Runs `f` with the state on the main thread.
fn on_main(
    app: &AppHandle,
    f: impl FnOnce(&AppHandle, MainThreadMarker, &mut State) + Send + 'static,
) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        {
            let mut guard = state();
            if let Some(s) = guard.as_mut() {
                f(&handle, mtm, s);
            }
        }
        // Placed at once, with the lock let go: a command can already be on the main thread,
        // where this closure runs inline.
        tick(&handle);
    });
}

/// The menu's "Show Uuli over my apps": on or off, kept.
pub fn toggle(app: &AppHandle) {
    on_main(app, |_, mtm, s| {
        s.shown = !s.shown;
        s.placed = None;
        s.hover = false;
        if let Some(pill) = s.pill {
            if s.shown {
                pill.show(mtm);
            } else {
                pill.hide(mtm);
            }
        }
        keep(s);
    });
}

/// The menu bar item and Control Option U: opens the pill's line and puts the keys in it. False
/// when the pill is switched off or not there yet, so the caller opens the panel instead.
pub fn ask(app: &AppHandle) -> bool {
    let ready = state()
        .as_ref()
        .is_some_and(|s| s.shown && s.pill.is_some());
    if ready {
        on_main(app, |app, mtm, s| {
            if let Some(pill) = s.pill {
                pill.take_keys(mtm);
            }
            tell(app, PILL, "open()");
        });
    }
    ready
}

// ---------------------------------------------------------------------------------------------
// What the pill's page may ask of the shell (capabilities/pill.json), and the stage's one answer
// (capabilities/stage.json).

/// The page is up: where the pill sits and what is in front.
#[tauri::command]
pub fn pill_ready() -> Value {
    let guard = state();
    match guard.as_ref() {
        Some(s) => json!({
            "edge": edge_name(s.anchor.edge),
            "slot": s.anchor.slot,
            "front": front_json(s.front.as_ref()),
            "panel": s.panel,
        }),
        None => Value::Null,
    }
}

/// The page measured itself: the window takes that size at its spot.
#[tauri::command]
pub fn pill_size(app: AppHandle, width: f64, height: f64) {
    if !(width.is_finite() && height.is_finite()) {
        return;
    }
    let size = (width.clamp(40.0, 640.0), height.clamp(ROW, 720.0));
    on_main(&app, move |_, _, s| s.size = size);
}

/// The person started dragging the pill: it follows the pointer, and the stage shows the spots.
#[tauri::command]
pub fn pill_drag(app: AppHandle) {
    on_main(&app, |_, mtm, s| {
        let (Some(pill), Some(stage)) = (s.pill, s.stage) else {
            return;
        };
        if !matches!(s.mode, Mode::Rest) || !native::pressing() {
            return;
        }
        let at = native::pointer(mtm);
        let frame = pill.frame(mtm);
        // Held where it was grabbed, or by its middle if the size changed under the pointer.
        let grab = if frame.contains(at) {
            (at.0 - frame.x, at.1 - frame.y)
        } else {
            (s.size.0 / 2.0, s.size.1 / 2.0)
        };
        s.mode = Mode::Drag { grab, near: None };
        s.hover = false;
        BUSY.store(true, Ordering::Relaxed);
        stage.set_click_through(mtm, true);
        stage.show(mtm);
        pill.show(mtm);
    });
}

/// The person wants to mark a region: the stage covers the screen the pointer is on.
#[tauri::command]
pub fn pill_pick(app: AppHandle) {
    on_main(&app, |app, mtm, s| {
        let Some(stage) = s.stage else {
            return;
        };
        if !matches!(s.mode, Mode::Rest) {
            return;
        }
        let screens = native::screens(mtm);
        let Some(screen) = place::screen_at(&screens, native::pointer(mtm)) else {
            return;
        };
        s.mode = Mode::Pick {
            display: screen.id,
            origin: (screen.frame.x, screen.frame.y),
        };
        BUSY.store(true, Ordering::Relaxed);
        stage.set_frame(mtm, screen.frame);
        stage.set_click_through(mtm, false);
        tell(app, STAGE, "pick()");
        stage.take_keys(mtm);
    });
}

/// The stage's answer: the region, from its screen's top left, or nothing when the person
/// pressed Escape. The pill's page hears it in points from the main screen's top left.
#[tauri::command]
pub fn stage_done(
    app: AppHandle,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
) {
    on_main(&app, move |app, mtm, s| {
        let Mode::Pick { display, origin } = std::mem::replace(&mut s.mode, Mode::Rest) else {
            return;
        };
        BUSY.store(false, Ordering::Relaxed);
        if let Some(stage) = s.stage {
            stage.hide(mtm);
        }
        tell(app, STAGE, "rest()");
        let region = match (x, y, width, height) {
            (Some(x), Some(y), Some(w), Some(h))
                if [x, y, w, h].iter().all(|v| v.is_finite()) && w >= SMALLEST && h >= SMALLEST =>
            {
                json!({
                    "x": (origin.0 + x).round(),
                    "y": (origin.1 + y).round(),
                    "width": w.round(),
                    "height": h.round(),
                    "display": display,
                })
            }
            _ => Value::Null,
        };
        if let Some(pill) = s.pill {
            pill.take_keys(mtm);
        }
        tell(app, PILL, &format!("region({region})"));
    });
}

/// Gives the keys back to the app in front: the pill closed, or a draft is about to be pasted.
#[tauri::command]
pub fn pill_release(app: AppHandle) {
    on_main(&app, |_, mtm, s| {
        if let Some(pill) = s.pill {
            pill.give_keys_back(mtm);
        }
    });
}

/// Takes the keys, so a line can be typed after a click on the pill.
#[tauri::command]
pub fn pill_keys(app: AppHandle) {
    on_main(&app, |_, mtm, s| {
        if let Some(pill) = s.pill {
            if !pill.has_keys(mtm) {
                pill.take_keys(mtm);
            }
        }
    });
}

/// Hides the pill for a moment without moving it, so it is not in a picture of a region.
#[tauri::command]
pub fn pill_cloak(app: AppHandle, on: bool) {
    on_main(&app, move |_, mtm, s| {
        if let Some(pill) = s.pill {
            pill.set_alpha(mtm, if on { 0.0 } else { 1.0 });
        }
    });
}

/// What the app in front shows, without pressing a key in it: its name, bundle id and process,
/// and through Accessibility its window's title, the selected text and the focused field. With
/// Accessibility off, the name, bundle id and process alone. Nothing when Uuli is in front.
#[tauri::command(async)]
pub fn pill_seen() -> Value {
    let Some(front) = state().as_ref().and_then(|s| s.front.clone()) else {
        return json!({});
    };
    if front.pid == std::process::id() as i32 {
        return json!({});
    }
    let mut seen = json!({ "pid": front.pid, "app": front.name, "bundle": front.bundle });
    let read = crate::overlay::osascript(SEEN, &[&front.pid.to_string()]);
    if let (Some(seen), Ok(Value::Object(read))) =
        (seen.as_object_mut(), serde_json::from_str::<Value>(&read))
    {
        for key in ["window", "selection", "field"] {
            if let Some(Value::String(text)) = read.get(key) {
                seen.insert(key.into(), Value::String(text.clone()));
            }
        }
    }
    seen
}

/// Reads the window title, the selection and the focused field of one process. No key is pressed
/// and the clipboard is not touched: the picture of the window stands in for a missing selection.
const SEEN: &str = r#"
function run(argv) {
  const se = Application('System Events');
  const p = se.applicationProcesses.whose({ unixId: Number(argv[0]) })[0];
  const out = {};
  try { out.window = p.windows[0].name(); } catch (e) {}
  try {
    const f = p.attributes.byName('AXFocusedUIElement').value();
    try { const s = f.attributes.byName('AXSelectedText').value(); if (s) out.selection = String(s).slice(0, 6000); } catch (e) {}
    try { const v = f.attributes.byName('AXValue').value(); if (typeof v === 'string' && v.length) out.field = v.slice(0, 2000); } catch (e) {}
  } catch (e) {}
  return JSON.stringify(out);
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_kept_reads_back_and_a_broken_file_means_the_default_spot() {
        let kept = Kept {
            anchor: Anchor {
                edge: Edge::Left,
                slot: 3,
            },
            display: 7,
            shown: false,
        };
        let text = serde_json::to_string(&kept).unwrap();
        assert_eq!(
            text,
            r#"{"edge":"left","slot":3,"display":7,"shown":false}"#
        );
        let back: Kept = serde_json::from_str(&text).unwrap();
        assert_eq!(back.anchor, kept.anchor);
        assert!(serde_json::from_str::<Kept>("{").is_err());
    }

    #[test]
    fn uuli_in_front_is_marked_as_its_own() {
        let own = Front {
            pid: std::process::id() as i32,
            name: "Uuli".into(),
            bundle: "ai.uuli.desktop".into(),
        };
        assert_eq!(front_json(Some(&own))["own"], true);
        let other = Front {
            pid: 1,
            name: "Notes".into(),
            bundle: "com.apple.Notes".into(),
        };
        assert_eq!(front_json(Some(&other))["own"], false);
        assert_eq!(front_json(Some(&other))["app"], "Notes");
        assert_eq!(front_json(None), Value::Null);
    }
}
