//! The panel on Windows: noting the window in front and what is selected in it, and putting a
//! draft back into exactly that window on the person's click.
//!
//! The paste runs here, in the shell, and not in the core as on the Mac. Windows lets a program
//! bring another window to the front only while it is itself in front (the foreground lock). At
//! the click that is the shell, which owns the focused panel window. The core is a background
//! process with no window: Windows would refuse it and only flash the taskbar button.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, FALSE, HANDLE, HWND};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
    KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VIRTUAL_KEY, VK_C, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN,
    VK_SHIFT, VK_V,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
    IsIconic, IsWindow, SetForegroundWindow, ShowWindow, GA_ROOT, SW_RESTORE,
};

use super::clipboard::{self, Snapshot};
use super::uia;

/// The Mac's capture slices the selection at 6,000 and the field at 2,000 UTF-16 units.
const SELECTION_CAP: usize = 6000;
const FIELD_CAP: usize = 2000;

/// The window the person called Uuli from, so "Put it in" goes back to exactly it. The handle is
/// kept as a number: a raw pointer cannot cross threads.
#[derive(Clone, Copy)]
struct Target {
    window: usize,
    pid: u32,
    /// Whether its focused control was a text box Uuli may press keys in, when the panel opened.
    keys: Result<(), Refused>,
}

static TARGET: Mutex<Option<Target>> = Mutex::new(None);
/// One paste at a time, so a second click never saves the first draft as the person's clipboard.
static PASTING: Mutex<()> = Mutex::new(());

/// What "Put it in" answers, the platform's `PasteResult` (packages/platform/src/actions/paste.ts).
#[derive(Debug, PartialEq)]
pub enum PasteResult {
    Pasted,
    /// No window was noted, or it has closed.
    NoApp,
    /// The window's program runs as administrator and Uuli does not, so Windows drops its keys.
    Denied,
    /// The focused control is not a text box the person can type in.
    NotATextBox,
    /// The window or its focused control is a terminal.
    Terminal,
    /// The clipboard holds something Uuli could not put back, so it was left as it was.
    ClipboardKept,
    Failed,
}

impl PasteResult {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
            PasteResult::Pasted => "pasted",
            PasteResult::NoApp => "no-app",
            PasteResult::Denied => "denied",
            PasteResult::NotATextBox => "not-a-text-box",
            PasteResult::Terminal => "terminal",
            PasteResult::ClipboardKept => "clipboard-kept",
            PasteResult::Failed => "failed",
        }
    }
}

/// The panel's "Put it in" (capabilities/panel-paste.json grants it to the panel on Windows).
#[tauri::command]
pub async fn paste_draft(text: String) -> &'static str {
    tauri::async_runtime::spawn_blocking(move || paste(&text))
        .await
        .map_or("failed", |r| r.as_str())
}

/// Notes the window in front and what is selected in it, as the panel's JSON:
/// { app, bundle, window, selection, field }. `bundle` is the program's file name
/// (`notepad.exe`) and `app` that name without `.exe`. An empty object when the front window is
/// Uuli's own or cannot be read.
pub fn capture() -> String {
    // SAFETY: no preconditions; null when no window is in front.
    let window = unsafe { GetForegroundWindow() };
    let pid = process_of(window);
    if window.is_null() || pid == 0 || pid == std::process::id() {
        *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return "{}".into();
    }
    let mut title = [0u16; 512];
    // SAFETY: the buffer's length is passed, and the call writes at most that many units.
    let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) };
    let title = String::from_utf16_lossy(&title[..usize::try_from(len).unwrap_or(0)]);
    let focus = uia::focused(pid, window as usize, SELECTION_CAP as i32, FIELD_CAP as i32);
    let keys = may_press_keys_in(&class_of(window), focus.as_ref().map(|f| &f.control));
    *TARGET.lock().unwrap_or_else(|e| e.into_inner()) = Some(Target {
        window: window as usize,
        pid,
        keys,
    });
    let (selection, field) = match focus {
        Some(f) if f.control.secret => (None, None),
        Some(uia::Focus {
            selection: Some(s),
            field,
            ..
        }) => (Some(s), field),
        Some(uia::Focus { field, .. }) if keys.is_ok() => (copy_selection(window), field),
        Some(uia::Focus { field, .. }) => (None, field),
        None => (None, None),
    };
    Front {
        program: program(pid).as_deref(),
        window: &title,
        selection,
        field,
    }
    .to_json()
}

/// What the capture saw, before it becomes the panel's JSON.
struct Front<'a> {
    program: Option<&'a Path>,
    window: &'a str,
    selection: Option<String>,
    field: Option<String>,
}

impl Front<'_> {
    fn to_json(&self) -> String {
        let mut out = serde_json::Map::new();
        let name = |part: Option<&std::ffi::OsStr>| part.map(|p| p.to_string_lossy().into_owned());
        if let Some(app) = name(self.program.and_then(|p| p.file_stem())) {
            out.insert("app".into(), app.into());
        }
        if let Some(bundle) = name(self.program.and_then(|p| p.file_name())) {
            out.insert("bundle".into(), bundle.into());
        }
        if !self.window.is_empty() {
            out.insert("window".into(), self.window.into());
        }
        for (key, text, cap) in [
            ("selection", &self.selection, SELECTION_CAP),
            ("field", &self.field, FIELD_CAP),
        ] {
            let text = text
                .as_deref()
                .map(|t| cut(&lf(t), cap))
                .unwrap_or_default();
            if !text.is_empty() {
                out.insert(key.into(), text.into());
            }
        }
        serde_json::Value::Object(out).to_string()
    }
}

/// Line breaks as the Mac's capture gives them: Windows controls answer \r\n or a lone \r.
fn lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// At most `cap` UTF-16 units of `text`, never splitting a character.
fn cut(text: &str, cap: usize) -> String {
    let mut used = 0;
    text.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= cap
        })
        .collect()
}

/// Draft line breaks as Windows text boxes expect them: \r\n.
fn crlf(text: &str) -> String {
    lf(text).replace('\n', "\r\n")
}

/// The window classes of terminals: the Windows console, Windows Terminal, mintty (Git Bash),
/// ConEmu and PuTTY. Their text area may say it is an editable document.
const TERMINAL_WINDOWS: [&str; 5] = [
    "ConsoleWindowClass",
    "CASCADIA_HOSTING_WINDOW_CLASS",
    "mintty",
    "VirtualConsoleClass",
    "PuTTY",
];

/// The class of xterm.js's hidden input, the terminal inside VS Code and other apps built on web
/// pages: to UI Automation it is an ordinary text box.
const XTERM_INPUT: &str = "xterm-helper-textarea";

/// Why Uuli pressed no key: the person reads a different sentence for each.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Refused {
    NotATextBox,
    Terminal,
}

impl From<Refused> for PasteResult {
    fn from(refused: Refused) -> Self {
        match refused {
            Refused::NotATextBox => PasteResult::NotATextBox,
            Refused::Terminal => PasteResult::Terminal,
        }
    }
}

/// Whether Uuli may press Ctrl+C or Ctrl+V in a window whose class is `window_class` and whose
/// focused control is `control`. Only in a text box the person can type in: UI Automation says
/// it is an Edit or a Document, not read-only and not a password box. Never in a terminal, which
/// reads Ctrl+C as "stop the running program" and runs each pasted line as if Return were
/// pressed (hard rule 4). When UI Automation does not say, no.
fn may_press_keys_in(window_class: &str, control: Option<&uia::Control>) -> Result<(), Refused> {
    let xterm = |c: &uia::Control| c.class.split_whitespace().any(|c| c == XTERM_INPUT);
    if TERMINAL_WINDOWS.contains(&window_class) || control.is_some_and(xterm) {
        return Err(Refused::Terminal);
    }
    match control {
        Some(c)
            if matches!(c.kind, uia::Kind::Edit | uia::Kind::Document)
                && c.read_only == Some(false)
                && !c.secret =>
        {
            Ok(())
        }
        _ => Err(Refused::NotATextBox),
    }
}

/// The window that holds a focused control of another program: its top-level window and its
/// class.
pub(super) struct Host {
    root: usize,
    class: String,
}

/// The `Host` for window `window`.
pub(super) fn host_of(window: usize) -> Host {
    // SAFETY: GetAncestor takes any value; a stale handle answers null.
    let root = unsafe { GetAncestor(window as HWND, GA_ROOT) } as usize;
    Host {
        root,
        class: class_of(window as HWND),
    }
}

/// Whether the focused control, in process `owner`, is in the person's `window` of process
/// `pid`. In the window's own program, as almost always. Or in any other program's window that
/// sits inside the person's window (`host` finds the window holding the control, and is asked
/// only then). Nothing checks which program the person's window belongs to, so this covers an
/// app from the Store (its window inside the ApplicationFrameHost frame Windows shows it in) and
/// an app drawn by WebView2 (its page in a msedgewebview2 child window) alike. A terminal's
/// window inside another never counts.
pub(super) fn in_window(
    owner: u32,
    pid: u32,
    window: usize,
    host: impl FnOnce() -> Option<Host>,
) -> bool {
    owner == pid
        || host().is_some_and(|h| h.root == window && !TERMINAL_WINDOWS.contains(&h.class.as_str()))
}

/// The control did not say what is selected: press Ctrl+C once and read the clipboard, then put
/// the person's clipboard back. Only in a control `may_press_keys_in` allows (the caller checks),
/// only when everything on the clipboard can be put back, so nothing they copied is ever lost,
/// and only once they have let go of the shortcut's keys, so the app sees Ctrl+C and not
/// Ctrl+Alt+C.
fn copy_selection(window: HWND) -> Option<String> {
    if !keys_released() {
        return None;
    }
    let saved = Snapshot::take()?;
    if !saved.complete {
        return None;
    }
    let before = clipboard::sequence();
    // The keys go to whatever is in front: never to a window the person has moved to since.
    // SAFETY: no preconditions.
    if unsafe { GetForegroundWindow() } != window || !press(VK_C) {
        return None;
    }
    // The app copies when it handles the keys; nothing changing within half a second means
    // nothing was selected.
    if !wait_for(Duration::from_millis(500), || {
        clipboard::sequence() != before
    }) {
        return None;
    }
    // Opening waits while the app is still writing its formats.
    let text = clipboard::text();
    saved.restore_unless_changed(clipboard::sequence());
    text
}

/// Puts `text` into the noted window: the draft on the clipboard, that window to the front,
/// Ctrl+V once, then the person's clipboard back. Never presses Return (hard rule 4), and pastes
/// only into a text box (`may_press_keys_in`): checked when the panel opened, and again on the
/// control that gets the keys, since the person may have clicked into, say, an editor's terminal
/// since. It writes the clipboard only when it can put back everything on it: otherwise it
/// answers clipboard-kept and the person's clipboard stays as it was.
fn paste(text: &str) -> PasteResult {
    let _one = PASTING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(target) = *TARGET.lock().unwrap_or_else(|e| e.into_inner()) else {
        return PasteResult::NoApp;
    };
    let window = target.window as HWND;
    // SAFETY: IsWindow takes any value; a closed window's handle may be reused, hence the
    // process check.
    if unsafe { IsWindow(window) } == 0 || process_of(window) != target.pid {
        return PasteResult::NoApp;
    }
    if let Err(refused) = target.keys {
        return refused.into();
    }
    if elevated(target.pid) == Some(true) && own_elevated() == Some(false) {
        return PasteResult::Denied;
    }
    if !keys_released() {
        return PasteResult::Failed;
    }
    let Some(saved) = Snapshot::take() else {
        return PasteResult::Failed;
    };
    if !saved.complete {
        return PasteResult::ClipboardKept;
    }
    let Some(ours) = clipboard::put_text(&crlf(text)) else {
        saved.restore_unless_changed(clipboard::sequence());
        return PasteResult::Failed;
    };
    if !bring_forward(window) {
        saved.restore_unless_changed(ours);
        return PasteResult::Failed;
    }
    // The window gives the focus back to its control a moment after it comes forward.
    let class = class_of(window);
    let mut keys = Err(Refused::NotATextBox);
    wait_for(Duration::from_millis(500), || {
        let control = uia::focused_control(target.pid, target.window);
        keys = may_press_keys_in(&class, control.as_ref());
        keys.is_ok()
    });
    if let Err(refused) = keys {
        saved.restore_unless_changed(ours);
        return refused.into();
    }
    let pressed = press(VK_V);
    // The app reads the clipboard when it handles the keys, and nothing tells Uuli when that
    // was: the Mac waits the same 1.2 seconds.
    std::thread::sleep(Duration::from_millis(1200));
    saved.restore_unless_changed(ours);
    if pressed {
        PasteResult::Pasted
    } else {
        PasteResult::Failed
    }
}

/// Only handles are recorded on the physical shortcut edge. UI Automation
/// runs off the event thread and does not read the contents of the field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Foreground {
    window: usize,
    pid: u32,
    focus: usize,
}

impl Foreground {
    pub(crate) fn current() -> Option<Self> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetGUIThreadInfo, GUITHREADINFO, GUI_INMENUMODE, GUI_INMOVESIZE, GUI_POPUPMENUMODE,
            GUI_SYSTEMMENUMODE,
        };
        let mut gui = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        // SAFETY: thread 0 requests the foreground thread. The buffer is sized above.
        if unsafe { GetGUIThreadInfo(0, &mut gui) } == 0
            || gui.flags & (GUI_INMENUMODE | GUI_INMOVESIZE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE) != 0
            || gui.hwndFocus.is_null()
            || gui.hwndActive.is_null()
            // SAFETY: no preconditions. During activation the calls can disagree.
            || unsafe { GetForegroundWindow() } != gui.hwndActive
        {
            return None;
        }
        let pid = process_of(gui.hwndActive);
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        Some(Self {
            window: gui.hwndActive as usize,
            pid,
            focus: gui.hwndFocus as usize,
        })
    }

    pub(crate) fn editor(self) -> Result<Editor, PasteResult> {
        if Self::current() != Some(self) {
            return Err(PasteResult::NoApp);
        }
        if elevated(self.pid) != Some(false) {
            return Err(PasteResult::Denied);
        }
        let class = class_of(self.window as HWND);
        if class.is_empty() {
            return Err(PasteResult::NotATextBox);
        }
        let (control, runtime_id) =
            uia::focused_editor(self.pid, self.window).ok_or(PasteResult::NotATextBox)?;
        may_press_keys_in(&class, Some(&control))?;
        if Self::current() != Some(self) {
            return Err(PasteResult::NoApp);
        }
        Ok(Editor {
            foreground: self,
            runtime_id,
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Editor {
    foreground: Foreground,
    runtime_id: Vec<i32>,
}

impl Editor {
    /// Dictation never restores or raises a target. If the user has changed
    /// fields, leave the transcript in the HUD for manual copying.
    pub(crate) fn dictate(&self, text: &str, current: impl Fn() -> bool) -> PasteResult {
        let Ok(_one) = PASTING.try_lock() else {
            return PasteResult::Failed;
        };
        if !current() || !keys_released() || self.foreground.editor().as_ref() != Ok(self) {
            return PasteResult::NoApp;
        }
        let since = clipboard::sequence();
        let Some(saved) = Snapshot::take() else {
            return PasteResult::ClipboardKept;
        };
        if !current() || Foreground::current() != Some(self.foreground) {
            return PasteResult::NoApp;
        }
        let Some(ours) = saved.put_dictation(&crlf(text), since) else {
            return PasteResult::ClipboardKept;
        };
        let pressed = self.foreground.editor().as_ref() == Ok(self)
            && current()
            && modifiers_up()
            && clipboard::sequence() == ours
            && Foreground::current() == Some(self.foreground)
            && press(VK_V);
        if pressed {
            std::thread::sleep(Duration::from_millis(1200));
        }
        saved.restore_unless_changed(ours);
        if pressed {
            PasteResult::Pasted
        } else {
            PasteResult::Failed
        }
    }
}

/// Brings `window` to the front, restoring it first when minimised, and waits up to a second for
/// Windows to make it the foreground window.
fn bring_forward(window: HWND) -> bool {
    // SAFETY: `window` is a live window (checked by the caller); the calls take any handle.
    unsafe {
        if IsIconic(window) != 0 {
            ShowWindow(window, SW_RESTORE);
        }
        SetForegroundWindow(window);
    }
    // SAFETY: no preconditions.
    wait_for(
        Duration::from_secs(1),
        || unsafe { GetForegroundWindow() } == window,
    )
}

/// Ctrl and `key`, down then up: the only keys the panel ever presses.
fn chord(key: VIRTUAL_KEY) -> [(VIRTUAL_KEY, bool); 4] {
    [
        (VK_CONTROL, false),
        (key, false),
        (key, true),
        (VK_CONTROL, true),
    ]
}

/// Presses Ctrl+`key` once. False when Windows did not take every event; any key it took is let
/// go, so Ctrl is never left held.
fn press(key: VIRTUAL_KEY) -> bool {
    let inputs = |keys: &[(VIRTUAL_KEY, bool)]| -> Vec<INPUT> {
        keys.iter()
            .map(|&(vk, up)| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        // SAFETY: no preconditions.
                        wScan: unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } as u16,
                        dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
            .collect()
    };
    let send = |events: &[INPUT]| -> usize {
        // SAFETY: `events` holds that many INPUT structures of the size passed.
        unsafe {
            SendInput(
                events.len() as u32,
                events.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            ) as usize
        }
    };
    let keys = chord(key);
    let events = inputs(&keys);
    let sent = send(&events);
    if sent < events.len() {
        let ups: Vec<_> = keys.iter().map(|&(vk, _)| (vk, true)).collect();
        send(&inputs(&ups));
        return false;
    }
    true
}

/// Waits up to a second for the person to let go of Shift, Ctrl, Alt and the Windows keys.
fn keys_released() -> bool {
    wait_for(Duration::from_secs(1), modifiers_up)
}

fn modifiers_up() -> bool {
    [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN]
        .iter()
        // SAFETY: no preconditions; the high bit is set while the key is down.
        .all(|&vk| unsafe { GetAsyncKeyState(i32::from(vk)) } >= 0)
}

/// Checks `done` every 10 ms until it holds or `limit` passes.
fn wait_for(limit: Duration, mut done: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    loop {
        if done() {
            return true;
        }
        if start.elapsed() >= limit {
            return false;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub(crate) fn process_of(window: HWND) -> u32 {
    if window.is_null() {
        return 0;
    }
    let mut pid = 0u32;
    // SAFETY: `pid` outlives the call; a stale handle answers 0.
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn class_of(window: HWND) -> String {
    let mut name = [0u16; 256];
    // SAFETY: the buffer's length is passed, and the call writes at most that many units.
    let len = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) };
    String::from_utf16_lossy(&name[..usize::try_from(len).unwrap_or(0)])
}

/// The full path of the program a process runs, when Windows lets the shell see it.
pub(crate) fn program(pid: u32) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let process = Process::open(pid)?;
    let mut path = [0u16; 1024];
    let mut len = path.len() as u32;
    // SAFETY: `len` holds the buffer's length on the way in and the units written on the way out.
    let ok = unsafe {
        QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut len)
    };
    (ok != 0).then(|| std::ffi::OsString::from_wide(&path[..len as usize]).into())
}

/// Whether process `pid` runs as administrator. None when Windows does not say.
pub(crate) fn elevated(pid: u32) -> Option<bool> {
    token_elevated(Process::open(pid)?.0)
}

fn own_elevated() -> Option<bool> {
    // SAFETY: no preconditions; the pseudo handle needs no closing.
    token_elevated(unsafe { GetCurrentProcess() })
}

fn token_elevated(process: HANDLE) -> Option<bool> {
    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: `token` outlives the call and is closed below when opened.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut len = 0u32;
    // SAFETY: the buffer is a TOKEN_ELEVATION of the size passed.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        )
    };
    // SAFETY: opened above, closed once.
    unsafe { CloseHandle(token) };
    (ok != 0).then_some(elevation.TokenIsElevated != 0)
}

/// A process handle for reading its name and token, closed when dropped.
struct Process(HANDLE);

impl Process {
    fn open(pid: u32) -> Option<Process> {
        // SAFETY: no memory-safety preconditions; a null result is checked.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) };
        (!handle.is_null()).then_some(Process(handle))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: opened in `Process::open`, closed once.
        unsafe { CloseHandle(self.0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dictation_must_match_the_control_not_just_the_app_window() {
        let frame = Foreground {
            window: 4,
            pid: 42,
            focus: 5,
        };
        let editor = Editor {
            foreground: frame,
            runtime_id: vec![1, 2],
        };
        assert_ne!(
            editor,
            Editor {
                foreground: frame,
                runtime_id: vec![1, 3]
            }
        );
        assert_ne!(
            editor,
            Editor {
                foreground: Foreground { focus: 6, ..frame },
                runtime_id: vec![1, 2]
            }
        );
        assert_eq!(editor.dictate("Example", || false), PasteResult::NoApp);
    }

    #[test]
    fn the_context_names_the_program_and_keeps_the_title_whole() {
        let front = Front {
            program: Some(Path::new(r"C:\Program Files\Editor\notepad.exe")),
            window: r#"a "quoted" \ title"#,
            selection: Some("line one\r\nline two\rthree".into()),
            field: Some("typed so far".into()),
        };
        let got: serde_json::Value = serde_json::from_str(&front.to_json()).expect("valid JSON");
        assert_eq!(
            got,
            serde_json::json!({
                "app": "notepad",
                "bundle": "notepad.exe",
                "window": r#"a "quoted" \ title"#,
                "selection": "line one\nline two\nthree",
                "field": "typed so far"
            })
        );
    }

    #[test]
    fn the_context_is_empty_when_nothing_is_known() {
        let front = Front {
            program: None,
            window: "",
            selection: Some(String::new()),
            field: None,
        };
        assert_eq!(front.to_json(), "{}");
    }

    #[test]
    fn the_selection_is_cut_at_6000_units_and_the_field_at_2000_as_on_the_mac() {
        let front = Front {
            program: None,
            window: "",
            selection: Some("s".repeat(7000)),
            field: Some("f".repeat(3000)),
        };
        let got: serde_json::Value = serde_json::from_str(&front.to_json()).expect("valid JSON");
        assert_eq!(got["selection"].as_str().map(str::len), Some(6000));
        assert_eq!(got["field"].as_str().map(str::len), Some(2000));
    }

    #[test]
    fn cutting_never_splits_a_character_in_two() {
        // Each emoji is two UTF-16 units.
        assert_eq!(cut("ab\u{1F600}c", 3), "ab");
        assert_eq!(cut("ab\u{1F600}c", 4), "ab\u{1F600}");
        assert_eq!(cut("abc", 10), "abc");
    }

    #[test]
    fn a_draft_goes_on_the_clipboard_with_windows_line_breaks() {
        assert_eq!(crlf("one\ntwo\r\nthree"), "one\r\ntwo\r\nthree");
    }

    #[test]
    fn the_panel_presses_only_ctrl_and_one_letter_and_lets_go_of_both() {
        for key in [VK_C, VK_V] {
            assert_eq!(
                chord(key),
                [
                    (VK_CONTROL, false),
                    (key, false),
                    (key, true),
                    (VK_CONTROL, true)
                ]
            );
        }
    }

    /// A text box the person can type in, as UI Automation describes Notepad's.
    fn text_box() -> uia::Control {
        uia::Control {
            secret: false,
            kind: uia::Kind::Edit,
            read_only: Some(false),
            class: "Edit".into(),
        }
    }

    #[test]
    fn keys_are_pressed_in_a_text_box_or_a_document_the_person_can_type_in() {
        assert_eq!(may_press_keys_in("Notepad", Some(&text_box())), Ok(()));
        let page = uia::Control {
            kind: uia::Kind::Document,
            class: "RichEditD2DPT".into(),
            ..text_box()
        };
        assert_eq!(may_press_keys_in("Notepad", Some(&page)), Ok(()));
    }

    #[test]
    fn keys_are_never_pressed_in_a_control_that_is_not_text_or_cannot_be_typed_in() {
        let other = uia::Control {
            kind: uia::Kind::Other,
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Notepad", Some(&other)),
            Err(Refused::NotATextBox),
            "not a text box"
        );
        let read_only = uia::Control {
            read_only: Some(true),
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Notepad", Some(&read_only)),
            Err(Refused::NotATextBox),
            "read-only"
        );
        let password = uia::Control {
            secret: true,
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Notepad", Some(&password)),
            Err(Refused::NotATextBox),
            "password box"
        );
    }

    #[test]
    fn when_ui_automation_does_not_say_no_key_is_pressed() {
        assert_eq!(
            may_press_keys_in("Notepad", None),
            Err(Refused::NotATextBox),
            "no focused control"
        );
        let unsure = uia::Control {
            read_only: None,
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Notepad", Some(&unsure)),
            Err(Refused::NotATextBox),
            "read-only unknown"
        );
    }

    #[test]
    fn keys_are_never_pressed_in_a_terminal_even_where_it_looks_like_a_text_box() {
        for class in TERMINAL_WINDOWS {
            assert_eq!(
                may_press_keys_in(class, Some(&text_box())),
                Err(Refused::Terminal),
                "{class}"
            );
            assert_eq!(
                may_press_keys_in(class, None),
                Err(Refused::Terminal),
                "{class}"
            );
        }
        assert_eq!(
            TERMINAL_WINDOWS,
            [
                "ConsoleWindowClass",
                "CASCADIA_HOSTING_WINDOW_CLASS",
                "mintty",
                "VirtualConsoleClass",
                "PuTTY"
            ]
        );
        // VS Code's terminal, in the same window as its editor.
        let xterm = uia::Control {
            class: "xterm-helper-textarea".into(),
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Chrome_WidgetWin_1", Some(&xterm)),
            Err(Refused::Terminal)
        );
        let xterm_among_others = uia::Control {
            class: "focus xterm-helper-textarea".into(),
            ..text_box()
        };
        assert_eq!(
            may_press_keys_in("Chrome_WidgetWin_1", Some(&xterm_among_others)),
            Err(Refused::Terminal)
        );
    }

    #[test]
    fn a_control_in_the_windows_own_program_counts_without_looking_further() {
        assert!(in_window(7, 7, 0x100, || panic!("no window is looked up")));
    }

    #[test]
    fn a_control_of_another_program_counts_only_inside_the_persons_window() {
        let host = |root: usize, class: &str| {
            let class = class.to_string();
            move || Some(Host { root, class })
        };
        // Any other program's window inside the one the person called Uuli from counts: a Store
        // app's window in its frame here, and a WebView2 app's page window the same way.
        assert!(in_window(
            7,
            8,
            0x100,
            host(0x100, "Windows.UI.Core.CoreWindow")
        ));
        assert!(
            !in_window(7, 8, 0x100, host(0x200, "Windows.UI.Core.CoreWindow")),
            "another window"
        );
        assert!(!in_window(7, 8, 0x100, || None), "no window holds it");
        for class in TERMINAL_WINDOWS {
            assert!(!in_window(7, 8, 0x100, host(0x100, class)), "{class}");
        }
    }

    #[test]
    fn a_refusal_answers_its_own_cause_so_only_a_terminal_reads_terminal() {
        assert_eq!(PasteResult::from(Refused::Terminal), PasteResult::Terminal);
        assert_eq!(
            PasteResult::from(Refused::NotATextBox),
            PasteResult::NotATextBox
        );
    }

    #[test]
    fn paste_results_use_the_platform_names() {
        let names: Vec<_> = [
            PasteResult::Pasted,
            PasteResult::NoApp,
            PasteResult::Denied,
            PasteResult::NotATextBox,
            PasteResult::Terminal,
            PasteResult::ClipboardKept,
            PasteResult::Failed,
        ]
        .iter()
        .map(PasteResult::as_str)
        .collect();
        assert_eq!(
            names,
            [
                "pasted",
                "no-app",
                "denied",
                "not-a-text-box",
                "terminal",
                "clipboard-kept",
                "failed"
            ]
        );
    }
}

/// One live run of capture and paste against a window the test makes itself (a WPF text box,
/// which exposes its selection through UI Automation), never one of the person's own. It takes the focus for a few seconds, so it runs only
/// when asked for by name with `--ignored live_`.
#[cfg(test)]
mod live {
    use super::*;
    use std::process::{Child, Command};
    use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, FindWindowW, IsWindowVisible, WS_OVERLAPPEDWINDOW,
        WS_VISIBLE,
    };

    const TITLE: &str = "Uuli panel test box";

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// Puts the person's clipboard back and closes the test box, however the test ends.
    struct Cleanup(Snapshot, Child);

    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = self.1.kill();
            self.0.restore_unless_changed(clipboard::sequence());
        }
    }

    /// A test has no hotkey to give it the foreground, as the shell has; it joins the input of
    /// the window in front for one call instead.
    fn take_front(window: HWND) -> bool {
        // SAFETY: plain calls on handles the system gave; the threads are detached again.
        unsafe {
            let front_thread =
                GetWindowThreadProcessId(GetForegroundWindow(), std::ptr::null_mut());
            let me = GetCurrentThreadId();
            AttachThreadInput(me, front_thread, 1);
            SetForegroundWindow(window);
            AttachThreadInput(me, front_thread, 0);
        }
        wait_for(
            Duration::from_secs(2),
            || unsafe { GetForegroundWindow() } == window,
        )
    }

    #[test]
    #[ignore = "live: writes the clipboard, then puts the person's back"]
    fn live_the_clipboard_takes_a_draft_and_gets_its_contents_back() {
        let owners = Snapshot::take().expect("the clipboard opens");
        let before = "uuli test: the clipboard before";
        clipboard::put_text(before).expect("the text goes on the clipboard");
        assert_eq!(clipboard::text().as_deref(), Some(before));
        let saved = Snapshot::take().expect("the clipboard opens");
        assert!(saved.complete);
        let ours = clipboard::put_text("Hi Sam\r\nsecond line").expect("the draft goes on");
        assert_eq!(clipboard::text().as_deref(), Some("Hi Sam\r\nsecond line"));
        saved.restore_unless_changed(ours);
        assert_eq!(clipboard::text().as_deref(), Some(before));
        // Something written since: the restore leaves it.
        let stale = clipboard::sequence();
        clipboard::put_text("copied since").expect("the text goes on");
        saved.restore_unless_changed(stale);
        assert_eq!(clipboard::text().as_deref(), Some("copied since"));
        owners.restore_unless_changed(clipboard::sequence());
    }

    /// Windows gives the foreground only to the program in front, so run this from the terminal
    /// you are typing in. Started in the background it stops at "the test box came to the
    /// front", having pressed nothing.
    #[test]
    #[ignore = "live: opens a test window and takes the focus for a few seconds"]
    fn live_capture_reads_the_selection_and_paste_puts_the_draft_back_in_that_window() {
        let owners = Snapshot::take().expect("the clipboard opens");
        let sentinel = "uuli test: the clipboard before";
        let script = format!(
            "Add-Type -AssemblyName PresentationFramework; $w = New-Object System.Windows.Window; \
             $w.Title = '{TITLE}'; $w.Width = 420; $w.Height = 200; \
             $t = New-Object System.Windows.Controls.TextBox; $t.AcceptsReturn = $true; \
             $t.Text = 'hello world'; $w.Content = $t; \
             $w.Add_ContentRendered({{ $t.Focus(); $t.Select(6, 5) }}); $w.ShowDialog() | Out-Null"
        );
        let root = std::env::var("SystemRoot").expect("SystemRoot is set");
        let powershell = format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe");
        let child = Command::new(powershell)
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .spawn()
            .expect("PowerShell starts");
        let _cleanup = Cleanup(owners, child);
        clipboard::put_text(sentinel).expect("the sentinel goes on the clipboard");

        let title = wide(TITLE);
        let mut target: HWND = std::ptr::null_mut();
        assert!(
            wait_for(Duration::from_secs(20), || {
                // SAFETY: a NUL-terminated title.
                target = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
                // SAFETY: IsWindowVisible takes any handle.
                !target.is_null() && unsafe { IsWindowVisible(target) } != 0
            }),
            "the test box opened"
        );
        let pid = process_of(target);
        assert!(take_front(target), "the test box came to the front");
        std::thread::sleep(Duration::from_millis(300));

        // Capture through UI Automation.
        let focus = uia::focused(pid, target as usize, SELECTION_CAP as i32, FIELD_CAP as i32)
            .expect("focus");
        assert_eq!(
            may_press_keys_in(&class_of(target), Some(&focus.control)),
            Ok(())
        );
        assert_eq!(focus.selection.as_deref(), Some("world"));
        assert_eq!(focus.field.as_deref(), Some("hello world"));

        let foreground = Foreground::current().expect("the WPF box");
        assert_eq!(foreground.window, target as usize);
        let editor = foreground.editor().expect("the focused text box");
        assert_eq!(foreground.editor(), Ok(editor));

        // Capture through Ctrl+C, and the clipboard put back.
        assert_eq!(copy_selection(target).as_deref(), Some("world"));
        assert_eq!(clipboard::text().as_deref(), Some(sentinel));

        // Paste from a window of this process in front, as the panel is at the click.
        *TARGET.lock().unwrap() = Some(Target {
            window: target as usize,
            pid,
            keys: Ok(()),
        });
        let class = wide("STATIC");
        let name = wide("Uuli panel stand-in");
        // SAFETY: NUL-terminated names; a top-level window with no parent, menu or data.
        let panel = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                name.as_ptr(),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                80,
                80,
                300,
                120,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!panel.is_null());
        assert!(take_front(panel), "the stand-in panel came to the front");
        let result = paste("Hi Sam\nsecond line");
        // SAFETY: created above on this thread.
        unsafe { DestroyWindow(panel) };
        assert_eq!(result, PasteResult::Pasted);
        let after = uia::focused(pid, target as usize, SELECTION_CAP as i32, FIELD_CAP as i32)
            .expect("focus");
        assert_eq!(
            after.field.as_deref().map(lf).as_deref(),
            Some("hello Hi Sam\nsecond line")
        );
        assert_eq!(clipboard::text().as_deref(), Some(sentinel));

        let editor = foreground.editor().expect("the original text box");
        assert_eq!(
            editor.dictate(" from a voice test", || true),
            PasteResult::Pasted
        );
        let after = uia::focused(pid, target as usize, 64, 128).expect("focus");
        assert!(after
            .field
            .as_deref()
            .unwrap()
            .ends_with(" from a voice test"));
        assert_eq!(clipboard::text().as_deref(), Some(sentinel));
    }
}
