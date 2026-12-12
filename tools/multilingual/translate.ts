// Translations of the English reaction and moment data into the seven other languages
// (2026-12-04), for two uses:
// - tests: the hand-written reaction and moment tests, translated, so each head's accuracy can be
//   measured in each language. They are translations of hand-written tests, not hand-written in
//   that language, and reports say so;
// - training: a subset of the reaction and moment examples (every short, plain piece of bad news,
//   then a fixed sample), so a multilingual model can be taught by the English models' scores.
// Claude translates 100 items a call into one language, keeping each item's id, as a native speaker
// would write the same message. Labels never pass through the model: they stay with the id.
//   node translate.ts [parallel]   Writes work/translated/<set>-<lang>-<n>.json; a rerun skips what is done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { claude } from '../reactions/write.ts';
import { LANGUAGES, type Language } from './library.ts';

const T = new URL('../', import.meta.url).pathname;
const out = new URL('./work/translated/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const OTHER = (Object.keys(LANGUAGES) as Language[]).filter((l) => l !== 'en');

export interface Item {
  id: string;
  text: string;
  /** Earlier lines (reactions) or the AI's words before (moments), translated with the line. */
  before: string;
}

const read = (p: string) => JSON.parse(readFileSync(T + p, 'utf8'));
let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const sample = <X>(xs: X[], n: number) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
};

type R = { text: string; context?: string[]; serious: boolean };
export function sets(): Record<string, Item[]> {
  const rTests = (read('reactions/data/tests.json') as R[]).map((d, i) => ({
    id: `rt${i}`,
    text: d.text,
    before: ''
  }));
  const mTests = (read('sessions/data/tests.json') as { text: string; before: string }[]).map(
    (d, i) => ({ id: `mt${i}`, text: d.text, before: d.before ?? '' })
  );
  const R: R[] = [
    ...read('reactions/data/examples.json'),
    ...read('reactions/data/examples-2.json'),
    ...read('reactions/data/examples-3.json')
  ];
  const withId = R.map((d, i) => ({ d, i }));
  const flat = withId.filter(
    ({ d }) => d.serious && d.text.length < 60 && !d.text.includes('!') && !d.context?.length
  );
  const rest = sample(
    withId.filter((x) => !flat.includes(x)),
    600
  );
  const rTrain = [...flat, ...rest].map(({ d, i }) => ({
    id: `r${i}`,
    text: d.text,
    before: (d.context ?? []).slice(-2).join('\n')
  }));
  const M = read('sessions/data/examples.json') as { text: string; before: string }[];
  const mTrain = sample(
    M.map((d, i) => ({ id: `m${i}`, text: d.text, before: d.before ?? '' })),
    600
  );
  return { rtests: rTests, mtests: mTests, rtrain: rTrain, mtrain: mTrain };
}

const SYSTEM = `You translate short messages for a test set. Each item is a message someone wrote, sometimes with what came before it. Write each the way a native speaker of the target language would naturally type the same message in the same situation: the same meaning, tone, slang, emoji, punctuation and length. Keep invented names as they are. Never add or soften anything: bad news stays bad news, a joke stays a joke. Return every item with its id. Never use an em-dash.`;

const SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          before: { type: 'string' }
        },
        required: ['id', 'text', 'before']
      }
    }
  },
  required: ['items']
};

async function job(set: string, lang: Language, n: number, items: Item[]): Promise<void> {
  const file = `${out}${set}-${lang}-${String(n).padStart(3, '0')}.json`;
  if (existsSync(file)) return;
  const prompt = `Translate each item into ${LANGUAGES[lang]}. Translate "before" too (an empty one stays empty).\n\n${JSON.stringify(items)}`;
  const r = (await claude(prompt, SYSTEM, SCHEMA)) as { items: Item[] };
  writeFileSync(file, JSON.stringify({ set, lang, items: r.items }));
  console.log(`${set} ${lang} ${n}: ${r.items.length} of ${items.length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const all = sets();
  const queue: (() => Promise<void>)[] = [];
  // Tests first: every measure in another language needs them.
  for (const set of ['rtests', 'mtests', 'rtrain', 'mtrain'])
    for (const lang of OTHER)
      for (let i = 0; i < all[set].length; i += 100)
        queue.push(() => job(set, lang, i / 100, all[set].slice(i, i + 100)));
  console.log(
    `${queue.length} calls`,
    Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.length]))
  );
  const par = Number(process.argv[2] ?? 1);
  await Promise.all(
    Array.from({ length: par }, async () => {
      for (let f = queue.shift(); f; f = queue.shift())
        await f().catch((e) => console.log(`failed: ${String(e).slice(0, 200)}`));
    })
  );
}
