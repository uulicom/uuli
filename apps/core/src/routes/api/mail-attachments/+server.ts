// "Read attachments", the switch under Mail in Settings (`DeepChoice.mailAttachments`,
// docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md). Off until the person turns it on, and
// only with "Read my mail" on: `nextDeep` turns it off with Mail. Turning it on reads the files of
// mail that arrives from then on; nothing read before is opened again.
import { json } from '@sveltejs/kit';
import { DEEP_SWITCHES, type AccessChoice, type DeepChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { nextDeep } from '#lib/switches.ts';

/** Every deeper read off: what an access saved with none of them said. */
const NONE_SAID: Partial<DeepChoice> = Object.fromEntries(DEEP_SWITCHES.map((k) => [k, false]));

/** Whether Read attachments is on, and whether Read my mail is, which it needs. */
export async function GET() {
  const deep = (await (await memory()).getSetting<AccessChoice>('access'))?.deep;
  return json({ on: deep?.mailAttachments === true, mail: deep?.mail === true });
}

/** { on }: turns Read attachments on or off. On without Mail stays off, and says so. */
export async function POST({ request }) {
  const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
  if (typeof body?.on !== 'boolean') return json({ error: 'on is true or false' }, { status: 400 });
  const mem = await memory();
  const access = (await mem.getSetting<AccessChoice>('access')) ?? { sources: {}, folders: [] };
  // An access with no deep choices never said yes, so each stays off (hard rule 2).
  const deep = nextDeep(access.deep ?? NONE_SAID, { mailAttachments: body.on });
  await mem.setSetting('access', { ...access, deep });
  return json({ on: deep.mailAttachments === true, mail: deep.mail === true });
}
