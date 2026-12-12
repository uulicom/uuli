# Ready to send

Decision (2026-11-25, @joshxpierce): Uuli gets a reply ready in the user's voice and sends it only on their yes to that one send.

- "Get it ready" asks the user's AI (purpose `ready`, no tools) for a reply in their voice (`voiceContext`, by app), from the item's read, what matters to them and what was asked, their words fenced. The draft is kept with what will be sent (`ready` table), so edits can teach.
- The card shows the exact action: the app, who it goes to, the text, how it was written. A reply with money, a code or long number, a link, or to someone the user has never written to asks for a second look first.
- Approving sends that one reply after 10 seconds with Undo (`HOLD_MS`). The ledger row (purpose `send`, counts only) is written first; without it nothing is sent. Messages sends it only when Messages is already running (`sendMessage` in `@uuli/platform`): Uuli never launches an app or brings it forward. The text and handle go to the script as arguments, never inside it. Sent, the item closes as "You sent a reply in Messages through Uuli".
- Only one-to-one Messages replies send; every other app gets Copy. A reply held when the server stops goes back to ready, never out unseen; one handed to Messages when it stopped is marked unknown and never resent.
- Under `node --test` nothing is sent unless a test installs a stand-in (`useSender`).
- Hard rules 1, 4 and 5 allow this one send: approved, held 10 seconds with Undo, recorded first, with the second look.

Code: `apps/core/src/lib/server/ready/`.
