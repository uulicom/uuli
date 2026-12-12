// Every line of data/lines.json and data/tests.json as Uuli's embedding model reads it: the same
// `embed` call and passage prefix Uuli uses for a message, so the head learns on the vectors it
// will see. node embed.ts [embedder]   (multilingual-e5-small, the default here, or bge-small-en)
// Writes work/vectors-<embedder>.json. The model runs on this Mac; nothing leaves it.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { embed, setEmbedder, isEmbedderName } from '@uuli/models';

const name = process.argv[2] ?? 'multilingual-e5-small';
if (!isEmbedderName(name)) throw new Error(`no embedder ${name}`);
setEmbedder(name);

const read = (f: string) =>
  JSON.parse(readFileSync(new URL(`./data/${f}`, import.meta.url), 'utf8')) as { text: string }[];
const out: Record<string, number[][]> = {};
for (const f of ['lines.json', 'tests.json']) {
  const texts = read(f).map((l) => l.text);
  const t0 = Date.now();
  out[f] = [];
  for (let i = 0; i < texts.length; i += 64) out[f].push(...(await embed(texts.slice(i, i + 64))));
  console.log(`${f}: ${texts.length} lines in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
mkdirSync(new URL('./work/', import.meta.url), { recursive: true });
writeFileSync(
  new URL(`./work/vectors-${name}.json`, import.meta.url),
  JSON.stringify({
    embedder: name,
    lines: out['lines.json'].map((v) => v.map((x) => +x.toFixed(6))),
    tests: out['tests.json'].map((v) => v.map((x) => +x.toFixed(6)))
  })
);
process.exit(0);
