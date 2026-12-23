// Windows and Linux report physical pixels. Keep the normal client size and
// outer origin separate so window decorations do not grow on each launch.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
struct Frame {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    maximized: bool,
}

impl Frame {
    fn contains_center(self, f: Self) -> bool {
        let dx = i64::from(f.x) - i64::from(self.x) + i64::from(f.width / 2);
        let dy = i64::from(f.y) - i64::from(self.y) + i64::from(f.height / 2);
        (0..i64::from(self.width)).contains(&dx) && (0..i64::from(self.height)).contains(&dy)
    }

    fn fit(self, screen: Self) -> Option<Self> {
        if !(0.5..=8.).contains(&self.scale) || self.width < 160 || self.height < 150 {
            return None;
        }
        let axis = |start: i32, space: u32, pos: i32, size: u32| {
            let size = ((size as f64 * screen.scale / self.scale).round() as u32).min(space);
            let last = start.saturating_add_unsigned(space - size);
            (pos.clamp(start, last), size)
        };
        let (x, width) = axis(screen.x, screen.width, self.x, self.width);
        let (y, height) = axis(screen.y, screen.height, self.y, self.height);
        Some(Self {
            x,
            y,
            width,
            height,
            scale: screen.scale,
            maximized: self.maximized,
        })
    }

    fn splash_origin(self) -> (i32, i32) {
        let center = |p: i32, length: u32, side: f64| {
            p.saturating_add(((length as f64 - side * self.scale) / 2.).round() as i32)
        };
        (
            center(self.x, self.width, 420.),
            center(self.y, self.height, 300.),
        )
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use super::Frame;
    use crate::{desktop_dev, env, windows_sample, MAIN};
    use std::{fs, path::PathBuf};
    use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

    fn path(app: &AppHandle) -> Option<PathBuf> {
        if windows_sample() || std::env::args_os().any(|a| a == "--fresh") {
            return None;
        }
        let root = if desktop_dev(app) {
            env::home().join(".uuli-dev-all")
        } else {
            app.path().app_local_data_dir().ok()?
        };
        Some(root.join("window-frame.json"))
    }

    fn read(app: &AppHandle) -> Option<Frame> {
        serde_json::from_slice(&fs::read(path(app)?).ok()?).ok()
    }

    pub fn save(app: &AppHandle) {
        let Some(file) = path(app) else { return };
        let Some(window) = app.get_webview_window(MAIN) else {
            return;
        };
        if window.is_minimized().unwrap_or(true) || window.is_fullscreen().unwrap_or(true) {
            return;
        }
        let (Ok(pos), Ok(size), Ok(scale), Ok(maximized)) = (
            window.outer_position(),
            window.inner_size(),
            window.scale_factor(),
            window.is_maximized(),
        ) else {
            return;
        };
        if size.width == 0 || size.height == 0 {
            return;
        }
        let mut normal = Frame {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            scale,
            maximized,
        };
        if maximized {
            normal = read(app).unwrap_or(normal);
            normal.maximized = true;
        }
        if let (Some(dir), Ok(bytes)) = (file.parent(), serde_json::to_vec(&normal)) {
            if fs::create_dir_all(dir).is_ok() {
                let _ = fs::write(file, bytes);
            }
        }
    }

    fn screen(m: tauri::Monitor) -> Frame {
        let work = m.work_area();
        Frame {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
            scale: m.scale_factor(),
            maximized: false,
        }
    }

    // Mutter can discard a maximize request before it has mapped the
    // hidden main window. Apply it on the first map only, so hiding and
    // reopening a window later respects the user's subsequent adjustments.
    #[cfg(target_os = "linux")]
    fn maximize(window: &WebviewWindow) {
        use gtk::prelude::*;
        let parent = window.clone();
        let _ = window.with_webview(move |_| {
            let Ok(gtk) = parent.gtk_window() else { return };
            if gtk.is_mapped() {
                gtk.maximize();
                return;
            }
            let first = std::cell::Cell::new(true);
            gtk.connect_map_event(move |mapped, _| {
                if first.replace(false) {
                    mapped.maximize();
                }
                gtk::glib::Propagation::Proceed
            });
        });
    }

    pub fn restore(window: &WebviewWindow, splash: bool) {
        let saved = read(window.app_handle());
        let monitors = window.available_monitors().unwrap_or_default();
        let saved_screen = saved.and_then(|f| {
            monitors
                .iter()
                .cloned()
                .map(screen)
                .find(|m| m.contains_center(f))
        });
        let Some(work) = saved_screen
            .or_else(|| window.primary_monitor().ok().flatten().map(screen))
            .or_else(|| monitors.into_iter().next().map(screen))
        else {
            return;
        };
        if work.width == 0 || work.height == 0 {
            return;
        }
        let target = saved_screen.and_then(|s| saved?.fit(s));
        if splash {
            let (x, y) = target
                .filter(|f| !f.maximized)
                .unwrap_or(work)
                .splash_origin();
            let _ = window.set_position(PhysicalPosition::new(x, y));
        } else if let Some(f) = target {
            let _ = window.set_size(PhysicalSize::new(f.width, f.height));
            let _ = window.set_position(PhysicalPosition::new(f.x, f.y));
            if f.maximized {
                #[cfg(target_os = "linux")]
                maximize(window);
                #[cfg(not(target_os = "linux"))]
                let _ = window.maximize();
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub use native::{restore, save};

#[cfg(test)]
mod tests {
    use super::Frame;
    const DISPLAY: Frame = Frame {
        x: -1920,
        y: 30,
        width: 1920,
        height: 1050,
        scale: 1.,
        maximized: false,
    };
    #[test]
    fn restore_keeps_secondary_origin_and_centers_splash() {
        let f = Frame {
            x: -1600,
            y: 100,
            width: 1200,
            height: 800,
            ..DISPLAY
        };
        assert!(DISPLAY.contains_center(f));
        let target = f.fit(DISPLAY).unwrap();
        assert_eq!(target.splash_origin(), (-1210, 350));
        assert_eq!(DISPLAY.splash_origin(), (-1170, 405));
    }
    #[test]
    fn rescale_and_reject_disconnected_or_invalid_frames() {
        let f = Frame {
            x: -1040,
            y: 390,
            width: 1100,
            height: 730,
            ..DISPLAY
        };
        let target = f
            .fit(Frame {
                scale: 1.5,
                ..DISPLAY
            })
            .unwrap();
        assert_eq!(
            (target.x, target.y, target.width, target.height),
            (-1650, 30, 1650, 1050)
        );
        assert!(!DISPLAY.contains_center(Frame { x: 100, ..f }));
        assert!(Frame { scale: 0., ..f }.fit(DISPLAY).is_none());
        assert!(!DISPLAY.contains_center(Frame { x: i32::MAX, ..f }));
    }
}
