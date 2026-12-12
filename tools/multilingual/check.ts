// The second, independent pass: Claude labels every written message again without seeing the first
// labels, 100 a call, mixed across languages and areas. node check.ts [parallel]   Writes work/checked/.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { RULES, SHAPE_NAMES, WHEN_NAMES } from './library.ts';

const dir = new URL('./work/written/', import.meta.url).pathname;
const out = new URL('./work/checked/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const seen = new Set<string>();
const texts: string[] = [];
for (const f of readdirSync(dir)
  .filter((f) => f.startsWith('gen-'))
  .sort())
  for (const i of JSON.parse(readFileSync(dir + f, 'utf8')).items as { text: string }[]) {
    const t = i.text.trim();
    if (!seen.has(t)) {
      seen.add(t);
      texts.push(t);
    }
  }
// A fixed shuffle, so a rerun makes the same chunks and skips the ones done.
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
for (let i = texts.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [texts[i], texts[j]] = [texts[j], texts[i]];
}
const chunks = Array.from({ length: Math.ceil(texts.length / 100) }, (_, i) =>
  texts.slice(i * 100, i * 100 + 100)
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
          shape: { type: 'string', enum: SHAPE_NAMES },
          act: { type: 'boolean' },
          when: { type: 'string', enum: WHEN_NAMES },
          language: { type: 'string' }
        },
        required: ['i', 'shape', 'act', 'when', 'language']
      }
    }
  },
  required: ['labels']
};

async function check(n: number): Promise<void> {
  const file = `${out}check-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const chunk = chunks[n];
  const prompt = `Label each of these ${chunk.length} messages by the rules. Give one label per message, with its number as i.\n\n${chunk
    .map((t, i) => `${i}. ${JSON.stringify(t)}`)
    .join('\n')}`;
  const r = (await claude(prompt, RULES, SCHEMA)) as {
    labels: { i: number; shape: string; act: boolean; when: string; language: string }[];
  };
  const labels = r.labels
    .filter((l) => l.i >= 0 && l.i < chunk.length)
    .map(({ i, ...l }) => ({ text: chunk[i], ...l }));
  writeFileSync(file, JSON.stringify({ n, labels }));
  console.log(`check ${n}: ${labels.length} of ${chunk.length}`);
}

const par = Number(process.argv[2] ?? 1);
const queue = chunks.map((_, i) => i);
await Promise.all(
  Array.from({ length: par }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift())
      await check(n).catch((e) => console.log(`check ${n} failed: ${String(e).slice(0, 300)}`));
  })
);
