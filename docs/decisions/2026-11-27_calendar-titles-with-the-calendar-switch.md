# Your AI sees calendar titles with the Calendar switch, never notes, places or who is invited

Decision (2026-11-25, @nickd-ai): calendar titles follow the Calendar switch the user already has, with no new toggle. With it on, the AI the user connected sees their event titles through `who_am_i` and `my_day`. It never sees an event's notes, its place or who is invited.

- **The switch says so:** "Your AI sees event titles too, never notes, places or who is invited." (`apps/core/src/lib/switches.ts`).
- **Two tools carry titles.** `who_am_i` gives the coming week's events and the repeating ones, titles and when only (`calendarOf` in `person-model.ts`); `my_day` gives a day's events by hour. Each exit's gate has a calendar policy, true for these two only (`EXITS` in `apps/core/src/lib/server/gate/index.ts`), and reads the switch when it opens.
- **No other MCP tool says a title.** A stored calendar item carrying a title is left out of `search_thoughts`, `list_buckets` and `explore` (`maySayNode` in `gate/calendar.ts`). A chat, the panel and Make something still get titles from recall.
- **An invite's title is someone else's words**, so it goes alone in a block whose tag is new every answer, and What your AI hears shows it with no That's wrong. On an exit that may not carry titles it is left out, not counted as a rule's hold.
- **Places and invitees stay on the Mac.** The reader keeps an event's place, its calendar and how many people are on it, never who; no exit sends a place or a person with an event (`sayable` in `watch/moment.ts`). Notes are never read (`packages/funnel/src/calendar/read.ts` selects none).
- **Guarded and counted** like every line: each title passes the gate's rules as it leaves; the ledger keeps counts only.
- **Why.** One yes per source should cover what the user's own AI may see of it, with other people's words fenced. A place and a guest list say more about other people than the user's own plan does.
- Tests: `apps/core/test/gate.test.ts`, `mcp-reads.test.ts`.
