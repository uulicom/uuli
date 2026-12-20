// One short-lived helper retains the exact Mac field(s). Only a second, explicit
// request with the returned handle can put text there. Insertion is independent of the clipboard backup.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { isSandboxed } from '@uuli/platform';
import { isScratchCopy } from '../homes.ts';
import { sensitiveInput } from '../direct-input.ts';
import { startEditor } from './look.ts';

type Reply = { ok?: boolean; verified?: boolean; why?: string; labels?: string[]; filled?: number };
type Held = {
  mode: 'form' | 'dictate';
  count: number;
  finish: (body?: object) => Promise<Reply>;
};
const held = new Map<string, Held>();

export async function holdEditor(mode: Held['mode'], pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || isSandboxed() || isScratchCopy())
    return { error: 'This needs the Uuli Mac app.' };
  const child =
    held.size < 4 ? await startEditor(mode === 'dictate' ? 12 * 60_000 : undefined) : null;
  if (!child?.stdin || !child.stdout)
    return { error: 'Uuli could not reach the typing field. Try again.' };
  const { stdin } = child;
  const id = randomUUID();
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const stop = () => {
    held.delete(id);
    stdin.destroy();
    child.kill();
  };
  child.on('close', () => held.delete(id));
  child.on('error', stop);
  stdin.on('error', stop);
  async function next(): Promise<Reply> {
    try {
      const line = await lines.next();
      if (!line.done) return JSON.parse(line.value);
    } catch {
      stop();
    }
    return {};
  }
  stdin.write(JSON.stringify({ do: mode, pid }) + '\n');
  const reply = await next();
  const labels = reply.labels || [];
  if (
    !reply.ok ||
    (mode === 'form' && (!labels.length || labels.some((label) => sensitiveInput(label))))
  ) {
    stop();
    return {
      error:
        reply.why === 'denied'
          ? 'Allow Uuli in System Settings under Privacy & Security, Accessibility.'
          : mode === 'form'
            ? 'No empty, labeled text fields were available in this window.'
            : 'Click an editable text field first, then try again.',
      reason: reply.why
    };
  }
  held.set(id, {
    mode,
    count: labels.length,
    async finish(body) {
      if (!body) {
        stop();
        return {};
      }
      stdin.end(JSON.stringify(body) + '\n');
      return next();
    }
  });
  return { id, labels };
}

export async function finishEditor(
  id: string,
  action: 'cancel' | 'dictate' | 'fill',
  value: unknown
) {
  const target = held.get(id);
  if (!target) return { error: 'The field is no longer available. Try again.' };
  held.delete(id);
  if (
    action === 'dictate' &&
    target.mode === 'dictate' &&
    typeof value === 'string' &&
    value.trim()
  ) {
    return dictationResult(await target.finish({ text: value }));
  }
  if (
    action === 'fill' &&
    target.mode === 'form' &&
    Array.isArray(value) &&
    value.length === target.count &&
    value.every((v) => typeof v === 'string' && v.length <= 2000 && !sensitiveInput(v))
  ) {
    const reply = await target.finish({ values: value });
    return { filled: reply.filled ?? 0 };
  }
  await target.finish();
  return action === 'cancel' ? { ok: true } : { error: 'Check the fields and try again.' };
}

// Only a readback from the original field warrants the pill's success checkmark.
export function dictationResult(reply: Reply) {
  if (reply.ok === true && reply.verified === true) return { ok: true };
  return {
    reason: reply.why,
    error:
      reply.why === 'moved'
        ? 'The original field or cursor changed. Check the field before pasting.'
        : 'Uuli could not confirm the insertion. Check the field before pasting.'
  };
}
