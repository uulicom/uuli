fn main() {
    // The commands the shell offers a page: the panel's "Put it in" on Windows
    // (src/overlay/win32.rs), and on the Mac the pill's and the stage's (src/pill.rs). Naming
    // them here makes Tauri refuse each to any window no capability grants it to.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "paste_draft",
            "pill_ready",
            "pill_size",
            "pill_drag",
            "pill_pick",
            "pill_release",
            "pill_keys",
            "pill_cloak",
            "pill_seen",
            "stage_done",
        ]),
    ))
    .expect("the Tauri build step failed");
}
