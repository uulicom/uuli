Decision (2026-12-16, @joshxpierce): In installed Uuli for Mac and Uuli Dev, an explicit unmarked Ask Uuli voice hold can minimize all eligible standard windows across displays, or open one installed app and position its window on the display under the pointer at the start of the hold. Both operations stay local.

This lets a person clear their workspace and arrange a specific app without switching displays. Leave hidden apps, full-screen windows, dialogs and sheets alone. Only minimize can address all windows. An open request can include one placement of the same app. Use the ordinary local launch check and require a unique or confirmed match. If the app has just one eligible minimized window, move it before opening. Check placement after opening as well, since some apps ignore moves while minimized. Stop on user input, cancellation or an unexpected change of focus.

Code: `apps/core/src/lib/screen/launch.ts`, `apps/desktop/src-tauri/src/pill/window.m`.
