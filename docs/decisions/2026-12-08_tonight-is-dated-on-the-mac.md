# "Tonight" is dated on the Mac

Decision (2026-12-08, @joshxpierce, eval 13 fixes; rewritten 2026-12-09): a chat or panel prompt opens with the user's own date and clock time, read on the Mac, and the calendar of the days ahead. The date line says to go by it when the user names a day or time it does not fit, as in the small hours. The AI dates the user's "tonight", "today" and "tomorrow" from these; no code reads the message for them.

Why: in eval 13 Priya said "futsal tonight 7:30" at 3:37 AM on Thursday. Her note became Wednesday and her plan said both "tonight" and "7:30 AM Friday". The first fix read her words on the Mac (`saidDays`); on 2026-12-09 the owner ruled that code reads no word of a message for a day (`2026-12-09_the-ai-asks-for-a-day-by-its-date.md`, `2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md`), so the date line and the calendar of days carry it.

Code: `apps/core/src/lib/server/today.ts` (`todayLine`, `daysAhead`), `ask.ts`, `overlay.ts`.
