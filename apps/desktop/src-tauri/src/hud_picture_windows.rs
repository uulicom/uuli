//! Print only the chosen window to an owned bitmap. Do not fall back to
//! copying the desktop when Windows refuses a protected or accelerated view.
use super::{allowed, valid_size, Target};
use crate::hud_windows::{focus_epoch, is_hud, still_front};
use crate::overlay::win32::{elevated, process_of, program};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, RECT},
    Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, BITMAPINFO,
        BITMAPINFOHEADER, DIB_RGB_COLORS,
    },
    Storage::Xps::PrintWindow,
    UI::WindowsAndMessaging::{
        EnumWindows, GetDesktopWindow, GetShellWindow, GetWindowDisplayAffinity, GetWindowRect,
        GetWindowTextW, IsIconic, IsWindowVisible,
    },
};

fn describe(hwnd: HWND) -> Option<Target> {
    let pid = process_of(hwnd);
    if pid == 0 || pid == std::process::id() || elevated(pid) != Some(false) {
        return None;
    }
    let program = program(pid)?.file_name()?.to_str()?.to_owned();
    let mut name = [0u16; 1024];
    let mut affinity = 0;
    // SAFETY: only OS window handles, owned output buffers and their actual capacities.
    let n = unsafe {
        if GetShellWindow() == hwnd
            || GetDesktopWindow() == hwnd
            || IsWindowVisible(hwnd) == 0
            || IsIconic(hwnd) != 0
            || GetWindowDisplayAffinity(hwnd, &mut affinity) == 0
            || affinity != 0
        {
            return None;
        }
        GetWindowTextW(hwnd, name.as_mut_ptr(), name.len() as i32)
    };
    if n <= 0 || n as usize >= name.len() - 1 {
        return None;
    }
    let target = Target {
        handle: hwnd as usize,
        pid,
        program,
        title: String::from_utf16(&name[..n as usize]).ok()?,
    };
    Some(target)
}

fn identify(hwnd: HWND) -> Option<Target> {
    describe(hwnd).filter(allowed)
}

pub(super) fn list() -> Result<Vec<Target>, ()> {
    unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> i32 {
        // SAFETY: synchronous enumeration, exclusive borrow until it returns.
        let targets = unsafe { &mut *(data as *mut Vec<Target>) };
        if targets.len() < 32 {
            if let Some(t) = identify(hwnd) {
                targets.push(t)
            }
        }
        1
    }
    let mut result = Vec::<Target>::new();
    // SAFETY: result remains alive and unmoved throughout the synchronous call.
    if unsafe { EnumWindows(Some(visit), std::ptr::addr_of_mut!(result) as LPARAM) } == 0 {
        return Err(());
    }
    Ok(result)
}

pub(super) fn capture(t: &Target) -> Result<(usize, usize, Vec<u8>), ()> {
    let hwnd = t.handle as HWND;
    let mut bounds = RECT::default();
    // SAFETY: bounds is writable for this call. Revalidate before and after rendering.
    if identify(hwnd).as_ref() != Some(t) || unsafe { GetWindowRect(hwnd, &mut bounds) } == 0 {
        return Err(());
    }
    let (w, h) = (
        bounds.left.abs_diff(bounds.right) as usize,
        bounds.top.abs_diff(bounds.bottom) as usize,
    );
    if !valid_size(w, h) {
        return Err(());
    }
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = std::ptr::null_mut();
    // SAFETY: the owned top-down 32-bit DIB has exactly w*h*4 bytes. Restore
    // the original object before deleting the bitmap and its memory DC.
    unsafe {
        let dc = CreateCompatibleDC(std::ptr::null_mut());
        if dc.is_null() {
            return Err(());
        }
        let bitmap = CreateDIBSection(
            dc,
            &info,
            DIB_RGB_COLORS,
            &mut bits,
            std::ptr::null_mut(),
            0,
        );
        let mut result = Err(());
        if !bitmap.is_null() {
            let previous = SelectObject(dc, bitmap);
            if !previous.is_null() {
                if !bits.is_null()
                    && identify(hwnd).as_ref() == Some(t)
                    && PrintWindow(hwnd, dc, 2) != 0
                    && identify(hwnd).as_ref() == Some(t)
                {
                    result = Ok((
                        w,
                        h,
                        std::slice::from_raw_parts(bits.cast::<u8>(), w * h * 4).to_vec(),
                    ));
                }
                SelectObject(dc, previous);
            }
            DeleteObject(bitmap);
        }
        DeleteDC(dc);
        result
    }
}

#[path = "hud_windows_hits.rs"]
mod hits;
#[path = "hud_windows_stage.rs"]
mod stage;

use base64::{engine::general_purpose::STANDARD, Engine};
use hits::{Rect, Window};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON},
        WindowsAndMessaging::{
            DispatchMessageW, GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow,
            PeekMessageW, GW_HWNDNEXT, MSG, PM_REMOVE,
        },
    },
};

fn rect(r: RECT) -> Rect {
    Rect(r.left, r.top, r.right, r.bottom)
}

fn geometry(hwnd: HWND) -> Option<(Rect, Rect)> {
    let mut outer = RECT::default();
    let mut frame = RECT::default();
    let mut cloaked = 0u32;
    // SAFETY: each attribute has a correctly sized, writable buffer.
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || GetWindowRect(hwnd, &mut outer) == 0
        {
            return None;
        }
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast(),
            4,
        ) >= 0
            && cloaked != 0
        {
            return None;
        }
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS as u32,
            (&mut frame as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        ) < 0
        {
            frame = outer;
        }
    }
    Some((rect(outer), rect(frame).inside(rect(outer))?))
}

fn class_name(hwnd: HWND) -> String {
    let mut name = [0u16; 64];
    // SAFETY: capacity is in UTF-16 units and excludes no writable slot.
    let n = unsafe { GetClassNameW(hwnd, name.as_mut_ptr(), name.len() as i32) };
    String::from_utf16_lossy(&name[..n as usize])
}

// Track excluded windows too. A protected surface or an unidentified popup
// must never cause a different app to be captured from underneath it.
fn stack() -> Result<Vec<Window>, ()> {
    let mut all = Vec::new();
    // SAFETY: read-only traversal. Bound it in case the window list changes.
    let mut hwnd = unsafe { GetTopWindow(std::ptr::null_mut()) };
    for _ in 0..1024 {
        if hwnd.is_null() {
            return Ok(all);
        }
        if let Some((frame, visible)) = geometry(hwnd) {
            // The shell desktop is the end of the stack, including the WorkerW
            // host used by recent Explorer versions. Ink may cross bare desktop.
            let shell = unsafe { GetShellWindow() };
            if !shell.is_null()
                && (hwnd == shell
                    || (process_of(hwnd) == process_of(shell) && class_name(hwnd) == "WorkerW"))
            {
                return Ok(all);
            }
            let target = describe(hwnd);
            let protected = target.as_ref().is_some_and(|t| !allowed(t));
            let id = target
                .as_ref()
                .filter(|_| !protected)
                .map(super::fingerprint);
            all.push(Window {
                handle: hwnd as usize,
                frame,
                visible,
                id,
                protected,
            });
        }
        hwnd = unsafe { GetWindow(hwnd, GW_HWNDNEXT) };
    }
    Err(())
}

#[derive(Clone)]
struct Anchor {
    key: String,
    window: Window,
    screen: Option<Vec<Window>>,
    size: (usize, usize),
    when: Instant,
    shown: Option<usize>,
    front_epoch: Option<usize>,
}

static ANCHORS: Mutex<Vec<Anchor>> = Mutex::new(Vec::new());
static GENERATION: AtomicUsize = AtomicUsize::new(0);

struct Front {
    token: String,
    epoch: usize,
    picked: bool,
    when: Instant,
    window: Window,
    screen: Option<Vec<Window>>,
}
static FRONT: Mutex<Option<Front>> = Mutex::new(None);

fn nonce() -> Result<String, ()> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| ())?;
    Ok(STANDARD.encode(bytes))
}

// Pin identity before the HUD takes focus. Keep no title or pixels.
pub(super) fn front() -> Result<Value, ()> {
    let mut pending = FRONT.lock().map_err(|_| ())?;
    *pending = None;
    let epoch = focus_epoch();
    // SAFETY: GetForegroundWindow has no arguments or side effects.
    let hwnd = unsafe { GetForegroundWindow() };
    // SAFETY: read the shell handle without changing focus.
    let shell = unsafe { GetShellWindow() };
    if hwnd.is_null()
        || process_of(hwnd) == std::process::id()
        || hwnd == shell
        || (!shell.is_null()
            && process_of(hwnd) == process_of(shell)
            && matches!(
                class_name(hwnd).as_str(),
                "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ))
    {
        let frame = stage::monitor()?;
        if !valid_size(frame.width() as usize, frame.height() as usize) {
            return Err(());
        }
        let windows = screen_stack(frame)?;
        hits::tiles(frame, &windows)?;
        let token = format!("screen:{}", nonce()?);
        *pending = Some(Front {
            token: token.clone(),
            epoch,
            picked: false,
            when: Instant::now(),
            screen: Some(windows),
            window: Window {
                handle: hwnd as usize,
                id: None,
                frame,
                visible: frame,
                protected: false,
            },
        });
        return Ok(Value::String(token));
    }
    let target = identify(hwnd).ok_or(())?;
    pin(&mut pending, &target, epoch, false)
}

// The picker has already verified the one-use choice against a fresh enumeration.
// Keep only its identity and geometry until Ask, even for a background window.
pub(super) fn pin_selected(target: &Target) -> Result<Value, ()> {
    let mut pending = FRONT.lock().map_err(|_| ())?;
    *pending = None;
    pin(&mut pending, target, focus_epoch(), true)
}

fn pin(
    pending: &mut Option<Front>,
    target: &Target,
    epoch: usize,
    picked: bool,
) -> Result<Value, ()> {
    let (frame, visible) = geometry(target.handle as HWND).ok_or(())?;
    if !valid_size(frame.width() as usize, frame.height() as usize)
        || (!picked && !still_front(target.handle, epoch))
    {
        return Err(());
    }
    let token = nonce()?;
    *pending = Some(Front {
        token: token.clone(),
        epoch,
        picked,
        when: Instant::now(),
        screen: None,
        window: Window {
            handle: target.handle,
            id: Some(super::fingerprint(target)),
            frame,
            visible,
            protected: false,
        },
    });
    Ok(Value::String(token))
}

pub(super) fn include_front(token: &str) -> Result<Value, ()> {
    let front = FRONT.lock().map_err(|_| ())?.take().ok_or(())?;
    if front.token != token
        || front.when.elapsed() >= Duration::from_secs(300)
        || front.epoch != focus_epoch()
        || (front.screen.is_none()
            && !front.picked
            && !still_front(front.window.handle, front.epoch))
    {
        return Err(());
    }
    clear()?;
    ANCHORS.lock().map_err(|_| ())?.clear();
    if let Some(windows) = front.screen {
        return capture_screen(front.window, windows, front.epoch);
    }
    let hit = (front.window, vec![]);
    capture_group(&[hit], (!front.picked).then_some(front.epoch), |_| {
        (focus_epoch() == front.epoch).then_some(()).ok_or(())
    })
}

fn screen_stack(frame: Rect) -> Result<Vec<Window>, ()> {
    if !stage::monitor_present(frame) {
        return Err(());
    }
    let mut windows = stack()?;
    windows.retain(|w| {
        w.visible.inside(frame).is_some()
            && !is_hud(w.handle)
            && !(process_of(w.handle as HWND) == std::process::id()
                && class_name(w.handle as HWND) == "UuliHudWindowInk")
    });
    Ok(windows)
}

fn capture_screen(window: Window, windows: Vec<Window>, epoch: usize) -> Result<Value, ()> {
    let r = window.frame;
    let verify = || {
        // SAFETY: check the HUD or original shell still owns focus.
        let current = unsafe { GetForegroundWindow() } as usize;
        if (!is_hud(current) && current != window.handle)
            || epoch != focus_epoch()
            || screen_stack(r)? != windows
        {
            return Err(());
        }
        Ok(())
    };
    verify()?;
    let width = r.width() as usize;
    let height = r.height() as usize;
    let mut pixels = vec![255; width * height * 4];
    for (index, regions) in hits::tiles(r, &windows)? {
        let w = &windows[index];
        let target = identify(w.handle as HWND).ok_or(())?;
        if Some(super::fingerprint(&target)) != w.id {
            return Err(());
        }
        let (sw, sh, source) = capture(&target)?;
        if sw != w.frame.width() as usize || sh != w.frame.height() as usize {
            return Err(());
        }
        for part in regions {
            for y in part.1..part.3 {
                let from = 4 * ((y - w.frame.1) as usize * sw + (part.0 - w.frame.0) as usize);
                let to = 4 * ((y - r.1) as usize * width + (part.0 - r.0) as usize);
                let len = 4 * part.width() as usize;
                pixels[to..to + len].copy_from_slice(&source[from..from + len]);
            }
        }
    }
    verify()?;
    let picture = super::picture(width, height, pixels)?;
    let key = nonce()?;
    let size = (
        picture["width"].as_u64().ok_or(())? as usize,
        picture["height"].as_u64().ok_or(())? as usize,
    );
    *ANCHORS.lock().map_err(|_| ())? = vec![Anchor {
        key: key.clone(),
        window,
        screen: Some(windows),
        size,
        when: Instant::now(),
        shown: None,
        front_epoch: Some(epoch),
    }];
    Ok(json!([{"picture":picture,"marks":[],"app":"Current screen","key":key}]))
}

pub(super) fn mark() -> Result<Value, ()> {
    *FRONT.lock().map_err(|_| ())? = None;
    clear()?;
    ANCHORS.lock().map_err(|_| ())?.clear();
    let before = stack()?;
    let paths = std::thread::spawn(stage::draw).join().map_err(|_| ())??;
    if paths.is_empty() {
        return Ok(json!([]));
    }
    let hits = hits::select(&before, &paths)?;
    if hits::select(&stack()?, &paths)? != hits {
        return Err(());
    }
    capture_group(&hits, None, |expected| {
        if hits::select(&stack()?, &paths)? != expected {
            return Err(());
        }
        Ok(())
    })
}

fn capture_group(
    hits: &[(Window, hits::Ink)],
    front_epoch: Option<usize>,
    verify: impl FnOnce(&[(Window, hits::Ink)]) -> Result<(), ()>,
) -> Result<Value, ()> {
    let mut pictures = vec![];
    let mut anchors = vec![];
    for (window, ink) in hits {
        let hwnd = window.handle as HWND;
        let target = identify(hwnd).ok_or(())?;
        if Some(super::fingerprint(&target)) != window.id
            || geometry(hwnd) != Some((window.frame, window.visible))
        {
            return Err(());
        }
        if front_epoch.is_some_and(|epoch| !still_front(window.handle, epoch)) {
            return Err(());
        }
        let (width, height, bytes) = capture(&target)?;
        if width != window.frame.width() as usize || height != window.frame.height() as usize {
            return Err(());
        }
        let picture = super::picture(width, height, bytes)?;
        let w = picture["width"].as_u64().ok_or(())? as usize;
        let h = picture["height"].as_u64().ok_or(())? as usize;
        let mut marks = ink.clone();
        for p in marks.iter_mut().flatten() {
            p[0] = ((p[0] - window.frame.0 as f64) * w as f64 / width as f64)
                .clamp(0., (w - 1) as f64);
            p[1] = ((p[1] - window.frame.1 as f64) * h as f64 / height as f64)
                .clamp(0., (h - 1) as f64);
        }
        if let Some(epoch) = front_epoch {
            if !still_front(window.handle, epoch)
                || identify(hwnd).as_ref() != Some(&target)
                || geometry(hwnd) != Some((window.frame, window.visible))
            {
                return Err(());
            }
        }
        let key = nonce()?;
        pictures.push(json!({"picture":picture,"marks":marks,"key":key,"app":target.program}));
        anchors.push(Anchor {
            key,
            window: window.clone(),
            screen: None,
            size: (w, h),
            when: Instant::now(),
            shown: None,
            front_epoch,
        });
    }
    verify(hits)?;
    *ANCHORS.lock().map_err(|_| ())? = anchors;
    Ok(Value::Array(pictures))
}

pub(super) fn clear() -> Result<(), ()> {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

fn visible_region(anchor: &Anchor) -> Result<Vec<Rect>, ()> {
    let t = &anchor.window;
    if let Some(windows) = &anchor.screen {
        if anchor.front_epoch != Some(focus_epoch()) || &screen_stack(t.frame)? != windows {
            return Err(());
        }
        return Ok(vec![]);
    }
    let hwnd = t.handle as HWND;
    if anchor
        .front_epoch
        .is_some_and(|epoch| !still_front(t.handle, epoch))
        || Some(super::fingerprint(&identify(hwnd).ok_or(())?)) != t.id
        || geometry(hwnd) != Some((t.frame, t.visible))
    {
        return Err(());
    }
    let mut covered = vec![];
    // SAFETY: only inspect windows above the target. Exclude our own
    // click-through answer layers so multiple windows can share an answer.
    unsafe {
        let mut current = GetTopWindow(std::ptr::null_mut());
        for _ in 0..1024 {
            if current.is_null() {
                break;
            }
            if current == hwnd {
                return Ok(covered);
            }
            if let Some((_, v)) = geometry(current) {
                if let Some(r) = v.inside(t.visible) {
                    if process_of(current) != std::process::id()
                        || class_name(current) != "UuliHudWindowInk"
                    {
                        covered.push(r);
                    }
                }
            }
            current = GetWindow(current, GW_HWNDNEXT);
        }
    }
    Err(())
}

fn display(
    anchor: Anchor,
    rgba: Vec<u8>,
    generation: usize,
    ready: std::sync::mpsc::Sender<()>,
) -> Result<(), ()> {
    let covered = visible_region(&anchor)?;
    let r = anchor.window.frame;
    let mut layer = stage::Layer::new(r, true)?;
    let pixels = layer.pixels();
    pixels.fill(0);
    let (w, h) = anchor.size;
    let (width, height) = (r.width() as usize, r.height() as usize);
    for y in 0..height {
        for x in 0..width {
            let i = 4 * ((y * h / height) * w + x * w / width);
            let a = rgba[i + 3] as u32;
            if a == 0
                || !anchor
                    .window
                    .visible
                    .contains([(r.0 + x as i32) as f64, (r.1 + y as i32) as f64])
            {
                continue;
            }
            let channel = |byte: u8| byte as u32 * a / 255;
            pixels[y * width + x] = (a << 24)
                | (channel(rgba[i]) << 16)
                | (channel(rgba[i + 1]) << 8)
                | channel(rgba[i + 2]);
        }
    }
    if let Some(windows) = &anchor.screen {
        let mut visible = vec![false; width * height];
        for (_, regions) in hits::tiles(r, windows)? {
            for part in regions {
                for y in part.1..part.3 {
                    let row = (y - r.1) as usize * width;
                    visible[row + (part.0 - r.0) as usize..row + (part.2 - r.0) as usize]
                        .fill(true);
                }
            }
        }
        for (pixel, show) in pixels.iter_mut().zip(visible) {
            if !show {
                *pixel = 0;
            }
        }
    }
    for mask in &covered {
        for y in mask.1..mask.3 {
            let row = (y - r.1) as usize * width;
            pixels[row + (mask.0 - r.0) as usize..row + (mask.2 - r.0) as usize].fill(0);
        }
    }
    if GENERATION.load(Ordering::SeqCst) != generation || visible_region(&anchor)? != covered {
        return Err(());
    }
    // SAFETY: this thread owns only the click-through answer window.
    let focus = unsafe { GetForegroundWindow() };
    layer.show(true)?;
    ready.send(()).map_err(|_| ())?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(45)
        && GENERATION.load(Ordering::SeqCst) == generation
    {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                DispatchMessageW(&msg);
            }
            if GetForegroundWindow() != focus
                || [VK_LBUTTON, VK_RBUTTON, VK_ESCAPE]
                    .iter()
                    .any(|k| GetAsyncKeyState(*k as i32) < 0)
            {
                break;
            }
        }
        if visible_region(&anchor)? != covered {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

pub(super) fn replay(key: &str, shapes: &Value) -> Result<(), ()> {
    let generation = GENERATION.load(Ordering::SeqCst);
    let mut anchors = ANCHORS.lock().map_err(|_| ())?;
    let single = anchors.len() == 1;
    let anchor = anchors
        .iter_mut()
        .find(|a| a.key == key && a.when.elapsed() < Duration::from_secs(300))
        .ok_or(())?;
    if anchor.shown == Some(generation) {
        return Err(());
    }
    anchor.shown = Some(generation);
    let mut anchor = anchor.clone();
    drop(anchors);
    // Only a single whole window can be translated. Resize or relative
    // movement within a group invalidates its original placement.
    if single && anchor.screen.is_none() {
        let (frame, visible) = geometry(anchor.window.handle as HWND).ok_or(())?;
        if frame.width() != anchor.window.frame.width()
            || frame.height() != anchor.window.frame.height()
        {
            return Err(());
        }
        anchor.window.frame = frame;
        anchor.window.visible = visible;
    }
    let (w, h) = anchor.size;
    let data = shapes["rgba"].as_str().ok_or(())?;
    if shapes["width"] != w || shapes["height"] != h || data.len() != 4 * (4 * w * h).div_ceil(3) {
        return Err(());
    }
    let rgba = STANDARD.decode(data).map_err(|_| ())?;
    if rgba.len() != 4 * w * h {
        return Err(());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || display(anchor, rgba, generation, tx));
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| ())
}
