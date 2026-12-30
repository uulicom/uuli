# apptime

App time: how the user spends time in apps, for recall, the MCP server's `app_time` and the reveal. Paths are from `apps/core/`. Decision: `docs/decisions/2026-11-27_app-time-counts-only-what-uuli-saw.md`.

The chat's AI asks for app time with typed days (`app_time` in `live/read-day-tool.ts`, `docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md`). It gets the period as totals, kinds of app, switches, the most-made moves, time away and, for one day, the order (`lib/server/apptime/`). No code reads a message for its period.

- `period.ts` `periodBetween({ from, to, weekdays, byMonth, everything })`: the period typed days name, whole calendar days from midnight, stopping at now. A value that is not a day, a `from` ahead of today or a weekday outside 0 to 6 is refused with a sentence. `everything` starts on the first day Uuli has (`EVERYTHING`).
  - With no days: a typical day over the 14 calendar days before today (`typicalDay`).
  - `lastWeek(now)`: Monday to Sunday before this week, for the person model.
- On Linux, `history.ts` returns `unavailable` for the historical source. Only the watcher's own foreground samples can fill this record. Never infer use from an installation, a file change or the last active app across a gap. `context.ts` describes coverage without suggesting a permissions change. See `test/live-history-linux.test.ts` and `test/watch-linux.test.ts`.
- On macOS, `history.ts` combines two records without overlapping them.
  - Before the cutoff (`historyCutoff`: the earlier of `watch.started` and the first focus moment, `firstNoted`): Screen Time's Biome AppUsage stream (never the front-app streams, which count an idle Mac as use), copied into memory's `app_history` at most every 10 minutes, only with the Full Disk Access switch. Each copy reconciles the window macOS still holds. Keep older history and leave identical rows in place.
  - `importAppHistory` reports `ScreenTime` (on, off, no access, unreadable). Off: nothing copied, and the coverage line says "Screen Time is off on this Mac".
  - From the cutoff: the watcher's focus moments plus the current stretch (`currentFront`), trimmed to times Screen Time saw use (`clipToUse`). Biome may take idle time away, never add it.
  - `rules.ts` builds guard rules without importing the sweep, whose imports lead back to recall.
- `context.ts` `appTimeContext(gate, period, now)`: the block recall sends as "Their app time" (cite `apps`), after told lines and cares and before the day; for a question about days gone by it goes with the day, in the day's budget (`recall/past.ts`).
  - `appTimeFor(period, gate, now, { order, app })`: `app` keeps one app by its exact name; a held app is never named back. Their words are never sent from this read.
  - App names pass the caller's gate (`sayableSpans`).
  - Block order: heading, coverage line, totals, `APP_TIME_LIMITS`, By app, then the rest (`describeAppTime` splits `summary` and `detail`). A tight budget drops lines from the end.
  - A chat's prompt, drafting prompt and the panel's open with `todayLine` (`today.ts`): date and clock time, never the time zone. The panel's AI dates the user's own "tonight" and "tomorrow" from the date line and the days ahead, as a chat's does (`docs/decisions/2026-12-08_tonight-is-dated-on-the-mac.md`). A chat reads no word for a day: its AI has the date line and the days ahead, and asks with `read_day` by date (`docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md`).
  - `appTimeFor(period, gate)` serves MCP `app_time`; `appTotals` gives one period's totals and `revealAppTime` the reveal's last 30 days, from the same gated read, so every exit gives one number. `kinds.ts` names each app's kind.
- The front-app source (`sources/front.ts`) keeps stretches from `MIN_SPAN_MS` (15 s) and counts the lock screen, the screen saver and `IDLE_AWAY_MS` (5 minutes) without input (`HIDIdleTime` from `ioreg`) as away. `/api/day` and the day context leave out older `loginwindow` moments.
- Tests: `test/apptime.test.ts`, `test/apptime-chat.test.ts`, `test/mcp-reads.test.ts`, `test/past-day.test.ts`, `test/read-day-tool.property.test.ts`.
