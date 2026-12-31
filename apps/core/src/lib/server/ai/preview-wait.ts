import { AsyncLocalStorage } from 'node:async_hooks';

// The local MCP dispatch stays in process. Match the exact Codex request,
// even when two previews in the same chat are awaiting separate decisions.
export const previewRequest = new AsyncLocalStorage<AbortSignal>();
export const awaitingPreview = new WeakSet<AbortSignal>();
