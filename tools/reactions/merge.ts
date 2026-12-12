// Keeps the messages both passes agree on, into data/examples.json. A message is serious if either
// pass says so, and a serious one whose reaction is not safe on serious news is dropped. Anything
// that repeats a test message is dropped, so the tests stay unseen. node merge.ts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

import { SAFE_ON_SERIOUS } from './safe.ts';
type Label = { reaction: string; also_ok: string[]; serious: boolean };
const read = (sub: string, pre: string) => {
  const d = new URL(`./work/${sub}/`, import.meta.url).pathname;
  return readdirSync(d)
    .filter((f) => f.startsWith(pre))
    .map((f) => JSON.parse(readFileSync(d + f, 'utf8')));
};
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
const tests = new Set(
  (
    JSON.parse(readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')) as {
      text: string;
    }[]
  ).map((t) => norm(t.text))
);

const first = new Map<string, Label & { area: string }>();
for (const b of read('written', 'gen-'))
  for (const i of b.items)
    if (!first.has(i.text.trim())) first.set(i.text.trim(), { ...i, area: b.area });
const second = new Map<string, Label>();
for (const c of read('checked', 'check-')) for (const l of c.labels) second.set(l.text, l);

const kept: { text: string; reaction: string; ok: string[]; serious: boolean; area: string }[] = [];
const why: Record<string, number> = {};
const count = (k: string) => (why[k] = (why[k] ?? 0) + 1);
for (const [text, a] of first) {
  const b = second.get(text);
  if (!b) {
    count('not checked');
    continue;
  }
  if (tests.has(norm(text))) {
    count('repeats a test message');
    continue;
  }
  const okA = new Set([a.reaction, ...a.also_ok]);
  const okB = new Set([b.reaction, ...b.also_ok]);
  let reaction: string | null = null;
  if (a.reaction === b.reaction) reaction = a.reaction;
  else if (okB.has(a.reaction)) reaction = a.reaction;
  else if (okA.has(b.reaction)) reaction = b.reaction;
  if (!reaction) {
    count('the passes disagree');
    continue;
  }
  const serious = a.serious || b.serious;
  if (serious && !SAFE_ON_SERIOUS.includes(reaction)) {
    count('serious but a cheerful reaction');
    continue;
  }
  const ok = [...okA].filter((r) => okB.has(r) && (!serious || SAFE_ON_SERIOUS.includes(r)));
  if (!ok.includes(reaction)) ok.push(reaction);
  kept.push({ text, reaction, ok, serious, area: a.area });
  count('kept');
}
writeFileSync(new URL('./data/examples.json', import.meta.url), JSON.stringify(kept));
console.log(why);
