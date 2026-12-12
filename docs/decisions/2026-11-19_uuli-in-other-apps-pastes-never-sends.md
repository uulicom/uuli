# Uuli in other apps: a floating panel that pastes and never sends

Decision (2026-11-19, @joshxpierce): the menu bar item "Ask Uuli about this app" and Control Option U open a floating panel over the app in front. Built in the Tauri shell in Rust so it starts with Uuli.app (the pattern Key Freely uses; nothing copied from it).

- Before the panel takes focus, the shell reads the front app, its window title, the selected text and the focused field through Accessibility. Where an app exposes no selection, it presses Command C once and puts the clipboard back, only when the clipboard holds plain text or nothing.
- The context travels in the panel address's fragment, never to a server log, and is not stored.
- "Put it in Slack" brings that app forward and pastes, restoring the clipboard after. It never presses Return; the user reads and sends. This is the one exception to "never focus anything": only on the user's click, only the app they came from.
- Draft, Explain and Remember use the user's own AI with what Uuli knows; Remember adds a keeper.
