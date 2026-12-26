//! Windows HUD. Passive shows and resizes leave the foreground window alone.
//! Only an explicit request to type in the HUD enables activation.

use crate::overlay::win32::{Editor, Foreground, PasteResult};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use std::time::{Duration, Instant};
use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongW, IsWindowVisible, SetForegroundWindow, SetWindowLongW,
    SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST, MA_NOACTIVATE, SWP_FRAMECHANGED, SWP_HIDEWINDOW,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, WM_MOUSEACTIVATE,
    WM_NCDESTROY, WS_EX_NOACTIVATE,
};

/// Apply one physical rectangle. Separate window moves and resizes can
/// shift the anchor when switching between monitors or opening near an edge.
pub(crate) fn place(
    window: &WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0;
    // SAFETY: the HUD owns this HWND. SWP_NOZORDER ignores the second handle.
    if unsafe {
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

fn visibility(hwnd: HWND, visible: bool) -> Result<(), ()> {
    let flags = SWP_NOMOVE
        | SWP_NOSIZE
        | SWP_NOACTIVATE
        | SWP_FRAMECHANGED
        | if visible {
            SWP_SHOWWINDOW
        } else {
            SWP_HIDEWINDOW
        };
    // SAFETY: the caller supplies the HUD's HWND. No pointer arguments.
    (unsafe { SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags) } != 0)
        .then_some(())
        .ok_or(())
}

// Keep the toolbar click, but don't let it activate the WebView host before
// Ask has pinned the external window. The expanded editor can still take focus.
unsafe extern "system" fn toolbar_proc(
    hwnd: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    // SAFETY: subclass installed and removed on this window's UI thread.
    unsafe {
        if message == WM_MOUSEACTIVATE
            && GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_NOACTIVATE != 0
        {
            return MA_NOACTIVATE as LRESULT;
        }
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(toolbar_proc), id);
        }
        DefSubclassProc(hwnd, message, w, l)
    }
}

fn activation(hwnd: HWND, enabled: bool) -> Result<(), ()> {
    // SAFETY: operate only on the extended style of our HUD, preserving all other bits.
    unsafe {
        let old = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let next = if enabled {
            old & !WS_EX_NOACTIVATE
        } else {
            old | WS_EX_NOACTIVATE
        };
        if old != next {
            SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
        }
        (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 == next)
            .then_some(())
            .ok_or(())
    }
}

// A front-window Ask may transfer focus once, from the original app to this
// exact HUD. Any subsequent focus loss invalidates the captured context.
static HUD: AtomicUsize = AtomicUsize::new(0);
static PREVIOUS: AtomicUsize = AtomicUsize::new(0);
static FOCUS_EPOCH: AtomicUsize = AtomicUsize::new(0);

pub(crate) fn is_hud(handle: usize) -> bool {
    handle != 0 && handle == HUD.load(Ordering::SeqCst)
}

pub(crate) fn focus_epoch() -> usize {
    FOCUS_EPOCH.load(Ordering::SeqCst)
}

pub(crate) fn still_front(target: usize, epoch: usize) -> bool {
    // SAFETY: read only the current handle. Never activate another app.
    let current = unsafe { GetForegroundWindow() } as usize;
    matches_foreground(
        target,
        epoch,
        current,
        HUD.load(Ordering::SeqCst),
        PREVIOUS.load(Ordering::SeqCst),
        focus_epoch(),
    )
}

fn matches_foreground(
    target: usize,
    epoch: usize,
    current: usize,
    hud: usize,
    previous: usize,
    now: usize,
) -> bool {
    current != 0
        && target != 0
        && epoch == now
        && (current == target || (current == hud && previous == target))
}

pub(crate) fn show(window: &WebviewWindow) -> Result<(), ()> {
    let hwnd = window.hwnd().map_err(|_| ())?.0;
    activation(hwnd, false)?;
    let handle = hwnd as usize;
    let host = window.clone();
    window
        .run_on_main_thread(move || {
            if host.hwnd().is_ok_and(|h| h.0 as usize == handle) {
                // SAFETY: only subclass our own live HUD. No pointers to borrowed data.
                unsafe {
                    SetWindowSubclass(handle as HWND, Some(toolbar_proc), 1, 0);
                }
            }
        })
        .map_err(|_| ())?;
    HUD.store(handle, Ordering::SeqCst);
    PREVIOUS.store(0, Ordering::SeqCst);
    FOCUS_EPOCH.fetch_add(1, Ordering::SeqCst);
    window.on_window_event(move |event| {
        if matches!(
            event,
            tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Destroyed
        ) && HUD.load(Ordering::SeqCst) == handle
        {
            FOCUS_EPOCH.fetch_add(1, Ordering::SeqCst);
            PREVIOUS.store(0, Ordering::SeqCst);
        }
    });
    visibility(hwnd, true)
}

pub(crate) fn hide(window: &WebviewWindow) -> Result<(), ()> {
    let hwnd = window.hwnd().map_err(|_| ())?.0;
    visibility(hwnd, false)
}

pub(crate) fn focus(window: &WebviewWindow, enabled: bool) -> Result<(), ()> {
    let hwnd = window.hwnd().map_err(|_| ())?.0;
    activation(hwnd, enabled)?;
    // SAFETY: these calls accept the HUD's HWND and never target another app.
    unsafe {
        if enabled {
            let previous = GetForegroundWindow();
            if previous != hwnd {
                PREVIOUS.store(previous as usize, Ordering::SeqCst);
            }
            if IsWindowVisible(hwnd) == 0 || SetForegroundWindow(hwnd) == 0 {
                activation(hwnd, false)?;
                return Err(());
            }
        } else if GetForegroundWindow() == hwnd && IsWindowVisible(hwnd) != 0 {
            // Let Windows choose the previous window. Never reactivate an old target.
            visibility(hwnd, false)?;
            visibility(hwnd, true)?;
        }
    }
    Ok(())
}

const MAX_AGE: Duration = Duration::from_secs(10 * 60);

struct Ticket {
    id: u32,
    start: Instant,
    editor: Option<Result<Editor, PasteResult>>,
    claimed: bool,
}

impl Ticket {
    fn valid(&self, id: u32) -> bool {
        self.id == id && self.start.elapsed() < MAX_AGE
    }

    fn claim(&mut self, id: u32) -> Result<Editor, PasteResult> {
        if self.claimed || !self.valid(id) {
            return Err(PasteResult::NoApp);
        }
        self.claimed = true;
        self.editor.take().unwrap_or(Err(PasteResult::NoApp))
    }
}

static ACTIVE: Mutex<Option<Ticket>> = Mutex::new(None);

/// Run only on a native Dictation start. Never accept handles from the page.
pub(crate) fn begin_dictation(id: u32) {
    let start = Instant::now();
    let foreground = Foreground::current();
    let Ok(mut ticket) = ACTIVE.lock() else {
        return;
    };
    *ticket = Some(Ticket {
        id,
        start,
        editor: None,
        claimed: false,
    });
    drop(ticket);
    // UI Automation may wait on the other app. Do not delay microphone startup.
    tauri::async_runtime::spawn_blocking(move || {
        let target = foreground
            .ok_or(PasteResult::NoApp)
            .and_then(Foreground::editor);
        if let Ok(mut active) = ACTIVE.lock() {
            if let Some(ticket) = active
                .as_mut()
                .filter(|t| !t.claimed && t.valid(id) && t.start == start)
            {
                ticket.editor = Some(target);
            }
        }
    });
}

pub(crate) fn cancel_dictation(id: u32) {
    if let Ok(mut active) = ACTIVE.lock() {
        if active.as_ref().is_some_and(|t| t.id == id) {
            *active = None;
        }
    }
}

fn deliver(id: u32, text: &str) -> PasteResult {
    let (start, editor) = {
        let Ok(mut active) = ACTIVE.lock() else {
            return PasteResult::Failed;
        };
        let Some(ticket) = active.as_mut() else {
            return PasteResult::NoApp;
        };
        (ticket.start, ticket.claim(id))
    };
    let editor = match editor {
        Ok(editor) => editor,
        Err(why) => return why,
    };
    if text.len() > 128 * 1024 || text.trim().is_empty() || text.contains('\0') {
        return PasteResult::Failed;
    }
    editor.dictate(text, || {
        ACTIVE.lock().is_ok_and(|active| {
            active
                .as_ref()
                .is_some_and(|t| t.start == start && t.valid(id))
        })
    })
}

pub(crate) async fn paste_dictation(id: u32, text: String) -> &'static str {
    tauri::async_runtime::spawn_blocking(move || deliver(id, &text))
        .await
        .map_or("failed", |result| result.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_original_window_or_its_hud_can_finish_an_ask() {
        let accepts =
            |current, previous, epoch| matches_foreground(10, 1, current, 20, previous, epoch);
        assert!(accepts(10, 0, 1));
        assert!(accepts(20, 10, 1));
        assert!(!accepts(0, 10, 1));
        assert!(!accepts(30, 10, 1));
        assert!(!accepts(20, 30, 1));
        assert!(!accepts(20, 10, 2));
        assert!(!accepts(10, 10, 2));
    }

    #[test]
    fn passive_popup_preserves_focus_and_existing_styles() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WS_EX_TOOLWINDOW, WS_POPUP,
        };

        let class: Vec<u16> = "STATIC".encode_utf16().chain([0]).collect();
        // SAFETY: a one-pixel test window outside the desktop, with no menu, parent or data.
        // Only this test thread owns the window. It never requests activation.
        unsafe {
            let hwnd = CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                -32000,
                -32000,
                1,
                1,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!hwnd.is_null());
            assert_ne!(SetWindowSubclass(hwnd, Some(toolbar_proc), 1, 0), 0);
            activation(hwnd, false).unwrap();
            assert_eq!(
                windows_sys::Win32::UI::WindowsAndMessaging::SendMessageW(
                    hwnd,
                    WM_MOUSEACTIVATE,
                    hwnd as usize,
                    1
                ),
                MA_NOACTIVATE as isize
            );
            visibility(hwnd, true).unwrap();
            let styles = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            assert_ne!(styles & WS_EX_NOACTIVATE, 0);
            assert_ne!(styles & WS_EX_TOOLWINDOW, 0);
            assert_ne!(GetForegroundWindow(), hwnd);
            visibility(hwnd, false).unwrap();
            assert_eq!(IsWindowVisible(hwnd), 0);
            activation(hwnd, true).unwrap();
            assert_eq!(
                GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_NOACTIVATE,
                0
            );
            DestroyWindow(hwnd);
        }
    }

    #[test]
    fn only_the_matching_recording_can_claim_a_target_once() {
        let mut ticket = Ticket {
            id: 7,
            start: Instant::now(),
            claimed: false,
            editor: Some(Err(PasteResult::Terminal)),
        };
        assert_eq!(ticket.claim(6), Err(PasteResult::NoApp));
        assert_eq!(ticket.claim(7), Err(PasteResult::Terminal));
        assert_eq!(ticket.claim(7), Err(PasteResult::NoApp));
    }

    #[test]
    fn a_late_editor_reply_cannot_rearm_a_missed_paste() {
        let mut ticket = Ticket {
            id: 3,
            start: Instant::now(),
            editor: None,
            claimed: false,
        };
        assert_eq!(ticket.claim(3), Err(PasteResult::NoApp));
        ticket.editor = Some(Err(PasteResult::Denied));
        assert_eq!(ticket.claim(3), Err(PasteResult::NoApp));
    }

    #[test]
    fn stale_or_cancelled_requests_cannot_paste() {
        let mut ticket = Ticket {
            id: 8,
            start: Instant::now() - MAX_AGE,
            claimed: false,
            editor: Some(Err(PasteResult::Denied)),
        };
        assert_eq!(ticket.claim(8), Err(PasteResult::NoApp));
        *ACTIVE.lock().unwrap() = Some(ticket);
        cancel_dictation(7);
        assert!(ACTIVE.lock().unwrap().is_some());
        cancel_dictation(8);
        assert_eq!(deliver(8, "Example"), PasteResult::NoApp);
    }
}
