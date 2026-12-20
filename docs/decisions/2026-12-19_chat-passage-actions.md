Decision (2026-12-19, owner): Let people act on text in a finished chat reply. Selecting
words or opening a block's six-dot handle offers Copy, Quote, Explain and Edit. Copy uses
the clipboard. Quote appends to the composer. Explain sends a separate question with the
passage quoted, leaving unsent words and attachments in place.

Editing is local. Only an explicit save adds a checked copy to the answer, keeping the original.
The newest copy is available in bounded history for later turns in that chat. This lets people
work with ordinary answers without asking a model to identify or reprint a passage.

See `apps/core/src/lib/chats/TextActions.svelte` and `apps/core/src/lib/server/chats.ts`.
