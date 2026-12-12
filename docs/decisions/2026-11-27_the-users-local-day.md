# Every date is the user's own day

Decision (2026-11-27, @nickd-ai): every date Uuli stores, reads or shows is a calendar day on this computer's clock, worked out in one module, `packages/contract/src/day.ts`. Dates read in one style everywhere, built by hand. The 4 AM user day groups things only: `2026-12-06_every-date-you-read-is-the-calendars.md` replaces this file's 4 AM rules for what a person reads.

- **A day is a date, never an instant.** A day is written YYYY-MM-DD; an all-day due is a `{ day }`, never a midnight. A time is an instant. Day steps count calendar days, so a clock-change day is 23 or 25 hours long.
- **"Local" means the zone Uuli's process runs in**: the Mac's, or `TZ` when set. If the Mac's zone changes while Uuli runs, Node may not see it until a restart; accepted.
- **A day's due ends at its midnight.** Every reader asks the one `dueEnd`; no item stores its own end. A timed due is overdue the moment its time passes.
- **This week runs through Sunday.** On Saturday and Sunday nothing after tomorrow is "this week". Seven days back still counts as overdue.
- **One date style.** "23 Nov, 9:12 PM", "23 Nov, 5 PM" on the hour, "23 Nov" for a day alone, the year only outside the current year. A due reads "Today, 6 PM", "Tomorrow" or "Yesterday", a short weekday ("Tue") 2 to 6 days either way, else the date; a past due reads "Was due Tue". Built by hand, never from the locale, which changes with the Mac's language.
- **Why.** Places that each worked out the day their own way, and all-day dues stored as instants, showed a date a day early west of Greenwich and called an all-day item overdue on its own day.
- Tests: `packages/contract/test/day.test.ts`, in several zones in one process. Callers not yet moved onto the module keep their own copies until they are.
