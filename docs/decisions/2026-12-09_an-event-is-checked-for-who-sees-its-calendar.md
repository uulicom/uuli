# An event is written for who sees its calendar

Decision (2026-12-09, @joshxpierce, round 2b Shape T and owner decision 7 of 2026-12-08; changed the same day by `2026-12-09_rules-are-topics-your-ai-applies.md`): the chat's AI applies the user's privacy rules to an event it puts on a calendar other people see, as it does to anything it writes for someone. Uuli tells it who sees each calendar, as the person said it. No code holds the event's words. Every calendar card, Done line and tool answer names the calendar.

Why: an event went on a calendar nobody named, and a rule kept from clients was never applied to an event on the calendar clients see. A word check in code then held events for words, not meaning. Under the ruling that rules are topics the user's AI applies, the AI decides, told who will read it.

## What holds

1. **The calendar is always named.** An add goes on the calendar named, by its whole title in any case, else the store's default, and the card, the Done line and the tool's answer say which (`Added "Bin day" to the Home calendar, Sat 12 Dec, 7 AM`). A name no calendar has adds nothing: the AI is told the calendars there are and who sees each, as lines judged on the way out like any line.
2. **Who sees a calendar is the person's answer.** Only them, or any of family, work, clients and friends, kept by the calendar's title (`life/picks.ts`). Set in Settings, under "Change your calendar when you ask". Never said: Uuli does not know, and says so. Uuli never reads it from Calendar's own sharing.
3. **The AI is told who sees each calendar.** With the calendar tools on, `read_calendar` ends with one plain line per calendar: who sees it, only them, or that they never said.
4. **The AI applies the rules.** `add_event` and `rename_event` say that an event on a calendar others see is written for them: apply the privacy rules (the chat already tells the AI every rule) to its title and notes, leaving a kept topic out or using its stand-in. When the person never said who sees the calendar, or the AI is not sure a rule covers those people, it reads `list_rules`, then asks the user.
5. **No code holds an event for its words.** A change goes at once or waits for a Yes only by the consent gate, as any calendar change does. There is no held card, no "Who can see it?" on a card and no "Put it on" or "Use a plain title" choice.
6. **Undo and the consent gate are unchanged** (hard rule 5).

Code: `apps/core/src/lib/server/live/calendar.ts` (`seenLines`, `withSeen`), `live/server.ts` (`registerCalendar`, `read_calendar`), `live/calendar-store.ts`, `life/picks.ts`, `lib/chats/CalendarCard.svelte`, `lib/settings/LiveCalendar.svelte`, `routes/api/calendar/+server.ts`, `apps/desktop/helpers/calendar.swift`. Test: `apps/core/test/calendar-changes.test.ts`.
