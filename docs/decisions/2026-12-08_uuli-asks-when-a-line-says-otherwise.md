# Uuli asks when a line says otherwise

Decision (2026-12-08, @joshxpierce, eval 13 fixes): when a numbered line the chat was given plainly says the opposite of what the user just told, and is newer than anything that agrees with them, the AI still writes the Noted line and ends it with `[doubts n]`. Uuli keeps the note tentative: it settles nothing and replaces nothing, a slot it names opens with both sides, and it changes no list row. Under the user's line Uuli asks "Still right?" about that line. Yes: the line holds and the note ends. No: the user's word stands and settles. Each with Undo.

Why: in eval 13, Callum said "the demo didn't get moved, it was always Thursday" while the same answer quoted Aisha's 1 Dec message moving it, and Uuli kept the note as settled. Jodie and Priya saw the same.

- The rule's wording keeps it rare: only a line that plainly says the opposite, never one that only touches it, is older, or that the message already answers (`DOUBT_TAG_RULE`).
- Prompts say a doubted note as "not settled, as a line Uuli has says otherwise" until it is answered (`toldText`).
- The chip shows the line's own words, for the user's screen only (`KeptNote.doubt`, `withStillRight`, `answerDoubt`).

Code: `apps/core/src/lib/server/truth/fix-tags.ts`, `noted.ts`, `truth/bind.ts`, `recall/truth-lines.ts`, `routes/api/truth/+server.ts`, `lib/truth/StillRightChip.svelte`. Tests: `apps/core/test/truth-bind.test.ts`.
