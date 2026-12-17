# Review file changes while a chat works

Decision (2026-12-17, Uuli). Show a chat's file card as soon as a change is ready outside a work session. Each approval or discard covers only the version shown. Keep the card with the answer across a restart and move it under the saved reply when the answer ends.

A correction can be ready while research continues. Ask the AI to make supported edits first unless the user gave a different order. The card shows whether the change still needs approval. Only a confirmed write counts as a save.

See `apps/core/src/lib/server/chat-progress.ts`, `live/changes.ts` and `routes/api/chats/[id]/+server.ts`.
