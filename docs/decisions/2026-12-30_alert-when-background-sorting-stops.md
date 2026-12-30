# Alert when background sorting stops for over an hour

Decision (2026-12-30, @joshxpierce): When AI background sorting stays paused for at least one hour, Uuli escalates the pause to a clear alert across the app banner, the menu bar brief and one silent Mac notification per outage.

Background sorting runs while the main window is closed or hidden. An in-app banner alone can go unseen for days when a sign-in expires or provider output breaks.

- Track when an uninterrupted provider pause starts in the running core (`since`). After one hour (`SORT_STALL_MS`), mark the notice stalled.
- Resurface the dashboard banner even if the initial pause notice was dismissed, with caution styling and plain copy stating sorting has been stopped for over an hour.
- Place a fixed alert line first in `/api/menu` while AI sorting is enabled and stalled.
- Deliver at most one silent Mac notification per outage through `/api/notify` when notifications are enabled and outside protected time. Never quote provider output or message text.
- Record `stdoutBytes` and a closed `stdoutJson` category on `cli.ended` and `stalled` on `provider.health` without retaining stdout contents.

See `apps/core/src/lib/server/ai/health.ts`, `apps/core/src/lib/shell/ProviderNotice.svelte`, `apps/core/src/routes/api/menu/+server.ts` and `apps/core/src/lib/server/notify.ts`.
