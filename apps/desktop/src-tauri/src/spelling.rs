//! Settings owns the preferences. The Edit menu mirrors them in the main window.
use tauri::menu::{CheckMenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, State, Wry};

pub(super) struct Spelling {
    check: CheckMenuItem<Wry>,
    correct: CheckMenuItem<Wry>,
}

#[tauri::command]
pub(super) fn sync_spelling(
    menu: State<'_, Spelling>,
    check: bool,
    correct: bool,
) -> Result<(), String> {
    for (item, value) in [(&menu.check, check), (&menu.correct, correct)] {
        item.set_checked(value).map_err(|e| e.to_string())?;
        item.set_enabled(true).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let items = menu.items()?;
    let Some(edit) = items
        .iter()
        .filter_map(|i| i.as_submenu())
        .find(|m| m.text().is_ok_and(|t| t == "Edit"))
    else {
        return Ok(());
    };
    let check = CheckMenuItem::with_id(
        app,
        "typing-check",
        "Check Spelling While Typing",
        false,
        true,
        None::<&str>,
    )?;
    let correct = CheckMenuItem::with_id(
        app,
        "typing-correct",
        "Correct Spelling Automatically",
        false,
        false,
        None::<&str>,
    )?;
    let submenu = Submenu::with_items(app, "Spelling and Grammar", true, &[&check, &correct])?;
    edit.append_items(&[&PredefinedMenuItem::separator(app)?, &submenu])?;
    app.manage(Spelling { check, correct });
    app.on_menu_event(|app, event| {
        let key = match event.id().as_ref() {
            "typing-check" => "check",
            "typing-correct" => "correct",
            _ => return,
        };
        if let Some(window) = app.get_webview_window(super::MAIN) {
            let _ = window.eval(format!(
                "window.dispatchEvent(new CustomEvent('uuli-spelling', {{detail:'{key}'}}))"
            ));
        }
    });
    Ok(())
}
