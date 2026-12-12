// The second, independent pass: Claude labels every written message again without seeing the first
// label, 100 a call, mixed across areas. node check.ts [parallel]
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { claude } from './write.ts';
import { LIBRARY, NONE, RULES } from './library.ts';

const dir = new URL('./work/written/', import.meta.url).pathname;
const out = new URL('./work/checked/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const texts = [
  ...new Set(
    readdirSync(dir)
      .filter((f) => f.startsWith('gen-'))
      .flatMap((f) =>
        (JSON.parse(readFileSync(dir + f, 'utf8')).items as { text: string }[]).map((i) =>
          i.text.trim()
        )
      )
  )
];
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
          reaction: { type: 'string', enum: [...Object.keys(LIBRARY), NONE] },
          also_ok: {
            type: 'array',
            items: { type: 'string', enum: [...Object.keys(LIBRARY), NONE] }
          },
          serious: { type: 'boolean' }
        },
        required: ['i', 'reaction', 'also_ok', 'serious']
      }
    }
  },
  required: ['labels']
};

async function check(n: number) {
  const file = `${out}check-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const list = chunks[n];
  const prompt = `Label each of these ${list.length} messages by the rules. Answer one label per message, with its number.\n\n${list
    .map((t, i) => `${i}. ${JSON.stringify(t)}`)
    .join('\n')}`;
  const t0 = Date.now();
  const r = (await claude(prompt, RULES, SCHEMA)) as { labels: { i: number }[] };
  const labels = r.labels
    .filter((l) => l.i >= 0 && l.i < list.length)
    .map((l) => ({ ...l, text: list[l.i] }));
  writeFileSync(file, JSON.stringify({ n, labels }));
  console.log(
    `check ${n}: ${labels.length} of ${list.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`
  );
}

const par = Number(process.argv[2] ?? 8);
console.log(`${texts.length} messages in ${chunks.length} chunks`);
const queue = chunks.map((_, i) => i);
await Promise.all(
  Array.from({ length: par }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift())
      await check(n).catch((e) => console.log(`check ${n} failed: ${String(e).slice(0, 300)}`));
  })
);
