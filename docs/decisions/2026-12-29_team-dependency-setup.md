Decision (2026-12-29, @joshxpierce). On Mac, approving a team with Auto can include one project dependency install per Auto step in its isolated working copy. Show this on the approval card. Only the final approval grants it. Older approvals still need a separate decision. If install requests are off, ask before turning them on.

A fresh checkout can contain a complete app without its packages. Repeating the same setup question for each teammate stalls a run the person already reviewed.

Keep the existing package registry, audit and sandbox checks. Allow only a supported project install at the checkout root, with package scripts off. Never grant session downloads, Git network access or a general shell through this review. Cancel on a change of mode or session. A temporary preview can reuse installed dependencies and must never install them itself.

See `apps/core/src/lib/server/live/fetches.ts` and `2026-12-07_uuli-installs-tools-with-a-yes.md`.
