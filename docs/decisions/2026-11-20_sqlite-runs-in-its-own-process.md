# SQLite runs in its own process

Decision (2026-11-20): each SQLite query runs in its own child Node process (`process.execPath` with a script passed as a string). Do not reopen without a measured reason.

Why: a slow query never stalls the server, a query past its time limit is killed, and no extra file ships beside the bundle. `node:sqlite` has no interrupt, so a query stops only when its process ends. A worker thread is faster but cannot be stopped: a timed-out query there kept the app from exiting.

Code: `packages/platform/src/sqlite.ts`.
