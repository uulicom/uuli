Decision (2026-12-08, @joshxpierce, after eval 13 gap 3.17): the heading of "What this answer changed" counts what is done beside what waits ("1 changed, 1 waiting for your Apply"). It says "nothing on disk has changed yet" only when nothing has.

Why: Fatou, Arjun and Callum saw "Ready for your Apply: nothing on disk has changed yet" above a row marked Done with Undo. The heading counted only the waiting rows.

Code: `apps/core/src/lib/chats/change-head.ts`, `ChangeCard.svelte`; tests in `test/change-head.test.ts`.
