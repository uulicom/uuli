# Local logical recovery rehearsal

Run `node --test packages/memory/test/archive.test.ts` with invented records. Set `UULI_TEST_DB=postgres` for the native engine when its assets are installed. This internal module has no application entry point. Existing password exports are unchanged.

The caller supplies a fresh random 32-byte key. A repeatable read captures the selected database fields in a single snapshot. PostgreSQL serializes rows so large integers, byte arrays and date values survive. Pages compress independently before AES-256-GCM encryption. A random header, position and table are authenticated with every block. The reader requires an authenticated terminator per table and rejects trailing data. It populates a new disposable database in one transaction, resolves nested folders and advances sequences. Full-text columns regenerate automatically. Vector columns stay empty.

## What the rehearsal covers

- Conversation text, checked attachments, saved artifacts, folder structure and task details. Some display metadata, including tool traces and message sources, is omitted.
- Personal memory, claims and links, rules, calendar and app history, moments, event log, passages, writing, nodes and edges. This includes sensitive source material. There is no permission to upload it.
- Agent and workflow definitions as data only. The rehearsal never runs them.
- Only four settings for retention, forgetting, reset boundaries and calendar freshness. The destination keeps its own schema migration state.

## Before customer use

Keep this format internal. The encrypted blocks currently reside in memory and a page over 64 MiB fails. Plan bounded streaming, schema migration fixtures, cross-engine recovery, reviewed key handling, encrypted file inventory, and independently verified checkpoints. The test inventory makes new public tables and fields visible for review.

Files outside the database, including local and Documents drafts, generated chat media and worktrees, are absent. The rehearsal skips queued replies, connections, grants, run state, Undo, most preferences, logs and diagnostics. Review nested JSON, private chats, action references, source exclusions and credentials before widening its scope. Never activate restored actions, permissions or connected tools. Reconcile current deletion and expiry rules before any preview. Rebuild embeddings locally before using semantic search. Never substitute a snapshot for a verified restore.

Account enrollment, subscription gates, transport, retention enforcement across versions and recovery into a live profile require separate work.

The internal file helpers use a size-prefixed binary format, owner-only temporary creation and a same-directory hard link to publish the completed file without overwriting an existing archive. Filesystems without hard links fail closed. The caller supplies a trusted local directory and manages the key separately. Rehearsals cap encrypted data at 256 MiB and 100,000 blocks.
