# An answer carries its change cards

Decision (2026-12-09, @joshxpierce, round 2 Shape S): the chat read and the reply to a message give each answer the change sets of its own turn, by message id. The page draws what it was given. It no longer reads the cards a second time when a count of lines changes, and a read that fails says so, with Try again.

Why: a file edit was journaled with Undo in its own set, tied to its own answer, yet its card did not show until a refresh. The cards came from a second read, fired when a count of lines changed, and a failed read kept the old view without a word. An offline run of two turns writing the same path gave each answer its own set, so the server side was not the cause found; the second read was the gap, and it goes.

## What holds

1. **One read.** `GET /api/chats/[id]` gives each of Uuli's lines its `sets`, each with its Apply code while a change waits. The reply to a sent message carries them too.
2. **The code stays the same** for every read until an Apply or Discard spends it (`2026-12-07_uuli-writes-on-the-mac.md`), so a read never leaves the page with a dead one.
3. **The work route keeps the session and the offers only.** A press answers with the view after it, so no second read follows.
4. **A failed read is said.** The work bar says Uuli could not read the chat's work session, and a card whose chat could not be read again says it may be out of date, each with Try again.

Code: `apps/core/src/routes/api/chats/[id]/+server.ts` (`withSets`), `routes/api/chats/[id]/work/+server.ts`, `lib/chats/work.svelte.ts`, `WorkBar.svelte`, `ChangeCard.svelte`. Tests: `apps/core/test/chat-read-sets.property.test.ts`.
