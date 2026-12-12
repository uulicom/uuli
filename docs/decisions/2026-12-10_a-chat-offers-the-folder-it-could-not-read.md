Decision (2026-12-10, @joshxpierce): when a chat's read tool is refused only because a folder is not one Uuli reads yet, or is set to titles and dates only, the answer shows "Let Uuli read <folder>?" with one button. Yes adds the folder the way Settings would: a new folder joins the picked folders, and a titles-only folder is read in full. Then the question is asked again, when that answer is still the chat's last line. Not now changes nothing. The AI is told the user sees the button, and does not send them to Settings.

- Offered: a folder that exists outside the home on another drive (`/Volumes/<drive>` and below), `/Users/Shared` and below, or a folder of its own at the disk's top level. For a file, its own folder is offered.
- Never offered: what a hard rule keeps out (`~/Library`, a hidden folder, `.git`, a key or secrets file, Uuli's own data), the disk itself, `/Volumes` itself, a system folder, or another person's home folder. Not in a scratch copy, which reads no picked folder. Mac only.
- The server checks the folder again on Yes, and only for a folder that answer offered. It never trusts the page.
- The repeated answer keeps nothing its turn already noted.

Why: asked to read a document in a folder Uuli could not open, a chat answered that the folder was out of reach and stopped. The user had to find the setting themselves. The write tools already offer "Let Uuli save in <folder>?" (`2026-12-07_uuli-writes-on-the-mac.md`); reading gets the same one press.

Code: `apps/core/src/lib/server/live/read-asks.ts`, `answerReadAsk` and `askAgain` in `apps/core/src/lib/server/chats.ts`, `apps/core/src/lib/chats/ReadAskCard.svelte`; test `apps/core/test/read-asks.test.ts`.
