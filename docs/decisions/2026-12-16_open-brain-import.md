Decision (2026-12-16, @joshxpierce). Import Open Brain directly from Supabase with one project and a scoped Database read-only token. Only the user starts an import. Record every outgoing request without credentials or thought content. Never store the token.

A recent list can omit older thoughts. Read every eligible row in batches, respect restricted content and local privacy rules, and report any incomplete import. A retry skips thoughts already kept.

Code in `apps/core/src/lib/server/ai/open-brain.ts` and `apps/core/src/routes/api/import/open-brain/+server.ts`.
