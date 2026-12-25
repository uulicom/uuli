// The request belongs to the process. The watchdog can release it on another thread.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    System::{
        Power::{
            GetSystemPowerStatus, PowerClearRequest, PowerCreateRequest,
            PowerRequestDisplayRequired, PowerRequestSystemRequired, PowerSetRequest,
            SYSTEM_POWER_STATUS,
        },
        Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0},
    },
};

const FAILED: &str = "Windows couldn’t keep your computer awake. Try again.";

pub struct Assertion {
    handle: OwnedHandle,
    display: bool,
}

impl Assertion {
    pub fn new(allow: bool) -> Result<Self, &'static str> {
        let mut reason: Vec<u16> = "Uuli Keep Awake\0".encode_utf16().collect();
        let context = REASON_CONTEXT {
            Version: 0,
            Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
            Reason: REASON_CONTEXT_0 {
                SimpleReasonString: reason.as_mut_ptr(),
            },
        };
        // PowerCreateRequest reads the terminated string during this call.
        let raw = unsafe { PowerCreateRequest(&context) };
        if raw == INVALID_HANDLE_VALUE || raw.is_null() {
            return Err(FAILED);
        }
        // This handle is new and closes on every exit, including partial acquisition.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if unsafe { PowerSetRequest(raw, PowerRequestSystemRequired) } == 0 {
            return Err(FAILED);
        }
        let mut request = Self {
            handle,
            display: false,
        };
        if !allow {
            if unsafe { PowerSetRequest(raw, PowerRequestDisplayRequired) } == 0 {
                return Err(FAILED);
            }
            request.display = true;
        }
        Ok(request)
    }
}

impl Drop for Assertion {
    fn drop(&mut self) {
        let raw = self.handle.as_raw_handle();
        // Balance each successful request before OwnedHandle closes the handle.
        unsafe {
            if self.display {
                PowerClearRequest(raw, PowerRequestDisplayRequired);
            }
            PowerClearRequest(raw, PowerRequestSystemRequired);
        }
    }
}

fn reading(s: &SYSTEM_POWER_STATUS) -> Option<(u8, bool)> {
    if s.BatteryFlag & 128 != 0 || s.BatteryLifePercent > 100 || s.ACLineStatus > 1 {
        return None;
    }
    Some((s.BatteryLifePercent, s.ACLineStatus == 0))
}

pub fn battery() -> Option<(u8, bool)> {
    let mut status = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut status) } == 0 {
        return None;
    }
    reading(&status)
}

#[test]
fn battery_distinguishes_ac_low_charge_and_missing_data() {
    let mut status = SYSTEM_POWER_STATUS {
        BatteryLifePercent: 7,
        ..Default::default()
    };
    assert_eq!(reading(&status), Some((7, true)));
    status.ACLineStatus = 1;
    assert_eq!(reading(&status), Some((7, false)));
    status.ACLineStatus = 255;
    assert_eq!(reading(&status), None);
    status.ACLineStatus = 0;
    status.BatteryFlag = 128;
    assert_eq!(reading(&status), None);
    status.BatteryFlag = 0;
    status.BatteryLifePercent = 255;
    assert_eq!(reading(&status), None);
}
