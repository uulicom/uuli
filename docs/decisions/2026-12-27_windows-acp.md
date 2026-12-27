Decision (27 Dec 2026, @joshxpierce): On Windows, allow an explicitly reviewed standalone ACP executable to connect through a disposable AppContainer. No automatic download, credential grant, broad file grant, loopback exception or unrestricted fallback.

Core starts the desktop helper in a fresh temporary directory. The helper makes a private subfolder with access limited to this account and this turn's AppContainer. It copies and pins the approved agent, verifies its SHA-256 against the review, and copies the MCP helper. Start the agent with only scratch paths and Windows system paths, no inherited secrets and only the Internet client capability. Core's worktree and normal approval checks still apply to tools.

The desktop helper listens on one local pipe restricted to that account and AppContainer. It verifies the connecting client belongs to this job. It verifies Core's process ID before authenticating to Core's separate per-turn pipe. Only Core can authorize an action. Never log pipe contents, tokens, command lines or file paths. The supervisor monitors both Core and its launcher and terminates the job on exit or cancellation before removing the profile.

Support depends on the agent being self-contained and able to spawn an MCP stdio child inside an AppContainer. In particular, [Node's libuv issue](https://github.com/nodejs/node/issues/66374) affects versions using libuv before 1.53. Keep the sandbox in place if an agent cannot connect.

See `apps/desktop/src-tauri/src/acp_windows.rs`, `apps/desktop/src-tauri/src/project_windows.rs` and `apps/core/test/acp-driver.test.ts`.
