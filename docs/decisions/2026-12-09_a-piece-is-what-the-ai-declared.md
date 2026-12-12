# A piece is what the AI declared

Date: 2026-12-09. Status: accepted. Replaces the card reading of the old draft check and the
writing switch in `2026-11-20_your-voice-studied-on-the-mac.md` (the study stays). Amended
2026-12-09 by `2026-12-09_rules-are-topics-your-ai-applies.md`: no code checks a card's words after
it is written. The AI is told the rules before it writes and names what it wrote around.

## Decision

A piece of writing for the user to send is what the chat's AI declares with its `draft` tool. No
code reads the user's words or the answer's words to decide whether something is a piece, who it is
for, or which rule it left out.

1. `draft { to?, as: text | email | note | post, text, around?, replaces?, check_lines? }` makes one
   card under the answer. The card is the call: its `to` and its text, byte for byte.
2. The card's reader is the person its `to` names, found by the one matcher (`gate/reader.ts`).
   No `to` is the user's own. No word check runs on the card after it is written: nothing is held,
   rewritten or let in once.
3. `replaces` is the number of a card under this answer: the AI writes that card again.
4. `around` is rule ids. Uuli says "Left out: X (kept from Y)" from those ids, read against the
   rules that cover the reader. An id it was not given is ignored.
5. `check_lines` is line numbers. Uuli says "Before you send" from what those lines hold now
   (`beforeYouSend`), never the AI's words.
6. `how_they_write { register, to?, about? }` gives the voice for one reader, through its own gate
   and the ledger: their own lines to that reader first (by the conversations they share), then the
   nearest. Samples leave only with "Let my AI study how I write" on. A card written with it off says
   "Uuli has not studied how you write. Turn it on?" once a chat.
7. Voice rules bind by the person's id (or a group from the closed list), never by a first name.
8. Home's box always opens a chat. Make something and the panel tell the AI the rules for the
   person picked, or with none picked, every rule that names people. A rewrite keeps the voice lines
   the draft had.

## Why

The owner's rule: the AI decides meaning; code guards what leaves, writes state and verifies what
the AI declared. Reading "To Sam:" headings, "Left out:" lines, verbs that ask for writing and names
in the user's words was code deciding meaning, and it failed in both directions (quotes read as
cards, a piece for herself checked as one for someone).

## What went

`writing/detect.ts`, the chat's writing mode (`writeSystem`), `PIECES_RULE`, `LEFT_OUT_RULE`,
`readLeftOut`, `checkPieces`, `asked`, `mark`, `leftOut`, `askedRules`, `draftCards`, `answerParts`,
`nameIn`, `readerGroupOf`, `rolesNamedIn`, `leftIn`, Home's `boxIntent` and `makeHref`.
