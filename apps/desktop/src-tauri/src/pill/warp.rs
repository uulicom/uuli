// Only a physical dictation hold over Warp can create a target. No terminal
// identifier, process, window or key code comes from the web page.
use super::native::Front;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::time::{Duration, Instant};

extern "C" {
    fn uuli_warp_capture(pid: i32) -> *mut c_void;
    fn uuli_warp_release(handle: *mut c_void);
    fn uuli_warp_insert(handle: *mut c_void, units: *const u16, length: usize) -> bool;
}

pub(super) struct Target(NonNull<c_void>);

// SAFETY: The immutable AX snapshot is retained until Drop. The press mutex
// transfers ownership from the shortcut callback to one command.
unsafe impl Send for Target {}

impl Target {
    pub fn capture(mode: &str, front: &Front) -> Option<Self> {
        if mode != "dictation" || front.bundle != "dev.warp.Warp-Stable" {
            return None;
        }
        // SAFETY: the native side validates the PID and returns a retained object or null.
        NonNull::new(unsafe { uuli_warp_capture(front.pid) }).map(Self)
    }

    pub fn insert(self, text: &str) -> bool {
        let Some(units) = single_line(text) else {
            return false;
        };
        // SAFETY: the event copies the UTF-16 units during this call. The
        // snapshot is still owned by self and released immediately afterwards.
        unsafe { uuli_warp_insert(self.0.as_ptr(), units.as_ptr(), units.len()) }
    }
}

impl Drop for Target {
    fn drop(&mut self) {
        // SAFETY: each successful capture has exactly one owner.
        unsafe { uuli_warp_release(self.0.as_ptr()) };
    }
}

// Never allow a newline, escape sequence, function key or control code to
// arrive at a shell. Preserve the original transcript in the pill.
fn single_line(text: &str) -> Option<Vec<u16>> {
    if text.trim().is_empty()
        || text.len() > 16384
        || text.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{f700}'..='\u{f8ff}')
        })
    {
        return None;
    }
    Some(text.encode_utf16().collect())
}

pub(super) struct Delivery<T> {
    target: Option<T>,
    ready: Option<(Instant, u32)>,
}

impl<T> Default for Delivery<T> {
    fn default() -> Self {
        Self::new()
    }
}

impl<T> Delivery<T> {
    pub const fn new() -> Self {
        Self {
            target: None,
            ready: None,
        }
    }

    pub fn begin(&mut self, target: Option<T>) {
        self.target = target;
        self.ready = None;
    }

    pub fn recorded(&mut self, keys: u32) {
        if self.ready.is_none() {
            self.ready = Some((Instant::now(), keys));
        }
    }

    pub fn take(&mut self, keys: u32) -> Option<T> {
        let (ready, at_release) = self.ready.take()?;
        self.target
            .take()
            .filter(|_| keys == at_release && ready.elapsed() < Duration::from_secs(30))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_single_line_text_reaches_the_terminal() {
        for text in [
            "",
            "  ",
            "a\rb",
            "a\n",
            "a\tb",
            "a\x1b[2J",
            "a\x03",
            "a\u{0085}",
            "a\u{2028}",
            "a\u{2029}",
            "a\u{f700}",
        ] {
            assert!(single_line(text).is_none());
        }
        let text = "A sentence with café and 🧑‍💻.";
        assert_eq!(
            String::from_utf16(&single_line(text).unwrap()).unwrap(),
            text
        );
    }

    #[test]
    fn a_recording_can_deliver_once_and_expires_on_cancel_new_press_or_timeout() {
        let mut pending = Delivery::new();
        pending.begin(Some(1));
        assert_eq!(pending.take(5), None);
        pending.recorded(5);
        assert_eq!(pending.take(5), Some(1));
        assert_eq!(pending.take(5), None);
        pending.begin(Some(2));
        pending.recorded(5);
        pending.begin(None);
        assert_eq!(pending.take(5), None);
        pending.begin(Some(3));
        pending.recorded(5);
        pending.begin(Some(4));
        assert_eq!(pending.take(5), None);
        pending.recorded(5);
        assert_eq!(pending.take(6), None, "typing while Whisper worked");
        pending.begin(Some(5));
        pending.ready = Some((Instant::now() - Duration::from_secs(31), 5));
        assert_eq!(pending.take(5), None);
    }
}
