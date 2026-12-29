Decision (2026-12-28, owner): A chat can propose a reusable team plan with a step for each item an earlier worker identifies. The person reviews the plan, workers, limits and permissions before anyone starts.

For each item the planner supplies titles and briefs. Live plan changes follow `2026-12-28_adaptive-workflows.md`. It cannot select new agents, increase concurrency or grant access. A results-only plan uses read-only chats. For code, each item gets its own isolated checkout. An approved integration step combines eligible text edits from finished checkouts with the same base in a fresh copy, with Undo. The person’s checkout stays untouched. Conflicting edits need resolution before review. A bounded review loop can send identified blockers back to the responsible builders.

Script, dependency and other changes that require a second look pause before any files are combined. Activity rebuilds the proposed file review from the saved worktrees, including for existing interrupted runs. Apply and resume approves only the displayed changes in that step. A changed input, a different checkout or a later revision requires a new review.

This lets a person delegate a ticket before knowing how much independent work it contains and receive one review of the combined changes.

Code in `apps/core/src/lib/server/workflows/expansion.ts` and `integration.ts`.
