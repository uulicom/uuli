// agy ends even a healthy MCP request after three minutes, including SSE.
// A receipt belongs to this turn alone. Polling never invokes the action again.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { LiveTurn } from '../live/turn.ts';

type Receipt = { result: Promise<CallToolResult>; waiting: boolean };
const pending = new WeakMap<LiveTurn, Map<string, Receipt>>();
const ended = (): CallToolResult => ({
  isError: true,
  content: [
    { type: 'text', text: 'The request ended. Check the result before doing anything else.' }
  ]
});
const waiting = (id: string): CallToolResult => ({
  _meta: { 'uuli/outcome': 'waiting' },
  content: [
    {
      type: 'text',
      text:
        'Uuli is still waiting for approval or the action to finish. Call wait_for_review with receipt ' +
        id +
        ' until it returns the result. Do not submit the action again or report completion.'
    }
  ]
});

async function collect(turn: LiveTurn, id: string) {
  const queue = pending.get(turn);
  const receipt = queue?.get(id);
  if (!receipt || !queue || turn.closed || turn.signal.aborted) return ended();
  const delay = Promise.withResolvers<null>();
  const timer = setTimeout(() => delay.resolve(null), 110_000);
  const stop = () => delay.resolve(null);
  turn.signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await Promise.race([receipt.result, delay.promise]);
    if (turn.closed || turn.signal.aborted || queue.get(id) !== receipt) return ended();
    if (!result) {
      receipt.waiting = true;
      turn.setupBlocked = true;
      return waiting(id);
    }
    queue.delete(id);
    return result;
  } finally {
    clearTimeout(timer);
    turn.signal.removeEventListener('abort', stop);
  }
}

export async function agyAction(turn: LiveTurn, invoke: () => Promise<CallToolResult>) {
  if (turn.closed || turn.signal.aborted) return ended();
  const queue = pending.get(turn) ?? new Map<string, Receipt>();
  pending.set(turn, queue);
  // No follow-up, duplicate action or report_handoff until the provider has
  // collected the original decision. Already in-flight parallel tools can finish.
  for (const [id, item] of queue) if (item.waiting) return waiting(id);
  const id = crypto.randomUUID();
  const resume = turn.pauseIdle?.();
  const result = Promise.resolve()
    .then(() => (turn.closed || turn.signal.aborted ? ended() : invoke()))
    .catch(ended)
    .finally(resume);
  queue.set(id, { result, waiting: false });
  return collect(turn, id);
}

export async function settledAgyActions(turn: LiveTurn, interactive = false) {
  const queue = pending.get(turn);
  if (!queue?.size) return true;
  // Keep the result available to a late poll until the driver exits.
  // Bound the final wait so the caller can close the turn and abort work.
  if (turn.closed || turn.signal.aborted) return false;
  const stopped = Promise.withResolvers<void>();
  const abort = () => stopped.resolve();
  const timer = setTimeout(abort, interactive ? 30000 : 2000);
  turn.signal.addEventListener('abort', abort, { once: true });
  try {
    await Promise.race([
      Promise.all([...queue.values()].map((item) => item.result)),
      stopped.promise
    ]);
    return !turn.closed && !turn.signal.aborted && !queue.size;
  } finally {
    clearTimeout(timer);
    queue.clear();
    pending.delete(turn);
    turn.signal.removeEventListener('abort', abort);
  }
}

export function registerAgyReceipts(server: McpServer, turn: LiveTurn) {
  server.registerTool(
    'wait_for_review',
    {
      description:
        'Collect a pending Uuli review or action by its receipt. Never resubmit the original action.',
      inputSchema: { receipt: z.string().uuid() }
    },
    ({ receipt }) => collect(turn, receipt)
  );
  // Wrap registered callbacks, after SDK validation. The original callback
  // retains its normal authorization, scoped pause, ledger and diagnostics.
  type Register = (...args: unknown[]) => unknown;
  const register = server.registerTool.bind(server) as Register;
  (server as { registerTool: Register }).registerTool = (...args) => {
    const callback = args.at(-1);
    if (typeof callback !== 'function') return register(...args);
    return register(...args.slice(0, -1), (...input: unknown[]) =>
      agyAction(turn, () => callback(...input))
    );
  };
}
