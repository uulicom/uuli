# Workflows

- `tools.ts` exposes the parent tools and prepares launch reviews. `envelope.ts` checks scope. `library.ts` and `parallel.ts` prepare saved playbooks.
- `references.ts` resolves approved request attachments and `team-context.ts` reads shared updates and results. See `docs/decisions/2026-12-28_parent-led-workflows.md`.
- `runner.ts` dispatches and settles workers. `store-types.ts` projects assignments onto the existing run, task and event tables. `wakeups.ts` groups updates for the parent. See `docs/decisions/2026-12-28_parent-led-workflows.md`.
- `revision-evidence.ts` keeps verified discovery results in memory. `revisions.ts` checks the selected local ref, commit, repository and worker checkout. `runner.ts` links a refresh to the previous assignment.
- `git-handoff.ts` provisions, snapshots and integrates isolated checkouts via `../live/worktree.ts`.
- `merge-review.ts` lets the person resolve, resume, undo or retry a stopped merge from the team's Diff (`lib/chats/TeamMerge.svelte`). See `docs/decisions/2027-01-01_windows-team-merges.md`.
- `access-review.ts` handles a parent’s review of expired team access through the worker permission card.
- `modes.ts` and `../live/worker-grants.ts` manage temporary access. See `docs/decisions/2026-12-22_changing-workflow-modes.md`.
- `stand-in.ts` prepares temporary specialists. See `docs/decisions/2026-12-28_on-demand-teammates.md`.
- `posted.ts`, `summary.ts` and `results.ts` connect parent receipts to deliverables. See `docs/decisions/2026-12-22_workflow-receipts-in-the-parent-chat.md`.
- `evidence.ts` resolves parent reads of worker outputs, activity and previews. See `docs/decisions/2027-01-01_parent-inspection-of-worker-results.md`.
