# Start Dev over with a disconnected profile

Decision (2026-12-22, @joshxpierce): Reset (dev) clears this desktop Dev profile after confirmation. It must leave no active provider, watch settings, session grants, chats or collected memory. Reconnect during setup. The old trial reset kept collection on and a background sort could start before setup.

Restart the core in the existing window. Require both the supervisor's reset exit code and a single-use request from that supervisor. Validate the Dev home before clearing profile state or starting any readers. Leave production, projects, exported files, downloaded models, logs, system permissions, Keychain and provider sign-ins alone.

See `apps/core/src/lib/server/dev-reset.ts` and `apps/desktop/scripts/dev-profile.mjs`.
