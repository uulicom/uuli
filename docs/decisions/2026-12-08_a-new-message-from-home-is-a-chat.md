Decision (2026-12-08, @joshxpierce, after eval 13 gap 3.10): on Home, "write a text to Andre ..." or "reply to Marta" with no open list item from that person is a new message, and a chat writes it. Make something's Reply opens only when an item from the person named is there to reply to.

Why: four testers typed a draft ask on Home and got Make something's Reply with nothing picked and "Draft it" greyed out. Home read every "write a text to X" as a reply and looked for X only among open list items; with none it opened an empty Reply. The same ask in a chat worked.

Code: `apps/core/src/lib/keepers/home-lines.ts` (`boxIntent`); tests in `test/home-lines.test.ts`.
