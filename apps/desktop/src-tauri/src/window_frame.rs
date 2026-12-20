//! Mac screen coordinates are in points, including on displays with different scale factors.
use std::{cell::RefCell, ptr::NonNull};

use block2::RcBlock;
use objc2::{rc::Weak, MainThreadMarker};
use objc2_app_kit::{NSOpenPanel, NSWindowDidBecomeKeyNotification};
use objc2_app_kit::{NSScreen, NSWindow, NSWindowStyleMask};
use objc2_foundation::{ns_string, NSPoint, NSRect, NSSize, NSString, NSUserDefaults};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
use tauri::{AppHandle, Manager, WebviewWindow};

fn key(app: &AppHandle) -> &'static NSString {
    if super::desktop_dev(app) && std::env::args_os().any(|arg| arg == "--fresh") {
        ns_string!("FreshStartWindowFrame")
    } else {
        ns_string!("MainWindowFrame")
    }
}

// Close and quit both run on the main thread. Never save the dimensions of a full-screen Space.
pub fn save(app: &AppHandle) {
    let Some(_mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(main) = app.get_webview_window(super::MAIN) else {
        return;
    };
    let Ok(ptr) = main.ns_window() else { return };
    // SAFETY: Tauri owns this live window for the main-thread callback.
    let window = unsafe { &*ptr.cast::<NSWindow>() };
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) || window.isMiniaturized() {
        return;
    }
    let NSRect { origin: p, size: s } = window.frame();
    let Ok(value) = serde_json::to_string(&[p.x, p.y, s.width, s.height]) else {
        return;
    };
    // SAFETY: the preferences value is an NSString with four numbers.
    unsafe {
        NSUserDefaults::standardUserDefaults()
            .setObject_forKey(Some(&NSString::from_str(&value)), key(app))
    };
}

fn read(app: &AppHandle) -> Option<NSRect> {
    let value = NSUserDefaults::standardUserDefaults().stringForKey(key(app))?;
    let [x, y, w, h]: [f64; 4] = serde_json::from_str(&value.to_string()).ok()?;
    (w >= 860. && h >= 620.).then(|| NSRect::new(NSPoint::new(x, y), NSSize::new(w, h)))
}

fn center(rect: NSRect) -> NSPoint {
    NSPoint::new(
        rect.origin.x + rect.size.width / 2.,
        rect.origin.y + rect.size.height / 2.,
    )
}

fn centered(size: NSSize, at: NSPoint) -> NSRect {
    NSRect::new(
        NSPoint::new(
            (at.x - size.width / 2.).round(),
            (at.y - size.height / 2.).round(),
        ),
        size,
    )
}

fn placement(saved: NSRect, screens: &[NSRect], fallback: NSRect) -> NSRect {
    let c = center(saved);
    let screen = screens.iter().find(|s| {
        c.x >= s.origin.x
            && c.x < s.origin.x + s.size.width
            && c.y >= s.origin.y
            && c.y < s.origin.y + s.size.height
    });
    let visible = screen.copied().unwrap_or(fallback);
    if screen.is_none() {
        return fit(centered(saved.size, center(visible)), visible);
    }
    fit(saved, visible)
}

fn fit(saved: NSRect, visible: NSRect) -> NSRect {
    let size = NSSize::new(
        saved.size.width.min(visible.size.width),
        saved.size.height.min(visible.size.height),
    );
    let x = visible.origin.x;
    let y = visible.origin.y;
    NSRect::new(
        NSPoint::new(
            saved
                .origin
                .x
                .clamp(x, x + (visible.size.width - size.width)),
            saved
                .origin
                .y
                .clamp(y, y + (visible.size.height - size.height)),
        ),
        size,
    )
}

fn picker_frame(main: NSRect, panel: NSSize, visible: NSRect) -> NSRect {
    fit(centered(panel, center(main)), visible)
}

// WebKit's file input opens a standalone AppKit panel. Use the main window's
// current display, even when the floating pill or the pointer is on another one.
pub fn follow_main_window(window: &NSWindow) {
    let main = Weak::new(window);
    let previous = RefCell::new(Weak::<NSOpenPanel>::default());
    let opened = RcBlock::new(move |note: NonNull<NSNotification>| {
        // SAFETY: AppKit keeps the notification alive throughout this main-queue callback.
        let Some(object) = (unsafe { note.as_ref() }).object() else {
            return;
        };
        let Some(panel) = object.downcast_ref::<NSOpenPanel>() else {
            return;
        };
        if panel.isSheet() || panel.parentWindow().is_some() || panel.sheetParent().is_some() {
            return;
        }
        // Do not undo a user's drag when they switch apps and return.
        if previous
            .borrow()
            .load()
            .is_some_and(|last| std::ptr::eq(&*last, panel))
        {
            return;
        }
        let Some(main) = main.load() else { return };
        if !main.isVisible() || main.isMiniaturized() || !main.isOnActiveSpace() {
            return;
        }
        let Some(screen) = main.screen() else { return };
        previous.replace(Weak::new(panel));
        let frame = picker_frame(main.frame(), panel.frame().size, screen.visibleFrame());
        panel.setFrame_display(frame, true);
    });
    // SAFETY: the notification name is an AppKit constant. The center owns the
    // observer for the app lifetime. Both windows are held weakly.
    unsafe {
        let _ = NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidBecomeKeyNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &opened,
        );
    }
}

fn restore(window: &WebviewWindow, loading: bool) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(saved) = read(window.app_handle()) else {
        return;
    };
    let Some(primary) = NSScreen::mainScreen(mtm) else {
        return;
    };
    let screens: Vec<_> = NSScreen::screens(mtm)
        .iter()
        .map(|s| s.visibleFrame())
        .collect();
    let target = placement(saved, &screens, primary.visibleFrame());
    let Ok(ptr) = window.ns_window() else { return };
    // SAFETY: the Tauri window is alive and this runs on the main thread, before showing it.
    let native = unsafe { &*ptr.cast::<NSWindow>() };
    let frame = if loading {
        centered(native.frame().size, center(target))
    } else {
        target
    };
    native.setFrame_display(frame, false);
}

pub fn show(window: &WebviewWindow, loading: bool) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        restore(&target, loading);
        let _ = target.show();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(x: f64, y: f64, w: f64, h: f64) -> NSRect {
        NSRect::new(NSPoint::new(x, y), NSSize::new(w, h))
    }
    #[test]
    fn secondary_display_keeps_its_frame_and_loading_center() {
        let first = frame(0., 0., 1512., 950.);
        let other = frame(-1920., -300., 1920., 1050.);
        let saved = frame(-1700., -270., 1280., 820.);
        let main = placement(saved, &[first, other], first);
        assert_eq!(main, saved);
        assert_eq!(
            centered(NSSize::new(360., 200.), center(main)),
            frame(-1240., 40., 360., 200.)
        );
    }
    #[test]
    fn picker_follows_the_live_window_between_displays() {
        let panel = NSSize::new(881., 448.);
        let second = frame(0., -1890., 3360., 1860.);
        assert_eq!(
            picker_frame(frame(1680., -1890., 1680., 1860.), panel, second),
            frame(2080., -1184., 881., 448.)
        );
        assert_eq!(
            picker_frame(
                frame(-1700., -270., 1280., 820.),
                panel,
                frame(-1920., -300., 1920., 1050.)
            ),
            frame(-1501., -84., 881., 448.)
        );
    }
    #[test]
    fn picker_stays_inside_the_usable_screen_near_edges() {
        let screen = frame(0., 40., 1440., 830.);
        let main = frame(-350., 550., 900., 640.);
        assert_eq!(
            picker_frame(main, NSSize::new(880., 448.), screen),
            frame(0., 422., 880., 448.)
        );
        assert_eq!(
            picker_frame(main, NSSize::new(1600., 1000.), screen),
            screen
        );
    }
    #[test]
    fn missing_or_smaller_display_keeps_the_title_bar_reachable() {
        let screen = frame(0., 40., 1440., 830.);
        assert_eq!(
            placement(frame(3040., -1200., 1280., 820.), &[screen], screen),
            frame(80., 45., 1280., 820.)
        );
        assert_eq!(
            placement(frame(-10., -100., 2000., 1300.), &[screen], screen),
            screen
        );
        assert_eq!(
            placement(frame(-5., 140., 980., 760.), &[screen], screen),
            frame(0., 110., 980., 760.)
        );
    }
}
