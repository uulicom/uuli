Decision (2026-12-17, product owner)

Let people choose individual files or all eligible files for a local commit in a work session. Keep the rest available for later commits. Select verified session changes by default.

Older successful commands recorded the paths of large batches without file versions. Let the user explicitly include those regular project files after confirming that the commit includes all current edits. Keep this choice out of automatic commits. Require a new review if the checkout or file versions change. Failed commands, unrelated work, pre-existing edits, links and nested repositories stay outside this choice.

See `apps/core/src/lib/server/live/changes.ts` and `apps/core/src/lib/chats/WorkSession.svelte`.
