import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';

/**
 * "Let my AI save to Uuli" and "Let my AI read the full text", both require explicit permission
 * (docs/decisions/2026-12-01_your-ai-saves-to-uuli.md, 2026-12-01_uuli-keeps-the-full-text.md).
 */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return json({ saves: access?.aiSaves === true, readsText: access?.aiReadsText === true });
}

/** { saves?, readsText? }: turn either on or off. Only the fields given change. */
export async function POST({ request }) {
  const body = (await request.json()) as { saves?: unknown; readsText?: unknown };
  if ((await (await memory()).getSetting<AccessChoice>('access'))?.privateMode)
    error(403, 'Leave Private mode in Settings before using AI.');
  const fields: Partial<AccessChoice> = {};
  if (body.saves !== undefined) {
    if (typeof body.saves !== 'boolean') error(400, 'saves: not true or false');
    fields.aiSaves = body.saves;
  }
  if (body.readsText !== undefined) {
    if (typeof body.readsText !== 'boolean') error(400, 'readsText: not true or false');
    fields.aiReadsText = body.readsText;
  }
  if (!Object.keys(fields).length) error(400, 'nothing to change');
  await (await memory()).mergeSetting('access', fields);
  if (fields.aiReadsText === false)
    await (await import('#lib/server/coordination.ts')).invalidateAllCoordination();
  return json({ ok: true });
}
