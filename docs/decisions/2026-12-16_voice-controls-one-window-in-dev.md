Decision (2026-12-16, @joshxpierce): In installed Uuli for Mac and Uuli Dev, a direct, unmarked spoken Ask can minimize, maximize, close or tile the original front window, or hide or request a normal quit of its app. Explicitly naming one running app can also position, minimize, maximize or close a background window without activating the app. Prefer its focused window for layout if there are several. Closing in the background requires exactly one standard window.

Uuli's main window supports the same commands, including opening it again. Use its registered Mac window directly so it needs no Accessibility permission. Close follows the window's close button. Quit follows the app menu. Keep the same placement and focus checks. Leave the voice overlay, dialogs and panels alone.

These commands should work without a screenshot or AI call. Use the current display's usable area. Preserve normal save prompts, never force quit, and cancel when focus changes. Do not store speech or app names in diagnostics.

Code: `apps/core/src/lib/screen/launch.ts`, `apps/desktop/src-tauri/src/pill/window.m`.
