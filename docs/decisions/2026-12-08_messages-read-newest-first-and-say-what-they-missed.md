# Messages are read newest first, and what one app missed is said

Decision (2026-12-08, @joshxpierce, reveal review item 8): Uuli reads Messages and WhatsApp newest first, says when one chat app or Contacts could not be read while another was, and builds the reveal's people view from every close person, named or not, once across their apps.

- **Newest first.** The first read of Messages and of WhatsApp takes the last 90 days whole, newest first, in batches of at most 20,000 rows, each with its own time limit. Later reads reach back to a year, newest first below where the first read began, at most 100,000 rows (Messages) or 40,000 (WhatsApp) a read. The cursor keeps where that look back stands, so no row between is skipped or read twice. A look-back read for the scan takes its days whole too, and rows above the cursor whatever their date.
- **Say it.** When a chat app is refused, fails, gives nothing or is far behind while another reads, the reading screen and Settings say so ("Messages couldn't be read: it needs Full Disk Access.", "Messages read only up to 3 Sep."). Contacts is its own read: when it is refused, fails or holds no cards, the same places say Messages chats show numbers, not names. States and dates only, never a name or a message.
- **Everyone close, once.** The reveal's people view keeps a one-to-one chat with no name, under its handle, so the gate numbers the person ("contact 3"). A Messages chat and a WhatsApp chat with one number, or held by one person, are one person, counted together.
- **A share per app.** The messages scanner keeps the 25 busiest conversations of all, plus at least the 5 busiest of each app that has any.

Why: a tester's reveal was built almost wholly on WhatsApp. With more than 100,000 iMessages in a year, the first read went oldest first and stopped before the last 90 days, with no error; with Contacts on her phone, her iMessage chats had no names and the people view dropped them; and a refused chat.db was silent while WhatsApp read.

Code: `packages/funnel/src/messages/read.ts` (`readDown`, `readContacts`), `scanners/messages.ts` (`busiest`), `apps/core/src/lib/server/sources/messages.ts`, `sources/chat-reads.ts`, `reveal/close-people.ts`. Tests: `packages/funnel/test/messages-newest.test.ts`, `apps/core/test/messages-first-read.test.ts`, `apps/core/test/roles-by-trust.test.ts`.
