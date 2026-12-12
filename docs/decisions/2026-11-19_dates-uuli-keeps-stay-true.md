# Dates Uuli keeps stay true

Decision (2026-11-19, @joshxpierce): past messages hold future dates (a wedding next May). Uuli keeps them and notices when they change.

- **Backfill.** The first Messages reads look a year back for lines with a date still ahead (the last 90 days first, the rest on the next reads: `2026-12-08_messages-read-newest-first-and-say-what-they-missed.md`). Each becomes a dated keeper: what, when, who said it, and the line it came from.
- **One fact per thing, not per mention.** A keeper has a subject key (what plus who), so a later mention of the same wedding updates it instead of adding a second. Its history is kept ("moved from 3 pm to 4 pm").
- **Every fact carries its freshness**: heard once, said again, or on the calendar. The calendar wins when it agrees; when the event changes, the keeper follows it.
- **Change words reopen a fact.** A new message in the same conversation that mentions the subject with "moved", "cancelled", "pushed", "rescheduled", "new date" or "instead" marks the keeper as maybe changed and reads it again (with the user's AI when sorting is on, by rule otherwise).
- **Check-ins before it matters.** 30 and 7 days before a date heard only once, Uuli reads the conversation since; if nothing confirms it, it asks once: "Is the wedding still 16 May?" with Yes, Change, Forget.
- **Past dates retire** the day after, into the day they happened, so the list holds only what is ahead.
- **Confirmed beats heard.** What the user confirmed or put in the calendar sorts first. A date only heard, never repeated and over 90 days old shows as unsure, not as fact.

Why: a store that goes stale gets switched off.

Code: `apps/core/src/lib/server/watch/keepers.ts`, `dates.ts`.
