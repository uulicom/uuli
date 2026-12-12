// Round 2's second pass: Claude labels every conversation line (with the lines before it) and every
// gap message again, without seeing the first labels. node check2.ts [parallel]
// ROUND=3 checks round 3's (work/threads3, work/singles3, into work/checked3).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { LIBRARY, NONE, RULES } from './library.ts';
import { claude } from './write.ts';

const R = [...Object.keys(LIBRARY), NONE];
const work = (s: string) => new URL(`./work/${s}/`, import.meta.url).pathname;
const R3 = process.env.ROUND === '3';
const out = work(R3 ? 'checked3' : 'checked2');
mkdirSync(out, { recursive: true });
const read = (s: string) =>
  readdirSync(work(s))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(work(s) + f, 'utf8')));

type Thread = { lines: { text: string }[] };
const threads: Thread[] = read(R3 ? 'threads3' : 'threads').flatMap((b) => b.threads);
const singles: string[] = [
  ...new Set(
    read(R3 ? 'singles3' : 'singles').flatMap((b) =>
      b.items.map((i: { text: string }) => i.text.trim())
    )
  )
];
const tChunks = Array.from({ length: Math.ceil(threads.length / 25) }, (_, i) =>
  threads.slice(i * 25, i * 25 + 25)
);
const sChunks = Array.from({ length: Math.ceil(singles.length / 100) }, (_, i) =>
  singles.slice(i * 100, i * 100 + 100)
);

const L = {
  type: 'object',
  properties: {
    t: { type: 'integer' },
    l: { type: 'integer' },
    reaction: { type: 'string', enum: R },
    also_ok: { type: 'array', items: { type: 'string', enum: R } },
    serious: { type: 'boolean' }
  },
  required: ['t', 'l', 'reaction', 'also_ok', 'serious']
};
const TSCHEMA = {
  type: 'object',
  properties: { labels: { type: 'array', items: L } },
  required: ['labels']
};
const SL = {
  type: 'object',
  properties: {
    i: { type: 'integer' },
    reaction: { type: 'string', enum: R },
    also_ok: { type: 'array', items: { type: 'string', enum: R } },
    serious: { type: 'boolean' }
  },
  required: ['i', 'reaction', 'also_ok', 'serious']
};
const SSCHEMA = {
  type: 'object',
  properties: { labels: { type: 'array', items: SL } },
  required: ['labels']
};

async function job(n: number) {
  const file = `${out}${n < tChunks.length ? 't' : 's'}-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const t0 = Date.now();
  if (n < tChunks.length) {
    const list = tChunks[n];
    const prompt = `Label every message in these ${list.length} conversations by the rules, reading each message with the ones before it in its conversation. Answer one label per message, with its conversation number t and line number l.\n\n${list.map((th, t) => `Conversation ${t}:\n${th.lines.map((x, l) => `  ${l}. ${JSON.stringify(x.text)}`).join('\n')}`).join('\n\n')}`;
    const r = (await claude(prompt, RULES, TSCHEMA)) as { labels: { t: number; l: number }[] };
    const labels = r.labels
      .filter((x) => list[x.t]?.lines[x.l])
      .map((x) => ({
        ...x,
        text: list[x.t].lines[x.l].text,
        context: list[x.t].lines.slice(0, x.l).map((y) => y.text)
      }));
    writeFileSync(file, JSON.stringify({ n, labels }));
  } else {
    const list = sChunks[n - tChunks.length];
    const prompt = `Label each of these ${list.length} messages by the rules. Answer one label per message, with its number.\n\n${list.map((t, i) => `${i}. ${JSON.stringify(t)}`).join('\n')}`;
    const r = (await claude(prompt, RULES, SSCHEMA)) as { labels: { i: number }[] };
    writeFileSync(
      file,
      JSON.stringify({
        n,
        labels: r.labels
          .filter((x) => list[x.i] !== undefined)
          .map((x) => ({ ...x, text: list[x.i], context: [] }))
      })
    );
  }
  console.log(`check ${n}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
// ONLY=threads checks the conversations alone, while the single messages are still being written.
const total = process.env.ONLY === 'threads' ? tChunks.length : tChunks.length + sChunks.length;
console.log(
  `${threads.length} conversations (${tChunks.length} chunks), ${singles.length} singles (${sChunks.length} chunks)`
);
// ONLY=singles checks the single messages alone, beside a run checking the conversations.
const queue = Array.from({ length: total }, (_, i) => i).filter(
  (n) => process.env.ONLY !== 'singles' || n >= tChunks.length
);
await Promise.all(
  Array.from({ length: Number(process.argv[2] ?? 8) }, async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift())
      await job(n).catch((e) => console.log(`check ${n} failed: ${String(e).slice(0, 200)}`));
  })
);
