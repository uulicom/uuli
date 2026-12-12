// The bar, on the hand-written tests only (data/tests.json, never trained or tuned on): the reader
// against the patterns as recorded (`PATTERNS_ON_TESTS` in patterns.ts), by language. Two rates:
//   found: of the lines that hold something for the user (someone's ask of them, their own promise,
//          a move, a call-off), the share flagged with one of those kinds;
//   wrong: of the lines that hold nothing for the user, the share flagged at all. This decides how
//          many of other people's lines leave the Mac, so the reader may not be higher.
// node evaluate.ts work/asks-multilingual-e5-small.json [--lines]   (--lines prints each miss)
// The model runs on this Mac through Uuli's own `embed` and `scoreAsk`.
import { readFileSync } from 'node:fs';
import { embed, scoreAsk, setEmbedder, type AskHead } from '@uuli/models';
import {
  flags,
  forUser,
  PATTERNS_BY_KIND,
  PATTERNS_ON_TESTS,
  type From,
  type UserKind
} from './patterns.ts';

type Test = { lang: string; from: From; text: string; kinds: string[] };
const headFile = process.argv[2];
if (!headFile) throw new Error('node evaluate.ts <head.json>');
const head = JSON.parse(readFileSync(headFile, 'utf8')) as AskHead;
const tests = JSON.parse(
  readFileSync(new URL('./data/tests.json', import.meta.url), 'utf8')
) as Test[];
const show = process.argv.includes('--lines');

setEmbedder(head.embedder);
const vectors = await embed(tests.map((t) => t.text));

type Tally = {
  real: number;
  none: number;
  found: number;
  wrong: number;
  noneThem: number;
  wrongThem: number;
};
const blank = (): Tally => ({ real: 0, none: 0, found: 0, wrong: 0, noneThem: 0, wrongThem: 0 });
const tally = new Map<string, Tally>();
const byKind = new Map<string, [number, number]>();

function count(t: Test, flag: Set<UserKind>) {
  const truth = forUser(t.from, t.kinds);
  for (const lang of [t.lang, 'all']) {
    const m = tally;
    const x = m.get(lang) ?? blank();
    m.set(lang, x);
    if (truth.size) {
      x.real++;
      if ([...truth].some((k) => flag.has(k))) x.found++;
    } else {
      x.none++;
      if (flag.size) x.wrong++;
      if (t.from === 'them') {
        x.noneThem++;
        if (flag.size) x.wrongThem++;
      }
    }
  }
  for (const k of truth) {
    const c = byKind.get(k) ?? [0, 0];
    c[1]++;
    if (flag.has(k)) c[0]++;
    byKind.set(k, c);
  }
}

for (const [i, t] of tests.entries()) {
  // The reader's kinds, as the app reads them.
  const r = flags(t.from, scoreAsk(head, vectors[i]));
  count(t, r);
  const truth = forUser(t.from, t.kinds);
  const ok = (f: Set<UserKind>) => (truth.size ? [...truth].some((k) => f.has(k)) : f.size === 0);
  if (show && !ok(r))
    console.log(
      `${truth.size ? 'MISS ' : 'WRONG'} ${t.lang} ${t.from} [${[...truth]}] read [${[...r]}] ${t.text}`
    );
}

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(0)}%` : '-');
console.log(`\n${head.embedder}, ${head.type}, thresholds ${JSON.stringify(head.thresholds)}`);
console.log(
  'lang | found: reader / patterns | wrong: reader / patterns | wrong on their lines: reader'
);
for (const lang of ['en', 'es', 'fr', 'de', 'pt', 'it', 'ja', 'zh', 'all']) {
  const r = tally.get(lang);
  const p = PATTERNS_ON_TESTS[lang];
  if (!r || !p) continue;
  console.log(
    `${lang.padEnd(4)} | ${r.found}/${r.real} ${pct(r.found, r.real)} / ${p.found[0]}/${p.found[1]} ${pct(...p.found)}` +
      ` | ${r.wrong}/${r.none} ${pct(r.wrong, r.none)} / ${p.wrong[0]}/${p.wrong[1]} ${pct(...p.wrong)}` +
      ` | ${r.wrongThem}/${r.noneThem}`
  );
}
console.log('\nby kind, found: reader / patterns');
for (const k of ['ask', 'promise', 'moved', 'called_off'] as const) {
  const r = byKind.get(k) ?? [0, 0];
  const p = PATTERNS_BY_KIND[k];
  console.log(`${k.padEnd(10)} ${r[0]}/${r[1]} / ${p[0]}/${p[1]}`);
}
const all = tally.get('all')!;
const pat = PATTERNS_ON_TESTS.all;
const passes = all.found > pat.found[0] && all.wrong <= pat.wrong[0];
console.log(`\nbar: ${passes ? 'PASSES' : 'FAILS'} (more found, and no more wrong flags)`);
process.exit(0);
