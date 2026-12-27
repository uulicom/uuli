Decision (27 Dec 2026, @joshxpierce): Closing a desktop window keeps Uuli and its running work available by default. Users can turn this off in Settings. On Linux the window minimizes so people without a tray can return. Confirm explicit quit during active work. Updates wait for work, previews and terminals to finish.

The desktop owns terminals. The core owns turns and previews. A WebView can reconnect with a sequence number and receive complete replacement views. Keep up to 5,000 display events per live run, coalescing large gaps and bounding the delta history. Periodic local checkpoints use a fresh in-memory key and are removed when the run ends. They do not revive a dead provider or persist access after process exit. Suspend execution clocks through sleep, keeping permission expiry on wall time.

See `apps/core/src/lib/server/live/session-supervisor.ts` and `apps/desktop/src-tauri/src/tray_lifecycle.rs`.
