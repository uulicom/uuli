# Find what you said or saw, by what it was about

Decision (2026-11-27): Uuli finds a moment of the day by what it was about, not only by its day, and the open list items nearest a question. "When did I last look at kiln prices?" reaches the page, file or message that answers it, even with no day named.

- **What it finds.** At most 8 moments nearest the question in meaning and none after the time asked (`FIND_MOMENTS`), and at most 4 open list items (`FIND_KEEPERS`). Each line says its kind, who it was with, its calendar date and what it was.
- **Each moment is embedded once, on the Mac**, by a processor right after the one that writes the day's moments (`processors/moment-vectors.ts`). Where no model can run it reads nothing, so it never holds back the clean-up of the events it would have read.
- **Words go only as the exit allows.** Each line is built through its caller's gate. Someone else's words (their message, a list title they wrote, a window title) go only where that exit fences them, with the AI's tools on or off (`2026-12-04_a-chat-reads-their-words-fenced.md`). The user's own words (a message they sent, their reply on a list item) go fenced on every exit that carries data, `search_thoughts`'s find search included. Every other MCP tool still carries no reply.
- **A line the user sent is theirs by the store.** Whose a line is comes from `from_me`, never from its words: a line they forwarded or pasted goes fenced after "You:" like any other (`2026-12-09_everything-found-is-fenced-and-names-match-as-written.md`).
- **Guarded twice:** on all its words before anything is cut, and again as it leaves. What is held is counted by category.
- **Outside the packed evidence.** The lines are their own part of a request (`findPart`), so they never crowd what recall packs.
- Code: `apps/core/src/lib/server/recall/find.ts`, `searchMoments` in `packages/memory/src/moments.ts`. Tests: `apps/core/test/recall.test.ts`.
