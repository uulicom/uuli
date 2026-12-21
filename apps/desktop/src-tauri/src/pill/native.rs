//! The pill's AppKit side: its window as a panel that never activates Uuli, the screens, the
//! pointer and the app in front. Everything here runs on the main thread.

use std::ffi::c_void;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{define_class, msg_send, sel, ClassType, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSEvent, NSPanel, NSResponder, NSScreen, NSWindow,
    NSWindowCollectionBehavior, NSWindowStyleMask, NSWorkspace,
};
use objc2_foundation::{ns_string, NSNumber, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize};

use super::place::{self, Edge, Rect, Screen};

/// Above every app's own windows and under menus: `NSStatusWindowLevel`.
const LEVEL: isize = 25;

define_class!(
    // SAFETY: NSPanel may be subclassed; the class adds no ivars and overrides two getters.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "UuliPill"]
    struct Pill;

    impl Pill {
        /// A panel with no title bar takes the keys only when it says it can.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main_window(&self) -> bool {
            false
        }
    }
);

/// The app in front.
#[derive(Clone, Debug, PartialEq)]
pub struct Front {
    pub pid: i32,
    pub name: String,
    pub bundle: String,
}

/// A window of Uuli's own, by the pointer Tauri hands out.
#[derive(Clone, Copy)]
pub struct Window(*mut c_void);

// SAFETY: the pointer is only ever used on the main thread (every method takes the marker).
unsafe impl Send for Window {}

impl Window {
    /// # Safety
    /// `ptr` must be a live `NSWindow` that outlives every use: the pill's and the stage's windows
    /// are never closed.
    pub unsafe fn new(ptr: *mut c_void) -> Window {
        Window(ptr)
    }

    fn ns(&self, _mtm: MainThreadMarker) -> &NSWindow {
        // SAFETY: `new`'s contract.
        unsafe { &*(self.0 as *const NSWindow) }
    }

    /// Makes the window a panel that shows over every app and Space, full screen ones too, and
    /// takes the keys without making Uuli the app in front. Tauri builds an `NSWindow`; a window
    /// becomes a panel only by its class, so the class is changed in place. Skipped, leaving a
    /// plain floating window, if the panel class would ever need more room than the window has.
    pub fn become_panel(&self, mtm: MainThreadMarker) -> bool {
        let window = self.ns(mtm);
        let object: &AnyObject = window;
        let panel: &AnyClass = Pill::class();
        let fits = panel.instance_size() <= object.class().instance_size();
        if fits {
            // SAFETY: `Pill` is an `NSPanel`, itself an `NSWindow` with no ivars of its own, and
            // it fits in the memory the window already has (checked above). The window's former
            // class only added two getters and a mouse-down hook the pill does not use.
            unsafe {
                objc2::ffi::object_setClass(self.0.cast(), std::ptr::from_ref(panel).cast());
            }
            window.setStyleMask(window.styleMask() | NSWindowStyleMask::NonactivatingPanel);
            // The style alone does not always reach the window server on a window that already
            // exists, so say it outright where AppKit offers to.
            // SAFETY: the selector takes one BOOL and returns nothing; it is only sent when the
            // window answers to it.
            unsafe {
                let answers: bool =
                    msg_send![window, respondsToSelector: sel!(_setPreventsActivation:)];
                if answers {
                    let _: () = msg_send![window, _setPreventsActivation: true];
                }
                let _: () = msg_send![window, setFloatingPanel: true];
            }
        }
        window.setHidesOnDeactivate(false);
        window.setLevel(LEVEL);
        window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        window.setHasShadow(false);
        window.setOpaque(false);
        fits
    }

    fn frame(mtm: MainThreadMarker, rect: Rect) -> NSRect {
        NSRect::new(
            NSPoint::new(rect.x, main_height(mtm) - rect.y - rect.h),
            NSSize::new(rect.w, rect.h),
        )
    }

    pub fn set_frame(&self, mtm: MainThreadMarker, rect: Rect) {
        self.ns(mtm).setFrame_display(Self::frame(mtm, rect), true);
    }

    /// Wry normally resizes WebKit with the window. During a shortcut that can
    /// show the old small backing at the leading edge for one frame. Reposition
    /// the same surface and its clip together before AppKit draws either one.
    pub fn set_pill_frame(&self, mtm: MainThreadMarker, rect: Rect, edge: Edge) {
        let window = self.ns(mtm);
        let view = window.contentView().and_then(|parent| {
            let class = AnyClass::get(c"WKWebView")?;
            let web = parent.subviews().iter().find(|v| v.isKindOfClass(class))?;
            Some((web, parent.isFlipped()))
        });
        let Some((web, flipped)) = view else {
            return self.set_frame(mtm, rect);
        };
        let surface = place::surface(edge, rect);
        let y = if flipped {
            surface.y
        } else {
            rect.h - surface.h - surface.y
        };
        web.setAutoresizingMask(NSAutoresizingMaskOptions::ViewNotSizable);
        window.setFrame_display(Self::frame(mtm, rect), false);
        web.setFrame(NSRect::new(
            NSPoint::new(surface.x, y),
            NSSize::new(surface.w, surface.h),
        ));
        window.displayIfNeeded();
    }

    pub fn set_alpha(&self, mtm: MainThreadMarker, alpha: f64) {
        self.ns(mtm).setAlphaValue(alpha);
    }

    /// Whether clicks fall through to what is underneath.
    pub fn set_click_through(&self, mtm: MainThreadMarker, through: bool) {
        self.ns(mtm).setIgnoresMouseEvents(through);
    }

    /// Shows the window without making Uuli the app in front.
    pub fn show(&self, mtm: MainThreadMarker) {
        self.ns(mtm).orderFrontRegardless();
    }

    pub fn hide(&self, mtm: MainThreadMarker) {
        self.ns(mtm).orderOut(None);
    }

    /// Takes the keys, so the person can type, while their app stays the one in front.
    pub fn take_keys(&self, mtm: MainThreadMarker) {
        let window = self.ns(mtm);
        window.orderFrontRegardless();
        window.makeKeyWindow();
    }

    pub fn has_keys(&self, mtm: MainThreadMarker) -> bool {
        self.ns(mtm).isKeyWindow()
    }

    /// Gives the keys back to the app in front: a panel that leaves the screen hands them over,
    /// and it comes straight back without them.
    pub fn give_keys_back(&self, mtm: MainThreadMarker) {
        let window = self.ns(mtm);
        if window.isKeyWindow() {
            window.orderOut(None);
            window.orderFrontRegardless();
        }
    }
}

/// The height of the main screen: what turns AppKit's bottom-left origin into a top-left one.
fn main_height(mtm: MainThreadMarker) -> f64 {
    NSScreen::screens(mtm)
        .firstObject()
        .map_or(0.0, |s| s.frame().size.height)
}

fn from_cocoa(r: NSRect, top: f64) -> Rect {
    Rect {
        x: r.origin.x,
        y: top - r.origin.y - r.size.height,
        w: r.size.width,
        h: r.size.height,
    }
}

/// Every display, the main one first, with the part free of the menu bar, the notch and the Dock.
pub fn screens(mtm: MainThreadMarker) -> Vec<Screen> {
    let top = main_height(mtm);
    NSScreen::screens(mtm)
        .iter()
        .enumerate()
        .map(|(place, screen)| {
            let frame = from_cocoa(screen.frame(), top);
            let mut free = from_cocoa(screen.visibleFrame(), top);
            // In a full screen Space the menu bar is gone but the notch is not.
            let notch = frame.y + screen.safeAreaInsets().top;
            if notch > free.y {
                free.h -= notch - free.y;
                free.y = notch;
            }
            let id = screen
                .deviceDescription()
                .objectForKey(ns_string!("NSScreenNumber"))
                .and_then(|n| n.downcast::<NSNumber>().ok())
                .map_or(place as u32, |n| n.unsignedIntValue());
            Screen { id, frame, free }
        })
        .collect()
}

/// Where the pointer is.
pub fn pointer(mtm: MainThreadMarker) -> (f64, f64) {
    let at = NSEvent::mouseLocation();
    (at.x, main_height(mtm) - at.y)
}

/// Whether the main mouse button is down.
pub fn pressing() -> bool {
    NSEvent::pressedMouseButtons() & 1 == 1
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceFlagsState(state: i32) -> u64;
    fn CGEventSourceCounterForEventType(state: i32, kind: u32) -> u32;
}

pub fn modifier_state() -> (u64, u32) {
    // SAFETY: combined session (0), flags-changed events (12), no pointers.
    unsafe {
        (
            CGEventSourceFlagsState(0),
            CGEventSourceCounterForEventType(0, 12),
        )
    }
}

/// How many times the main mouse button has gone down in this login: a count, so a click between
/// two looks is not missed. It says nothing of where or on what.
pub fn presses() -> u32 {
    // The combined session state (0) and a left mouse down (1).
    // SAFETY: a plain C call that reads a counter and takes no pointers.
    unsafe { CGEventSourceCounterForEventType(0, 1) }
}

pub fn scrolls() -> u32 {
    // SAFETY: combined session state (0), scroll wheel (22), no event content.
    unsafe { CGEventSourceCounterForEventType(0, 22) }
}

/// Detect typing during transcription without observing which keys were pressed.
pub fn key_presses() -> u32 {
    // SAFETY: combined session state (0), key-down events (10), no pointers.
    unsafe { CGEventSourceCounterForEventType(0, 10) }
}

/// The app in front, as macOS names it.
pub fn front() -> Option<Front> {
    let app: Retained<_> = NSWorkspace::sharedWorkspace().frontmostApplication()?;
    Some(Front {
        pid: app.processIdentifier(),
        name: app
            .localizedName()
            .map(|s| s.to_string())
            .unwrap_or_default(),
        bundle: app
            .bundleIdentifier()
            .map(|s| s.to_string())
            .unwrap_or_default(),
    })
}
