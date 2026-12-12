// The second, independent pass: Claude labels every written line again without seeing the first
// labels, 125 a call, mixed across languages. node check.ts [parallel]   Writes work/checked/.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { KIND_NAMES, RULES } from './library.ts';

type Line = { from: 'me' | 'them'; text: string };
const dir = new URL('./work/written/', import.meta.url).pathname;
const out = new URL('./work/checked/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

export const key = (l: Line) => `${l.from}\u0000${l.text.trim()}`;
// A rerun after a new round checks only the lines no pass has checked yet, under a new prefix.
const ROUND = Number(process.env.ROUND ?? 1);
const PREFIX = ROUND === 1 ? 'check-' : `check-r${ROUND}-`;
const seen = new Set<string>(
  ROUND === 1
    ? []
    : readdirSync(out)
        .filter((f) => f.startsWith('check-'))
        .flatMap((f) => (JSON.parse(readFileSync(out + f, 'utf8')).labels as Line[]).map(key))
);
const lines: Line[] = [];
for (const f of readdirSync(dir)
  .filter((f) => f.startsWith('gen-'))
  .sort())
  for (const i of JSON.parse(readFileSync(dir + f, 'utf8')).items as Line[]) {
    const k = key(i);
    if (!seen.has(k)) {
      seen.add(k);
      lines.push({ from: i.from, text: i.text.trim() });
    }
  }
// A fixed shuffle, so a rerun makes the same chunks and skips the ones done.
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
for (let i = lines.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [lines[i], lines[j]] = [lines[j], lines[i]];
}
const SIZE = 125;
const chunks = Array.from({ length: Math.ceil(lines.length / SIZE) }, (_, i) =>
  lines.slice(i * SIZE, i * SIZE + SIZE)
);

const SCHEMA = {
  type: 'object',
  properties: {
    labels: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          kinds: { type: 'array', items: { type: 'string', enum: KIND_NAMES } }
        },
        required: ['i', 'kinds']
      }
    }
  },
  required: ['labels']
};

async function check(n: number) {
  const file = `${out}${PREFIX}${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const list = chunks[n];
  const prompt = `Label each of these ${list.length} lines by the rules. Answer with every line's number and its kinds (an empty list for none).\n\n${list
    .map((l, i) => `${i}. from ${l.from}: ${JSON.stringify(l.text)}`)
    .join('\n')}`;
  const t0 = Date.now();
  const r = (await claude(prompt, RULES, SCHEMA)) as { labels: { i: number; kinds: string[] }[] };
  const labels = r.labels
    .filter((l) => l.i >= 0 && l.i < list.length)
    .map((l) => ({ ...list[l.i], kinds: l.kinds }));
  writeFileSync(file, JSON.stringify({ n, labels }));
  console.log(
    `check ${n}: ${labels.length} of ${list.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const par = Number(process.argv[2] ?? 8);
  console.log(`${lines.length} lines in ${chunks.length} chunks`);
  const queue = chunks.map((_, i) => i);
  await Promise.all(
    Array.from({ length: par }, async () => {
      for (let n = queue.shift(); n !== undefined; n = queue.shift())
        await check(n).catch((e) => console.log(`check ${n} failed: ${String(e).slice(0, 300)}`));
    })
  );
}
