Decision (2026-12-11, @joshxpierce): Make something is a front door, and the piece is made in a chat. Its one box opens a chat with what was typed; the piece comes back as a draft card, and every next line changes it. No mode is picked. The screen shows the replies someone is waiting for, the pieces still in a chat and the pieces kept as files.

Why: the old screen was a form with six modes and one shot at a draft, with "Try again" as the only way to change it. A chat already wrote pieces as cards, with what to check before sending, and could be told "shorter". Two paths did one job, and only one of them could iterate.

- A reply's chat opens on a line in the user's voice that names who and where ("Draft a reply to Sam. It is the one on my list."), never the other person's words: the chat's AI looks the message up, so it reaches it fenced.
- In a chat, a card a later answer wrote again (the same kind for the same reader) folds to one line, and the newest piece offers Shorter, Warmer and More direct, each sent as the user's own line.
- The sidebar draws Make something under Home, indented on a line from it.
- `/api/draft` still makes and keeps drafts for its other callers; the screen no longer posts to it.

Code: `apps/core/src/lib/make/` (`lines.ts`, `MakeDoor.svelte`, `KeptPiece.svelte`), `apps/core/src/lib/draft-cards.ts` (`olderVersions`, `endsOnPiece`), `/api/chats/pieces`; tests in `test/drafts.test.ts`.
