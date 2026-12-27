use gio::{
    glib::variant::ToVariant, BusType, Cancellable, DBusCallFlags, DBusConnection,
    DBusConnectionFlags,
};
use std::{fs, path::Path};

const SERVICE: &str = "org.gnome.SessionManager";
const FAILED: &str = "Couldn’t start Keep Awake. Check that your GNOME session is running.";

// GNOME drops all inhibitors for a client when it leaves the bus. Give each
// session a private connection so even a late reply or crash releases it.
pub struct Assertion(DBusConnection);

fn request(allow: bool) -> gio::glib::Variant {
    const SUSPEND: u32 = 4;
    const IDLE: u32 = 8;
    let flags = if allow { SUSPEND } else { SUSPEND | IDLE };
    ("Uuli", 0_u32, "Keep Awake", flags).to_variant()
}

impl Assertion {
    pub fn new(allow: bool) -> Result<Self, &'static str> {
        let cancel = Cancellable::NONE;
        let address =
            gio::dbus_address_get_for_bus_sync(BusType::Session, cancel).map_err(|_| FAILED)?;
        let bus = DBusConnection::for_address_sync(
            &address,
            DBusConnectionFlags::AUTHENTICATION_CLIENT
                | DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
            None,
            cancel,
        )
        .map_err(|_| FAILED)?;
        let assertion = Self(bus);
        assertion
            .0
            .call_sync(
                Some(SERVICE),
                "/org/gnome/SessionManager",
                SERVICE,
                "Inhibit",
                Some(&request(allow)),
                Some(gio::glib::VariantTy::new("(u)").unwrap()),
                DBusCallFlags::NO_AUTO_START,
                2000,
                cancel,
            )
            .map_err(|_| FAILED)?;
        Ok(assertion)
    }
}

impl Drop for Assertion {
    fn drop(&mut self) {
        let _ = self.0.close_sync(Cancellable::NONE);
    }
}

fn reading(path: &Path) -> Option<(u8, bool)> {
    let read = |key: &str| {
        fs::read_to_string(path.join(key))
            .ok()
            .map(|s| s.trim().to_owned())
    };
    if read("type")? != "Battery"
        || read("scope").as_deref() == Some("Device")
        || read("present").as_deref() == Some("0")
    {
        return None;
    }
    let percent = read("capacity")?.parse::<u8>().ok()?;
    (percent <= 100).then_some((percent, read("status")? == "Discharging"))
}

pub fn battery() -> Option<(u8, bool)> {
    fs::read_dir("/sys/class/power_supply")
        .ok()?
        .flatten()
        .filter_map(|entry| reading(&entry.path()))
        .min_by_key(|&(percent, discharging)| (!discharging, percent))
}

#[test]
fn inhibit_suspend_and_optionally_display_idle_only() {
    for (allow, flags) in [(true, 4_u32), (false, 12)] {
        let args = request(allow);
        assert_eq!(args.type_().as_str(), "(susu)");
        assert_eq!(args.child_value(3).get::<u32>(), Some(flags));
    }
}

#[test]
fn ignores_peripherals_and_missing_batteries() {
    let dir = std::env::temp_dir().join(format!("uuli-power-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    for (key, value) in [
        ("type", "Battery\n"),
        ("capacity", "7\n"),
        ("status", "Discharging\n"),
    ] {
        fs::write(dir.join(key), value).unwrap();
    }
    assert_eq!(reading(&dir), Some((7, true)));
    fs::write(dir.join("status"), "Charging").unwrap();
    assert_eq!(reading(&dir), Some((7, false)));
    fs::write(dir.join("scope"), "Device").unwrap();
    assert_eq!(reading(&dir), None);
    fs::write(dir.join("scope"), "System").unwrap();
    fs::write(dir.join("present"), "0").unwrap();
    assert_eq!(reading(&dir), None);
    fs::remove_dir_all(dir).unwrap();
}
