// GTK controls the HUD window. On Wayland only the desktop can grant a global shortcut.
use crate::hud::frame::Rect;
use gio::{
    glib::{
        self,
        variant::{ObjectPath, ToVariant},
        Variant,
    },
    BusType, Cancellable, DBusCallFlags, DBusConnection, DBusConnectionFlags, DBusSignalFlags,
};
use gtk::cairo;
use gtk::prelude::{Cast, GtkWindowExt, WidgetExt};
use std::{cell::Cell, collections::HashMap, sync::Mutex};
use tauri::{AppHandle, WebviewWindow};

#[path = "hud_linux_input.rs"]
mod input;

// Only the HUD webview uses this state, on the GTK thread.
thread_local! {
    static INPUT: Cell<input::Panel> = Cell::new(input::Panel::default());
}

fn activate(view: &webkit2gtk::WebView, timestamp: u32) {
    let Some(native) = view
        .toplevel()
        .and_then(|w| w.downcast::<gtk::ApplicationWindow>().ok())
    else {
        return;
    };
    // GTK tracks the focused widget separately from the compositor's active
    // window. Ask for both, using the actual click time when we have one.
    native.present_with_time(timestamp);
    view.grab_focus();
    view.queue_draw();
}

pub fn interactive(window: &WebviewWindow, active: bool) -> tauri::Result<()> {
    window.with_webview(move |host| {
        let mut panel = INPUT.get();
        let time = panel.change(active);
        INPUT.set(panel);
        // The passive pill must leave the original app focused until Ask
        // has identified it. Accept keyboard focus only in an open panel.
        let view = host.inner();
        if let Some(native) = view
            .toplevel()
            .and_then(|w| w.downcast::<gtk::ApplicationWindow>().ok())
        {
            native.set_accept_focus(active);
        }
        if let Some(timestamp) = time {
            activate(&view, timestamp);
        }
    })
}

fn watch_webview(view: &webkit2gtk::WebView) {
    INPUT.set(input::Panel::default());
    view.connect_button_press_event(|view, event| {
        if event.button() == 1 {
            let mut panel = INPUT.get();
            let activate_now = panel.press(event.time());
            INPUT.set(panel);
            if activate_now && !view.has_focus() {
                activate(view, event.time());
            }
        }
        glib::Propagation::Proceed
    });
}

// Tao clears a transparent backing surface before WebKit paints, even for
// tiny updates like a blinking caret. Keep the backing opaque and cut the
// frame to match the HUD's CSS, including the click-through corners.
fn hud_region(w: i32, h: i32) -> cairo::Region {
    let (pad, r) = match (w, h) {
        (40, 40) => (3, 17),
        (80, 80) => (6, 34),
        (320, 48) => (4, 20),
        _ => (4, 18),
    };
    let region = cairo::Region::create();
    let radius = r.min((w.min(h) / 2 - pad).max(0));
    if w <= 2 * pad || h <= 2 * pad {
        return region;
    }
    if h > 2 * (pad + radius) {
        let _ = region.union_rectangle(&cairo::RectangleInt::new(
            pad,
            pad + radius,
            w - 2 * pad,
            h - 2 * (pad + radius),
        ));
    }
    for row in 0..radius {
        let dy = f64::from(radius - row) - 0.5;
        let x = pad + radius - (f64::from(radius * radius) - dy * dy).sqrt().round() as i32;
        for y in [pad + row, h - pad - row - 1] {
            let _ = region.union_rectangle(&cairo::RectangleInt::new(x, y, w - 2 * x, 1));
        }
    }
    region
}

pub fn configure(window: &WebviewWindow) {
    let _ = window.with_webview(|host| watch_webview(&host.inner()));
    let hud = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(native) = hud.gtk_window() else { return };
        native.set_focus_on_map(false);
        native.set_accept_focus(false);
        native.set_skip_pager_hint(true);
        native.set_skip_taskbar_hint(true);
        native.set_keep_above(true);
        native.stick();
        watch(&native);
    });
}

// The shell has one HUD. A later request supersedes the pending move, even if
// GTK coalesces a notification, hover and expand into one allocation.
thread_local! {
    static PENDING: Cell<Option<Rect>> = const { Cell::new(None) };
}

fn watch(native: &gtk::ApplicationWindow) {
    PENDING.set(None);
    let shaped = Cell::new((0, 0));
    native.connect_size_allocate(move |window, allocation| {
        let size = (allocation.width(), allocation.height());
        if window.is_realized()
            && shaped.replace(size) != size
            && window.display().supports_shapes()
        {
            window.shape_combine_region(Some(&hud_region(size.0, size.1)));
        }
        if let Some(frame) = PENDING.get() {
            if (allocation.width(), allocation.height()) == (frame.width, frame.height) {
                PENDING.set(None);
                window.move_(frame.x, frame.y);
                window.queue_draw();
            }
        }
    });
}

fn logical(frame: Rect, scale: i32) -> Rect {
    let scale = scale.max(1);
    Rect {
        x: frame.x.div_euclid(scale),
        y: frame.y.div_euclid(scale),
        width: (frame.width / scale).max(1),
        height: (frame.height / scale).max(1),
    }
}

fn position(native: &gtk::ApplicationWindow, physical: Rect) {
    let frame = logical(physical, native.scale_factor());
    let changed = native.size() != (frame.width, frame.height);
    PENDING.set(changed.then_some(frame));

    // A non-resizable GTK webview defaults to a 200px square. Set both bounds
    // together and move only once the compositor knows the new size.
    native.set_geometry_hints(
        None::<&gtk::Widget>,
        Some(&gtk::gdk::Geometry::new(
            frame.width,
            frame.height,
            frame.width,
            frame.height,
            0,
            0,
            0,
            0,
            0.,
            0.,
            gtk::gdk::Gravity::NorthWest,
        )),
        gtk::gdk::WindowHints::MIN_SIZE | gtk::gdk::WindowHints::MAX_SIZE,
    );
    native.resize(frame.width, frame.height);
    if !native.is_mapped() || !changed {
        native.move_(frame.x, frame.y);
    }
}

pub fn place(window: &WebviewWindow, frame: Rect) -> tauri::Result<()> {
    let hud = window.clone();
    window.run_on_main_thread(move || {
        if let Ok(native) = hud.gtk_window() {
            position(&native, frame);
        }
    })
}

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const DESKTOP: &str = "/org/freedesktop/portal/desktop";
const SHORTCUTS: &str = "org.freedesktop.portal.GlobalShortcuts";
const FAILED: &str = "unavailable";
type Fields = HashMap<String, Variant>;
type Bindings = Vec<(String, Fields)>;

fn choices() -> Bindings {
    [
        ("ask", "Ask Uuli", "CTRL+ALT+u"),
        ("dictate", "Start or stop Uuli dictation", "CTRL+ALT+d"),
    ]
    .into_iter()
    .map(|(id, label, keys)| {
        (
            id.into(),
            Fields::from([
                ("description".into(), label.to_variant()),
                ("preferred_trigger".into(), keys.to_variant()),
            ]),
        )
    })
    .collect()
}

#[derive(Clone, Copy, Default)]
struct Granted {
    ask: bool,
    dictate: bool,
}

impl Granted {
    fn from(bindings: &Bindings) -> Self {
        let has = |action: &str| bindings.iter().any(|(name, _)| name == action);
        Self {
            ask: has("ask"),
            dictate: has("dictate"),
        }
    }

    fn status(self) -> &'static str {
        match (self.ask, self.dictate) {
            (true, true) => "ready",
            (false, false) => "cancelled",
            _ => "partial",
        }
    }

    fn activation(self, session: &ObjectPath, args: &Variant) -> Option<&'static str> {
        let (path, id, _, _) = args.get::<(ObjectPath, String, u64, Fields)>()?;
        if path != *session {
            return None;
        }
        match id.as_str() {
            "ask" if self.ask => Some("ask"),
            "dictate" if self.dictate => Some("dictate"),
            _ => None,
        }
    }
}

// A private bus connection owns the portal session and any pending consent dialog.
// Incrementing the generation invalidates even events queued before the HUD was hidden.
#[derive(Default)]
struct Slot {
    generation: u64,
    bus: Option<DBusConnection>,
    subscriptions: Vec<gio::SignalSubscription>,
}

static ACTIVE: Mutex<Slot> = Mutex::new(Slot {
    generation: 0,
    bus: None,
    subscriptions: Vec::new(),
});

fn reset(expected: Option<u64>) -> Option<u64> {
    let mut slot = ACTIVE.lock().ok()?;
    if expected.is_some_and(|value| value != slot.generation) {
        return None;
    }
    slot.generation = slot.generation.wrapping_add(1);
    if let Some(bus) = slot.bus.take() {
        let subscriptions = std::mem::take(&mut slot.subscriptions);
        glib::idle_add_once(move || {
            drop(subscriptions);
            bus.close(Cancellable::NONE, |_| {});
        });
    }
    Some(slot.generation)
}

pub fn uninstall() {
    reset(None);
}

// Only an explicit request may open the system's binding dialog. Listing saved
// shortcuts does not activate them, and even a repeat bind may prompt again.
pub fn install(app: &AppHandle) {
    let Some(generation) = reset(None) else {
        return;
    };
    let setup = Setup {
        app: app.clone(),
        generation,
    };
    glib::idle_add_once(move || setup.connect());
}

#[derive(Clone)]
struct Setup {
    app: AppHandle,
    generation: u64,
}

impl Setup {
    fn current(&self) -> bool {
        ACTIVE
            .lock()
            .is_ok_and(|slot| slot.generation == self.generation)
    }

    // Dropping the handle unsubscribes. Keep it with this generation's private bus.
    fn retain(&self, subscription: gio::SignalSubscription) {
        if let Ok(mut slot) = ACTIVE.lock() {
            if slot.generation == self.generation && slot.bus.is_some() {
                slot.subscriptions.push(subscription);
            }
        }
    }

    fn end(&self, status: &'static str) {
        if reset(Some(self.generation)).is_some() {
            crate::hud::portal_status(&self.app, status);
        }
    }

    fn connect(self) {
        let Ok(address) = gio::dbus_address_get_for_bus_sync(BusType::Session, Cancellable::NONE)
        else {
            return self.end(FAILED);
        };
        DBusConnection::for_address(
            &address,
            DBusConnectionFlags::AUTHENTICATION_CLIENT
                | DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
            None,
            Cancellable::NONE,
            move |result| {
                let Ok(bus) = result else {
                    return self.end(FAILED);
                };
                {
                    let Ok(mut slot) = ACTIVE.lock() else { return };
                    if slot.generation != self.generation {
                        return bus.close(Cancellable::NONE, |_| {});
                    }
                    slot.bus = Some(bus.clone());
                }
                let closing = self.clone();
                bus.connect_closed(move |_, _, _| {
                    let setup = closing.clone();
                    glib::idle_add_once(move || setup.end(FAILED));
                });
                let options = Fields::from([
                    ("handle_token".into(), "create".to_variant()),
                    ("session_handle_token".into(), "uuli".to_variant()),
                ]);
                self.request(
                    &bus,
                    "CreateSession",
                    "create",
                    (options,).to_variant(),
                    Self::bind,
                );
            },
        );
    }

    fn request(
        &self,
        bus: &DBusConnection,
        method: &str,
        token: &str,
        args: Variant,
        next: impl Fn(&Self, &DBusConnection, Fields) + 'static,
    ) {
        // Subscribe before the call. Fast portal implementations can reply immediately.
        let Some(name) = bus.unique_name() else {
            return self.end(FAILED);
        };
        let sender = name.trim_start_matches(':').replace('.', "_");
        let path = format!("{DESKTOP}/request/{sender}/{token}");
        let setup = self.clone();
        let consumed = Cell::new(false);
        self.retain(bus.subscribe_to_signal(
            Some(PORTAL),
            Some("org.freedesktop.portal.Request"),
            Some("Response"),
            Some(&path),
            None,
            DBusSignalFlags::NONE,
            move |signal| {
                if !setup.current() || consumed.replace(true) {
                    return;
                }
                match signal.parameters.get::<(u32, Fields)>() {
                    Some((0, fields)) => next(&setup, signal.connection, fields),
                    Some((1, _)) => setup.end("cancelled"),
                    _ => setup.end(FAILED),
                }
            },
        ));
        let setup = self.clone();
        bus.call(
            Some(PORTAL),
            DESKTOP,
            SHORTCUTS,
            method,
            Some(&args),
            None,
            DBusCallFlags::NONE,
            5000,
            Cancellable::NONE,
            move |reply| {
                let handle = reply.ok().and_then(|v| v.get::<(ObjectPath,)>());
                if !handle.is_some_and(|(returned,)| *returned == path) {
                    setup.end(FAILED);
                }
            },
        );
    }

    fn bind(&self, bus: &DBusConnection, fields: Fields) {
        // CreateSession returns a string, but later calls take a D-Bus object path.
        let Some(session) = fields
            .get("session_handle")
            .and_then(Variant::str)
            .and_then(|s| ObjectPath::try_from(s).ok())
        else {
            return self.end(FAILED);
        };
        let setup = self.clone();
        self.retain(bus.subscribe_to_signal(
            Some(PORTAL),
            Some("org.freedesktop.portal.Session"),
            Some("Closed"),
            Some(session.as_str()),
            None,
            DBusSignalFlags::NONE,
            move |_| setup.end(FAILED),
        ));
        let options = Fields::from([("handle_token".into(), "bind".to_variant())]);
        let args = (&session, choices(), "", options).to_variant();
        self.request(
            bus,
            "BindShortcuts",
            "bind",
            args,
            move |setup, bus, fields| {
                let Some(bound) = fields.get("shortcuts").and_then(Variant::get::<Bindings>) else {
                    return setup.end(FAILED);
                };
                let allowed = Cell::new(Granted::from(&bound));
                let status = allowed.get().status();
                if status == "cancelled" {
                    return setup.end(status);
                }
                let session = session.clone();
                let listener = setup.clone();
                setup.retain(bus.subscribe_to_signal(
                    Some(PORTAL),
                    Some(SHORTCUTS),
                    None,
                    Some(DESKTOP),
                    None,
                    DBusSignalFlags::NONE,
                    move |signal| {
                        if !listener.current() {
                            return;
                        }
                        let args = signal.parameters;
                        match signal.signal_name {
                            "Activated" => {
                                if let Some(action) = allowed.get().activation(&session, args) {
                                    crate::hud::shortcut(&listener.app, action);
                                }
                            }
                            "ShortcutsChanged" => {
                                let Some((path, updated)) = args.get::<(ObjectPath, Bindings)>()
                                else {
                                    return;
                                };
                                if path != session {
                                    return;
                                }
                                allowed.set(Granted::from(&updated));
                                crate::hud::portal_status(&listener.app, allowed.get().status());
                            }
                            _ => {}
                        }
                    },
                ));
                crate::hud::portal_status(&setup.app, status);
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_corners_but_keep_the_whole_hud_center() {
        for (w, h) in [(40, 40), (80, 80), (320, 48), (420, 460), (1200, 880)] {
            let region = hud_region(w, h);
            assert!(!region.contains_point(0, 0));
            assert!(!region.contains_point(w - 1, h - 1));
            for y in 6..h - 6 {
                assert!(region.contains_point(w / 2, y));
            }
        }
    }

    #[test]
    fn gtk_uses_logical_positions_and_sizes_on_scaled_displays() {
        let frame = Rect {
            x: -1279,
            y: 840,
            width: 80,
            height: 80,
        };
        assert_eq!(logical(frame, 1), frame);
        assert_eq!(
            logical(frame, 2),
            Rect {
                x: -640,
                y: 420,
                width: 40,
                height: 40
            }
        );
    }

    #[test]
    fn portal_protocol_and_partial_grants() {
        let session = ObjectPath::try_from("/session/1").unwrap();
        let mut shortcuts = choices();
        assert_eq!(
            (&session, &shortcuts, "", Fields::new())
                .to_variant()
                .type_()
                .as_str(),
            "(oa(sa{sv})sa{sv})"
        );
        assert_eq!(Granted::from(&shortcuts).status(), "ready");
        shortcuts.pop();
        let grants = Granted::from(&shortcuts);
        assert_eq!(grants.status(), "partial");
        assert_eq!(Granted::default().status(), "cancelled");
        let press = |s: &str, name| {
            (ObjectPath::try_from(s).unwrap(), name, 1u64, Fields::new()).to_variant()
        };
        assert_eq!(
            grants.activation(&session, &press("/session/1", "ask")),
            Some("ask")
        );
        assert_eq!(
            grants.activation(&session, &press("/session/1", "dictate")),
            None
        );
        assert_eq!(
            grants.activation(&session, &press("/session/2", "ask")),
            None
        );
        assert_eq!(
            grants.activation(&session, &press("/session/1", "other")),
            None
        );
        assert_eq!(grants.activation(&session, &"ask".to_variant()), None);
    }
}
