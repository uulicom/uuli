Decision (2026-12-08, @joshxpierce, after eval 13): a blind run's copy keeps each AI call's system text, prompt and answer as a file in its `ai-debug/` folder, and each person's clock starts at 21:00 where they live, on their persona's weekday. Eval 14 is the first run at that hour.

Why: eval 13's causes had to be rebuilt by hand, since `ai-debug/` held only Claude Code's own logs. The clock kept the real time of day, so a run started at noon in London put Priya at 3:37 AM, where "before 4 AM is still yesterday" changed her answers. 21:00 comes after every line the persona files date today (the latest at 20:51), so no message is ahead of the clock. A run with `--wave` lasts longer and would pass midnight, so `--hour` sets another hour.

What holds: only a copy of an invented person (`UULI_SCAN_HOME` set, `UULI_HOME` its own, never the app) writes the files, readable by this user alone; a real user's app never does.

Code: `apps/core/src/lib/server/ai/call.ts` (`keepExchange`), `tools/blind/run.ts` (`shiftFor`, `atHourIn`, `PERSON_HOUR`).
