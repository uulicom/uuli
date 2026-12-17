Decision (2026-12-17, @joshxpierce). Chats follow the model and reasoning settings of the selected AI profile until the user changes them in Settings. Home and each chat can choose a connected profile and override those choices for that conversation. Changing profiles loads the new profile’s defaults. Reset returns the chat to Settings.

This lets someone try another AI without changing other conversations. A turn keeps one profile from attachment checks through the answer. The selected profile’s sharing limits and tool approvals still apply. If a selected profile disappears, the chat must wait for another choice.

See `apps/core/src/lib/server/chat-models.ts` and `apps/core/src/lib/chats/ModelPicker.svelte`.
