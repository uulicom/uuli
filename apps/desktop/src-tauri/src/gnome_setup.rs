// The trusted main window chooses only check or install. Neither the extension
// code nor its destination comes from IPC, a project or a network download.
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

fn bundle() -> Value {
    let mut metadata: Value = serde_json::from_str(include_str!(
        "../../gnome/uuli-window-ink@uuli.com/metadata.json"
    ))
    .expect("embedded GNOME metadata");
    if !cfg!(debug_assertions) {
        metadata["uuid"] = json!("window-ink@uuli.com");
        metadata["name"] = json!("Uuli Window Ink");
    }
    json!({
        "extension.js": include_str!("../../gnome/uuli-window-ink@uuli.com/extension.js"),
        "geometry.js": include_str!("../../gnome/uuli-window-ink@uuli.com/geometry.js"),
        "paint.js": include_str!("../../gnome/uuli-window-ink@uuli.com/paint.js"),
        "metadata.json": metadata.to_string()
    })
}

pub(super) fn run(action: &str) -> Result<Value, ()> {
    if !matches!(action, "check" | "install") {
        return Err(());
    }
    let mut child = Command::new("/usr/bin/python3")
        .args(["-I", "-c", include_str!("gnome_setup.py"), action])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| ())?;
    let wrote = child
        .stdin
        .take()
        .ok_or(())?
        .write_all(bundle().to_string().as_bytes());
    let output = child.wait_with_output().map_err(|_| ())?;
    if wrote.is_err() || !output.status.success() {
        return Err(());
    }
    Ok(json!(std::str::from_utf8(&output.stdout)
        .map_err(|_| ())?
        .trim()))
}
