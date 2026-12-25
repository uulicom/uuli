//! What the focused control in the person's window says through UI Automation: what kind of
//! control it is, whether it is a password box, the text selected in it and the text it holds.
//! The Windows counterpart of the Mac's AXSelectedText and AXValue.

use windows::core::Interface;
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;

use super::win32::{host_of, in_window};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Ole::{
    SafeArrayDestroy, SafeArrayGetDim, SafeArrayGetElement, SafeArrayGetElemsize,
    SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayGetVartype,
};
use windows::Win32::System::Variant::{VariantClear, VT_BOOL, VT_I4};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern,
    IUIAutomationValuePattern, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
    UIA_IsReadOnlyAttributeId, UIA_TextPatternId, UIA_ValuePatternId, UIA_PATTERN_ID,
};

/// How long one call into the other program may take, so a hung program never holds the panel.
const TIMEOUT_MS: u32 = 1000;

/// How far up from the focused control the window that holds it is looked for.
const HOST_DEPTH: usize = 32;

/// The kinds of control UI Automation names that matter to the panel: the two that hold text a
/// person types (a text box, and a document such as a word processor's page), and every other.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Edit,
    Document,
    Other,
}

/// What UI Automation says about the focused control, to decide whether Uuli may press a key in
/// it (`win32::may_press_keys_in`).
pub struct Control {
    /// A password box: nothing is read from it, and no key is pressed in it. True as well when
    /// the control does not say.
    pub secret: bool,
    pub kind: Kind,
    /// Whether the person cannot type in it. None when the control does not say.
    pub read_only: Option<bool>,
    /// The control's class name. In a web page or an Electron app this is the element's HTML
    /// class, such as `xterm-helper-textarea`, the input of a terminal drawn by xterm.js.
    pub class: String,
}

pub struct Focus {
    pub control: Control,
    /// The selected text, when the control exposes its selection: empty when nothing is
    /// selected. None when the control does not say, so the caller may copy instead.
    pub selection: Option<String>,
    /// The text in the control, what the person has typed so far.
    pub field: Option<String>,
}

/// Reads the focused control and its text, when it is in the person's `window`, of process `pid`
/// (`win32::in_window`). Each text is cut at its cap in UTF-16 units, as the Mac's capture slices
/// its strings.
pub fn focused(pid: u32, window: usize, selection_cap: i32, field_cap: i32) -> Option<Focus> {
    with_focused(pid, window, |element| {
        read(element, selection_cap, field_cap)
    })
}

/// What the focused control is, when it is in the person's `window`, of process `pid`, without
/// reading its text.
pub fn focused_control(pid: u32, window: usize) -> Option<Control> {
    with_focused(pid, window, |element| {
        let value = pattern(element, UIA_ValuePatternId);
        let text = pattern(element, UIA_TextPatternId);
        Some(control(element, value.as_ref(), text.as_ref()))
    })
}

/// Identify a specific edit control without reading its value, selection or name.
/// Multiple fields inside a browser can share the same foreground window and HWND.
pub fn focused_editor(pid: u32, window: usize) -> Option<(Control, Vec<i32>)> {
    with_focused(pid, window, |element| {
        let value = pattern(element, UIA_ValuePatternId);
        let text = pattern(element, UIA_TextPatternId);
        let kind = control(element, value.as_ref(), text.as_ref());
        // SAFETY: the element is live. The caller owns this returned array of runtime IDs.
        let ids = unsafe { element.GetRuntimeId() }.ok()?;
        if ids.is_null() {
            return None;
        }
        // SAFETY: require one short array of 32-bit integers before copying each into an i32.
        let result = (|| unsafe {
            if SafeArrayGetDim(ids) != 1
                || SafeArrayGetElemsize(ids) != 4
                || SafeArrayGetVartype(ids).ok()? != VT_I4
            {
                return None;
            }
            let first = SafeArrayGetLBound(ids, 1).ok()?;
            let last = SafeArrayGetUBound(ids, 1).ok()?;
            if !(0..128).contains(&last.checked_sub(first)?) {
                return None;
            }
            (first..=last)
                .map(|index| {
                    let mut part = 0i32;
                    SafeArrayGetElement(ids, &index, std::ptr::addr_of_mut!(part).cast()).ok()?;
                    Some(part)
                })
                .collect::<Option<Vec<_>>>()
        })();
        // SAFETY: release once on both validation failure and success.
        unsafe {
            let _ = SafeArrayDestroy(ids);
        }
        Some((kind, result?))
    })
}

/// Runs `look` on the focused element, when it is in the person's window, with COM set up around
/// it on this thread.
fn with_focused<T>(
    pid: u32,
    window: usize,
    look: impl FnOnce(&IUIAutomationElement) -> Option<T>,
) -> Option<T> {
    // SAFETY: no preconditions. The capture and the paste run on threads of their own.
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if com.is_err() && com != RPC_E_CHANGED_MODE {
        return None;
    }
    let seen = element(pid, window).and_then(|e| look(&e));
    if com.is_ok() {
        // SAFETY: matches the successful CoInitializeEx above; every interface `element` and
        // `look` held is dropped by now.
        unsafe { CoUninitialize() };
    }
    seen
}

fn element(pid: u32, window: usize) -> Option<IUIAutomationElement> {
    // SAFETY: COM is initialised on this thread (`with_focused`).
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.ok()?;
    if let Ok(timed) = automation.cast::<IUIAutomation2>() {
        // SAFETY: plain setters on a live interface. Failing leaves the system's defaults.
        unsafe {
            let _ = timed.SetConnectionTimeout(TIMEOUT_MS);
            let _ = timed.SetTransactionTimeout(TIMEOUT_MS);
        }
    }
    // SAFETY: calls on live interfaces the previous call returned.
    let element = unsafe { automation.GetFocusedElement() }.ok()?;
    let owner = u32::try_from(unsafe { element.CurrentProcessId() }.ok()?).ok()?;
    let host = || host_window(&automation, &element).map(host_of);
    in_window(owner, pid, window, host).then_some(element)
}

/// The window that holds `element`: its own, or the nearest one above it. A control drawn inside
/// a window, as in an app from the Store or a page in WebView2, has no window of its own.
fn host_window(automation: &IUIAutomation, element: &IUIAutomationElement) -> Option<usize> {
    // SAFETY: calls on live interfaces; each parent is a live element the walker returned.
    let walker = unsafe { automation.RawViewWalker() }.ok()?;
    let mut at = element.clone();
    for _ in 0..HOST_DEPTH {
        let handle = unsafe { at.CurrentNativeWindowHandle() }.ok()?;
        if !handle.0.is_null() {
            return Some(handle.0 as usize);
        }
        at = unsafe { walker.GetParentElement(&at) }.ok()?;
    }
    None
}

fn pattern<T: Interface>(element: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> {
    // SAFETY: a call on a live interface.
    unsafe { element.GetCurrentPatternAs(id) }.ok()
}

fn control(
    element: &IUIAutomationElement,
    value: Option<&IUIAutomationValuePattern>,
    text: Option<&IUIAutomationTextPattern>,
) -> Control {
    // SAFETY: every call below is on a live interface.
    let secret = unsafe { element.CurrentIsPassword() }.map_or(true, |b| b.as_bool());
    let kind = match unsafe { element.CurrentControlType() } {
        Ok(t) if t == UIA_EditControlTypeId => Kind::Edit,
        Ok(t) if t == UIA_DocumentControlTypeId => Kind::Document,
        _ => Kind::Other,
    };
    let class =
        unsafe { element.CurrentClassName() }.map_or_else(|_| String::new(), |b| b.to_string());
    // A text box answers through its value; a document often has no value, and answers through
    // its text instead.
    let read_only = value
        .and_then(|v| unsafe { v.CurrentIsReadOnly() }.ok())
        .map(|b| b.as_bool())
        .or_else(|| text.and_then(text_read_only));
    Control {
        secret,
        kind,
        read_only,
        class,
    }
}

/// Whether the whole text of a control is read-only. None when the control does not say, or
/// when part of it is and part is not.
fn text_read_only(text: &IUIAutomationTextPattern) -> Option<bool> {
    // SAFETY: calls on live interfaces.
    let range = unsafe { text.DocumentRange() }.ok()?;
    let mut answer = unsafe { range.GetAttributeValue(UIA_IsReadOnlyAttributeId) }.ok()?;
    // SAFETY: `vt` says which member of the union holds the value; a mixed or unsupported answer
    // is an object, never read as a flag, and released by VariantClear.
    unsafe {
        let inner = &answer.Anonymous.Anonymous;
        let read_only = (inner.vt == VT_BOOL).then(|| inner.Anonymous.boolVal.0 != 0);
        let _ = VariantClear(&mut answer);
        read_only
    }
}

fn read(element: &IUIAutomationElement, selection_cap: i32, field_cap: i32) -> Option<Focus> {
    let value: Option<IUIAutomationValuePattern> = pattern(element, UIA_ValuePatternId);
    let text: Option<IUIAutomationTextPattern> = pattern(element, UIA_TextPatternId);
    let control = control(element, value.as_ref(), text.as_ref());
    if control.secret {
        return Some(Focus {
            control,
            selection: None,
            field: None,
        });
    }
    let selection = text.as_ref().map(|t| selected(t, selection_cap));
    // SAFETY: calls on live interfaces.
    let field = value
        .and_then(|v| unsafe { v.CurrentValue() }.ok())
        .map(|b| b.to_string())
        .or_else(|| {
            let range = unsafe { text?.DocumentRange() }.ok()?;
            unsafe { range.GetText(field_cap) }
                .ok()
                .map(|b| b.to_string())
        });
    Some(Focus {
        control,
        selection,
        field,
    })
}

/// Every selected range's text, one per line; empty when nothing is selected.
fn selected(text: &IUIAutomationTextPattern, cap: i32) -> String {
    // SAFETY: calls on live interfaces; each index is below the array's length.
    let Ok(ranges) = (unsafe { text.GetSelection() }) else {
        return String::new();
    };
    let count = unsafe { ranges.Length() }.unwrap_or(0);
    (0..count)
        .filter_map(|i| unsafe { ranges.GetElement(i) }.ok())
        .filter_map(|r| unsafe { r.GetText(cap) }.ok().map(|b| b.to_string()))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}
