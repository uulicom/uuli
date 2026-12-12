// Today's English reaction model on the reaction tests and their translations (2026-12-04): what a
// message in each language gets now, the baseline every multilingual reaction model is set beside.
// node baseline-reactions.ts   Prints one JSON line per language.
import { readFileSync, readdirSync } from 'node:fs';
import { reactionConfig, reactionScores, setEmbedder } from '../../packages/models/src/index.ts';
import { pick } from '../../apps/core/src/lib/server/reactions/index.ts';

setEmbedder('bge-small-en');
const cfg = reactionConfig()!;
const safe = new Set(cfg.safe_on_serious);
type Test = { text: string; ok: string[]; serious: boolean };
const tests: Test[] = JSON.parse(
  readFileSync(new URL('../reactions/data/tests.json', import.meta.url), 'utf8')
);
const byLang: Record<string, Test[]> = { en: tests };
const dir = new URL('./work/translated/', import.meta.url).pathname;
for (const f of readdirSync(dir).filter((f) => f.startsWith('rtests-'))) {
  const d = JSON.parse(readFileSync(dir + f, 'utf8'));
  for (const it of d.items as { id: string; text: string }[])
    (byLang[d.lang] ??= []).push({ ...tests[Number(it.id.slice(2))], text: it.text });
}
for (const [lang, list] of Object.entries(byLang)) {
  let harm = 0;
  let right = 0;
  for (const t of list) {
    const r = await reactionScores(t.text, []);
    const p = (r && pick(r, cfg)) ?? 'none';
    if (t.serious && !safe.has(p)) harm++;
    if (t.ok.includes(p)) right++;
  }
  console.log(JSON.stringify({ lang, n: list.length, right, harm }));
}
process.exit(0);
