Decision (2026-12-28, @joshxpierce): Installed desktop apps check at launch and hourly by default. Opening Uuli never waits for an update. Choose Download in the banner or Settings, then Install after verification. Dismissing a version leaves it in Settings. A brief celebration runs once per version, with static emoji for reduced motion.

About one in ten installations sees each release during its first three hours. Save the draw locally so repeated checks and relaunches keep the same answer. Manual checks respect the same window. Use the public GitHub release publication time. If unavailable, wait at most three hours after first seeing the release. No cohort or device identifier goes to GitHub. Older installers keep their previous behavior until upgraded.

Restart approval applies only to this version in this session. A missed overnight window expires. Linux requires interactive system approval. Check for withdrawal, verify the signed package and confirm the app is idle before restarting.

See `apps/desktop/src-tauri/src/update.rs` and `apps/core/src/lib/server/updates.ts`.
