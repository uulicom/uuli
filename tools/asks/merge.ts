// Keeps the lines both passes label exactly alike, into data/lines.json. A line one kind apart is
// dropped: a wrong kind here decides what leaves the Mac, so only full agreement counts. Anything
// that repeats a test line is dropped, so the tests stay unseen. node merge.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { key } from './check.ts';

type Line = { from: 'me' | 'them'; text: string; kinds: string[] };
const read = (sub: string, pre: string) => {
  const d = new URL(`./work/${sub}/`, import.meta.url).pathname;
  return readdirSync(d)
    .filter((f) => f.startsWith(pre))
    .map((f) => JSON.parse(readFileSync(d + f, 'utf8')));
};
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
/** The repo has no em-dashes (hard rule 8): one Claude writes becomes a comma. */
const plain = (t: string) => t.trim().replace(/\s*\u2014\s*/g, ', ');
const tests = new Set(
  (
    JSON.parse(readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')) as {
      text: string;
    }[]
  ).map((t) => norm(t.text))
);

const first = new Map<string, Line & { lang: string; situation: string; style: string }>();
for (const b of read('written', 'gen-'))
  for (const i of b.items as Line[])
    if (!first.has(key(i)))
      first.set(key(i), {
        from: i.from,
        text: plain(i.text),
        kinds: [...i.kinds].sort(),
        lang: b.lang,
        situation: b.situation,
        style: b.style
      });
const second = new Map<string, string[]>();
for (const c of read('checked', 'check-'))
  for (const l of c.labels as Line[]) second.set(key(l), [...l.kinds].sort());

const kept: (Line & { lang: string })[] = [];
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
  if (a.kinds.join() !== b.join()) {
    count('the passes disagree');
    continue;
  }
  count('the passes agree');
  kept.push({ from: a.from, text: a.text, kinds: a.kinds, lang: a.lang });
}
mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
writeFileSync(new URL('./data/lines.json', import.meta.url), JSON.stringify(kept));
const per: Record<string, number> = {};
for (const e of kept)
  for (const k of e.kinds.length ? e.kinds : ['none']) per[k] = (per[k] ?? 0) + 1;
const langs: Record<string, number> = {};
for (const e of kept) langs[e.lang] = (langs[e.lang] ?? 0) + 1;
console.log(why, `kept ${kept.length}`, per, langs);
