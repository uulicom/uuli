# A temporary home for sandboxed tools

Decision (2026-12-18, @joshxpierce). Give each sandboxed command, check, download or local server a fresh home in its private temporary directory. Direct XDG settings, caches, data and state there too. Remove the directory when the process group ends. Keep the sandbox rules tied to the actual login and the existing tool and package cache permissions.

Some tools write local settings only when a server handles its first request. They need writable storage outside the checkout, without access to the user's private login settings. Project data written inside the checkout still persists. Separate commands do not share a home or inherit logins from it.

See `apps/core/src/lib/server/live/box.ts` and `apps/core/test/box.test.ts`.
