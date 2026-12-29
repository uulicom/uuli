Decision (2026-12-29, Josh): Give each parallel assignment its own chat. Continue fixes in that chat and checkout. A human can return blocking findings to selected assignments in one review action. Each builder’s completion wakes the parent to check the group, integrate the latest branches and ask the reviewer to check again.

Show the latest provider-reported percentage of context remaining and consecutive failures with the assignment. Leave missing context unknown. A parent can fork the last completed snapshot into a fresh chat if the worker is looping or has less than about 20 percent remaining.

See `apps/core/src/lib/server/workflows/review-return.ts`, `runner.ts` and `wakeups.ts`.
