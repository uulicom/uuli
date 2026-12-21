# Run a saved development configuration as the Mac user

Decision (2026-12-19, @joshxpierce). Installed Uuli for Mac and daily Dev default to a sandbox. A user may opt a named launch configuration into Mac account access. Task runners can then use their normal temporary directories, network, app and home access without framework-specific exceptions. Scripts, dependencies and children can use credentials, change files including linked originals and expose ports to other machines. A worktree separates Git edits. It cannot contain trusted code.

The approved install step and saved foreground services run as the Mac user. Ad hoc commands and browser actions keep separate checks. The launcher uses a limited environment and reads no login scripts. It records the approval, keeps a short in-memory log for the user and fenced troubleshooting calls and supervises the process group until stopped or access ends. It opens only verified local addresses, including a trusted group’s wildcard listener.

Ask is the default. In Auto a user may remember an exact configuration for one session or this folder. Changed commands, sources or execution settings reset that choice. Reuse requires a direct request and a clean original revision or verified internal PR. Other revisions and visible local edits require a fresh launch decision. Local commits in a Developer Mode session keep the running service and private links alive. Reviewed pull requests stay pinned. On restart, offer to relaunch saved configurations through the same checks. Ignored dependencies and live edits can still execute. Only trust projects whose code and contributors you trust.

See `apps/core/src/lib/server/live/trusted-preview.ts` and `apps/core/test/preview-auto.test.ts`.
