Decision (2026-12-29, Uuli): Offer Muse Code through the reviewed ACP connection. Resolve Meta’s versioned executable without running its updater. Check the exact program and arguments before every use and verify Meta’s signing identity on Mac.

Muse requires workspace trust to load the chat’s tools. Trust only a checked empty folder. Keep the process in private scratch and grant read access only to its own saved login file from the user's profile. Leave shell access, direct file writes, web tools, telemetry and session logs off. The usual Uuli approvals still apply.

On Windows, explain why a saved Muse login cannot be used in the AppContainer. Keep that boundary in place.

See apps/core/src/lib/server/ai/acp/muse.ts.
