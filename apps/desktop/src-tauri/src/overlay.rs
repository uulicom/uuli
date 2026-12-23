//! Uuli in other apps (docs/decisions/2026-11-19_uuli-in-other-apps-pastes-never-sends.md): the
//! menu bar item and
//! Control Option U open a small floating panel over whatever app is in front.
//!
//! Before the panel takes focus, the shell notes what the user was looking at:
//! the app, its window title, the selected text and the focused field's text,
//! through the Accessibility API (System Events, from osascript). Nothing is
//! stored here; it goes to the panel in the address's fragment, which never
//! reaches a server log. The panel opens through the core's sign-in each time
//! (`server::sign_in`), so it holds this launch's key whether or not it shares
//! the main window's cookies; the fragment stays across the sign-in's
//! redirect. Writing back (the draft) is the core's job: it
//! brings that app forward and pastes, never pressing Return.
//!
//! On Windows (`overlay/win32.rs`) the shell notes the front window, its program and title, and
//! reads the selection and the field through UI Automation. When the control does not say what is
//! selected, it presses Ctrl+C once, and only in a text box the person can type in, never in a
//! terminal (`win32::may_press_keys_in`). There the shell also pastes, under the same rule,
//! because only the program in front may bring another window forward. Elsewhere it notes
//! nothing.

#[cfg(windows)]
mod clipboard;
#[cfg(windows)]
mod uia;
#[cfg(windows)]
pub mod win32;

#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::OnceLock;
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

use tauri::window::Color;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

pub const PANEL: &str = "panel";
pub const SHORTCUT: &str = "Control+Alt+KeyU";
pub fn supports_shortcut() -> bool {
    !cfg!(target_os = "linux")
        || (std::env::var_os("DISPLAY").is_some()
            && std::env::var_os("WAYLAND_DISPLAY").is_none()
            && std::env::var("XDG_SESSION_TYPE").as_deref() != Ok("wayland"))
}

const OWN_BUNDLE: &str = "ai.uuli.desktop";

/// The core's address, once known; the panel is a page of it.
static SERVER: OnceLock<Url> = OnceLock::new();

pub fn set_server(url: &Url) {
    let _ = SERVER.set(url.clone());
}

/// What the front app shows, as JSON: { app, bundle, window, selection, field }. Every read goes
/// through the front process's id, so a focus change midway cannot mix two apps' details. With no
/// exposed selection, Command C is pressed once and the clipboard put back, only when it holds
/// plain text or nothing, so a copied image or file is never lost.
#[cfg(target_os = "macos")]
const CAPTURE: &str = r#"
ObjC.import('AppKit');
const se = Application('System Events');
const pid = se.applicationProcesses.whose({ frontmost: true })[0].unixId();
const p = se.applicationProcesses.whose({ unixId: pid })[0];
const out = { app: p.name(), bundle: p.bundleIdentifier() };
try { out.window = p.windows[0].name(); } catch (e) {}
try { p.attributes.byName('AXManualAccessibility').value = true; } catch (e) {}
try {
  const f = p.attributes.byName('AXFocusedUIElement').value();
  try { const s = f.attributes.byName('AXSelectedText').value(); if (s) out.selection = String(s).slice(0, 6000); } catch (e) {}
  try { const v = f.attributes.byName('AXValue').value(); if (typeof v === 'string' && v.length) out.field = v.slice(0, 2000); } catch (e) {}
} catch (e) {}
if (!out.selection && out.bundle !== 'ai.uuli.desktop') {
  const pb = $.NSPasteboard.generalPasteboard;
  const types = ObjC.deepUnwrap(pb.types) || [];
  const textOnly = types.every((t) => /text|string|utf8|rtf/i.test(t));
  if (textOnly) {
    const before = pb.changeCount;
    const saved = ObjC.unwrap(pb.stringForType($.NSPasteboardTypeString));
    se.keystroke('c', { using: 'command down' });
    delay(0.2);
    if (pb.changeCount !== before) {
      const got = ObjC.unwrap(pb.stringForType($.NSPasteboardTypeString));
      if (got) out.selection = String(got).slice(0, 6000);
      pb.clearContents;
      if (saved) pb.setStringForType($(saved), $.NSPasteboardTypeString);
    }
  }
}
JSON.stringify(out);
"#;

/// Runs the capture with a three-second limit. An empty object when Accessibility is off.
#[cfg(target_os = "macos")]
fn capture() -> String {
    osascript(CAPTURE, &[])
}

/// Runs a JavaScript for Automation script that prints one JSON object, with a three-second
/// limit. An empty object when it fails, as it does with Accessibility off.
#[cfg(target_os = "macos")]
pub(crate) fn osascript(script: &str, args: &[&str]) -> String {
    let child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", script])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return "{}".into();
    };
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < Duration::from_secs(3) => {
                std::thread::sleep(Duration::from_millis(20))
            }
            _ => {
                let _ = child.kill();
                return "{}".into();
            }
        }
    }
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        use std::io::Read;
        let _ = stdout.read_to_string(&mut out);
    }
    let out = out.trim();
    if out.starts_with('{') {
        out.to_string()
    } else {
        "{}".into()
    }
}

#[cfg(windows)]
use win32::capture;

#[cfg(all(unix, not(target_os = "macos")))]
fn capture() -> String {
    "{}".into()
}

/// Base64 for an address fragment ('-' and '_', no padding).
fn base64url(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        let take = chunk.len() + 1;
        for i in 0..take {
            s.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    s
}

/// Notes the front app, then shows the panel over it. Call it off the main thread.
pub fn open(app: &AppHandle) {
    let Some(server) = SERVER.get() else {
        return;
    };
    let seen = capture();
    // Called from Uuli's own window: no app to help with, just the panel.
    let seen = if seen.contains(OWN_BUNDLE) {
        "{}".to_string()
    } else {
        seen
    };
    let fragment = format!("c={}", base64url(seen.as_bytes()));
    let url = crate::server::sign_in(server, "/panel", Some(&fragment));
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || show(&handle, url));
}

fn show(app: &AppHandle, url: Url) {
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.navigate(url);
        let _ = panel.show();
        let _ = panel.set_focus();
        return;
    }
    let (x, y) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let scale = m.scale_factor();
            let size = m.size();
            (f64::from(size.width) / scale - 460.0, 44.0)
        })
        .unwrap_or((900.0, 44.0));
    let home = url.clone();
    let builder = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::External(url))
        .title("Uuli")
        .inner_size(420.0, 560.0)
        .min_inner_size(360.0, 420.0)
        .position(x, y)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .background_color(Color(0x12, 0x16, 0x1f, 0xff));
    let builder = crate::keep_on_core(builder, &home);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    if let Ok(panel) = builder.build() {
        let _ = panel.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::base64url;

    #[test]
    fn base64url_matches_the_standard_alphabet_without_padding() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }
}
