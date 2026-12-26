// A modal ink layer for marking and a click-through layer for answers.
// The bitmap only contains our own ink. No screen pixels are read here.
use super::hits::{Ink, Rect};
use std::{
    ptr::null_mut,
    time::{Duration, Instant},
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{HWND, POINT, RECT, SIZE},
        Graphics::Gdi::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
    },
};

pub struct Layer {
    hwnd: HWND,
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    bits: *mut u32,
    area: Rect,
}

impl Drop for Layer {
    fn drop(&mut self) {
        // SAFETY: all handles are owned by this thread. Unselect before freeing.
        unsafe {
            SelectObject(self.dc, self.previous);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
            DestroyWindow(self.hwnd);
        }
    }
}

impl Layer {
    pub fn new(area: Rect, passive: bool) -> Result<Self, ()> {
        let (width, height) = (area.width(), area.height());
        if !super::valid_size(width as usize, height as usize) {
            return Err(());
        }
        // SAFETY: process-lifetime class name and procedure, no callback state.
        // The memory DC owns one 32-bit top-down bitmap exactly matching area.
        unsafe {
            let instance = GetModuleHandleW(null_mut());
            let class = w!("UuliHudWindowInk");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: instance,
                hCursor: LoadCursorW(null_mut(), IDC_CROSS),
                lpszClassName: class,
                ..Default::default()
            };
            RegisterClassW(&wc);
            let flags = WS_EX_LAYERED
                | WS_EX_TOPMOST
                | WS_EX_TOOLWINDOW
                | if passive {
                    WS_EX_TRANSPARENT | WS_EX_NOACTIVATE
                } else {
                    0
                };
            let hwnd = CreateWindowExW(
                flags,
                class,
                w!("Ask Uuli"),
                WS_POPUP,
                area.0,
                area.1,
                width,
                height,
                null_mut(),
                null_mut(),
                instance,
                null_mut(),
            );
            if hwnd.is_null() {
                return Err(());
            }
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                DestroyWindow(hwnd);
                return Err(());
            }
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let previous = SelectObject(dc, bitmap);
            if bitmap.is_null() || bits.is_null() || previous.is_null() {
                DeleteObject(bitmap);
                DeleteDC(dc);
                DestroyWindow(hwnd);
                return Err(());
            }
            Ok(Self {
                hwnd,
                dc,
                bitmap,
                previous,
                bits: bits.cast(),
                area,
            })
        }
    }

    pub fn pixels(&mut self) -> &mut [u32] {
        // SAFETY: selected DIB stays valid for this exclusive borrow.
        unsafe {
            std::slice::from_raw_parts_mut(
                self.bits,
                (self.area.width() * self.area.height()) as usize,
            )
        }
    }

    pub fn show(&self, passive: bool) -> Result<(), ()> {
        let dst = POINT {
            x: self.area.0,
            y: self.area.1,
        };
        let size = SIZE {
            cx: self.area.width(),
            cy: self.area.height(),
        };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        // SAFETY: source rectangle matches the allocated bitmap.
        unsafe {
            if UpdateLayeredWindow(
                self.hwnd,
                null_mut(),
                &dst,
                &size,
                self.dc,
                &POINT::default(),
                0,
                &blend,
                ULW_ALPHA,
            ) == 0
            {
                return Err(());
            }
            if IsWindowVisible(self.hwnd) == 0 {
                ShowWindow(self.hwnd, if passive { SW_SHOWNOACTIVATE } else { SW_SHOW });
            }
        }
        Ok(())
    }

    fn ink(&mut self, a: [f64; 2], b: [f64; 2], unit: i32) {
        let (w, h) = (self.area.width(), self.area.height());
        let [x, y] = [a[0] as i32 - self.area.0, a[1] as i32 - self.area.1];
        let [dx, dy] = [(b[0] - a[0]) as i32, (b[1] - a[1]) as i32];
        let steps = dx.abs().max(dy.abs()).max(1);
        let pixels = self.pixels();
        for (radius, color) in [(unit * 3, 0xffffffff), (unit * 2, 0xffff175c)] {
            for t in 0..=steps {
                let (cx, cy) = (x + dx * t / steps, y + dy * t / steps);
                for j in -radius..=radius {
                    for i in -radius..=radius {
                        let (px, py) = (cx + i, cy + j);
                        if (0..w).contains(&px)
                            && (0..h).contains(&py)
                            && i * i + j * j <= radius * radius
                        {
                            pixels[(py * w + px) as usize] = color;
                        }
                    }
                }
            }
        }
    }

    fn toolbar(&mut self, bar: Rect, unit: i32) {
        let w = self.area.width();
        // SAFETY: the font and brush are temporary. GdiFlush completes all
        // drawing into this DC before the CPU updates its alpha channel.
        unsafe {
            let font = CreateFontW(
                -15 * unit,
                0,
                0,
                0,
                600,
                0,
                0,
                0,
                DEFAULT_CHARSET as u32,
                0,
                0,
                ANTIALIASED_QUALITY as u32,
                0,
                w!("Segoe UI"),
            );
            let old = SelectObject(self.dc, font);
            SetBkMode(self.dc, TRANSPARENT as i32);
            SetTextColor(self.dc, 0xffffff);
            for (i, label) in [
                "Draw across windows",
                "Undo",
                "Cancel · Esc",
                "Done · Enter",
            ]
            .iter()
            .enumerate()
            {
                let mut rect = RECT {
                    left: bar.0 + [0, 208, 284, 408][i] * unit,
                    top: bar.1,
                    right: bar.0 + [208, 284, 408, 544][i] * unit,
                    bottom: bar.3,
                };
                let brush = CreateSolidBrush(if i == 3 { 0xad3b68 } else { 0x392921 });
                FillRect(self.dc, &rect, brush);
                DeleteObject(brush);
                let mut text = label.encode_utf16().collect::<Vec<_>>();
                DrawTextW(
                    self.dc,
                    text.as_mut_ptr(),
                    text.len() as i32,
                    &mut rect,
                    DT_CENTER | DT_SINGLELINE | DT_VCENTER,
                );
            }
            SelectObject(self.dc, old);
            DeleteObject(font);
            GdiFlush();
        }
        let pixels = self.pixels();
        for y in bar.1..bar.3 {
            for x in bar.0..bar.2 {
                pixels[(y * w + x) as usize] |= 0xff000000;
            }
        }
    }
}

pub(super) fn monitor() -> Result<Rect, ()> {
    let mut point = POINT::default();
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: output structures live throughout the OS calls.
    unsafe {
        if GetCursorPos(&mut point) == 0
            || GetMonitorInfoW(MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST), &mut info) == 0
        {
            return Err(());
        }
    }
    let r = info.rcMonitor;
    Ok(Rect(r.left, r.top, r.right, r.bottom))
}

pub(super) fn monitor_present(frame: Rect) -> bool {
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let point = POINT {
        x: frame.0,
        y: frame.1,
    };
    // SAFETY: query the original display, independent of later pointer movement.
    if unsafe { GetMonitorInfoW(MonitorFromPoint(point, MONITOR_DEFAULTTONULL), &mut info) } == 0 {
        return false;
    }
    super::rect(info.rcMonitor) == frame
}

// Dedicated thread. No hooks, global shortcuts or synthetic input.
pub fn draw() -> Result<Ink, ()> {
    let area = monitor()?;
    let mut layer = Layer::new(area, false)?;
    // SAFETY: read a single system metric.
    let unit = unsafe { GetSystemMetrics(SM_CXCURSOR) / 32 }
        .clamp(1, 3)
        .min(area.width() / 544);
    if unit < 1 || area.height() < 64 * unit {
        return Err(());
    }
    let mid = area.width() / 2;
    let bar = Rect(mid - 272 * unit, 12 * unit, mid + 272 * unit, 56 * unit);
    let mut paths = Ink::new();
    let mut redraw = true;
    let mut dragging = false;
    let mut action = None;
    let control = |x: i32, y: i32| {
        if !bar.contains([x as f64, y as f64]) {
            return 0;
        }
        match (x - bar.0) / unit {
            208..284 => 1,
            284..408 => 2,
            408.. => 3,
            _ => 0,
        }
    };
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(120) {
        if redraw {
            // Nonzero alpha keeps even blank areas receptive to mouse events.
            layer.pixels().fill(0x03000000);
            for path in &paths {
                let mut a = path[0];
                for &p in path {
                    layer.ink(a, p, unit);
                    a = p;
                }
            }
            layer.toolbar(bar, unit);
            layer.show(false)?;
            redraw = false;
        }
        let mut dirty = false;
        let mut msg = MSG::default();
        // SAFETY: only messages for our new ink window are consumed.
        unsafe {
            if IsWindow(layer.hwnd) == 0 {
                return Err(());
            }
            while PeekMessageW(&mut msg, layer.hwnd, 0, 0, PM_REMOVE) != 0 {
                let x = msg.lParam as i16 as i32;
                let y = (msg.lParam >> 16) as i16 as i32;
                let point = [(x + area.0) as f64, (y + area.1) as f64];
                match msg.message {
                    WM_CLOSE | WM_DISPLAYCHANGE | WM_CANCELMODE | WM_KILLFOCUS => return Err(()),
                    WM_KEYDOWN if msg.wParam as u16 == VK_ESCAPE => return Ok(vec![]),
                    WM_KEYDOWN if !dragging => match msg.wParam as u16 {
                        VK_RETURN if !paths.is_empty() => return Ok(paths),
                        VK_BACK => {
                            paths.pop();
                            redraw = true;
                        }
                        _ => {}
                    },
                    WM_LBUTTONDOWN => {
                        if bar.contains([x as f64, y as f64]) {
                            SetCapture(layer.hwnd);
                            action = Some(control(x, y));
                        } else {
                            if paths.len() >= 32 {
                                return Err(());
                            }
                            SetCapture(layer.hwnd);
                            dragging = true;
                            paths.push(vec![point]);
                            layer.ink(point, point, unit);
                            dirty = true;
                        }
                    }
                    WM_LBUTTONUP if action.is_some() => {
                        ReleaseCapture();
                        let pressed = action.take();
                        let released = control(x, y);
                        if pressed == Some(released) {
                            match released {
                                1 => {
                                    paths.pop();
                                    redraw = true;
                                }
                                2 => return Ok(vec![]),
                                3 if !paths.is_empty() => return Ok(paths),
                                _ => {}
                            }
                        }
                    }
                    WM_MOUSEMOVE | WM_LBUTTONUP if dragging => {
                        let path = paths.last_mut().ok_or(())?;
                        let a = *path.last().ok_or(())?;
                        if point != a {
                            if path.len() >= 1024 || !area.contains(point) {
                                return Err(());
                            }
                            path.push(point);
                            layer.ink(a, point, unit);
                            dirty = true;
                        }
                        if msg.message == WM_LBUTTONUP {
                            dragging = false;
                            ReleaseCapture();
                        }
                    }
                    _ => {
                        DispatchMessageW(&msg);
                    }
                }
            }
        }
        if dirty {
            layer.toolbar(bar, unit);
            layer.show(false)?;
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Err(())
}
