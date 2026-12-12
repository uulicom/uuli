# Mac notifications are silent, and only for a promise due soon

Decision (2026-11-27, @nickd-ai): Uuli may tell the user about a promise outside its window with a Mac notification. It is on until the user turns it off in Settings ("Notify me when a promise is due soon"; on by default since 2026-12-10, @joshxpierce, `2026-12-10_switches-that-send-nothing-start-on.md`), never plays a sound, never brings Uuli forward, and shows at most the user's daily cap.

- **Only a promise due soon** that the list order marks so and whose due ends within a day, never one already slipping. At most the daily cap (1, 2, 3, 5 or 10; 3 by default), counted on the 4 AM user day. None in protected time, none for a held item, none twice for one promise.
- **What it says:** "A promise is due soon." A notification shows on a screen others may see, so it adds the promise's words only when the user wrote them, and a promise the never-say rules hold gives none.
- **The core decides, the shell posts.** `GET /api/notify` (`apps/core/src/lib/server/notify.ts`) answers one notice or none, and each counts against the cap. The shell's menu bar thread asks once a minute, only while Uuli's main window is not in front (when unsure, it counts the window as in front), so no notice is spent on a banner nobody sees (`apps/desktop/src-tauri/src/menu.rs`).
- **Silent, and nothing comes forward.** The shell never gives a notification a sound, whatever the reply says. Posting opens, focuses and plays nothing (hard rule 4); macOS brings Uuli forward only when the user clicks it.
- **The page gets nothing new.** The shell posts through Tauri's notification plugin from Rust; no capability grants the page the plugin's commands.
- **Nothing leaves the Mac.** No AI is asked and the ledger has no row. The shell's log names a refused reply by its status, never the promise's words.
- **Mac only.** The Windows shell neither registers the plugin nor asks `/api/notify`.
- **Why.** The user asked to be reached outside Uuli's window only as they allow. Capped, silent, due soon only and one switch to turn it off is the least that answers that.
- Tests: `apps/core/test/menu.test.ts`, the `notice` module's tests in `menu.rs`. A real notification is checked by hand in the built app.
