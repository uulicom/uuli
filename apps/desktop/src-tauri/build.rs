// On Windows on Arm, Tauri's resource compiler lookup can miss a versioned SDK
// even when Cargo has already found MSVC. Use the SDK selected for this build,
// without changing the user's PATH or overriding an explicit resource compiler.
#[cfg(windows)]
fn windows_resources() {
    use std::env;
    let target = env::var("TARGET").expect("Cargo target");
    if env::var_os("RC").is_some() {
        return;
    }
    let Some(compiler) = cc::windows_registry::find_tool(&target, "cl.exe") else {
        return;
    };
    for (key, value) in compiler.get_envs() {
        if key.to_string_lossy().eq_ignore_ascii_case("PATH") {
            if let Some(rc) = env::split_paths(value)
                .map(|dir| dir.join("rc.exe"))
                .find(|file| file.is_file())
            {
                env::set_var("RC", rc);
            }
        }
    }
}

fn main() {
    #[cfg(windows)]
    {
        windows_resources();
        println!("cargo:rerun-if-changed=src/telemetry_verify.c");
        cc::Build::new()
            .file("src/telemetry_verify.c")
            .compile("telemetry_verify");
        println!("cargo:rustc-link-lib=wintrust");
        println!("cargo:rustc-link-lib=crypt32");
    }
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/awake.m");
        println!("cargo:rustc-link-lib=framework=IOKit");
        println!("cargo:rerun-if-changed=src/preview.m");
        println!("cargo:rustc-link-lib=framework=QuartzCore");
        println!("cargo:rerun-if-changed=src/runtime_peer.m");
        println!("cargo:rustc-link-lib=framework=Security");
        println!("cargo:rerun-if-changed=src/pill/microphone.m");
        println!("cargo:rerun-if-changed=src/pill/pressure.m");
        println!("cargo:rerun-if-changed=src/pill/launch.m");
        println!("cargo:rerun-if-changed=src/pill/window.m");
        println!("cargo:rerun-if-changed=src/pill/warp.m");
        println!("cargo:rerun-if-changed=src/pill/title.m");
        println!("cargo:rerun-if-changed=src/pill/compose.m");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");
        println!("cargo:rustc-link-lib=framework=Carbon");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=AudioToolbox");
        println!("cargo:rustc-link-lib=framework=CoreAudio");
        // cc otherwise targets the build SDK, which can optimize away the
        // availability check for the pre-macOS 27 audio tap.
        if std::env::var_os("MACOSX_DEPLOYMENT_TARGET").is_none() {
            std::env::set_var("MACOSX_DEPLOYMENT_TARGET", "13.0");
        }
        cc::Build::new()
            .file("src/awake.m")
            .file("src/preview.m")
            .file("src/runtime_peer.m")
            .file("src/pill/microphone.m")
            .file("src/pill/pressure.m")
            .file("src/pill/launch.m")
            .file("src/pill/window.m")
            .file("src/pill/warp.m")
            .file("src/pill/title.m")
            .file("src/pill/compose.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("pill_microphone");
    }
    // The commands the shell offers a page: the panel's "Put it in" on Windows
    // (src/overlay/win32.rs), and on the Mac the pill's and the stage's (src/pill.rs). Naming
    // them here makes Tauri refuse each to any window no capability grants it to.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "launch_update",
            "window_ready",
            "desktop_startup",
            "startup_export",
            "quit_review",
            "pty_create",
            "pty_list",
            "pty_activity",
            "pty_end",
            "pty_attach",
            "pty_resize",
            "pty_write",
            "pty_close",
            "awake_status",
            "awake_start",
            "awake_extend",
            "awake_update",
            "awake_stop",
            "set_appearance",
            "sync_spelling",
            "artifact",
            "paste_draft",
            "hud_settings",
            "hud_action",
            "pill_settings",
            "pill_open",
            "pill_chat",
            "pill_audio",
            "pill_warp",
            "pill_launch",
            "pill_window",
            "voice_inputs",
            "pill_ready",
            "pill_spoken",
            "pill_size",
            "pill_drag",
            "pill_pick",
            "pill_annotate",
            "pill_compose",
            "pill_release",
            "pill_keys",
            "pill_cancel_key",
            "pill_cloak",
            "pill_title",
            "pill_drawing_target",
            "stage_done",
        ]),
    ))
    .expect("the Tauri build step failed");
}
