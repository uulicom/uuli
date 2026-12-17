Decision (2026-12-17, @joshxpierce). Chats follow the model and reasoning settings of the selected AI profile until the user changes them in Settings. Home and each chat can choose a connected profile and override those choices for that conversation. Changing profiles loads the new profile’s defaults. Reset returns the chat to Settings.

Codex Persistent is an explicit choice for one chat. Settings and folders cannot set it as a default. Existing defaults keep their model and use ordinary reasoning. When a Codex profile specifies Persistent, chats use the model's normal reasoning level and background calls use Low. The original profile stays unchanged. This keeps a two-minute sorting job from inheriting an open-ended run.

This lets someone try another AI without changing other conversations. A turn keeps one profile from attachment checks through the answer. The selected profile’s sharing limits and tool approvals still apply. If a selected profile disappears, the chat must wait for another choice.

See `apps/core/src/lib/server/chat-models.ts` and `apps/core/src/lib/chats/ModelPicker.svelte`.
