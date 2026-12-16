Decision (2026-12-16, @joshxpierce): Compare each Open Brain row against its last import by project, row ID and content. Update untouched copies, skip matches and keep local deletions. When both changed, keep the Uuli version unless the person chooses the incoming version. Never write back to Supabase.

Creation time cannot tell which edit was intended. An explicit local correction should survive a later import. Keep only fingerprints and a local claim link for comparison. Review is local to the import screen. Removing the whole import clears its links but preserves individual deletions.

Code in `apps/core/src/lib/server/import/open-brain.ts`.
