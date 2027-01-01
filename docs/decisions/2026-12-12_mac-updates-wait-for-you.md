Decision (2026-12-31, @joshxpierce): Installed desktop apps check at launch and hourly by default. Opening Uuli never waits for an update. Choose Download in the banner or Settings, then Install after verification. Dismissing a version leaves it in Settings. A brief celebration runs once per version, with static emoji for reduced motion.

Offer each newer stable release to everyone on the next automatic or manual check. With a small user base, there is little benefit to delaying updates for most people. Revisit staged releases as the user base grows.

Stable is the default for existing and new installations. Mac users may opt into Alpha for earlier testing. The shell also checks GitHub’s public release list for numbered Alpha prereleases and uses the higher eligible version. The final Stable outranks its Alphas. Switching clears pending offers and restart approval without downgrading. Separate signed drafts keep experimental builds out of the Stable feed.

Restart approval applies only to this version in this session. A missed overnight window expires. Linux requires interactive system approval. Check for withdrawal, verify the signed package and confirm the app is idle before restarting.

For 0.0.20, Install goes straight to the idle checks when nothing is running. Otherwise show the work with links back to its chats. Closing the review leaves work alone. Wait and restart keeps every run protected and offers Review and Cancel restart in the banner. Scheduled updates only wait.

Stop all and restart applies only to the reviewed turns, agent runs, local previews, live decisions and terminal sessions. A queued chat message stays in history without running. An SSH disconnect can leave remote work running. Saves and sends must finish. Run the same idle checks again, including the final terminal reservation. Never stop new work that appeared later.

The authenticated updater poll carries terminal chat IDs, tab numbers, kinds and version-specific close keys. Only that shell can close those tabs, and a stop reply cannot also install. No terminal output, paths, commands or grants cross this boundary.

See `apps/desktop/src-tauri/src/update.rs` and `apps/core/src/lib/server/updates.ts`.
