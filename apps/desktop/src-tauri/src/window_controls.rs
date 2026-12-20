//! macOS: the page draws the window's title bar, the window buttons sit centred in it, and the
//! zoom is instant. Copied from the Personas desktop app's window code.
//!
//! - The title bar. `TitleBarStyle::Overlay` with a hidden title, so the page's own header is
//!   the title bar and AppKit floats its buttons over it. An empty, invisible `NSToolbar` in the
//!   compact unified style makes the bar the height of a compact toolbar, and AppKit centres the
//!   buttons in it. Leave `trafficLightPosition` unset: moving the buttons by hand does not hold.
//! - The zoom. The window answers `animationResizeTime:` with zero, so a zoom is one resize the
//!   page lays out on the next frame. AppKit supplies the window background until the page paints.

use std::ffi::c_void;
use std::ptr::NonNull;

use block2::RcBlock;

use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSTitlebarSeparatorStyle, NSToolbar, NSWindow, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowStyleMask, NSWindowToolbarStyle,
};
use objc2_foundation::{ns_string, NSNotification, NSNotificationCenter, NSOperationQueue, NSRect};
use tauri::{Runtime, WebviewWindow};

/// Installs the title bar and the instant zoom on `window`, on the main thread.
pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else {
            return;
        };
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: Tauri hands out the live NSWindow of a window that exists for the duration of
        // this main-thread closure.
        let window = unsafe { &*(ptr as *const NSWindow) };
        install_toolbar(window, mtm);
        crate::window_frame::follow_main_window(window);
        extern "C" {
            fn uuli_voice_dashboard(window: *mut c_void);
        }
        // SAFETY: only the main window reaches install. AppKit keeps a weak reference.
        unsafe { uuli_voice_dashboard(ptr) };
        // SAFETY: the live window's NSWindow, on the main thread.
        unsafe { instant_zoom(ptr) };
    });
}

// The empty toolbar centres the window buttons but takes a blank row in full screen.
fn toolbar(window: &NSWindow, mtm: MainThreadMarker, full_screen: bool) {
    if full_screen {
        window.setToolbar(None);
    } else if window.toolbar().is_none() {
        let toolbar =
            NSToolbar::initWithIdentifier(NSToolbar::alloc(mtm), ns_string!("uuli-title-bar"));
        window.setToolbar(Some(&toolbar));
        window.setToolbarStyle(NSWindowToolbarStyle::UnifiedCompact);
        window.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
    }
}

fn install_toolbar(window: &NSWindow, mtm: MainThreadMarker) {
    toolbar(
        window,
        mtm,
        window.styleMask().contains(NSWindowStyleMask::FullScreen),
    );
    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    // Listen only for completed transitions so a cancelled animation leaves the toolbar alone.
    // SAFETY: AppKit's notification names are constants available on every supported Mac.
    let transitions = unsafe {
        [
            (NSWindowDidEnterFullScreenNotification, true),
            (NSWindowDidExitFullScreenNotification, false),
        ]
    };
    for (name, full_screen) in transitions {
        let change = RcBlock::new(move |note: NonNull<NSNotification>| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            // SAFETY: the notification lives for the callback and names the observed window.
            if let Some(object) = unsafe { note.as_ref() }.object() {
                if let Some(window) = object.downcast_ref::<NSWindow>() {
                    toolbar(window, mtm, full_screen);
                }
            }
        });
        // SAFETY: only this main window, on the main queue. The centre keeps both observers
        // for the app's lifetime. Neither block retains the window.
        unsafe {
            let _ = center.addObserverForName_object_queue_usingBlock(
                Some(name),
                Some(window),
                Some(&queue),
                &change,
            );
        }
    }
}

/// Makes this window's zoom (double-clicking the title bar) instant instead of animated.
///
/// # Safety
/// `ns_window` must be the live window's `NSWindow`, on the main thread. It changes the method for
/// the window's class (Tauri's own subclass), which only this app's windows use.
unsafe fn instant_zoom(ns_window: *mut c_void) {
    unsafe extern "C-unwind" fn no_animation(
        _this: *mut AnyObject,
        _cmd: Sel,
        _frame: NSRect,
    ) -> f64 {
        0.0
    }
    let window: &AnyObject = unsafe { &*(ns_window as *const AnyObject) };
    let class = window.class() as *const AnyClass as *mut AnyClass;
    // SAFETY: the function's signature is the method's, `- (NSTimeInterval)
    // animationResizeTime:(NSRect)newFrame`, which the type encoding below names.
    let imp: Imp = unsafe {
        std::mem::transmute::<unsafe extern "C-unwind" fn(*mut AnyObject, Sel, NSRect) -> f64, Imp>(
            no_animation,
        )
    };
    // SAFETY: `class` is the live window's class and the encoding matches `imp`.
    unsafe {
        objc2::ffi::class_replaceMethod(
            class,
            sel!(animationResizeTime:),
            imp,
            c"d@:{CGRect={CGPoint=dd}{CGSize=dd}}".as_ptr(),
        );
    }
}
