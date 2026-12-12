// The names of the parts of a person's life, as the Mac and the person write them:
// Slack workspaces, browser profiles, calendars, the things Uuli connected, and the buckets with
// their earlier names. Topics keep each name of two or more words whole, so a company called
// "New Altitude" is never the keyword "altitude".
import { memory } from '@uuli/memory';
import { choices, suggestion } from './store.ts';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Every known name of two or more words, each once. */
export async function knownNames(): Promise<string[]> {
  const mem = await memory();
  const out = new Set<string>();
  const add = (n: string) => {
    const t = n.trim();
    if (t && /\s|-/.test(t) && t.length <= 60) out.add(t);
  };
  for (const n of await mem.nodes({ type: 'item' })) {
    if (n.kind === 'workspace' || n.kind === 'calendar') add(n.label);
    if (n.kind === 'browser-profile') add(str(n.facts.name));
    if (n.source === 'git' && n.kind === 'repo') add(str(n.facts.owner));
  }
  for (const e of await mem.nodes({ type: 'entity' })) {
    add(e.label);
    for (const a of Array.isArray(e.facts.aliases) ? e.facts.aliases : []) add(str(a));
  }
  const s = await suggestion();
  for (const b of s?.buckets ?? []) add(b.name);
  for (const c of s?.found.candidates ?? []) add(c.name);
  for (const c of Object.values(await choices())) {
    add(c.name ?? '');
    for (const w of c.was ?? []) add(w);
  }
  return [...out];
}
