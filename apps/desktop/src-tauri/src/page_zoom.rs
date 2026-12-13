//! Page zoom for every screen in the Mac main window.
use std::sync::Mutex;

use objc2::MainThreadMarker;
use objc2_app_kit::NSApplication;
use objc2_foundation::ns_string;
use tauri::menu::{MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Manager};

const IN: &str = "page-zoom-in";
const EQUALS: &str = "page-zoom-equals";
const OUT: &str = "page-zoom-out";
const RESET: &str = "page-zoom-reset";
const LEVELS: &[u16] = &[67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
const ACTUAL: usize = 4;

fn next(level: usize, id: &str) -> Option<usize> {
    match id {
        IN | EQUALS => Some((level + 1).min(LEVELS.len() - 1)),
        OUT => Some(level.saturating_sub(1)),
        RESET => Some(ACTUAL),
        _ => None,
    }
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let items = menu.items()?;
    let Some(view) = items
        .iter()
        .filter_map(|item| item.as_submenu())
        .find(|m| m.text().is_ok_and(|title| title == "View"))
    else {
        return Ok(());
    };
    // AppKit matches the plus character on the main keyboard and keypad.
    view.prepend_items(&[
        &MenuItem::with_id(app, RESET, "Actual Size", true, Some("Cmd+0"))?,
        &MenuItem::with_id(app, IN, "Zoom In", true, Some("Cmd+NumpadAdd"))?,
        &MenuItem::with_id(app, OUT, "Zoom Out", true, Some("Cmd+-"))?,
        &PredefinedMenuItem::separator(app)?,
    ])?;
    // Give the unshifted key the same action without a duplicate visible row.
    if let Some(mtm) = MainThreadMarker::new() {
        if let Some(native) = NSApplication::sharedApplication(mtm)
            .mainMenu()
            .and_then(|menu| menu.itemWithTitle(ns_string!("View")))
            .and_then(|item| item.submenu())
        {
            view.append(&MenuItem::with_id(
                app,
                EQUALS,
                "Zoom In (=)",
                true,
                Some("Cmd+="),
            )?)?;
            if let Some(alias) = native.itemWithTitle(ns_string!("Zoom In (=)")) {
                alias.setAllowsKeyEquivalentWhenHidden(true);
                alias.setHidden(true);
            }
        }
    }

    let current = Mutex::new(ACTUAL);
    app.on_menu_event(move |app, event| {
        let Ok(mut level) = current.lock() else {
            return;
        };
        let Some(target) = next(*level, event.id().as_ref()) else {
            return;
        };
        let Some(window) = app.get_webview_window(super::MAIN) else {
            return;
        };
        if !window.is_focused().unwrap_or(false) {
            return;
        }
        match window.set_zoom(f64::from(LEVELS[target]) / 100.0) {
            Ok(()) => *level = target,
            Err(e) => super::say(&format!("could not change page zoom: {e}")),
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn either_plus_key_increases_and_minus_reverses_each_step() {
        assert_eq!(LEVELS[ACTUAL], 100);
        for level in 0..LEVELS.len() - 1 {
            assert!(LEVELS[level] < LEVELS[level + 1]);
            assert_eq!(next(level, IN), Some(level + 1));
            assert_eq!(next(level, EQUALS), Some(level + 1));
            assert_eq!(next(level + 1, OUT), Some(level));
        }
    }

    #[test]
    fn zoom_stops_at_each_end_and_reset_always_works() {
        let last = LEVELS.len() - 1;
        assert_eq!(next(0, OUT), Some(0));
        assert_eq!(next(last, IN), Some(last));
        for level in 0..=last {
            assert_eq!(next(level, RESET), Some(ACTUAL));
            assert_eq!(next(level, "open"), None);
        }
    }
}
