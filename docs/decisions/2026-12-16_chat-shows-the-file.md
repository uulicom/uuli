Decision (2026-12-16, owner): Show a generated image in the conversation before and after saving. When a new text file and a draft in the same answer match, show the text once and retain the draft controls.

Use the saved snapshot so the preview stays tied to what the person approved. A text preview can show formatted Markdown or highlighted code and switch to raw lines. Keep the file review and its approval separate from editing the chat draft.

Code: `apps/core/src/lib/chats/ChangeCard.svelte`, `apps/core/src/lib/chats/DraftCard.svelte`, `apps/core/src/lib/server/live/changes.ts`.
