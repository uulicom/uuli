//! Apply the saved choice before any webview opens, including the startup screen.
use objc2_foundation::{ns_string, NSString, NSUserDefaults};
use tauri::{AppHandle, Theme};

fn key(app: &AppHandle) -> &'static NSString {
    if super::desktop_dev(app) && std::env::args_os().any(|arg| arg == "--fresh") {
        ns_string!("FreshStartAppearance")
    } else {
        ns_string!("UuliAppearance")
    }
}

fn theme(choice: &str) -> Option<Theme> {
    match choice {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

pub fn restore(app: &AppHandle) {
    if let Some(value) = NSUserDefaults::standardUserDefaults().stringForKey(key(app)) {
        app.set_theme(theme(&value.to_string()));
    }
}

#[tauri::command]
pub fn set_appearance(app: AppHandle, choice: String) -> Result<(), &'static str> {
    if !matches!(choice.as_str(), "light" | "dark" | "system") {
        return Err("Unknown appearance");
    }
    // SAFETY: this app preference is always an NSString with one of the three choices.
    unsafe {
        NSUserDefaults::standardUserDefaults()
            .setObject_forKey(Some(&NSString::from_str(&choice)), key(&app));
    }
    app.set_theme(theme(&choice));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_choices_override_the_mac() {
        assert_eq!(theme("light"), Some(Theme::Light));
        assert_eq!(theme("dark"), Some(Theme::Dark));
        assert_eq!(theme("system"), None);
        assert_eq!(theme("other"), None);
    }
}
