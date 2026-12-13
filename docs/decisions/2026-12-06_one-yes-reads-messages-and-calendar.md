# One yes reads messages and the calendar, and notes the day

Decision (2026-12-06, @joshxpierce, from the ease-of-use review): the first run asks one plain question before "Read my Mac": "May Uuli read your messages and calendar? This is what fills your list. It stays on this Mac." Yes or Not now, and neither is picked for the user. A yes turns on both the "Messages and chats" and "Your calendar" switches, and turns on noting the day once the first read is done. Not now explains what Uuli cannot track without access. Continue without access confirms that choice and leaves all three off. After a yes, the review before the scan explains when Note my day starts and where to pause it. Full Disk Access is asked right after the yes, because that is when it is needed; the user can go on without it, and the yes is kept.

Why: two small switches among 41 controls meant most new users got no list, and noting the day needed one more click on Home. One explicit yes still keeps hard rule 2. Each switch keeps its own row in "Choose what it reads" and in Settings, and noting can be paused or turned off there.

Code: `apps/core/src/lib/flow/AskReads.svelte`, `apps/core/src/lib/flow/read-my-mac.ts`, `apps/core/src/lib/server/note-after-run.ts` (`POST /api/run?note=1`).
