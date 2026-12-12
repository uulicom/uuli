# An add the AI makes is the ask

Decision (2026-12-08, @joshxpierce, eval 14 gap 3.6, and the standing direction that the AI's tool call counts as intent): in a chat, the AI's `add_item` call is the user's ask whenever their own words this turn may change the list. Uuli no longer reads the sentence for list words first.

Why: `add_item` also needed `letsList`, a word list ("my list", "remind me", "by", "due") on the one sentence nearest in meaning. "Help me remember the call is Monday 6 PM" was refused, and so was a yes in the sentence after the thing to add. The AI had read the ask right; Uuli's word list had not.

## What changes

- Outside a draft, `add_item` adds when `mayChange` passes: the user said something of their own this turn, not only quoted words, and not only a question for information. "Can you add…?" still counts as a request.
- A draft is as before: it adds only when the user asked for the list (`letsList`), or a sentence of theirs beside the draft asks for a change (`besideDraft`).
- A plain question, a quote, or words only for a draft still change nothing.
- `add_item` takes `waiting_on`: the person who has it now, or "" for "them". The new item is made under Waiting on them through `setWaiting`, with its own card ("Waiting on Lena: …") and the same Undo. The name passes the door first. An item already on the list is not added again; the AI is told to use `change_item` on it, with the holder.
- The list tools' rule tells the AI that "help me remember", "remind me" and a yes to its own offer are an `add_item`, and that a thing the user waits on someone for that is not on the list is an `add_item` with `waiting_on`.

This replaces part 13 of `2026-12-07_chat-edits-the-list.md` for `add_item`: `ADD_ASK` and the rest of `letsList` still decide a Listed line, which is the AI's reading of a message, not a tool call.

No schema column or setting.

Code: `apps/core/src/lib/server/live/list.ts` (`addItem`), `live/server.ts`, `live/list-rule.ts`. Tests: `apps/core/test/chat-list-tools.test.ts`.
