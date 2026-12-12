# Uuli changes your calendar when you ask

Decision (2026-12-08, from the blind testers of 7 Dec: Arjun asked for two blocks on his calendar and got an .ics file in Downloads; Marcus's game moved from 9 to 11 and his calendar kept saying 9): a chat may add, move, rename and remove events on the user's own calendars. A change whose call rests on the user's own typed words this turn is made at once, with Undo under their message. Any other change waits on a card for their one-tap Yes. Uuli never opens, focuses or scripts Calendar (hard rule 4).

Why: Uuli reads the calendar and knows when it is wrong. Telling the user to fix it themselves, or handing them a file to import, is work Uuli can do with an Undo.

## The tools

- On `/mcp/local`, only in a chat, only with the calendar read and "Let Uuli open files when you ask" on:
  - `add_event(title, start, end?, all_day?, calendar?, notes?)`
  - `move_event(id, start, end?)`
  - `rename_event(id, title)`
  - `remove_event(id)`
- `read_calendar` gives each event's id in a chat that has these tools.
- Exact minutes and the zone are kept: a time the AI gives is read with `readToolDue` in the user's zone, an all-day event stays all-day.
- Only the user's own calendars. An event someone else organised (an invitation) and a calendar that cannot be changed are refused, and the AI is told it may offer a reply instead.
- The calendar is always named: an add goes on the calendar named, else the default, and a name no calendar has is refused with the names there are. A new title is checked for who sees its calendar first (`2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md`).
- One occurrence of a repeat moves alone. The rest of the series stays.
- The AI is told never to make an .ics file for an event (`live/calendar-rule.ts`).

## At once, or on a Yes

- The consent gate decides (`2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md`): a change is made at once when the tool call's `because` is found in what the user typed this turn. Every calendar change can be undone, so nothing else is needed. A bare yes to a change Uuli offered in its last answer is such a `because`.
- Otherwise a card waits: "Yes" and "Not now". Nothing changes until Yes. A held event waits for the person's choice whatever was asked (`2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md`).

## Fix and Add to Calendar

- When the calendar still says one time and the time that stands (one the user told Uuli) is another, an answer that names the event gets a Fix card under it: `"Under-9s football" is Sat 12 Dec, 11 AM; the Family calendar still says 9 AM`. At most three a turn, once per event per chat, never beside another card for the same event, with the calendar's day when it is another day (`2026-12-08_a-calendar-card-keeps-up-with-its-event.md`).
- "Add to Calendar" on a list item with a date puts it on the calendar at once, with Undo. On Windows it still makes an .ics file.

## The answer says only what a tool did

- What changed is said by the calendar cards under the user's line, a change still waiting with its Yes. Since `2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md` no line is read from the answer's words about a change it claims.

## Undo

- Every change is kept with how the event stood before and after, in Uuli's data (`changes/calendar.json`, kept 30 days).
- Undo puts it back: an add is removed, a move or rename goes back, a removed event comes back. Undo refuses when the event is no longer where Uuli left it, so it never overwrites the user's own later change.
- The card under the user's line is the record; Part Q's "What Uuli changed" can read `calendarChanges()`.

## Where a change is written

- On the Mac, in the app: through EventKit, by a small helper the app carries (`Resources/server/bin/uuli-calendar`, built from `apps/desktop/helpers/calendar.swift` when staged). It takes one JSON request on stdin and answers on stdout. macOS asks once, for Uuli, the first time a change is wanted or from the Settings button. "Write only" access allows adds alone.
- In a scan copy (`UULI_SCAN_HOME`): the copy's own `Calendar.sqlitedb`, so evals and tests never touch a real calendar.
- In development without the app: no change. The AI and Settings say changes need the app.

## The switch

- "Change your calendar when you ask" (`AccessChoice.liveCalendar`), in Settings. On until the user turns it off (@joshxpierce, 2026-12-10: `2026-12-10_switches-that-send-nothing-start-on.md`); macOS asks the user the first time a change needs its yes. Off: no calendar tools, no Fix cards.

## What leaves

- Nothing new. The change happens on the Mac. The tool calls are the user's own AI's, recorded in the ledger as `live:add_event`, `live:move_event`, `live:rename_event` and `live:remove_event`.

## Measured (7 Dec 2026, copies of invented people)

- Marcus: "move the game on my calendar from 9 to 11 tomorrow" moved Saturday's game (one occurrence of a weekly repeat) to 11 at once, with a card. Undo put it back to 9. One AI call.
- Arjun: "Put two blocks on my calendar" added both, at 10:00 to 11:30 and 2:15 to 3:30 PM exactly, in his own calendar, no .ics. Undo took one off. One AI call.
- The EventKit helper was built and asked for its status only (`not-asked`). It was not run against a real calendar, so no prompt was raised and no real event changed.
