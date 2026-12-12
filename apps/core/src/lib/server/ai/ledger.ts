// What left this Mac: every request to an AI or to ElevenLabs goes out inside `recorded`, so its
// row is written before anything is sent, and nothing is sent without one.
import type { EgressStart, ToolUse } from '@uuli/contract';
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
  return { ...start, purpose: gate.exit, withheld: gate.withheld() };
}

/**
 * Writes the row, runs `send`, then records how it ended and the tools it reports. When the row
 * cannot be written, `send` is never called. A `send` that throws finishes its row as not
 * answered and rethrows.
 */
export async function recorded<
  R extends { ok: boolean; tokens: number | null; toolsUsed?: ToolUse[] | null }
>(
  row: GatedRow,
  send: () => Promise<R>
): Promise<{ ledgerId: string; out: R } | { ledgerId: null; why: 'no-ledger' }> {
  let mem: Awaited<ReturnType<typeof memory>>;
  let id: string;
  try {
    mem = await memory();
    id = await mem.startEgress(startOf(row));
  } catch (e) {
    console.error(`uuli: a request to ${row.to} was not sent, as its record failed: ${String(e)}`);
    return { ledgerId: null, why: 'no-ledger' };
  }
  const started = Date.now();
  const finish = async (done: {
    ok: boolean;
    tokens: number | null;
    toolsUsed?: ToolUse[] | null;
  }) => {
    try {
      await mem.finishEgress(id, { ...done, ms: Date.now() - started });
    } catch (e) {
      // The request already went. Its row stays open and is shown as still in flight until the
      // server next starts, which finishes it as not answered, so it then reads "No answer".
      console.error(`uuli: could not record how a request to ${row.to} ended: ${String(e)}`);
    }
  };
  let out: R;
  try {
    out = await send();
  } catch (e) {
    await finish({ ok: false, tokens: null });
    throw e;
  }
  await finish({ ok: out.ok, tokens: out.tokens, toolsUsed: out.toolsUsed });
  return { ledgerId: id, out };
}
