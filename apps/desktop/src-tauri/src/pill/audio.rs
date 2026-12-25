// A page can collect audio only for the current physical shortcut. Releasing
// that key stops input even if the page is still waiting for the first buffer.
use super::{native::Front, playback, warp};
use serde::{Deserialize, Serialize};
use std::ffi::{c_char, c_void, CString};
use std::sync::Mutex;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

#[derive(Default)]
struct Press {
    id: u32,
    mode: Option<&'static str>,
    started: bool,
    cancelled: bool,
    playback: Option<playback::Hold>,
    launch: warp::Delivery<i32>,
    warp: warp::Delivery<warp::Target>,
}

impl Press {
    // Keep the physical key occupied until its release, but ignore any late start or finish.
    fn cancel(&mut self, id: u32) -> bool {
        if id == 0 || self.id != id || self.cancelled {
            return false;
        }
        self.cancelled = true;
        self.playback = None;
        self.launch.begin(None);
        self.warp.begin(None);
        std::mem::take(&mut self.started)
    }

    fn edge(&mut self, mode: &'static str, down: bool) -> Option<u32> {
        if down {
            if self.mode.is_some() {
                return None;
            }
            self.id = self.id.wrapping_add(1).max(1);
            self.mode = Some(mode);
            self.started = false;
            self.cancelled = false;
        } else if self.mode == Some(mode) {
            self.mode = None;
            self.playback = None;
            if self.cancelled {
                return None;
            }
        } else {
            return None;
        }
        Some(self.id)
    }
}

static PRESS: Mutex<Press> = Mutex::new(Press {
    id: 0,
    mode: None,
    started: false,
    cancelled: false,
    playback: None,
    launch: warp::Delivery::new(),
    warp: warp::Delivery::new(),
});

pub(super) fn cancel(id: u32) {
    if let Ok(mut press) = PRESS.lock() {
        if press.cancel(id) {
            // SAFETY: the recorder discards only the buffer for this token.
            unsafe {
                uuli_mic_end(id, true);
            }
        }
    }
}

extern "C" {
    fn uuli_app_catalog(
        name: *const c_char,
        out: *mut c_void,
        copy: extern "C" fn(*mut c_void, *const u8, usize),
    );
    fn uuli_open_selected(
        path: *const c_char,
        bundle: *const c_char,
        placement: *const c_char,
        id: u32,
        confirmed: bool,
        active: extern "C" fn(u32) -> bool,
    ) -> i32;
    fn uuli_window_begin(token: u32, pid: i32);
    fn uuli_window_apply(
        verb: *const c_char,
        name: *const c_char,
        token: u32,
        current: extern "C" fn(u32) -> bool,
        active: extern "C" fn(u32) -> bool,
    ) -> i32;
    fn uuli_watch_pressure(changed: extern "C" fn(u8));
    fn uuli_mic_inputs(out: *mut c_void, copy: extern "C" fn(*mut c_void, *const u8, usize));
    fn uuli_mic_start(id: u32, uid: *const c_char);
    fn uuli_mic_end(id: u32, discard: bool);
    fn uuli_mic_read(
        id: u32,
        out: *mut c_void,
        copy: extern "C" fn(*mut c_void, *const u8, usize),
    ) -> i32;
}

static PRESSURE_APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

pub(super) fn watch_pressure(app: &AppHandle) {
    extern "C" fn changed(level: u8) {
        if let Some(app) = PRESSURE_APP.get() {
            let state = match level {
                2 => "critical",
                1 => "warning",
                _ => "normal",
            };
            super::tell(app, super::PILL, &format!("pressure?.('{state}')"));
        }
    }
    if PRESSURE_APP.set(app.clone()).is_ok() {
        // SAFETY: the callback has static lifetime and receives only a level.
        unsafe {
            uuli_watch_pressure(changed);
        }
    }
}

pub(super) fn edge(mode: &'static str, down: bool, front: Option<&Front>) -> Option<u32> {
    let mut press = PRESS.lock().ok()?;
    let id = press.edge(mode, down)?;
    if down {
        press.begin_launch(mode, front.map(|a| a.pid));
        if mode == "agent" && PRESSURE_APP.get().is_some_and(super::voice_control) {
            // SAFETY: the snapshot keeps only the window handle for this hold.
            unsafe { uuli_window_begin(id, front.map_or(0, |a| a.pid)) };
        }
        press
            .warp
            .begin(front.and_then(|app| warp::Target::capture(mode, app)));
    } else if press.started {
        // SAFETY: microphone.m accepts only a numeric token and a flag.
        unsafe {
            uuli_mic_end(id, false);
        }
    }
    Some(id)
}

extern "C" fn copy_bytes(out: *mut c_void, data: *const u8, len: usize) {
    // SAFETY: the native readers invoke this synchronously while NSData is
    // retained and the exclusive borrow of the output vector is live.
    unsafe {
        (*out.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(data, len));
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Microphone {
    pub uid: String,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
struct Input {
    #[serde(flatten)]
    mic: Microphone,
    system: bool,
}

// Omit uid to read, use an empty string to follow the system default.
fn selection(inputs: &[Input], uid: &str) -> Result<Option<Microphone>, &'static str> {
    if uid.is_empty() {
        return Ok(None);
    }
    inputs
        .iter()
        .find(|input| input.mic.uid == uid)
        .map(|input| Some(input.mic.clone()))
        .ok_or("disconnected")
}

fn input_list() -> Result<Vec<Input>, &'static str> {
    let mut data: Vec<u8> = Vec::new();
    // SAFETY: synchronous metadata read. No stream or recording is created.
    unsafe {
        uuli_mic_inputs(std::ptr::from_mut(&mut data).cast(), copy_bytes);
    }
    serde_json::from_slice(&data).map_err(|_| "devices")
}

#[tauri::command(async)]
pub fn voice_inputs(
    app: AppHandle,
    uid: Option<String>,
) -> Result<serde_json::Value, &'static str> {
    let inputs = input_list()?;
    let mut guard = super::state();
    let s = guard.as_mut().ok_or("unavailable")?;
    let mut changed = false;
    if let Some(uid) = uid {
        let next = selection(&inputs, &uid)?;
        if next != s.microphone {
            let previous = std::mem::replace(&mut s.microphone, next);
            if super::save(s, s.shown, s.voice.clone(), s.dictation.clone()).is_err() {
                s.microphone = previous;
                return Err("save");
            }
            changed = true;
        }
    }
    let selected = s.microphone.clone();
    drop(guard);
    if changed {
        for label in [crate::MAIN, super::PILL] {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.eval("window.dispatchEvent(new Event('uuli-microphone'))");
            }
        }
    }
    Ok(serde_json::json!({ "inputs": inputs, "selected": selected }))
}

#[tauri::command(async)]
pub fn pill_audio(id: u32, action: String) -> Result<Response, &'static str> {
    if action == "cancel" {
        cancel(id);
        return Ok(Response::new(Vec::<u8>::new()));
    }
    let mut press = PRESS.lock().map_err(|_| "busy")?;
    if id == 0 || id != press.id || press.cancelled {
        return Err("expired");
    }
    let mut data = Vec::new();
    // SAFETY: the token is checked above. Reads are synchronous and never
    // retain the output pointer. A null pointer requests status only.
    unsafe {
        match action.as_str() {
            "start" if press.mode.is_some() && !press.started => {
                let guard = super::state();
                let settings = guard.as_ref().ok_or("unavailable")?;
                let selected = settings
                    .microphone
                    .as_ref()
                    .map(|mic| CString::new(mic.uid.as_str()))
                    .transpose()
                    .map_err(|_| "device")?;
                drop(guard);
                press.started = true;
                if press.mode == Some("dictation") {
                    press.playback = playback::start();
                }
                // The native side copies the UID before returning.
                uuli_mic_start(
                    id,
                    selected
                        .as_ref()
                        .map_or(std::ptr::null(), |uid| uid.as_ptr()),
                );
                data.push(0);
            }
            "status" if press.started => {
                drop(press);
                let state = uuli_mic_read(id, std::ptr::null_mut(), copy_bytes);
                data.extend_from_slice(&state.to_le_bytes());
            }
            "finish" | "recover"
                if press.started && (action == "recover" || press.mode.is_none()) =>
            {
                let recover = action == "recover";
                if recover {
                    press.cancel(id);
                    uuli_mic_end(id, false);
                }
                drop(press);
                let state = uuli_mic_read(id, std::ptr::from_mut(&mut data).cast(), copy_bytes);
                // PCM has a whole number of Float32 words. A trailing Partial
                // byte marks a gap and prevents delivery, even on late key-up.
                const PARTIAL: i32 = 9;
                if data.is_empty() || state == PARTIAL {
                    data.push(state as u8);
                } else if !recover {
                    let mut current = PRESS.lock().map_err(|_| "busy")?;
                    if current.id == id {
                        let keys = super::native::key_presses();
                        current.warp.recorded(keys);
                        current.launch.recorded(keys);
                    }
                }
            }
            "finish" if !press.started => data.push(0),
            _ => return Err("inactive"),
        }
    }
    Ok(Response::new(data))
}

// A normal API request, Agent hold or empty recording cannot type into Warp.
#[tauri::command(async)]
pub fn pill_warp(id: u32, text: String) -> bool {
    let Ok(mut press) = PRESS.lock() else {
        return false;
    };
    if id != press.id || press.mode.is_some() || !press.started {
        return false;
    }
    let target = press.warp.take(super::native::key_presses());
    drop(press);
    target.is_some_and(|t| t.insert(&text))
}

impl Press {
    fn begin_launch(&mut self, mode: &str, pid: Option<i32>) {
        self.launch.begin(pid.filter(|_| mode == "agent"));
    }
    fn may_launch(&mut self, id: u32, keys: u32, pid: Option<i32>) -> bool {
        self.id == id
            && id != 0
            && !self.cancelled
            && self.started
            && self.mode.is_none()
            && self
                .launch
                .take(keys)
                .is_some_and(|start| Some(start) == pid)
    }
}

extern "C" fn current(id: u32) -> bool {
    let pid = super::native::front().map(|f| f.pid);
    PRESS
        .lock()
        .is_ok_and(|mut p| p.may_launch(id, super::native::key_presses(), pid))
}

// A continuation must still belong to the same uncancelled, released hold.
// Native code also checks a confirmation's URL, expiry and single use.
extern "C" fn active(id: u32) -> bool {
    PRESS
        .lock()
        .is_ok_and(|p| p.id == id && !p.cancelled && p.mode.is_none())
}

use super::app_matches::{self, App, Decision};
use std::time::{Duration, Instant};

struct Pending {
    id: u32,
    when: Instant,
    name: String,
    heard: String,
    placement: String,
    apps: Vec<App>,
    front: i32,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

#[derive(Deserialize)]
pub struct AppPick {
    index: usize,
    remember: bool,
}

fn catalog(name: &str) -> Option<Vec<App>> {
    let name = CString::new(name).ok()?;
    let mut data = Vec::<u8>::new();
    // SAFETY: copies the JSON synchronously. No caller-supplied path is used.
    unsafe {
        uuli_app_catalog(
            name.as_ptr(),
            std::ptr::from_mut(&mut data).cast(),
            copy_bytes,
        );
    }
    let mut apps: Vec<App> = serde_json::from_slice(&data).ok()?;
    apps.sort_by_key(|a| a.name.to_lowercase());
    let mut counts = std::collections::BTreeMap::new();
    for a in &apps {
        *counts.entry(a.bundle.clone()).or_insert(0usize) += 1;
    }
    // A choice is by bundle ID. Never pick between copies of one installation.
    apps.retain(|a| counts[&a.bundle] == 1);
    Some(apps)
}

fn open_choice(app: &App, placement: &str, id: u32, confirmed: bool, front: i32) -> &'static str {
    let (Ok(path), Ok(bundle), Ok(place)) = (
        CString::new(app.path.as_str()),
        CString::new(app.bundle.as_str()),
        CString::new(placement),
    ) else {
        return "blocked";
    };
    if super::native::front().map(|f| f.pid) != Some(front) {
        return "blocked";
    }
    // SAFETY: all buffers are live until this call returns. The path is from
    // the shell's own scan, never from the webview or saved preferences.
    match unsafe {
        uuli_open_selected(
            path.as_ptr(),
            bundle.as_ptr(),
            place.as_ptr(),
            id,
            confirmed,
            active,
        )
    } {
        1 => "opened",
        4 => "failed",
        6 => "placement-failed",
        7 => "placement-permission",
        8 => "placement-limited",
        _ => "blocked",
    }
}

fn accept(app: &AppHandle, id: u32, pick: AppPick) -> serde_json::Value {
    let Some(pending) = PENDING.lock().ok().and_then(|mut slot| {
        if slot.as_ref()?.id != id {
            return None;
        }
        slot.take()
    }) else {
        return "blocked".into();
    };
    let Some(chosen) = pending.apps.get(pick.index) else {
        return "blocked".into();
    };
    if !active(id) || pending.when.elapsed() > Duration::from_secs(60) {
        return "blocked".into();
    }
    let Some(fresh) = catalog(&pending.name) else {
        return "failed".into();
    };
    if !fresh.contains(chosen) {
        return "blocked".into();
    }
    let result = open_choice(chosen, &pending.placement, id, true, pending.front);
    if result == "opened" && pick.remember {
        let key = app_matches::key(&pending.heard);
        let choice = app_matches::remember(pending.heard, chosen, &pending.apps);
        if super::set_app_choice(key, Some(choice)).is_err() {
            return "not-saved".into();
        }
        if let Some(main) = app.get_webview_window(crate::MAIN) {
            let _ = main.eval("window.dispatchEvent(new Event('uuli-pill-settings'))");
        }
    }
    result.into()
}

#[tauri::command(async)]
pub fn pill_launch(
    app: AppHandle,
    id: u32,
    name: String,
    pick: Option<AppPick>,
    placement: Option<String>,
    suggest_only: Option<bool>,
    heard: Option<String>,
) -> serde_json::Value {
    if !super::voice_control(&app) {
        return "blocked".into();
    }
    let placement = placement.unwrap_or_default();
    let suggest_only = suggest_only.unwrap_or(false);
    if !valid_placement(&placement, pick.is_some(), suggest_only) {
        return "blocked".into();
    }
    if let Some(choice) = pick {
        return accept(&app, id, choice);
    }
    if name.trim().is_empty()
        || name.len() > 160
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || " +.-&'’".contains(c))
    {
        return "blocked".into();
    }
    let heard = if suggest_only {
        let Some(words) = heard.filter(|s| {
            s.len() <= 160
                && s.to_lowercase().replace(" and ", " ").replace(", ", " ") == name.to_lowercase()
        }) else {
            return "blocked".into();
        };
        words
    } else {
        name.clone()
    };
    let Some(front) = super::native::front().map(|f| f.pid) else {
        return "blocked".into();
    };
    let Some(apps) = catalog(&name) else {
        return "failed".into();
    };
    if !current(id) {
        return "blocked".into();
    }
    let saved = super::state()
        .as_ref()
        .and_then(|s| s.app_choices.get(&app_matches::key(&heard)).cloned());
    match app_matches::decide(&apps, saved.as_ref(), suggest_only) {
        Decision::Open(i) => {
            let status = open_choice(&apps[i], &placement, id, false, front);
            if status == "opened" && saved.is_some() {
                return serde_json::json!({"opened":apps[i].name});
            }
            status.into()
        }
        Decision::Ask {
            saved: prior,
            candidates,
        } => {
            if apps.is_empty() {
                return "missing".into();
            }
            let response = serde_json::json!({
                "heard":heard, "saved":prior, "previous":saved.map(|s|s.name),
                "candidates":candidates,
                "apps":apps.iter().map(|a|serde_json::json!({"name":a.name,"bundle":a.bundle})).collect::<Vec<_>>()
            });
            let Ok(mut slot) = PENDING.lock() else {
                return "blocked".into();
            };
            if !active(id) {
                return "blocked".into();
            }
            *slot = Some(Pending {
                id,
                when: Instant::now(),
                name,
                heard,
                placement,
                apps,
                front,
            });
            response
        }
    }
}

fn valid_placement(value: &str, confirm: bool, suggest_only: bool) -> bool {
    if value.is_empty() {
        return !(confirm && suggest_only);
    }
    !confirm && !suggest_only && (value == "here" || tile_action(value))
}

fn tile_action(action: &str) -> bool {
    matches!(
        action,
        "left"
            | "right"
            | "top"
            | "bottom"
            | "top-left"
            | "top-right"
            | "bottom-left"
            | "bottom-right"
    )
}

fn window_action(action: &str, name: &str) -> bool {
    (action == "minimize-all" && name.is_empty())
        || tile_action(action)
        || matches!(action, "minimize" | "maximize" | "close" | "quit" | "hide")
}

#[tauri::command(async)]
pub fn pill_window(app: AppHandle, id: u32, action: String, name: String) -> &'static str {
    if !super::voice_control(&app)
        || !window_action(&action, &name)
        || name.len() > 160
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || " +.-&'’".contains(c))
    {
        return "blocked";
    }
    let (Ok(verb), Ok(label)) = (CString::new(action.as_str()), CString::new(name)) else {
        return "blocked";
    };
    // SAFETY: both strings live through this synchronous call. The callback consumes
    // the same one-shot voice token as app launching, just before the action.
    match unsafe { uuli_window_apply(verb.as_ptr(), label.as_ptr(), id, current, active) } {
        1 => "applied",
        2 => "permission",
        3 => "unsupported",
        4 => "mismatch",
        5 => "failed",
        6 => "limited",
        7 => "ambiguous",
        8 => "missing",
        // Only the focused dashboard can return a verified request to quit Uuli.
        9 if action == "quit" => {
            app.exit(0);
            "applied"
        }
        _ => "blocked",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn launch_placement_is_only_for_a_direct_open() {
        for value in ["here", "top-left", "right", "bottom"] {
            assert!(valid_placement(value, false, false));
            assert!(!valid_placement(value, true, false));
            assert!(!valid_placement(value, false, true));
        }
        for value in ["minimize-all", "close", "quit", "top;left", "anywhere"] {
            assert!(!valid_placement(value, false, false));
        }
        assert!(!valid_placement("", true, true));
    }

    #[test]
    fn allowed_window_actions_are_closed() {
        assert!(window_action("minimize-all", ""));
        assert!(!window_action("minimize-all", "Finder"));
        for action in [
            "top-left",
            "bottom-right",
            "right",
            "minimize",
            "maximize",
            "close",
            "quit",
            "hide",
        ] {
            assert!(window_action(action, ""));
        }
        for action in [
            "",
            "close-all",
            "force-quit",
            "left;quit",
            "top-left-right",
            "press",
        ] {
            assert!(!window_action(action, ""));
        }
    }

    #[test]
    fn dictating_a_launch_command_never_authorizes_opening_an_app() {
        let mut p = Press::default();
        let id = p.edge("dictation", true).unwrap();
        p.started = true;
        p.begin_launch("dictation", Some(12));
        p.edge("dictation", false);
        p.launch.recorded(1);
        assert!(!p.may_launch(id, 1, Some(12)));
    }

    #[test]
    fn launch_needs_a_finished_ask_once_with_unchanged_focus_and_keys() {
        let mut p = Press::default();
        let id = p.edge("agent", true).unwrap();
        p.started = true;
        p.begin_launch("agent", Some(12));
        assert!(!p.may_launch(id, 1, Some(12)));
        p.edge("agent", false);
        assert!(!p.may_launch(id, 1, Some(12)));
        for (keys, pid, expected) in [(2, 12, false), (1, 13, false), (1, 12, true)] {
            p.begin_launch("agent", Some(12));
            p.launch.recorded(1);
            assert!(!p.may_launch(id + 1, 1, Some(12)));
            assert_eq!(p.may_launch(id, keys, Some(pid)), expected);
            assert!(!p.may_launch(id, keys, Some(pid)));
        }
        p.begin_launch("agent", Some(12));
        p.launch.recorded(1);
        p.cancel(id);
        assert!(!p.may_launch(id, 1, Some(12)));
    }

    #[test]
    fn mac_input_list_decodes_without_recording() {
        let inputs = input_list().expect("native device list should decode");
        assert!(inputs
            .iter()
            .all(|d| !d.mic.uid.is_empty() && !d.mic.name.is_empty()));
        assert!(inputs.iter().filter(|d| d.system).count() <= 1);
    }

    #[test]
    fn selection_uses_stable_ids_and_requires_an_explicit_reset_to_default() {
        let inputs = ["one", "two"].map(|uid| Input {
            mic: Microphone {
                uid: uid.into(),
                name: "USB audio".into(),
            },
            system: uid == "one",
        });
        assert_eq!(selection(&inputs, "two"), Ok(Some(inputs[1].mic.clone())));
        assert_eq!(selection(&inputs, ""), Ok(None));
        assert_eq!(selection(&inputs, "gone"), Err("disconnected"));
    }

    #[test]
    fn escape_discards_once_and_ignores_repeats_until_release() {
        let mut key = Press::default();
        let id = key.edge("dictation", true).unwrap();
        key.started = true;
        assert!(key.cancel(id));
        assert!(!key.started);
        assert!(!key.cancel(id));
        assert_eq!(key.edge("dictation", true), None);
        assert_eq!(key.edge("dictation", false), None);
        assert_eq!(key.edge("dictation", true), Some(id + 1));
        assert!(!key.cancel(id));
        assert!(!key.cancelled);
        assert_eq!(key.edge("dictation", false), Some(id + 1));
    }

    #[test]
    fn repeats_and_other_releases_cannot_end_a_hold() {
        let mut key = Press::default();
        assert_eq!(key.edge("agent", false), None);
        assert_eq!(key.edge("dictation", true), Some(1));
        assert_eq!(key.edge("dictation", true), None);
        assert_eq!(key.edge("agent", true), None);
        assert_eq!(key.edge("agent", false), None);
        assert_eq!(key.edge("dictation", false), Some(1));
        assert_eq!(key.edge("agent", true), Some(2));
    }
}
