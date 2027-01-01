# ACP agents

- `acp-protocol.ts` owns bounded JSON-RPC frames, initialize, request ordering and teardown. Only the existing Antigravity preset can park an idle process.
- `presets.ts` holds the single declarative manifest of known ACP presets, support tiers (`verified`, `community`, `experimental`), launch arguments, allowlisted login paths, sign-in hints and UI icons.
- `registry.ts` looks for installed presets from `presets.ts` without executing them. `connect.ts` requires a single-use, two-minute Settings review of the exact resolved path and fixed arguments. A recorded, prompt-free connection test must complete before registration. Program changes require a fresh review and can be re-verified in place without changing the profile id. Profile ids are opaque and local.
- `attribution.ts` says which agent a request went to. The ledger's `acp_agent` holds a preset id or `custom`, never a name, a path or an account. Usage groups presets by kind and custom agents by connection id, and reads a custom agent's name only to show it. A preset id that is no longer in the list counts as a custom agent. Connections that share a name each show their short id.
- `launch.ts` starts reviewed programs in private scratch under macOS sandbox-exec or Linux Landlock and seccomp. Only matching presets can read allowlisted login files or refresh their single user-owned OAuth credential file (`refreshPaths` in `presets.ts`). Windows requires a reviewed standalone .exe and the desktop AppContainer helper. No user profile or login files are granted to these agents. Never downgrade to raw shell access.
- On Mac, the Kiro preset reviews `acp --agent-engine v2` to avoid a secondary runtime. Verify its signing identity and pin before each launch. Its temporary home links only the canonical, user-owned Kiro database, allowing SQLite token refresh writes on that file and its journal/WAL sidecars while keeping the rest of the profile blocked. Never copy the database or expose the surrounding profile.
- `muse.ts` resolves the native Muse Code executable beside Meta’s launcher. Review the fixed arguments, verify the Mac publisher and pin the executable. Give trusted sessions only an empty folder and allow token refresh writes only on the CLI’s private sign-in file. Windows can detect the installation but cannot use the saved login.
- `turn.ts` rechecks the executable, capabilities, revocation and worktree, emitting `binary_changed` when a pinned binary changed on disk so chat directs the user to Re-verify in Settings. Only the authorized session receives the worktree location. Native shell and file access are denied. The scoped HTTP server handles actual tools, command approvals, questions and worker grants. On Windows, the provider sees only the private stdio helper, which talks to Core via authenticated per-turn named pipes. On macOS and Linux, agents without advertised HTTP MCP support can fall back to `stdio-bridge.ts` and `stdio-helper.mjs`, which forward tool lists and gated tool calls over a private per-turn Unix socket inside scratch without exposing Core credentials. `windows.ts` forwards only tool lists and gated tool calls in-process with the open turn’s token. Agents without an observed stdio tool handshake or advertised HTTP MCP support are chat-only.
- `acp-driver.ts` maps model selection, deltas, usage, USD cost and completion to the existing stream and ledger. Counts are untrusted provider reports. Keep names, paths, arguments, raw errors and tool payloads out of diagnostics. Only the closed acp.failure category, stage and timing leave with an opted-in failure report. Keep other ACP events local. Custom registrations always use acp-other.
- Exercise with `test/acp-driver.test.ts`, `test/agy-acp.test.ts` and `test/egress-exits.test.ts`. No installed agent or subscription required.

## Windows native verification

A standalone agent that uses libuv to spawn its stdio MCP helper needs [libuv 1.53.0 or the AppContainer fix](https://github.com/nodejs/node/issues/66374). Older builds may hang during tool discovery. End the test on timeout without trying an unisolated process. The desktop Core runs outside the container.

From `apps/core` in Windows PowerShell with a local desktop build at `$env:UULI_PROJECT_HELPER`, use the disposable native agent below. Its only external file is a synthetic access-denial marker. The test checks loopback denial, tool approval and denial, ordinary exit, and stopping a stalled agent and child.

```powershell
$env:UULI_TEST_ACP_EXE = Join-Path $env:TEMP 'acp-fixture.exe'
rustc --edition=2021 test/acp-windows-fixture.rs -o $env:UULI_TEST_ACP_EXE
if ($LASTEXITCODE -ne 0) { throw 'Fixture build failed' }
node test/acp-windows-native.mjs
```
