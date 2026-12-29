# Workflows

The run store records approved chat handoffs. Keep provider selection in the user's
review and keep grants in the existing chat and session paths. Never replay a turn on boot.
A completed or findings report survives a failed final provider message. Stop and
quota pauses still take priority. Settlement still evaluates checks and blockers.

Run modes and active sessions follow `docs/decisions/2026-12-22_changing-workflow-modes.md`.

A parent's `requestedPermissions` only pre-fills the launch card. `reviewSelection`
validates the human's choice for isolated checkouts. Each approved stage records
that choice. Scoped stages use Uuli's managed tools, even in Auto. Plan stays
read-only. Only the active worker's linked session gets a temporary grant
(`live/worker-grants.ts`). Stop, folder or session changes, Private Mode, turn
end and restart remove authority. Keep standing grants out of the session file.
Delegated checks revalidate the full command in `live/worker-commands.ts` and run
offline with the checkout read-only. For the Auto launch shortcuts see
`docs/decisions/2026-12-28_auto-workflow-permissions.md`.

Chat plans, item expansion and checkout integration follow
`docs/decisions/2026-12-28_dynamic-team-plans.md`. The reviewed template lives
in the run events. The active steps and individual assignments live on the run.

Parallel steps with identical inputs can use `team_message` when the launch
review enables coordination. See `docs/decisions/2026-12-28_parallel-worker-messages.md`.
The run lock and task claim bind each message to its sender. Read messages as
fenced context. A teammate cannot approve work or satisfy a dependency.

Live plan changes and temporary teammates follow
`docs/decisions/2026-12-28_adaptive-workflows.md` and
`docs/decisions/2026-12-28_on-demand-teammates.md`.
