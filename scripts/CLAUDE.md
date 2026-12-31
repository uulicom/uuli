# scripts

- `relay-tail.command` watches staging traffic in Mac daily Dev through a private named pipe. Control-C stops it.

- `build-map.mjs` (`npm run map`): rewrites the live build map's status files in `~/Downloads` (`Uuli-Build-Map.status.js` and `.Uuli-Build-Map.status.json`), which `Uuli-Build-Map.html` reads every two seconds. `--map sessions` writes the map of learning from AI sessions (`Uuli-Sessions-Map.html`) instead. `reset` starts it fresh. Developer tooling only; nothing in the app runs it.

A workspace's own scripts live in its `scripts/` folder (`apps/core/scripts/`, `packages/models/scripts/`).

- `privacy.mjs` generates the sharing inventory. Use `--check` to compare it with the active policy.

- `acp-canary.mjs` (`npm run acp:canary`): probes installed ACP CLIs in an isolated scratch directory with zero user data and emits a closed compatibility scorecard (`--json` or `--markdown`). Developer and pre-release tooling only; nothing in the app runs it.

- `setup-clips.mjs` renders the fixed setup script with the approved voice and FFmpeg during the Mac release build.

## Update Dev

When someone asks to put a change on Dev, use the Mac and Node 24. Start the three signed-in Parallels guests if needed and authorized. Use the normal Mac command approval for host access from Uuli. Never put credentials in a command.

1. Run `node scripts/dev-update.mjs status` in a checkout containing this helper. It prints the Mac checkout and the last deployment receipts. If you started elsewhere, the Mac's `~/.uuli-dev-all/active.json` records the source path. Keep that worktree intact. Recover a partial rollout before starting another.
2. Combine the requested change with the active Dev changes in a separate worktree. Check staged and unstaged changes in the active checkout before choosing a base. A branch name or commit alone can miss them. Preserve existing features including phone pairing. Resolve conflicts, run the affected tests and review new files before staging. Leave private apps, secrets and profiles out.
3. From the combined checkout run `node scripts/dev-update.mjs plan`. It archives tracked working files locally, including staged additions. Review additions, edits and deletions against the last verified Mac build. Stop if unrelated features would disappear. Repeat the plan after any source change.
4. Run the exact `node scripts/dev-update.mjs queue <current-id> <proposed-id>` printed by the plan. This hands one approved snapshot to the existing four-desktop launcher. Tell the user the queued ID and end the turn so Dev can become idle. The launcher waits ten seconds and retries a busy desktop up to three times at 30-second intervals. It never forces a quit. Leave the worktree in place.
5. From outside Dev or on the next turn run `node scripts/dev-update.mjs status <proposed-id>`. Report success only for four verified receipts. Check the changed feature separately. For phone work check the Tailscale listeners on TCP 4615 and distinguish those checks from pairing a real phone.

On failure, check the ID and affected rows in `~/.uuli-dev-all/report.json`. Fix the blocker, then from outside the affected Dev session run `npm run dev:all -- --retry <proposed-id> --only <failed-names>` with comma-separated names. Confirm that the source still matches the plan and no newer deployment has started. Never force-stop a busy desktop or roll back across a storage migration.

For first setup, manual foreground deployment with `npm run dev:all`, or a separate Linux overlay, see [the desktop launcher](../apps/desktop/scripts/dev-all/CLAUDE.md). Test the handoff with `node --test scripts/dev-update.test.mjs apps/desktop/test/dev-all.test.ts`. Dev deployment gives no permission to commit, push, publish, change a release or replace the installed app.

For structured output, append `--json` to status, plan or queue. Use `node scripts/dev-update.mjs verify <build-id>` to check the recorded desktop receipts. A busy result identifies the launch build and targets when known. Only verified exits successfully on verification. These receipts describe the last rollout, not a fresh probe of each desktop.
