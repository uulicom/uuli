// Keeps the messages both passes label alike, into data/questions.json. A message counts when the
// two passes give the same shape and the same act; when the times differ, the time is kept only if
// they agree, else the message keeps its shape and act and is marked so the time head skips it.
// Anything that repeats a test message is dropped, so the tests stay unseen. node merge.ts
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

type Label = { text: string; shape: string; act: boolean; when: string; language: string };
const read = (sub: string, pre: string) => {
  const d = new URL(`./work/${sub}/`, import.meta.url).pathname;
  return readdirSync(d)
    .filter((f) => f.startsWith(pre))
    .map((f) => JSON.parse(readFileSync(d + f, 'utf8')));
};
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
/** The repo has no em-dashes (hard rule 8): one Claude writes becomes a comma. */
const plain = (t: string) => t.trim().replace(/\s*—\s*/g, ', ');
const tests = new Set(
  (
    JSON.parse(readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')) as {
      text: string;
    }[]
  ).map((t) => norm(t.text))
);

const first = new Map<string, Label & { lang: string; area: string; style: string }>();
for (const b of read('written', 'gen-'))
  for (const i of b.items as Label[]) {
    const k = i.text.trim();
    if (!first.has(k)) first.set(k, { ...i, lang: b.lang, area: b.area, style: b.style });
  }
const second = new Map<string, Label>();
for (const c of read('checked', 'check-'))
  for (const l of c.labels as Label[]) second.set(l.text.trim(), l);

const kept: object[] = [];
const why: Record<string, number> = {};
const count = (k: string) => (why[k] = (why[k] ?? 0) + 1);
for (const [k, a] of first) {
  const b = second.get(k);
  if (!b) {
    count('not checked');
    continue;
  }
  if (tests.has(norm(k))) {
    count('repeats a test message');
    continue;
  }
  if (a.shape !== b.shape || a.act !== b.act) {
    count('the passes disagree on shape or act');
    continue;
  }
  const whenAgrees = a.when === b.when;
  count(whenAgrees ? 'the passes agree' : 'agree but for the time');
  kept.push({
    text: plain(k),
    shape: a.shape,
    act: a.act,
    when: whenAgrees ? a.when : null,
    lang: a.lang,
    area: a.area,
    style: a.style
  });
}
mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
writeFileSync(
  new URL('./data/questions.json', import.meta.url),
  JSON.stringify(kept, null, 0).replace(/},{/g, '},\n{') + '\n'
);
console.log(`${kept.length} kept of ${first.size}`, why);
