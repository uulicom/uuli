Decision (18 Dec 2026, @joshxpierce): The sparkle button drafts an editable commit subject through the chat's provider and model, with tools off. Send only the selected file names and bounded excerpts of the changes through the disclosure gate.

A draft should describe the selection while leaving staging and committing to a separate action. Ignore replies after the selection, files or input change.

See `apps/core/src/lib/server/live/commit-message.ts`.
