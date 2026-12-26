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
//!   pill is dragged (the spots) or a region is marked (freehand), and is hidden otherwise.
//! - The shell reads no screen. It gives the page the region's place and size in points; the core
//!   takes the picture.

mod app_matches;
pub mod audio;
mod native;
pub mod place;
mod playback;
mod solo;
mod warp;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::Duration;

use objc2::MainThreadMarker;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use native::{Front, Window};
use place::{Anchor, Edge, Rect, CLOSED};

pub const PILL: &str = "pill";
pub const STAGE: &str = "stage";
/// Space around a dot or stroke, in display points.
const MARK_CONTEXT: f64 = 96.0;
/// How often the pointer and the app in front are read: at rest, and while dragging or marking.
const AT_REST: Duration = Duration::from_millis(120);
const MOVING: Duration = Duration::from_millis(16);

/// What is kept between launches, in `pill.json` in Uuli's data folder.
#[derive(Serialize, Deserialize)]
struct Kept {
    #[serde(flatten)]
    anchor: Anchor,
    display: u32,
    shown: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    voice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dictation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cancel: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    microphone: Option<audio::Microphone>,
    #[serde(default, skip_serializing_if = "app_matches::Choices::is_empty")]
    app_choices: app_matches::Choices,
    #[serde(default)]
    speak_replies: bool,
    #[serde(default)]
    bindings_set: bool,
}

enum Mode {
    Rest,
    /// The folded circle follows the pointer.
    Drag {
        near: Option<(u32, Anchor)>,
    },
    Draw {
        origin: (f64, f64),
        locked: bool,
        started: std::time::Instant,
    },
    /// The stage waits for a region on this display.
    Pick {
        screen: place::Screen,
        locked: bool,
        started: std::time::Instant,
    },
}

struct State {
    displays: usize,
    file: PathBuf,
    anchor: Anchor,
    display: u32,
    shown: bool,
    temporary: bool,
    app_choices: app_matches::Choices,
    speak_replies: bool,
    voice: Option<String>,
    dictation: Option<String>,
    cancel: Option<String>,
    microphone: Option<audio::Microphone>,
    size: (f64, f64),
    placed: Option<Rect>,
    hover: bool,
    /// The count of mouse presses at the last look, to tell a press somewhere else.
    presses: u32,
    scrolls: u32,
    scrolled: bool,
    solo: solo::Watch,
    front: Option<Front>,
    focus: Option<(i32, u32)>,
    last_focus_check: Option<std::time::Instant>,
    mode: Mode,
    pill: Option<Window>,
    stage: Option<Window>,
    escape: Option<Escape>,
    annotation: Option<(i32, std::time::Instant, Rect)>,
    /// Whether the window became a panel; a plain window still works, but takes the focus.
    panel: bool,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static WATCHER: OnceLock<thread::Thread> = OnceLock::new();
/// True while dragging or marking, so the watcher reads the pointer every frame.
static BUSY: AtomicBool = AtomicBool::new(false);

fn state() -> MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Dev uses the same home as its own core. Start beside the installed pill.
fn profile(dev_home: Option<&Path>, port: Option<u16>) -> (PathBuf, Anchor) {
    match dev_home {
        Some(home) => (
            home.join("pill.json"),
            Anchor {
                edge: Edge::Top,
                slot: if port == Some(4611) { 3 } else { 1 },
            },
        ),
        None => (crate::env::uuli_home().join("pill.json"), Anchor::DEFAULT),
    }
}

fn read_kept(file: &Path, initial: Anchor) -> Kept {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<Kept>(&text).ok())
        .map(|k| Kept {
            anchor: k.anchor.checked(),
            ..k
        })
        .unwrap_or(Kept {
            anchor: initial,
            display: 0,
            shown: true,
            voice: None,
            dictation: None,
            cancel: None,
            microphone: None,
            app_choices: Default::default(),
            speak_replies: false,
            bindings_set: false,
        })
}

fn save(
    s: &State,
    shown: bool,
    voice: Option<String>,
    dictation: Option<String>,
) -> std::io::Result<()> {
    let kept = Kept {
        anchor: s.anchor,
        display: s.display,
        shown,
        voice,
        dictation,
        cancel: s.cancel.clone(),
        microphone: s.microphone.clone(),
        app_choices: s.app_choices.clone(),
        speak_replies: s.speak_replies,
        bindings_set: true,
    };
    std::fs::write(&s.file, serde_json::to_vec(&kept)?)
}

/// Whether the pill is switched on, for the menu's check mark.
pub fn shown() -> bool {
    state().as_ref().map_or_else(
        || {
            let (file, initial) = profile(None, None);
            read_kept(&file, initial).shown
        },
        |s| s.shown,
    )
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
            "pid": f.pid,
            "bundle": f.bundle,
            "own": f.pid == std::process::id() as i32,
        }),
        None => Value::Null,
    }
}

/// Opens the pill on the core's `/pill` page, or loads it again after the core restarted. Call it
/// off the main thread, once the core answers.
pub fn open(app: &AppHandle, server: &Url, dev_home: Option<&Path>) {
    audio::watch_pressure(app);
    let url = crate::server::sign_in(server, "/pill", None);
    if let Some(pill) = app.get_webview_window(PILL) {
        let _ = pill.navigate(url);
        return;
    }
    let (file, initial) = profile(dev_home, server.port());
    let mut kept = read_kept(&file, initial);
    if dev_home.is_some() && !kept.bindings_set {
        kept.voice.get_or_insert_with(|| "Command+ArrowDown".into());
        kept.dictation = Some("Command+ArrowUp".into());
        if kept.voice == kept.dictation {
            kept.dictation = None;
        }
    }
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
        for (binding, mode) in [(&kept.voice, "agent"), (&kept.dictation, "dictation")] {
            if let Some(keys) = binding {
                if self::binding(keys)
                    .and_then(|key| register_voice(&handle, key, mode))
                    .is_err()
                {
                    crate::say(&format!("the {mode} shortcut is unavailable"));
                } else if crate::desktop_dev(&handle) {
                    crate::say(&format!("registered the {mode} shortcut"));
                }
            }
        }
        *state() = Some(State {
            displays: 0,
            file,
            anchor: kept.anchor,
            display: kept.display,
            shown: kept.shown,
            temporary: false,
            app_choices: kept.app_choices,
            speak_replies: kept.speak_replies,
            voice: kept.voice,
            dictation: kept.dictation,
            cancel: kept.cancel.filter(|v| binding(v).is_ok()),
            microphone: kept.microphone,
            size: CLOSED,
            placed: None,
            hover: false,
            presses: native::presses(),
            scrolls: native::scrolls(),
            scrolled: false,
            solo: solo::Watch::default(),
            front: None,
            focus: None,
            last_focus_check: None,
            mode: Mode::Rest,
            pill: Some(pill),
            stage: Some(stage),
            escape: None,
            annotation: None,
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
    WATCHER.get_or_init(|| {
        thread::spawn(move || loop {
            thread::park_timeout(if BUSY.load(Ordering::Relaxed) {
                MOVING
            } else {
                AT_REST
            });
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || tick(&handle));
        })
        .thread()
        .clone()
    });
}

/// Where each spot's closed pill would sit on a screen, from the screen's own top left.
fn spots(screen: &place::Screen) -> String {
    let rects: Vec<Rect> = Anchor::all()
        .map(|at| {
            let f = place::circle(screen, at);
            Rect {
                x: f.x - screen.frame.x,
                y: f.y - screen.frame.y,
                ..f
            }
        })
        .collect();
    serde_json::to_string(&rects).unwrap_or_else(|_| "[]".into())
}

fn front_bounds(pid: i32) -> Option<Rect> {
    extern "C" {
        fn uuli_front_bounds(pid: i32, bounds: *mut f64) -> bool;
    }
    let mut bounds = [0.; 4];
    // SAFETY: title.m writes four doubles, without retaining the pointer.
    let found = unsafe { uuli_front_bounds(pid, bounds.as_mut_ptr()) };
    let [x, y, w, h] = bounds;
    found.then_some(Rect { x, y, w, h })
}

/// One look at the pointer and the app in front, on the main thread.
fn tick(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    solo::poll(app);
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
        s.displays = screens.len();
        let at = native::pointer(mtm);

        let presses = native::presses();
        let pressed = presses != s.presses;
        s.presses = presses;
        let scrolls = native::scrolls();
        if scrolls != s.scrolls && !s.placed.is_some_and(|rect| rect.contains(at)) {
            s.scrolled = true;
        }
        s.scrolls = scrolls;

        // Also release a shortcut if the webview stopped responding.
        if s.escape
            .as_ref()
            .is_some_and(|e| e.since.elapsed() >= Duration::from_secs(180))
        {
            release_escape(app, s);
        }
        let front = native::front();
        if let Some((pid, since, frame)) = s.annotation {
            if front.as_ref().map_or(0, |f| f.pid) != pid
                || since.elapsed().as_secs() >= 120
                || !screens.iter().any(|screen| screen.frame == frame)
                || s.scrolled
                || (pressed
                    && matches!(s.mode, Mode::Rest)
                    && !s.placed.is_some_and(|rect| rect.contains(at)))
            {
                clear_annotation(app, mtm, s);
            }
        }
        // Moving the pointer never moves the pill. Keep a manual placement until focus changes.
        if screens.len() < 2 {
            s.focus = None;
        } else if (s.shown || s.temporary)
            && matches!(s.mode, Mode::Rest)
            && !pill.has_keys(mtm)
            && (front != s.front
                || s.last_focus_check
                    .is_none_or(|t| t.elapsed().as_millis() >= 400))
        {
            s.last_focus_check = Some(std::time::Instant::now());
            if let Some(pid) = front.as_ref().map(|f| f.pid) {
                if let Some(id) =
                    front_bounds(pid).and_then(|window| place::window_display(&screens, window))
                {
                    if s.focus != Some((pid, id)) {
                        s.display = id;
                        s.focus = Some((pid, id));
                    }
                }
            }
        }
        if front != s.front {
            says.push((PILL, format!("front({})", front_json(front.as_ref()))));
            s.front = front;
        }

        match std::mem::replace(&mut s.mode, Mode::Rest) {
            Mode::Drag { near } => {
                let Some(screen) = place::screen_at(&screens, at) else {
                    s.mode = Mode::Drag { near };
                    return;
                };
                let nearest = place::nearest(screen, at);
                if native::pressing() {
                    pill.set_pill_frame(mtm, place::dragged(at), s.anchor.edge);
                    if near.map(|(display, _)| display) != Some(screen.id) {
                        stage.set_frame(mtm, screen.frame);
                        says.push((STAGE, format!("spots({})", spots(screen))));
                    }
                    if near != Some((screen.id, nearest)) {
                        let index = Anchor::all().position(|a| a == nearest).unwrap_or(0);
                        says.push((STAGE, format!("near({index})")));
                    }
                    s.mode = Mode::Drag {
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
                    says.push((PILL, "dragging(false)".into()));
                    if let Err(e) = save(s, s.shown, s.voice.clone(), s.dictation.clone()) {
                        crate::say(&format!("the pill's place was not kept: {e}"));
                    }
                }
            }
            Mode::Pick {
                mut screen,
                locked,
                started,
            } => {
                if started.elapsed().as_secs() >= 120 {
                    clear_annotation(app, mtm, s);
                    stage.hide(mtm);
                    tell(app, STAGE, "rest()");
                    tell(app, PILL, "region(null)");
                    BUSY.store(false, Ordering::Relaxed);
                } else {
                    // Once ink lands, it belongs to that display even between strokes.
                    let locked = locked || pressed || native::pressing();
                    if !locked {
                        if let Some(next) =
                            place::screen_at(&screens, at).filter(|n| n.id != screen.id)
                        {
                            screen = *next;
                            if s.annotation.take().is_some() {
                                tell(app, STAGE, "dropBackdrop()");
                                tell(app, PILL, "ink(false)");
                            }
                            stage.set_frame(mtm, screen.frame);
                        }
                    }
                    s.mode = Mode::Pick {
                        screen,
                        locked,
                        started,
                    };
                }
            }
            Mode::Draw {
                mut origin,
                locked,
                started,
            } => {
                if started.elapsed().as_secs() >= 610 {
                    clear_annotation(app, mtm, s);
                    stage.hide(mtm);
                    tell(app, STAGE, "rest()");
                    tell(app, PILL, "drawn(null)");
                    BUSY.store(false, Ordering::Relaxed);
                } else {
                    let locked = locked || pressed || native::pressing();
                    if !locked {
                        if let Some(next) = place::screen_at(&screens, at) {
                            let pos = (next.frame.x, next.frame.y);
                            if pos != origin {
                                if s.annotation.take().is_some() {
                                    tell(app, STAGE, "dropBackdrop()");
                                    tell(app, PILL, "ink(false)");
                                }
                                stage.set_frame(mtm, next.frame);
                                origin = pos;
                            }
                        }
                    }
                    s.mode = Mode::Draw {
                        origin,
                        locked,
                        started,
                    };
                }
            }
            Mode::Rest => {}
        }

        // Keep the listening row sized while the drawing panel owns the pointer.
        if matches!(s.mode, Mode::Rest | Mode::Draw { .. }) && (s.shown || s.temporary) {
            if let Some(screen) = place::screen_of(&screens, s.display) {
                let target = place::frame(screen, s.anchor, s.size);
                if s.placed != Some(target) {
                    pill.set_pill_frame(mtm, target, s.anchor.edge);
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
                let over = matches!(s.mode, Mode::Rest) && target.contains(at);
                if over != s.hover {
                    s.hover = over;
                    says.push((PILL, format!("hover({over})")));
                }
                // A press anywhere else: the person went back to their work, so the pill folds.
                if pressed && !over && matches!(s.mode, Mode::Rest) {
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

// The development shell can point at a standalone server. Keep native
// voice actions limited to our launcher or the packaged app with its own core.
pub(super) fn voice_control(app: &AppHandle) -> bool {
    crate::desktop_dev(app)
        || (app.config().identifier == "ai.uuli.desktop"
            && std::env::var_os("UULI_SERVER_URL").is_none())
}

// A focused recorder can reuse or reject an already registered shortcut without starting audio.
static CAPTURE_UNTIL: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

/// Only this copy's main window can change these preferences.
#[tauri::command]
pub async fn pill_settings(
    app: AppHandle,
    shown: Option<bool>,
    voice: Option<String>,
    dictation: Option<String>,
    cancel: Option<String>,
    forget_app: Option<String>,
    capture: Option<bool>,
) -> Result<Value, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(listening) = capture {
            if let Ok(mut until) = CAPTURE_UNTIL.lock() {
                *until = listening.then(|| std::time::Instant::now() + Duration::from_secs(30));
            }
        }
        let result = if let Some(key) = forget_app {
            if !voice_control(&handle) {
                let _ = tx.send(Err("unavailable"));
                return;
            }
            set_app_choice(key, None).and_then(|()| preferences(&handle, None, None, None, None))
        } else {
            preferences(&handle, shown, voice, dictation, cancel)
        };
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?.map_err(String::from)
}

fn set_app_choice(key: String, choice: Option<app_matches::Choice>) -> Result<(), &'static str> {
    let mut guard = state();
    let s = guard.as_mut().ok_or("unavailable")?;
    let prior = s.app_choices.clone();
    if let Some(value) = choice {
        s.app_choices.insert(key, value);
    } else {
        s.app_choices.remove(&key);
    }
    if save(s, s.shown, s.voice.clone(), s.dictation.clone()).is_err() {
        s.app_choices = prior;
        return Err("save");
    }
    Ok(())
}

fn preferences(
    app: &AppHandle,
    shown: Option<bool>,
    voice: Option<String>,
    dictation: Option<String>,
    cancel: Option<String>,
) -> Result<Value, &'static str> {
    let mtm = MainThreadMarker::new().ok_or("unavailable")?;
    let mut guard = state();
    let s = guard.as_mut().ok_or("unavailable")?;
    let next = shown.unwrap_or(s.shown);
    let changed = next != s.shown;
    let shortcuts = app.global_shortcut();
    let active = |v: &str| {
        binding(v).is_ok_and(|key| match key {
            Binding::Modifier(_) => true,
            Binding::Shortcut(key) => shortcuts.is_registered(key),
        })
    };
    if [voice.is_some(), dictation.is_some(), cancel.is_some()]
        .into_iter()
        .filter(|v| *v)
        .count()
        > 1
    {
        return Err("invalid");
    }
    let dictating = dictation.is_some();
    if let Some(keys) = cancel {
        let pending = (!keys.is_empty() && keys != "Escape").then_some(keys);
        if pending != s.cancel {
            if let Some(key) = pending.as_deref().map(binding).transpose()? {
                if [s.voice.as_deref(), s.dictation.as_deref()]
                    .into_iter()
                    .flatten()
                    .any(|value| binding(value) == Ok(key))
                {
                    return Err("duplicate");
                }
                // Verify a new binding before changing the saved shortcut.
                if let Binding::Shortcut(key) = key {
                    shortcuts.register(key).map_err(|_| "taken")?;
                    shortcuts.unregister(key).map_err(|_| "taken")?;
                }
            }
            let old = std::mem::replace(&mut s.cancel, pending);
            if save(s, next, s.voice.clone(), s.dictation.clone()).is_err() {
                s.cancel = old;
                return Err("save");
            }
            if let Some(watch) = s.escape.as_ref().map(|e| e.watch) {
                release_escape(app, s);
                arm_cancel(app, s, watch);
            }
            tell(
                app,
                PILL,
                &format!(
                    "cancelChanged?.({})",
                    json!(s.cancel.as_deref().unwrap_or("Escape"))
                ),
            );
        }
    } else if let Some(keys) = voice.or(dictation) {
        let (old, other, mode) = if dictating {
            (&s.dictation, &s.voice, "dictation")
        } else {
            (&s.voice, &s.dictation, "agent")
        };
        let new = (!keys.is_empty()).then_some(keys);
        let old_key = old
            .as_deref()
            .filter(|v| active(v))
            .and_then(|v| binding(v).ok());
        let new_key = new.as_deref().map(binding).transpose()?;
        if new_key.is_some()
            && [other.as_deref(), s.cancel.as_deref()]
                .into_iter()
                .flatten()
                .any(|v| binding(v).ok() == new_key)
        {
            return Err("duplicate");
        }
        let replacing = old_key != new_key;
        if let Some(key) = new_key.filter(|_| replacing) {
            register_voice(app, key, mode)?;
        }
        let (agent, dictate) = if dictating {
            (s.voice.clone(), new)
        } else {
            (new, s.dictation.clone())
        };
        let saved = save(s, next, agent.clone(), dictate.clone()).is_ok();
        let released = !replacing
            || old_key.is_none_or(|key| {
                saved
                    && match key {
                        Binding::Shortcut(key) => shortcuts.unregister(key).is_ok(),
                        Binding::Modifier(_) => true,
                    }
            });
        if !saved || !released {
            if let Some(Binding::Shortcut(key)) = new_key.filter(|_| replacing) {
                let _ = shortcuts.unregister(key);
            }
            if saved {
                let _ = save(s, s.shown, s.voice.clone(), s.dictation.clone());
            }
            return Err("save");
        }
        s.voice = agent;
        s.dictation = dictate;
    } else if changed {
        save(s, next, s.voice.clone(), s.dictation.clone()).map_err(|_| "save")?;
    }
    if changed {
        clear_annotation(app, mtm, s);
        s.shown = next;
        s.temporary = false;
        s.placed = None;
        s.hover = false;
        if let Some(pill) = s.pill {
            if next {
                pill.show(mtm);
            } else {
                release_escape(app, s);
                tell(app, PILL, "hide()");
                pill.hide(mtm);
                if let Some(stage) = s.stage {
                    stage.hide(mtm);
                    tell(app, STAGE, "rest()");
                }
                s.mode = Mode::Rest;
                BUSY.store(false, Ordering::Relaxed);
            }
        }
    }
    let result = json!({
        "shown": s.shown,
        "voice": s.voice,
        "active": s.voice.as_deref().is_some_and(active),
        "cancel": s.cancel.as_deref().unwrap_or("Escape"),
        "dictation": s.dictation,
        "dictationActive": s.dictation.as_deref().is_some_and(active),
        "appChoices": voice_control(app).then(|| s.app_choices.iter().map(|(key,choice)|json!({
            "key":key,"heard":choice.heard,"name":choice.name
        })).collect::<Vec<_>>()),
    });
    drop(guard);
    if changed {
        tick(app);
        if let Some(main) = app.get_webview_window(crate::MAIN) {
            let _ = main.eval("window.dispatchEvent(new Event('uuli-pill-settings'))");
        }
        if !crate::desktop_dev(app) {
            let handle = app.clone();
            thread::spawn(move || crate::menu::rebuild(&handle));
        }
    }
    Ok(result)
}

pub fn toggle(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if preferences(&handle, Some(!shown()), None, None, None).is_err() {
            crate::say("could not save the pill setting");
            thread::spawn(move || crate::menu::rebuild(&handle));
        }
    });
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Binding {
    Modifier(Modifiers),
    Shortcut(Shortcut),
}
fn binding(keys: &str) -> Result<Binding, &'static str> {
    if let Some(key) = solo::modifier(keys) {
        return Ok(Binding::Modifier(key));
    }
    voice_key(keys).map(Binding::Shortcut)
}

fn voice_key(keys: &str) -> Result<Shortcut, &'static str> {
    let key = keys.parse::<Shortcut>().map_err(|_| "invalid")?;
    let code = key.key.to_string();
    let function = code
        .strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=20).contains(&n));
    if !function
        && (!key
            .mods
            .intersects(Modifiers::SUPER | Modifiers::CONTROL | Modifiers::ALT)
            || !(code.starts_with("Key")
                || code.starts_with("Digit")
                || matches!(
                    code.as_str(),
                    "Space"
                        | "ArrowUp"
                        | "ArrowDown"
                        | "ArrowLeft"
                        | "ArrowRight"
                        | "Equal"
                        | "Minus"
                        | "BracketRight"
                        | "BracketLeft"
                        | "Enter"
                        | "Quote"
                        | "Semicolon"
                        | "Backslash"
                        | "Comma"
                        | "Slash"
                        | "Period"
                        | "Tab"
                        | "Backquote"
                        | "Backspace"
                        | "Insert"
                        | "Home"
                        | "PageUp"
                        | "Delete"
                        | "End"
                        | "PageDown"
                        | "NumpadDecimal"
                        | "NumpadMultiply"
                        | "NumpadAdd"
                        | "NumpadDivide"
                        | "NumpadEnter"
                        | "NumpadSubtract"
                        | "NumpadEqual"
                        | "Numpad0"
                        | "Numpad1"
                        | "Numpad2"
                        | "Numpad3"
                        | "Numpad4"
                        | "Numpad5"
                        | "Numpad6"
                        | "Numpad7"
                        | "Numpad8"
                        | "Numpad9"
                )))
    {
        return Err("invalid");
    }
    if Some(key) == crate::overlay::SHORTCUT.parse::<Shortcut>().ok() {
        return Err("reserved");
    }
    Ok(key)
}

fn capturing() -> bool {
    CAPTURE_UNTIL
        .lock()
        .is_ok_and(|until| until.is_some_and(|end| end > std::time::Instant::now()))
}

fn voice_edge(app: &AppHandle, mode: &'static str, down: bool) -> Option<u32> {
    let front = native::front();
    let id = audio::edge(mode, down, front.as_ref())?;
    let target = front_json(front.as_ref());
    tell(app, PILL, &format!("voice('{mode}',{down},{target},{id})"));
    Some(id)
}

fn register_voice(app: &AppHandle, key: Binding, mode: &'static str) -> Result<(), &'static str> {
    let Binding::Shortcut(key) = key else {
        return Ok(());
    };
    app.global_shortcut()
        .on_shortcut(key, move |app, _, event| {
            let down = event.state() == ShortcutState::Pressed;
            if down && capturing() {
                if let Some(main) = app.get_webview_window(crate::MAIN).filter(|w| w.is_focused().unwrap_or(false)) {
                    if let Some(s) = state().as_ref() {
                        let value = if mode == "agent" { &s.voice } else { &s.dictation };
                        let _ = main.eval(format!("window.dispatchEvent(new CustomEvent('uuli-bound-shortcut',{{detail:{}}}))", json!(value)));
                    }
                    return;
                }
            }
            voice_edge(app, mode, down);
        })
        .map_err(|_| "taken")
}

/// Restore the main window without navigating away from the current view.
#[tauri::command]
pub fn pill_open(app: AppHandle) -> Result<bool, ()> {
    let main = app.get_webview_window(crate::MAIN).ok_or(())?;
    crate::bring_forward(&main).map_err(|_| ())?;
    Ok(true)
}

/// Open only the selected local chat, on the user's click.
#[tauri::command]
pub fn pill_chat(app: AppHandle, id: String, target: Option<String>) -> Result<bool, ()> {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(());
    }
    let main = app.get_webview_window(crate::MAIN).ok_or(())?;
    let detail = json!({ "id": id, "target": target });
    main.eval(format!(
        "window.dispatchEvent(new CustomEvent('uuli-open-chat',{{detail:{detail}}}))"
    ))
    .map_err(|_| ())?;
    crate::bring_forward(&main).map_err(|_| ())?;
    Ok(true)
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
    #[cfg(debug_assertions)]
    crate::say("the pill is ready");
    let guard = state();
    match guard.as_ref() {
        Some(s) => json!({
            "edge": edge_name(s.anchor.edge),
            "slot": s.anchor.slot,
            "front": front_json(s.front.as_ref()),
            "panel": s.panel,
            "displays": s.displays,
            "speakReplies": s.speak_replies,
            "cancel": s.cancel.as_deref().unwrap_or("Escape"),
        }),
        None => Value::Null,
    }
}

/// Only a user toggle changes this preference. Closing the webview stops audio locally.
#[tauri::command]
pub fn pill_spoken(enabled: bool) -> bool {
    let mut guard = state();
    let Some(s) = guard.as_mut() else {
        return false;
    };
    let old = std::mem::replace(&mut s.speak_replies, enabled);
    if save(s, s.shown, s.voice.clone(), s.dictation.clone()).is_err() {
        s.speak_replies = old;
        return false;
    }
    true
}

/// The page measured itself: the window takes that size at its spot.
#[tauri::command]
pub fn pill_size(app: AppHandle, width: f64, height: f64) {
    if !(width.is_finite() && height.is_finite()) {
        return;
    }
    let size = (
        width.clamp(40.0, place::SURFACE.0),
        height.clamp(32.0, place::SURFACE.1),
    );
    on_main(&app, move |_, _, s| s.size = size);
}

// An annotation is a drawing on the existing transparent stage. It never owns the keyboard or mouse.
#[derive(Deserialize, Serialize)]
pub struct InkPoint {
    x: f64,
    y: f64,
}

#[derive(Deserialize, Serialize)]
pub struct InkMark {
    kind: String,
    color: String,
    label: String,
    points: Vec<InkPoint>,
    d: String,
    weight: f64,
    fill: String,
    bounds: [f64; 4],
}

fn clear_annotation(app: &AppHandle, mtm: MainThreadMarker, s: &mut State) {
    if s.annotation.take().is_some() {
        if matches!(s.mode, Mode::Draw { .. } | Mode::Pick { .. }) {
            tell(app, STAGE, "dropBackdrop()");
        } else {
            if let Some(stage) = s.stage {
                stage.hide(mtm);
            }
            tell(app, STAGE, "rest()");
        }
        tell(app, PILL, "ink(false)");
    }
}

fn valid_ink(m: &InkMark) -> bool {
    let length = match m.kind.as_str() {
        "dot" | "vector" | "text" => m.points.len() == 1,
        "path" => (2..=64).contains(&m.points.len()),
        "circle" | "box" | "highlight" | "arrow" | "underline" => m.points.len() == 2,
        _ => false,
    };
    length
        && m.label.chars().count() <= 800
        && (1.0..=128.0).contains(&m.weight)
        && m.d.len() <= 8192
        && m.fill.len() <= 9
        && m.color.len() <= 9
        && m.bounds.iter().all(|n| n.abs() <= 100_000.0)
        && m.bounds[2] > 0.0
        && m.bounds[3] > 0.0
        && m.points
            .iter()
            .all(|p| p.x.abs() <= 100_000.0 && p.y.abs() <= 100_000.0)
}

#[tauri::command]
pub fn pill_annotate(
    app: AppHandle,
    pid: Option<i32>,
    marks: Vec<InkMark>,
    previous: Option<usize>,
    retained: Option<usize>,
) {
    on_main(&app, move |app, mtm, s| {
        if marks.is_empty() {
            clear_annotation(app, mtm, s);
            return;
        }
        let Some(pid) = pid else {
            return;
        };
        let previous = previous.unwrap_or(0).min(marks.len());
        if previous > 0 && s.annotation.is_none_or(|(owner, _, _)| owner != pid) {
            clear_annotation(app, mtm, s);
            tell(app, PILL, "ink(false)");
            return;
        }
        let screens = native::screens(mtm);
        let Some((stage, frame)) = s.stage.zip(annotation_frame(&screens, &marks)) else {
            clear_annotation(app, mtm, s);
            tell(app, PILL, "ink(false)");
            return;
        };
        if !matches!(s.mode, Mode::Rest)
            || !(s.shown || s.temporary)
            || native::front().map_or(0, |f| f.pid) != pid
        {
            clear_annotation(app, mtm, s);
            tell(app, PILL, "ink(false)");
            return;
        }
        let previous = previous.max(retained.unwrap_or(0).min(marks.len()));
        if s.annotation.is_none_or(|(_, _, old)| old != frame) {
            stage.set_frame(mtm, frame);
        }
        s.annotation = Some((pid, std::time::Instant::now(), frame));
        stage.set_click_through(mtm, true);
        tell(
            app,
            STAGE,
            &format!("annotate({},{},{previous})", json!(frame), json!(marks)),
        );
        stage.show(mtm);
        if let Some(pill) = s.pill {
            pill.show(mtm);
        }
        tell(app, PILL, "ink(true)");
    });
}

fn annotation_frame(screens: &[place::Screen], marks: &[InkMark]) -> Option<Rect> {
    if marks.is_empty() || marks.len() > 64 || !marks.iter().all(valid_ink) {
        return None;
    }
    let p = &marks[0].points;
    let end = p.last()?;
    let target = ((p[0].x + end.x) / 2., (p[0].y + end.y) / 2.);
    screens
        .iter()
        .find(|s| s.frame.contains(target))
        .map(|s| s.frame)
}

#[test]
fn ink_is_bounded_and_never_interprets_commands() {
    let mut m = InkMark {
        kind: "dot".into(),
        bounds: [-20., 0., 300., 300.],
        d: String::new(),
        fill: String::new(),
        weight: 3.,
        color: "pink".into(),
        label: String::new(),
        points: vec![InkPoint { x: -1., y: 40. }],
    };
    assert!(valid_ink(&m));
    m.kind = "click".into();
    assert!(!valid_ink(&m));
    m.kind = "path".into();
    assert!(!valid_ink(&m));
    m.points.push(InkPoint {
        x: f64::INFINITY,
        y: 2.,
    });
    assert!(!valid_ink(&m));
}

/// The person started dragging the pill: it follows the pointer, and the stage shows the spots.
#[tauri::command]
pub fn pill_drag(app: AppHandle) {
    on_main(&app, |app, mtm, s| {
        let (Some(pill), Some(stage)) = (s.pill, s.stage) else {
            return;
        };
        if !matches!(s.mode, Mode::Rest) || !native::pressing() {
            return;
        }
        clear_annotation(app, mtm, s);
        s.mode = Mode::Drag { near: None };
        tell(app, PILL, "dragging(true)");
        BUSY.store(true, Ordering::Relaxed);
        if let Some(watcher) = WATCHER.get() {
            watcher.unpark();
        }
        s.hover = false;
        stage.set_click_through(mtm, true);
        stage.show(mtm);
        pill.show(mtm);
    });
}

/// The person wants to mark a region: the stage covers the screen the pointer is on.
#[tauri::command]
pub fn pill_pick(app: AppHandle, draw: Option<bool>, cancel: Option<bool>) {
    on_main(&app, move |app, mtm, s| {
        let Some(stage) = s.stage else {
            return;
        };
        if draw == Some(false) {
            if matches!(s.mode, Mode::Draw { .. })
                || (cancel == Some(true) && matches!(s.mode, Mode::Pick { .. } | Mode::Drag { .. }))
            {
                if cancel == Some(true) {
                    finish_drawing(app, mtm, s);
                } else {
                    tell(app, STAGE, "finish()");
                }
            } else if cancel != Some(true) {
                tell(app, PILL, "drawn(null)");
            }
            return;
        }
        if !matches!(s.mode, Mode::Rest) {
            return;
        }
        let screens = native::screens(mtm);
        let Some(screen) = place::screen_at(&screens, native::pointer(mtm)) else {
            return;
        };
        let drawing = draw == Some(true);
        if s.annotation
            .is_some_and(|(_, _, frame)| frame != screen.frame)
        {
            clear_annotation(app, mtm, s);
        }
        s.mode = if drawing {
            Mode::Draw {
                origin: (screen.frame.x, screen.frame.y),
                locked: false,
                started: std::time::Instant::now(),
            }
        } else {
            Mode::Pick {
                screen: *screen,
                locked: false,
                started: std::time::Instant::now(),
            }
        };
        BUSY.store(true, Ordering::Relaxed);
        if s.annotation.is_none() {
            stage.set_frame(mtm, screen.frame);
        }
        stage.set_click_through(mtm, false);
        let method = if drawing { "draw" } else { "pick" };
        tell(
            app,
            STAGE,
            &format!(
                "{method}({},{})",
                s.cancel.is_none(),
                s.annotation.is_some()
            ),
        );
        // A registered cancel shortcut needs no keyboard focus on a voice hold.
        if !drawing || s.cancel.is_none() || s.annotation.is_none() {
            stage.take_keys(mtm);
        }
    });
}

fn finish_drawing(app: &AppHandle, mtm: MainThreadMarker, s: &mut State) {
    s.mode = Mode::Rest;
    BUSY.store(false, Ordering::Relaxed);
    if let Some(stage) = s.stage {
        if s.annotation.is_some() {
            stage.set_click_through(mtm, true);
            // Ordering the stage out even briefly makes the entire drawing flash.
            if stage.has_keys(mtm) {
                if let Some(pill) = s.pill {
                    pill.take_keys(mtm);
                    pill.give_keys_back(mtm);
                }
            }
            tell(app, STAGE, "resume()");
        } else {
            stage.hide(mtm);
            tell(app, STAGE, "rest()");
        }
    }
}

type Strokes = Vec<Vec<[f64; 2]>>;

fn global_marks(mut paths: Strokes, origin: (f64, f64)) -> Strokes {
    paths.truncate(32);
    for path in &mut paths {
        path.truncate(1024);
        for point in path {
            point[0] += origin.0;
            point[1] += origin.1;
        }
    }
    paths
}

/// Bound the picture to the marks and a little context on their own screen.
/// Empty or invalid ink must never turn into a window capture.
fn marked_region(screen: place::Screen, paths: Strokes) -> Option<Value> {
    let frame = screen.frame;
    let paths = global_marks(paths, (frame.x, frame.y));
    let mut points = paths.iter().flatten();
    let &[mut x, mut y] = points.next()?;
    let (mut right, mut bottom) = (x, y);
    for &[a, b] in points {
        x = x.min(a);
        y = y.min(b);
        right = right.max(a);
        bottom = bottom.max(b);
    }
    x = (x - MARK_CONTEXT).floor().max(frame.x);
    y = (y - MARK_CONTEXT).floor().max(frame.y);
    let width = (right + MARK_CONTEXT).ceil().min(frame.x + frame.w) - x;
    let height = (bottom + MARK_CONTEXT).ceil().min(frame.y + frame.h) - y;
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(json!({ "x": x, "y": y, "width": width, "height": height,
        "display": screen.id, "marks": paths }))
}

#[tauri::command]
pub fn stage_done(app: AppHandle, strokes: Option<Strokes>) {
    on_main(&app, move |app, mtm, s| {
        let answer = match s.mode {
            Mode::Draw { origin, .. } => {
                let marks = strokes.map(|paths| global_marks(paths, origin));
                format!("drawn({})", json!(marks))
            }
            Mode::Pick { screen, .. } => {
                let region = strokes.and_then(|paths| marked_region(screen, paths));
                format!("region({})", json!(region))
            }
            _ => return,
        };
        finish_drawing(app, mtm, s);
        tell(app, PILL, &answer);
    });
}

// One temporary registration covers the whole visible request, including
// a failure or a pending reply. The webview renews it while still responsive.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CancelWatch {
    ticket: u32,
    hold: Option<u32>,
    dictation: bool,
}

struct Escape {
    watch: CancelWatch,
    keys: Vec<Shortcut>,
    since: std::time::Instant,
}

fn cancel_keys(custom: Option<&str>, held: Option<&str>) -> Vec<Shortcut> {
    if let Some(key) = custom.and_then(|v| binding(v).ok()) {
        return match key {
            Binding::Modifier(_) => vec![],
            Binding::Shortcut(key) => vec![key],
        };
    }
    escape_keys(held)
}

fn escape_keys(binding: Option<&str>) -> Vec<Shortcut> {
    let mut keys = vec![Shortcut::new(None, Code::Escape)];
    if let Some(mods) = binding.and_then(solo::modifier) {
        keys.push(Shortcut::new(Some(mods), Code::Escape));
    } else if let Some(key) = binding.and_then(|s| voice_key(s).ok()) {
        // Command Option Escape belongs to Force Quit.
        if !key.mods.contains(Modifiers::SUPER | Modifiers::ALT) {
            keys.push(Shortcut::new(Some(key.mods), Code::Escape));
        }
    }
    keys
}

fn release_escape(app: &AppHandle, s: &mut State) {
    if let Some(escape) = s.escape.take() {
        for key in escape.keys {
            let _ = app.global_shortcut().unregister(key);
        }
    }
}

fn arm_cancel(app: &AppHandle, s: &mut State, watch: CancelWatch) {
    let binding = if watch.dictation {
        &s.dictation
    } else {
        &s.voice
    };
    let mut keys = cancel_keys(s.cancel.as_deref(), watch.hold.and(binding.as_deref()));
    keys.retain(|key| {
        app.global_shortcut()
            .on_shortcut(*key, move |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    if let Some(id) = watch.hold {
                        audio::cancel(id);
                    }
                    tell(app, PILL, &format!("cancel({})", watch.ticket));
                }
            })
            .is_ok()
    });
    if keys.is_empty() && s.cancel.as_deref().and_then(solo::modifier).is_none() {
        crate::say("the Cancel shortcut is unavailable");
    }
    s.escape = Some(Escape {
        watch,
        keys,
        since: std::time::Instant::now(),
    });
}

#[tauri::command]
pub fn pill_cancel_key(
    app: AppHandle,
    ticket: u32,
    active: bool,
    hold: Option<u32>,
    dictation: Option<bool>,
) {
    on_main(&app, move |app, _, s| {
        if !active {
            if s.escape.as_ref().is_some_and(|e| e.watch.ticket == ticket) {
                release_escape(app, s);
            }
            return;
        }
        if !(s.shown || s.temporary) {
            return;
        }
        let watch = CancelWatch {
            ticket,
            hold,
            dictation: dictation.unwrap_or(false),
        };
        let single = s.cancel.as_deref().and_then(solo::modifier).is_some();
        if let Some(e) = s
            .escape
            .as_mut()
            .filter(|e| e.watch == watch && (single || !e.keys.is_empty()))
        {
            e.since = std::time::Instant::now();
            return;
        }
        release_escape(app, s);
        arm_cancel(app, s, watch);
    });
}

#[test]
fn cancel_defaults_to_escape_and_custom_keys_replace_it() {
    let plain = Shortcut::new(None, Code::Escape);
    assert_eq!(binding("Command"), Ok(Binding::Modifier(Modifiers::SUPER)));
    assert_eq!(
        cancel_keys(None, Some("Command")),
        vec![plain, Shortcut::new(Some(Modifiers::SUPER), Code::Escape)]
    );
    assert!(cancel_keys(Some("Shift"), None).is_empty());
    assert_eq!(
        cancel_keys(None, Some("Command+ArrowUp")),
        vec![plain, Shortcut::new(Some(Modifiers::SUPER), Code::Escape)]
    );
    assert_eq!(cancel_keys(None, Some("Command+Alt+KeyV")), vec![plain]);
    assert_eq!(cancel_keys(None, None), vec![plain]);
    assert_eq!(
        cancel_keys(Some("Control+KeyX"), Some("Command+ArrowUp")),
        vec![voice_key("Control+KeyX").unwrap()]
    );
    assert_eq!(cancel_keys(Some("bad"), None), vec![plain]);
}

/// Giving typing focus back and disarming Cancel are separate operations.
#[tauri::command]
pub fn pill_release(app: AppHandle, dismiss: Option<bool>) {
    on_main(&app, move |app, mtm, s| {
        if dismiss == Some(true) && s.temporary {
            s.temporary = false;
            s.hover = false;
            release_escape(app, s);
            if let Some(pill) = s.pill {
                pill.hide(mtm);
            }
            return;
        }
        if !s.shown && !s.temporary {
            return;
        }
        if let Some(pill) = s.pill {
            pill.give_keys_back(mtm);
        }
    });
}

/// Takes the keys, so a line can be typed after a click on the pill.
#[tauri::command]
pub fn pill_keys(app: AppHandle, voice: Option<bool>, quiet: Option<bool>) {
    on_main(&app, move |_, mtm, s| {
        if !s.shown && !s.temporary {
            if voice != Some(true) {
                return;
            }
            s.temporary = true;
            s.placed = None;
        }
        if let Some(pill) = s.pill {
            if quiet == Some(true) {
                pill.show(mtm);
            } else if !pill.has_keys(mtm) {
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

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
#[repr(i32)]
pub enum Destination {
    Email = 0,
    Messages = 1,
    Slack = 2,
    Whatsapp = 3,
}

#[derive(Deserialize, Serialize)]
pub struct MessageThread {
    thread: String,
    handles: Vec<String>,
    names: Vec<String>,
}

impl MessageThread {
    fn valid(&self) -> bool {
        let n = self.handles.len();
        (1..=12).contains(&n)
            && (self.names.is_empty() || self.names.len() == n)
            && self
                .names
                .iter()
                .all(|name| !name.is_empty() && name.len() <= 512)
            && self.handles.iter().all(|h| {
                (3..=254).contains(&h.len())
                    && (h.bytes().all(|b| b.is_ascii_digit() || b == b'+')
                        || (h.contains('@')
                            && h.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"@._+-".contains(&b))))
            })
            && if n == 1 {
                self.thread.eq_ignore_ascii_case(&self.handles[0])
            } else {
                (self.thread.len() == 32 && self.thread.bytes().all(|b| b.is_ascii_hexdigit()))
                    || self.thread.strip_prefix("chat").is_some_and(|s| {
                        (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
                    })
            }
    }
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DraftOutcome {
    Ready,
    Failed,
    Occupied,
    Copied,
    Unconfirmed,
    Access,
    Thread,
    Focus,
    Caption,
}

impl From<i32> for DraftOutcome {
    fn from(status: i32) -> Self {
        // Keep in sync with the return codes in compose.m.
        match status {
            1 => Self::Ready,
            -1 => Self::Occupied,
            -2 => Self::Copied,
            -3 => Self::Unconfirmed,
            -4 => Self::Access,
            -5 => Self::Thread,
            -6 => Self::Focus,
            -7 => Self::Caption,
            _ => Self::Failed,
        }
    }
}

/// The shell builds the Messages link. No caller can provide a URL or action.
#[tauri::command(async)]
pub fn pill_compose(
    app: AppHandle,
    conversation: Option<MessageThread>,
    destination: Destination,
    text: String,
    pid: Option<i32>,
    attachment: Option<String>,
) -> DraftOutcome {
    if let Some(thread) = conversation {
        if !matches!(destination, Destination::Messages) || pid.is_some() || !thread.valid() {
            return DraftOutcome::Failed;
        }
        let Ok(target) = serde_json::to_string(&thread) else {
            return DraftOutcome::Failed;
        };
        let outcome = compose(destination, text, None, attachment, Some(target));
        return outcome;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    if app
        .run_on_main_thread(move || {
            let _ = tx.send(compose(destination, text, pid, attachment, None));
        })
        .is_err()
    {
        return DraftOutcome::Failed;
    }
    rx.recv().unwrap_or(DraftOutcome::Failed)
}

fn compose(
    destination: Destination,
    text: String,
    pid: Option<i32>,
    attachment: Option<String>,
    target: Option<String>,
) -> DraftOutcome {
    if (text.trim().is_empty() && attachment.is_none()) || text.len() > 64000 {
        return DraftOutcome::Failed;
    }
    if attachment.as_ref().is_some_and(|png| {
        png.is_empty()
            || png.len() > 8 * 1024 * 1024
            || !matches!(destination, Destination::Email | Destination::Messages)
    }) {
        return DraftOutcome::Failed;
    }
    if let Some(pid) = pid {
        if pid <= 0
            || !matches!(destination, Destination::Slack | Destination::Whatsapp)
            || native::front().map(|f| f.pid) != Some(pid)
        {
            return DraftOutcome::Failed;
        }
    }
    let Ok(body) = std::ffi::CString::new(text) else {
        return DraftOutcome::Failed;
    };
    let Ok(png) = attachment.map(std::ffi::CString::new).transpose() else {
        return DraftOutcome::Failed;
    };
    let Ok(target) = target.map(std::ffi::CString::new).transpose() else {
        return DraftOutcome::Failed;
    };
    extern "C" {
        fn uuli_compose(
            destination: i32,
            pid: i32,
            body: *const std::ffi::c_char,
            png: *const std::ffi::c_char,
            target: *const std::ffi::c_char,
        ) -> i32;
    }
    // SAFETY: compose.m copies its inputs before returning.
    let status = unsafe {
        uuli_compose(
            destination as i32,
            pid.unwrap_or(0),
            body.as_ptr(),
            png.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            target.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
        )
    };
    DraftOutcome::from(status)
}

#[test]
fn a_partial_messages_handoff_is_never_ready() {
    use DraftOutcome::*;
    for (code, expected) in [
        (1, Ready),
        (0, Failed),
        (-1, Occupied),
        (-2, Copied),
        (-3, Unconfirmed),
        (-4, Access),
        (-5, Thread),
        (-6, Focus),
        (-7, Caption),
        (2, Failed),
    ] {
        assert_eq!(DraftOutcome::from(code), expected);
    }
}

#[test]
fn only_a_fixed_messages_thread_can_be_opened() {
    let mut group = MessageThread {
        thread: "chat123".into(),
        names: vec![],
        handles: vec!["+12025550110".into(), "example@example.org".into()],
    };
    assert!(group.valid());
    group.thread = "abcde01234567890".repeat(2);
    assert!(group.valid());
    for invalid in [
        "chat",
        "chat123&body=hello",
        "file:///tmp",
        "chat%20",
        "123",
    ] {
        group.thread = invalid.into();
        assert!(!group.valid());
    }
    group.handles.pop();
    assert!(!group.valid());
    group.thread = group.handles[0].clone();
    assert!(group.valid());
    group.handles[0].push_str("?body=x");
    assert!(!group.valid());
}

#[test]
fn draft_targets_are_closed() {
    for target in ["email", "messages", "slack", "whatsapp"] {
        assert!(serde_json::from_value::<Destination>(json!(target)).is_ok());
    }
    for target in ["send", "terminal", "file:///tmp", "com.apple.mail"] {
        assert!(serde_json::from_value::<Destination>(json!(target)).is_err());
    }
}

/// Only the pill can ask for an opaque drawing target. No URL, page object or
/// window number leaves the native process. AX queries stay off the UI thread.
#[tauri::command(async)]
pub fn pill_drawing_target(
    pid: i32,
    expected: Option<i32>,
    refresh: Option<bool>,
    movable: Option<bool>,
    monitor: Option<bool>,
) -> Value {
    if monitor == Some(true) {
        let Some(display) = state().as_ref().map(|s| s.display) else {
            return Value::Null;
        };
        extern "C" {
            fn uuli_monitor_target(pid: i32, display: u32, bounds: *mut f64) -> u32;
        }
        let mut bounds = [0.; 4];
        // SAFETY: title.m writes four doubles and retains no pointer.
        let stamp = unsafe { uuli_monitor_target(pid, display, bounds.as_mut_ptr()) };
        if stamp == 0 {
            return Value::Null;
        }
        return json!({"stamp":stamp,"x":bounds[0],"y":bounds[1],"width":bounds[2],"height":bounds[3]});
    }
    if pid <= 0
        || pid == std::process::id() as i32
        || state()
            .as_ref()
            .and_then(|s| s.front.as_ref().map(|f| f.pid))
            != Some(pid)
    {
        return json!("drawing-window");
    }
    extern "C" {
        fn uuli_drawing_target(pid: i32, expected: i32, frame: *mut f64) -> i32;
    }
    let mut frame = [0f64; 4];
    let moving = expected.is_some() && movable == Some(true);
    let bounds = if moving {
        frame.as_mut_ptr()
    } else {
        std::ptr::null_mut()
    };
    // SAFETY: the helper writes four doubles synchronously only when bounds is non-null.
    match unsafe { uuli_drawing_target(pid, expected.unwrap_or_default(), bounds) } {
        -2 => json!("drawing-window"),
        -3 => json!("drawing-frame"),
        -4 => json!("drawing-page"),
        token if token > 0 => {
            if let Some(s) = state().as_mut() {
                if expected.is_none() || refresh == Some(true) {
                    s.scrolled = false;
                } else if s.scrolled {
                    return json!("drawing-scroll");
                } else if let Some((owner, since, _)) = s.annotation.as_mut() {
                    if *owner == pid {
                        *since = std::time::Instant::now();
                    }
                }
            }
            if moving {
                json!({"token":token, "bounds":frame})
            } else {
                json!(token)
            }
        }
        _ => json!("drawing-unavailable"),
    }
}

/// Read just the requested front window's label, without a selection or a picture.
#[tauri::command(async)]
pub fn pill_title(pid: i32) -> Option<String> {
    if pid <= 0 || pid == std::process::id() as i32 || state().as_ref()?.front.as_ref()?.pid != pid
    {
        return None;
    }
    extern "C" {
        fn uuli_window_title(pid: i32, buffer: *mut u8, capacity: usize) -> usize;
    }
    let mut buffer = [0u8; 2048];
    // SAFETY: title.m writes at most capacity bytes and never retains the buffer.
    let len = unsafe { uuli_window_title(pid, buffer.as_mut_ptr(), buffer.len()) };
    let title = std::str::from_utf8(buffer.get(..len)?).ok()?.trim();
    (!title.is_empty()).then(|| title.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn region_keeps_the_marks_on_their_display_and_clamps_the_crop() {
        let frame = Rect {
            x: -1280.,
            y: -60.,
            w: 1280.,
            h: 720.,
        };
        let screen = place::Screen {
            id: 7,
            frame,
            free: frame,
        };
        assert!(marked_region(screen, vec![vec![]]).is_none());
        let point = marked_region(screen, vec![vec![[10., 710.]]]).unwrap();
        assert_eq!(
            point,
            json!({"display":7,"x":-1280.0,"y":554.0,"width":106.0,
            "height":106.0,"marks":[[[-1270.0,650.0]]]})
        );
        let lines = marked_region(
            screen,
            vec![vec![[300., 200.], [400., 300.]], vec![[550., 350.]]],
        )
        .unwrap();
        assert_eq!(lines["width"], 442.0);
        assert_eq!(lines["height"], 342.0);
        assert_eq!(lines["marks"][1][0], json!([-730.0, 290.0]));
    }

    #[test]
    fn dev_copies_have_their_own_settings_and_start_clear_of_each_other() {
        let (daily, left) = profile(Some(Path::new("daily")), Some(4610));
        let (fresh, right) = profile(Some(Path::new("fresh")), Some(4611));
        let (installed, centre) = profile(None, Some(4600));
        assert_eq!(daily, Path::new("daily/pill.json"));
        assert_eq!(fresh, Path::new("fresh/pill.json"));
        assert_ne!(daily, installed);
        assert_ne!(fresh, installed);
        assert_eq!(centre, Anchor::DEFAULT);
        assert!(left.slot < centre.slot && centre.slot < right.slot);
    }

    #[test]
    fn what_is_kept_reads_back_and_a_broken_file_means_the_default_spot() {
        let kept = Kept {
            anchor: Anchor {
                edge: Edge::Left,
                slot: 3,
            },
            display: 7,
            shown: false,
            voice: None,
            dictation: None,
            cancel: None,
            microphone: None,
            app_choices: Default::default(),
            speak_replies: false,
            bindings_set: false,
        };
        let text = serde_json::to_string(&kept).unwrap();
        let previous: Kept = serde_json::from_str(
            r#"{"edge":"left","slot":3,"display":7,"shown":false,"bindings_set":false}"#,
        )
        .unwrap();
        assert!(!previous.speak_replies);
        assert!(previous.cancel.is_none());
        assert_eq!(
            text,
            r#"{"edge":"left","slot":3,"display":7,"shown":false,"speak_replies":false,"bindings_set":false}"#
        );
        let back: Kept = serde_json::from_str(&text).unwrap();
        assert_eq!(back.anchor, kept.anchor);
        assert!(serde_json::from_str::<Kept>("{").is_err());
    }

    #[test]
    fn the_voice_shortcut_requires_a_modifier_and_keeps_ask_available() {
        for keys in [
            "KeyA",
            "Shift+KeyW",
            "Control+Escape",
            "Control+Alt",
            "ArrowUp",
            "Shift+ArrowDown",
        ] {
            assert_eq!(voice_key(keys), Err("invalid"));
        }
        assert_eq!(voice_key("Alt+Control+KeyU"), Err("reserved"));
        for keys in [
            "Control+Alt+KeyV",
            "Command+Digit3",
            "F13",
            "Control+Period",
            "Alt+PageDown",
            "Command+NumpadEnter",
            "Alt+Space",
            "Command+ArrowUp",
            "Command+ArrowDown",
        ] {
            assert!(voice_key(keys).is_ok(), "{keys}");
        }
    }

    #[test]
    fn a_saved_voice_shortcut_is_independent_of_the_display_switch() {
        let kept = Kept {
            anchor: Anchor::DEFAULT,
            display: 1,
            shown: false,
            voice: Some("Command+ArrowDown".into()),
            dictation: Some("Command+ArrowUp".into()),
            cancel: Some("Control+KeyX".into()),
            microphone: Some(audio::Microphone {
                uid: "test-input".into(),
                name: "Desk mic".into(),
            }),
            app_choices: Default::default(),
            speak_replies: true,
            bindings_set: true,
        };
        let back: Kept = serde_json::from_slice(&serde_json::to_vec(&kept).unwrap()).unwrap();
        assert!(!back.shown);
        assert!(back.speak_replies);
        assert_eq!(back.voice, kept.voice);
        assert_eq!(back.dictation, kept.dictation);
        assert_eq!(back.cancel, kept.cancel);
        assert_eq!(back.microphone, kept.microphone);
        let old: Kept =
            serde_json::from_str(r#"{"edge":"top","slot":1,"display":1,"shown":true}"#).unwrap();
        assert!(old.microphone.is_none());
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
