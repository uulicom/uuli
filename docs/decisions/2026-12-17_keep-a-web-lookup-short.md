# Keep a web lookup short

Decision (2026-12-17, Uuli). Ask for one focused public search with up to two follow-ups. Use low reasoning for the lookup when the selected Codex model supports it. Stop that lookup if Codex attempts more than eight native searches or runs out of time.

A nested search can keep researching until the whole lookup times out. The chat needs to know when it received no findings so it can continue work that already has support. Its other tools stay available.

See `apps/core/src/lib/server/live/web-search.ts` and `live/server.ts`.
