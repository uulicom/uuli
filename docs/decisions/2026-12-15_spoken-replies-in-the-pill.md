# Ask Uuli can speak replies

Decision (2026-12-15, @joshxpierce). Speak replies starts off. The pill remembers the choice in this Mac profile. For a voice question with it on, the AI can give a short script with the written answer. The pill plays that script using the local voice. Starting a recording stops playback. For a screen question the pill renders Markdown and follows an ordered set of steps. Each step can draw, speak or do both. Recheck the original window before each step. Replay uses the current answer's local audio and marks. Drop the audio when the answer clears or speech is turned off. A click while waiting does not silence an answer in the same verified window. Up to four questions and written answers stay in memory for ten minutes for Continue in chat. A click on that button saves them together with the same restrictions as other screen-derived answers. Pictures and scripts stay out of chat. Agent tasks keep their own chat for tools and approvals.

A short follow-up in the same window can continue the conversation for two minutes. Changing windows, marking a region or typing starts a separate question. This keeps follow-ups together while limiting where the last question follows the user.

See `apps/core/src/routes/pill/spoken.svelte.ts` and `apps/desktop/src-tauri/src/pill.rs`.
