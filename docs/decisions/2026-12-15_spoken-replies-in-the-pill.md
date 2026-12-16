# Ask Uuli can speak replies

Decision (2026-12-15, @joshxpierce). Speak replies starts off. The pill remembers the choice in this Mac profile. For a voice question with it on, the AI can give a short script with the written answer. The pill plays that script using the local voice. Starting a recording stops playback. The written answer stays in the chat and the script is not saved there.

A short follow-up in the same window can continue the conversation for two minutes. Changing windows, marking a region or typing starts a separate question. This keeps follow-ups together while limiting where the last question follows the user.

See `apps/core/src/routes/pill/spoken.svelte.ts` and `apps/desktop/src-tauri/src/pill.rs`.
