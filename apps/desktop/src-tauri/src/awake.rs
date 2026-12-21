//! One process-owned idle sleep assertion. No timer depends on a visible webview.
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;

const WEEK: u64 = 7 * 24 * 60 * 60;
const UNSUPPORTED: &str = "Keep Mac awake is only available on macOS";
const INACTIVE: &str = "This session has ended.";

#[cfg(target_os = "macos")]
mod power {
    unsafe extern "C" {
        fn uuli_awake_create(allow_display_sleep: bool, id: *mut u32) -> i32;
        fn uuli_awake_release(id: u32) -> i32;
        fn uuli_awake_battery(percent: *mut i32, unplugged: *mut bool) -> bool;
    }

    pub struct Assertion(u32);
    impl Assertion {
        pub fn new(allow: bool) -> Result<Self, &'static str> {
            let mut id = 0;
            if unsafe { uuli_awake_create(allow, &mut id) } == 0 {
                Ok(Self(id))
            } else {
                Err("macOS couldn’t keep your Mac awake. Try again.")
            }
        }
    }
    impl Drop for Assertion {
        fn drop(&mut self) {
            if unsafe { uuli_awake_release(self.0) } != 0 {
                eprintln!("macOS couldn’t release the idle sleep assertion");
            }
        }
    }

    pub fn battery() -> Option<(u8, bool)> {
        let (mut percent, mut unplugged) = (0, false);
        unsafe { uuli_awake_battery(&mut percent, &mut unplugged) }
            .then_some((percent as u8, unplugged))
    }
}

#[cfg(not(target_os = "macos"))]
mod power {
    pub struct Assertion;
    impl Assertion {
        pub fn new(_: bool) -> Result<Self, &'static str> {
            Err(super::UNSUPPORTED)
        }
    }
    pub fn battery() -> Option<(u8, bool)> {
        None
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AwakeMode {
    Indefinite,
    Timed,
    Until,
    WhileWorking,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    allow_display_sleep: bool,
    min_battery_percent: Option<u8>,
}

impl Options {
    fn validate(self) -> Result<(), &'static str> {
        if self
            .min_battery_percent
            .is_some_and(|p| !(5..=95).contains(&p))
        {
            return Err("Choose a battery level from 5% to 95%.");
        }
        Ok(())
    }

    fn cutoff(self, battery: Option<(u8, bool)>) -> bool {
        matches!((battery, self.min_battery_percent), (Some((p, true)), Some(min)) if p <= min)
    }
}

fn duration(seconds: u64) -> Result<u64, &'static str> {
    if !(1..=WEEK).contains(&seconds) {
        return Err("Choose a duration of up to seven days.");
    }
    Ok(seconds.max(60) * 1000)
}

fn deadline(
    mode: AwakeMode,
    seconds: Option<u64>,
    until: Option<u64>,
    now: u64,
) -> Result<Option<u64>, &'static str> {
    match mode {
        AwakeMode::Timed => Ok(Some(now + duration(seconds.unwrap_or(0))?)),
        AwakeMode::Until => until
            .filter(|t| *t > now && *t <= now + WEEK * 1000)
            .map(Some)
            .ok_or("Choose a time within the next seven days."),
        _ => Ok(None),
    }
}

fn extend(end: Option<u64>, seconds: u64, now: u64) -> Result<u64, &'static str> {
    Ok((end.unwrap_or(now) + duration(seconds.min(WEEK))?).min(now + WEEK * 1000))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AwakeStatus {
    supported: bool,
    active: bool,
    mode: Option<AwakeMode>,
    started_at_ms: Option<u64>,
    ends_at_ms: Option<u64>,
    allow_display_sleep: bool,
    min_battery_percent: Option<u8>,
    battery_percent: Option<u8>,
    on_battery: bool,
    ended_reason: Option<&'static str>,
}

struct Session {
    assertion: power::Assertion,
    mode: AwakeMode,
    start: u64,
    end: Option<u64>,
    options: Options,
}

#[derive(Default)]
struct Inner {
    session: Option<Session>,
    reason: Option<&'static str>,
    shutdown: bool,
}

fn ended(
    end: Option<u64>,
    now: u64,
    options: Options,
    battery: Option<(u8, bool)>,
) -> Option<&'static str> {
    if end.is_some_and(|t| t <= now) {
        Some("expired")
    } else if options.cutoff(battery) {
        Some("battery")
    } else {
        None
    }
}

impl Inner {
    fn check(&mut self, now: u64, battery: Option<(u8, bool)>) {
        if let Some(reason) = self
            .session
            .as_ref()
            .and_then(|s| ended(s.end, now, s.options, battery))
        {
            self.session = None;
            self.reason = Some(reason);
        }
    }

    fn status(&self, battery: Option<(u8, bool)>) -> AwakeStatus {
        let s = self.session.as_ref();
        AwakeStatus {
            supported: cfg!(target_os = "macos"),
            active: s.is_some(),
            mode: s.map(|s| s.mode),
            started_at_ms: s.map(|s| s.start),
            ends_at_ms: s.and_then(|s| s.end),
            allow_display_sleep: s.is_some_and(|s| s.options.allow_display_sleep),
            min_battery_percent: s.and_then(|s| s.options.min_battery_percent),
            battery_percent: battery.map(|(p, _)| p),
            on_battery: battery.is_some_and(|(_, on)| on),
            ended_reason: self.reason,
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Default)]
struct Watch {
    inner: Mutex<Inner>,
    changed: Condvar,
}

pub struct AwakeManager(Arc<Watch>);
type Reply = Result<AwakeStatus, &'static str>;

impl AwakeManager {
    pub fn new() -> Self {
        let watch = Arc::new(Watch::default());
        if cfg!(target_os = "macos") {
            let w = watch.clone();
            std::thread::spawn(move || {
                let mut state = w.inner.lock().unwrap();
                while !state.shutdown {
                    if let Some(s) = &state.session {
                        let wait = s
                            .end
                            .map_or(15000, |end| end.saturating_sub(now_ms()).min(15000));
                        state = w
                            .changed
                            .wait_timeout(state, Duration::from_millis(wait))
                            .unwrap()
                            .0;
                        if let Some(s) = &state.session {
                            let battery =
                                s.options.min_battery_percent.and_then(|_| power::battery());
                            state.check(now_ms(), battery);
                        }
                    } else {
                        state = w.changed.wait(state).unwrap();
                    }
                }
            });
        }
        Self(watch)
    }

    pub fn stop_all(&self) {
        let mut state = self.0.inner.lock().unwrap();
        state.shutdown = true;
        state.session = None;
        self.0.changed.notify_one();
    }

    fn change(
        &self,
        f: impl FnOnce(&mut Inner, u64, Option<(u8, bool)>) -> Result<(), &'static str>,
    ) -> Reply {
        if !cfg!(target_os = "macos") {
            return Err(UNSUPPORTED);
        }
        let mut state = self.0.inner.lock().unwrap();
        if state.shutdown {
            return Err(INACTIVE);
        }
        let battery = power::battery();
        let now = now_ms();
        state.check(now, battery);
        f(&mut state, now, battery)?;
        state.check(now, battery);
        self.0.changed.notify_one();
        Ok(state.status(battery))
    }
}

impl Drop for AwakeManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

#[tauri::command]
pub fn awake_status(state: State<'_, AwakeManager>) -> AwakeStatus {
    let mut inner = state.0.inner.lock().unwrap();
    let battery = power::battery();
    inner.check(now_ms(), battery);
    inner.status(battery)
}

#[tauri::command]
pub fn awake_start(
    state: State<'_, AwakeManager>,
    mode: AwakeMode,
    duration_seconds: Option<u64>,
    until_epoch_ms: Option<u64>,
    options: Options,
) -> Reply {
    state.change(|inner, now, battery| {
        options.validate()?;
        let end = deadline(mode, duration_seconds, until_epoch_ms, now)?;
        if options.cutoff(battery) {
            return Err("Battery is at or below your limit. Plug in or change the battery limit.");
        }
        inner.session = Some(Session {
            assertion: power::Assertion::new(options.allow_display_sleep)?,
            mode,
            start: now,
            end,
            options,
        });
        inner.reason = None;
        Ok(())
    })
}

#[tauri::command]
pub fn awake_extend(state: State<'_, AwakeManager>, seconds: u64) -> Reply {
    state.change(|inner, now, _| {
        let s = inner.session.as_mut().ok_or(INACTIVE)?;
        s.end = Some(extend(s.end, seconds, now)?);
        s.mode = AwakeMode::Timed;
        Ok(())
    })
}

#[tauri::command]
pub fn awake_update(state: State<'_, AwakeManager>, options: Options) -> Reply {
    state.change(|inner, _, _| {
        options.validate()?;
        let s = inner.session.as_mut().ok_or(INACTIVE)?;
        if s.options.allow_display_sleep != options.allow_display_sleep {
            // The old assertion drops only after its replacement succeeds.
            s.assertion = power::Assertion::new(options.allow_display_sleep)?;
        }
        s.options = options;
        Ok(())
    })
}

#[tauri::command]
pub fn awake_stop(state: State<'_, AwakeManager>) -> Reply {
    state.change(|inner, _, _| {
        if inner.session.take().is_some() {
            inner.reason = Some("manual");
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use AwakeMode::*;

    fn options(p: u8) -> Options {
        Options {
            allow_display_sleep: false,
            min_battery_percent: Some(p),
        }
    }

    #[test]
    fn session_bounds() {
        assert!(duration(0).is_err());
        assert!(duration(WEEK + 1).is_err());
        assert_eq!(duration(1), Ok(60_000));
        assert_eq!(duration(WEEK), Ok(WEEK * 1000));
        for p in [4, 96] {
            assert!(options(p).validate().is_err());
        }
        for p in [5, 95] {
            assert!(options(p).validate().is_ok());
        }
        assert!(deadline(Timed, None, None, 1).is_err());
        assert_eq!(deadline(Indefinite, None, None, 1), Ok(None));
        assert_eq!(deadline(WhileWorking, None, None, 1), Ok(None));
    }

    #[test]
    fn clock_and_extensions() {
        assert!(deadline(Until, None, Some(50), 50).is_err());
        assert!(deadline(Until, None, Some(51 + WEEK * 1000), 50).is_err());
        let end = deadline(Until, None, Some(100), 50).unwrap();
        assert_eq!(ended(end, 99, options(10), None), None);
        assert_eq!(ended(end, 100, options(10), None), Some("expired"));
        assert_eq!(extend(end, 90, 80), Ok(90_100));
        assert_eq!(extend(end, u64::MAX, 80), Ok(80 + WEEK * 1000));
        assert_eq!(extend(None, 90, 80), Ok(90_080));
        assert!(extend(None, 0, 80).is_err());
    }

    #[test]
    fn battery_only_ends_an_unplugged_session() {
        for reading in [None, Some((8, false)), Some((11, true))] {
            assert_eq!(ended(None, 0, options(10), reading), None);
        }
        for p in [9, 10] {
            assert_eq!(
                ended(None, 0, options(10), Some((p, true))),
                Some("battery")
            );
        }
        let disabled = Options {
            min_battery_percent: None,
            ..options(10)
        };
        assert_eq!(ended(None, 0, disabled, Some((2, true))), None);
    }
}
