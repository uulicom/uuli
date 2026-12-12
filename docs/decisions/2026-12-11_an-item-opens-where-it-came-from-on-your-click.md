# An item opens where it came from, on your click

Decision (2026-12-11, @joshxpierce): a list item's card has "Open in <app>". On the user's click, Uuli brings forward the app the item's message came from. This is a seventh exception to hard rule 4, and the only one that may launch an app that is not running.

Why: the user must always be able to go and inspect the work an item stands for. Show conversation covers what Uuli keeps, but the app has the attachments, the thread and what was said since.

- Only on the user's click on that card. Never at an AI's asking, never from a chat, never on a clock.
- A one-to-one in Messages opens that conversation by its handle; a WhatsApp one-to-one opens by its number. A group, a channel, a mail and every other app open the app alone, and the card says Uuli cannot jump to the message itself.
- The app is named by its bundle id from a fixed table (the apps Uuli reads), never by a path or by words from a message. The link carries only the handle the conversation is keyed by, and is handed to that app by its bundle id, never to whichever app the system would pick. Only an item that came from a message opens anything.
- Nothing is typed, pasted or sent, and nothing is read from the app.
- A scratch copy and a test open nothing.

Code: `openSource` and `chatLink` in `watch/source.ts`, `openApp` in `packages/platform/src/actions/open.ts`, `POST /api/keepers/source`.
