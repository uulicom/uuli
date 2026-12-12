import { json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { helpKindFrom, listHelpFiles } from '#lib/server/help.ts';

/** The files behind the latest reveal's helpful offer. */
export async function GET() {
  const mem = await memory();
  const reveal = await mem.latestReveal();
  if (!reveal?.help) return json({ kind: 'other', text: '', rows: [] });
  const kind = reveal.help.kind ?? helpKindFrom(reveal.help.text);
  const rows =
    kind === 'other' ? [] : await listHelpFiles(kind, await mem.getSetting<AccessChoice>('access'));
  return json({ kind, text: reveal.help.text, rows });
}
