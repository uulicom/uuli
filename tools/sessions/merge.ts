// Keeps the lines both passes label alike, into data/examples.json. A line counts when the two
// passes give the same kinds; one kind apart is kept with only the kinds both gave, unless that
// leaves nothing where one pass saw something. Anything that repeats a test line is dropped, so
// the tests stay unseen. node merge.ts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

type Labelled = { before: string; text: string; kinds: string[] };
const read = (sub: string, pre: string) => {
  const d = new URL(`./work/${sub}/`, import.meta.url).pathname;
  return readdirSync(d)
    .filter((f) => f.startsWith(pre))
    .map((f) => JSON.parse(readFileSync(d + f, 'utf8')));
};
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
/** The repo has no em-dashes (hard rule 8): one Claude writes becomes a comma. */
const plain = (t: string) => t.trim().replace(/\s*\u2014\s*/g, ', ');
const key = (l: { before: string; text: string }) => `${l.before.trim()}\u0000${l.text.trim()}`;
const tests = new Set(
  (
    JSON.parse(readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')) as {
      text: string;
    }[]
  ).map((t) => norm(t.text))
);

const first = new Map<string, Labelled & { area: string; style: string }>();
for (const b of read('written', 'gen'))
  for (const i of b.items as Labelled[])
    if (!first.has(key(i)))
      first.set(key(i), {
        before: plain(i.before),
        text: plain(i.text),
        kinds: i.kinds,
        area: b.area,
        style: b.style
      });
const second = new Map<string, string[]>();
for (const c of read('checked', 'check')) for (const l of c.labels) second.set(key(l), l.kinds);

const kept: (Labelled & { area: string; style: string })[] = [];
const why: Record<string, number> = {};
const count = (k: string) => (why[k] = (why[k] ?? 0) + 1);
for (const [k, a] of first) {
  const b = second.get(k);
  if (!b) {
    count('not checked');
    continue;
  }
  if (tests.has(norm(a.text))) {
    count('repeats a test line');
    continue;
  }
  const A = new Set(a.kinds);
  const B = new Set(b);
  const both = [...A].filter((x) => B.has(x)).sort();
  const apart = A.size + B.size - 2 * both.length;
  if (apart === 0) count('the passes agree');
  else if (apart === 1 && both.length > 0) count('one kind apart, kept what both gave');
  else {
    count('the passes disagree');
    continue;
  }
  kept.push({ ...a, kinds: both });
}
writeFileSync(new URL('./data/examples.json', import.meta.url), JSON.stringify(kept));
const per: Record<string, number> = {};
for (const e of kept)
  for (const k of e.kinds.length ? e.kinds : ['none']) per[k] = (per[k] ?? 0) + 1;
console.log(why, `kept ${kept.length}`, per);
