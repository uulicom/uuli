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
    // SAFETY: both native readers invoke this synchronously while NSData is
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
                data.push(state as u8);
            }
            "finish" if press.started && press.mode.is_none() => {
                drop(press);
                let state = uuli_mic_read(id, std::ptr::from_mut(&mut data).cast(), copy_bytes);
                if data.is_empty() {
                    data.push(state as u8);
                } else {
                    let mut current = PRESS.lock().map_err(|_| "busy")?;
                    if current.id == id {
                        current.warp.recorded(super::native::key_presses());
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

#[cfg(test)]
mod tests {
    use super::*;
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
