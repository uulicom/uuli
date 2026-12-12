# Every memory cites its source

Decision (2026-11-20, @joshxpierce): if Uuli pulls data into memory, it must be able to cite it and get back to it.

1. Every stored piece keeps its source: app, conversation (key and name), who (the user or someone else), when, and the app's own id (message row, commit and repo, file path, URL).
2. Every piece quoted in a prompt is numbered with its source line. The AI cites by number and describes a source only as given.
3. Answers carry structured citations, and chats show source chips.
4. A chip opens the source: the line with a few messages around it, read on the Mac from the app's own store, and a way to open it in its app.
5. "Where did that come from?" is answered by Uuli looking up the reference, never by the AI.

Built: 1 for the writing corpus (memory's `writing` table), 2 (`writing/cite.ts`, `recall/used.ts`), and 3 as chat source chips. Not built: 4 and 5.

Why: a chat quoted one of the user's own sent messages and, asked where it came from, invented a thread that did not exist. The piece carried no source.
