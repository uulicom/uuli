# Home leads with one idea

Decision (2026-12-10, @joshxpierce): on Home, Uuli's ideas sit under the ask box and above Now, one at a time: one card whole, the next two peeking under it, dots for where the user is, Next idea, Not for me (Already sorted on a guess) and Start. The ask box stays first, so the user can still ask for anything. The idea's Start is Home's one filled button, unless the first thing in Now is overdue: then the overdue item keeps it. An open picker, a breather and a ready reply still come first. When every idea has been seen, the card says so and offers them again.

Why: a list of six suggestions blended into the rest of Home and none was read. People take in one idea at a time, so each gets the room and the button.

Code: `apps/core/src/lib/ideas/IdeaDeck.svelte`, `filledButton` in `lib/keepers/filled.ts`; tests `apps/core/test/ideas.test.ts`, `test/due-picker.test.ts`.
