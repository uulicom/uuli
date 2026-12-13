import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';

/** This click only makes connecting possible. It never selects a provider. */
export async function POST({ request }: { request: Request }) {
  const body = await request.json().catch(() => null);
  const mem = await memory();
  if (
    body?.leavePrivate !== true ||
    (await mem.getSetting<AccessChoice>('access'))?.privateMode !== true
  )
    return json({ ok: false }, { status: 400 });
  await mem.mergeSetting('access', {
    privateMode: false,
    aiReadsText: false,
    aiSaves: false,
    agentTools: false,
    agent: null
  });
  return json({ ok: true });
}
