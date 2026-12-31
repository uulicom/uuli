import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';

/**
 * "Let Uuli open files when you ask" (docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md).
 * `on` is the saved choice; `asked` is false on an older setup that has not been asked yet, so a
 * chat asks once.
 */
export async function GET() {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  return json({
    on: access?.liveReads === true,
    asked: access?.liveReads !== undefined,
    picked: !!access?.agent
  });
}

/** { on }: turn it on or off. Either answer counts as asked. */
export async function POST({ request }) {
  const body = (await request.json()) as { on?: unknown };
  if (typeof body.on !== 'boolean') error(400, 'on: not true or false');
  await (await memory()).mergeSetting('access', { liveReads: body.on });
  if (!body.on) await (await import('#lib/server/coordination.ts')).invalidateAllCoordination();
  return json({ ok: true });
}
