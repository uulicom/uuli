# ACP agents

- `acp-protocol.ts` owns bounded JSON-RPC frames, initialize, request ordering and teardown. Only the existing Antigravity preset can park an idle process.
- `registry.ts` looks for six preset commands on PATH without executing them. `connect.ts` requires a single-use, two-minute Settings review of the exact resolved path and fixed arguments. A recorded, prompt-free connection test must complete before registration. Program changes require a fresh review. Profile ids are opaque and local.
- `launch.ts` starts reviewed programs in private scratch under macOS sandbox-exec or Linux Landlock and seccomp. Only matching presets can read allowlisted login files. Windows requires an isolated broker and stays disabled for these additional programs. Never downgrade to raw shell access.
- `turn.ts` rechecks the executable, capabilities, revocation and worktree. Only the authorized session receives the worktree location. Native shell and file access are denied. The scoped HTTP server handles actual tools, command approvals, questions and worker grants. Agents without HTTP MCP support are chat-only.
- `acp-driver.ts` maps model selection, deltas, usage, USD cost and completion to the existing stream and ledger. Counts are untrusted provider reports. Keep names, paths, arguments, raw errors and tool payloads out of diagnostics. ACP-specific events stay local until the collector accepts the enum.
- Exercise with `test/acp-driver.test.ts`, `test/agy-acp.test.ts` and `test/egress-exits.test.ts`. No installed agent or subscription required.
