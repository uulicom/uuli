import { desktopDev } from '../homes.ts';
import { record } from '../diagnostics.ts';

export function metricsEnabled(env = process.env) {
  return (
    !import.meta.env?.PROD &&
    desktopDev(env) &&
    env.UULI_APP === '1' &&
    env.UULI_DIAGNOSTICS === '1' &&
    env.UULI_TOKEN_METRICS === '1'
  );
}

function count(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? n : null;
}

type Driver = 'codex-app' | 'claude-sdk';
type Fields = Record<string, unknown>;
export function splitUsage(driver: Driver, raw: unknown) {
  const u = (raw ?? {}) as Fields;
  const codex = driver === 'codex-app';
  const input = count(codex ? u.inputTokens : u.input_tokens);
  const read = count(codex ? u.cachedInputTokens : u.cache_read_input_tokens);
  const write = codex ? null : count(u.cache_creation_input_tokens);
  const output = count(codex ? u.outputTokens : u.output_tokens);
  return {
    input: codex
      ? input
      : input === null || read === null || write === null
        ? null
        : count(input + read + write),
    uncached: codex ? (input === null || read === null ? null : count(input - read)) : input,
    read,
    write,
    output
  };
}

// Each observer belongs to one driver invocation. Message IDs stay in memory only.
// Snapshots replace earlier observations at the same index. Never add snapshots to passes.
export function observeTokens(driver: Driver) {
  const ids = new Map<string, number>();
  let previous = '';
  let index = 0;
  return (event: unknown) => {
    const e = event as Fields;
    const report = (kind: 'pass' | 'snapshot', ordinal: number, raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      record('ai.tokenUsage', { driver, kind, ordinal, ...splitUsage(driver, raw) });
    };
    if (driver === 'codex-app') {
      const key = JSON.stringify([splitUsage(driver, e.total), splitUsage(driver, e.last)]);
      if (key === previous) return;
      previous = key;
      index++;
      report('snapshot', index, e.total);
      report('pass', index, e.last);
    } else if (e.type === 'result') report('snapshot', 0, e.usage);
    else if (e.type === 'assistant') {
      const msg = e.message as Fields | undefined;
      if (typeof msg?.id !== 'string' || !msg.id) return;
      if (!ids.has(msg.id)) ids.set(msg.id, ++index);
      report('pass', ids.get(msg.id)!, msg.usage);
    }
  };
}

export function catalogSize(tools: unknown) {
  if (!Array.isArray(tools)) return null;
  return { definitions: tools.length, bytes: Buffer.byteLength(JSON.stringify(tools)) };
}
