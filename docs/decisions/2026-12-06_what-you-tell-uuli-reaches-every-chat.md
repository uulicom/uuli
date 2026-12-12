# What you tell Uuli reaches every chat

Decision (2026-12-06, @joshxpierce: a noted fact is used in every later chat and listed in Memory, where it can be edited or deleted): what the user told Uuli fills a recall budget of its own, on top of the rest (a chat's holds about 25 lines), so other context never squeezes it out. The few lines nearest the question go first, then lines that name a time, then the rest nearest first. Memory lists every line under "What you told Uuli", beside the corrections, with Edit and Remove, and its search finds them. When a message asks a question and says "remember" part way through, only what the ask opens is kept ("Remember futsal is Thursdays" keeps "Futsal is Thursdays").

Why: in the fourth blind test, five testers saw "Noted" and then a new chat that did not know the fact. A quarter of the chat budget held about seven lines, and lines naming a time went first, so the sizes and budget one tester told a chat were cut. Memory listed only corrections.

Code: `apps/core/src/lib/server/recall/` (`TOLD_BUDGET`, `NEAREST_TOLD`), `learned.ts` (`editTold`), `keep-told.ts` (`factWords`), `routes/(app)/memory/+page.svelte`, `lib/cares/WhatYouTold.svelte`.
