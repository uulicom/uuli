# App time counts only what Uuli saw

Decision (2026-11-27, @nickd-ai): a stretch in the app in front ends one look after the last look that saw it. A sleeping Mac is not use. Idle time is away unless the app in front holds the display awake.

- **Uuli looks every 20 s** (`FRONT_MS`); each look notes when it saw the app.
- **A gap longer than two looks ends the stretch** (`SLEPT_MS`, 40 s) at the last look plus one interval (`stretchEnd`), and a new one starts at waking. Node's timers do not fire while the Mac sleeps, and sleep, a napped process and a closed lid all mean Uuli did not observe, so that time is not counted. `currentFront(now)` ends the stretch in front the same way.
- **Five minutes without a key or pointer is away** (`IDLE_AWAY_MS`); the stretch ends at the last input.
- **Unless the app in front holds the display awake.** A video or a call moves no key. Once idle reaches five minutes, Uuli reads `pmset -g assertions` (no permission needed) and keeps counting while the front app's own pid holds `PreventUserIdleDisplaySleep` or `NoDisplaySleepAssertion`. Another app's hold counts for nothing. When the hold ends, the stretch ends at the last look the hold counted, so a 40-minute call stays 40 minutes.
- **Why.** A Mac that slept with one app in front counted the night as use, and a video watched with no input counted as zero. The gap rule ends the stretch before idle time is read.
- **Limits.** Off the Mac only the gap rule applies. A hold taken by a helper process rather than the front app (a browser playing video in a separate process) is not counted.
- Code: `apps/core/src/lib/server/sources/front.ts`. Tests: `apps/core/test/front-stretch.test.ts`.
