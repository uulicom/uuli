import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkflowAttribution } from '@uuli/contract';

export const workflowUsage = new AsyncLocalStorage<WorkflowAttribution>();

import { cloudProviders } from '../gate/provider.ts';
import { record } from '../diagnostics.ts';
import { acpAgentOf } from './acp/attribution.ts';
import { MCP_TOOLS, type McpTool } from './purposes.ts';
// What left this Mac: every request to an AI or to ElevenLabs goes out inside `recorded`, so its
// row is written before anything is sent, and nothing is sent without one.
import type { EgressStart, EgressFinish } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Gate } from '../gate/index.ts';

/** A row for what one gate sealed: its purpose is the gate's exit, its count the gate's. */
export type GatedRow = Omit<EgressStart, 'purpose' | 'withheld'> & { gate: Gate };

/**
 * The row as written. A gate's count is read now, as the row is written, never from a copy taken
 * earlier, so everything the gate held before the send is in it.
 */
function startOf(row: GatedRow): EgressStart {
  const { gate, ...start } = row;
  return { ...workflowUsage.getStore(), ...start, purpose: gate.exit, withheld: gate.withheld() };
}

/**
 * Writes the row, runs `send`, then records how it ended and the tools it reports. When the row
 * cannot be written, `send` is never called. A `send` that throws finishes its row as not
 * answered and rethrows.
 */
export async function recorded<R extends Omit<EgressFinish, 'ms'>>(
  row: GatedRow,
  send: (ledgerId: string) => Promise<R>,
  loginSignal?: AbortSignal
): Promise<{ ledgerId: string; out: R } | { ledgerId: null; why: 'no-ledger' }> {
  const start = performance.now();
  const report = (reason: 'no-ledger' | 'failed' | 'ok' | 'threw') => {
    const ms = Math.round(performance.now() - start);
    const level = reason === 'ok' ? 'info' : 'error';
    const exit = row.gate.exit;
    if (exit.startsWith('mcp:')) {
      const tool = exit.slice(4);
      if (Object.hasOwn(MCP_TOOLS, tool))
        record('mcp.answer', { tool: tool as McpTool, ms, reason }, level);
    } else if (exit === 'provider-models') {
      for (const provider of cloudProviders)
        if (row.to === provider)
          record('provider.action', { provider, operation: 'models', ms, reason }, level);
    } else if (exit === 'provider-login' || exit === 'install') {
      const operation = exit === 'provider-login' ? 'login' : 'install';
      const outcome =
        operation === 'login' && loginSignal?.aborted && reason !== 'no-ledger'
          ? loginSignal.reason === 'timeout'
            ? 'timeout'
            : 'cancelled'
          : reason;
      for (const provider of cloudProviders)
        if (row.to === (operation === 'login' ? 'login:' : 'installer:') + provider)
          record(
            'provider.action',
            { provider, operation, ms, reason: outcome },
            outcome === 'cancelled' ? 'info' : outcome === 'timeout' ? 'warn' : level
          );
    }
  };
  let mem: Awaited<ReturnType<typeof memory>>;
  let id: string;
  try {
    mem = await memory();
    const acpAgent = row.to === 'acp' ? await acpAgentOf(row.profile) : undefined;
    id = await mem.startEgress({ ...startOf(row), ...(acpAgent && { acpAgent }) });
  } catch (e) {
    console.error('uuli: ledger failed');
    report('no-ledger');
    return { ledgerId: null, why: 'no-ledger' };
  }
  const started = Date.now();
  const finish = async (done: Omit<EgressFinish, 'ms'>) => {
    try {
      await mem.finishEgress(id, { ...done, ms: Date.now() - started });
    } catch (e) {
      // The request already went. Its row stays open and is shown as still in flight until the
      // server next starts, which finishes it as not answered, so it then reads "No answer".
      console.error('uuli: ledger failed');
    }
  };
  let out: R;
  try {
    out = await send(id);
  } catch (e) {
    await finish({ ok: false, tokens: null });
    report('threw');
    throw e;
  }
  await finish({
    ok: out.ok,
    tokens: out.tokens,
    costUsd: out.costUsd,
    inputTokens: out.inputTokens,
    outputTokens: out.outputTokens,
    cacheReadTokens: out.cacheReadTokens,
    cacheWriteTokens: out.cacheWriteTokens,
    toolsUsed: out.toolsUsed,
    turnOnly: out.turnOnly
  });
  report(out.ok ? 'ok' : 'failed');
  return { ledgerId: id, out };
}
