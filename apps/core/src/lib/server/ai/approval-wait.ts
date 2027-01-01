import { AsyncLocalStorage } from 'node:async_hooks';

type Tool = 'dev_server' | 'pull_request';

// The in-process MCP handler combines signals. Keep the original Codex request
// so parallel calls in the same chat can be cancelled independently.
export const approvalRequest = new AsyncLocalStorage<{ tool: Tool; signal: AbortSignal }>();
export const awaitingApproval = new WeakMap<AbortSignal, Tool>();
