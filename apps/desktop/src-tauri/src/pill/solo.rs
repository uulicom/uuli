//! A modifier has no key code for the global shortcut plugin. Sample only modifier
//! flags and event counts on the existing HUD tick, never the text of a key.
use super::{audio, native, tell, voice_edge, AppHandle, Modifiers, PILL};
use std::time::{Duration, Instant};

pub(super) fn modifier(name: &str) -> Option<Modifiers> {
    Some(match name {
        "Command" => Modifiers::SUPER,
        "Control" => Modifiers::CONTROL,
        "Alt" => Modifiers::ALT,
        "Shift" => Modifiers::SHIFT,
        _ => return None,
    })
}

#[derive(Clone, Copy, Default)]
struct Sample {
    flags: u64,
    changes: u32,
    keys: u32,
    clicks: u32,
}

impl Sample {
    fn single(self) -> Option<Modifiers> {
        // Core Graphics device-independent flags, excluding Caps Lock.
        match (self.flags >> 16) & 0xfe {
            2 => Some(Modifiers::SHIFT),
            4 => Some(Modifiers::CONTROL),
            8 => Some(Modifiers::ALT),
            16 => Some(Modifiers::SUPER),
            _ => None,
        }
    }
    fn up(self) -> bool {
        self.flags & 0xfe0000 == 0
    }
}

#[derive(Default)]
pub(super) struct Watch {
    last: Option<Sample>,
    pending: Option<Instant>,
    active: Option<(&'static str, u32)>,
}

#[derive(Debug, PartialEq)]
enum Edge {
    Begin(Modifiers),
    End(&'static str, u32, bool),
}

impl Watch {
    fn sample(&mut self, now: Instant, input: Sample, blocked: bool) -> Option<Edge> {
        let old = self.last.replace(input)?;
        let changes = input.changes.wrapping_sub(old.changes);
        let interrupted = blocked || input.keys != old.keys || changes > 1;
        if let Some((mode, id)) = self.active {
            if !interrupted && changes == 0 && input.single() == old.single() {
                return None;
            }
            self.active = None;
            return Some(Edge::End(mode, id, interrupted || !input.up()));
        }
        if interrupted || input.clicks != old.clicks || input.single().is_none() {
            self.pending = None;
        } else if old.up() && changes == 1 {
            self.pending = Some(now);
        } else if changes != 0 || old.single() != input.single() {
            self.pending = None;
        } else if now.duration_since(self.pending?) >= Duration::from_millis(200) {
            self.pending = None;
            return input.single().map(Edge::Begin);
        }
        None
    }
}

pub(super) fn poll(app: &AppHandle) {
    let mut guard = super::state();
    let Some(s) = guard.as_mut() else { return };
    let [voice, dictation, cancel] =
        [&s.voice, &s.dictation, &s.cancel].map(|binding| binding.as_deref().and_then(modifier));
    if voice.is_none() && dictation.is_none() && cancel.is_none() && s.solo.active.is_none() {
        s.solo = Watch::default();
        return;
    }
    let (flags, changes) = native::modifier_state();
    let input = Sample {
        flags,
        changes,
        keys: native::key_presses(),
        clicks: native::presses(),
    };
    let Some(edge) = s.solo.sample(Instant::now(), input, super::capturing()) else {
        return;
    };
    // Do not hold State while entering audio. Microphone startup locks in the other order.
    match edge {
        Edge::Begin(key) if cancel == Some(key) => {
            let Some(watch) = s.escape.as_ref().map(|e| e.watch) else {
                return;
            };
            drop(guard);
            if let Some(id) = watch.hold {
                audio::cancel(id);
            }
            tell(app, PILL, &format!("cancel({})", watch.ticket));
        }
        Edge::Begin(key) => {
            let mode = if voice == Some(key) {
                "agent"
            } else if dictation == Some(key) {
                "dictation"
            } else {
                return;
            };
            drop(guard);
            if let Some(id) = voice_edge(app, mode, true) {
                if let Some(s) = super::state().as_mut() {
                    s.solo.active = Some((mode, id));
                }
            }
        }
        Edge::End(mode, id, interrupt) => {
            drop(guard);
            if interrupt {
                audio::cancel(id);
                tell(app, PILL, &format!("interruptHold?.({id})"));
            }
            voice_edge(app, mode, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hold_one_modifier_then_release_once() {
        for (flag, name) in [(2, "Shift"), (4, "Control"), (8, "Alt"), (16, "Command")] {
            let mut w = Watch::default();
            let start = Instant::now();
            let down = Sample {
                flags: flag << 16,
                changes: 1,
                ..Sample::default()
            };
            let up = Sample {
                changes: 2,
                ..Sample::default()
            };
            assert_eq!(w.sample(start, Sample::default(), false), None);
            assert_eq!(w.sample(start, down, false), None);
            assert_eq!(
                w.sample(start + Duration::from_millis(120), down, false),
                None
            );
            assert_eq!(
                w.sample(start + Duration::from_millis(240), down, false),
                Some(Edge::Begin(modifier(name).unwrap()))
            );
            w.active = Some(("agent", 42));
            assert_eq!(
                w.sample(start, up, false),
                Some(Edge::End("agent", 42, false))
            );
            assert_eq!(w.sample(start, up, false), None);
        }
    }
    #[test]
    fn chords_and_recorder_cannot_submit_a_modifier_hold() {
        let start = Instant::now();
        let later = start + Duration::from_secs(1);
        let down = Sample {
            flags: 1 << 20,
            changes: 1,
            ..Sample::default()
        };
        let chord = Sample { keys: 1, ..down };
        for (other, blocked) in [
            (chord, false),
            (down, true),
            (Sample { changes: 3, ..down }, false),
        ] {
            let mut w = Watch::default();
            w.sample(start, Sample::default(), false);
            w.sample(start, down, false);
            assert_eq!(w.sample(later, other, blocked), None);
            assert_eq!(w.sample(later, other, false), None);
            w.active = Some(("dictation", 7));
            w.last = Some(down);
            assert_eq!(
                w.sample(later, other, blocked),
                Some(Edge::End("dictation", 7, true))
            );
        }
    }
}
