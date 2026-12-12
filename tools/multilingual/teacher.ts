// The English reaction model's own scores on the English originals of the translated reaction
// subset (2026-12-04): what a translated line learns besides its label, so the multilingual model
// takes on the judgement that passed the safety test (distillation). node teacher.ts
// Writes work/teacher.json: { "<id>": { scores: { "<emoji>": share }, serious } }.
import { writeFileSync } from 'node:fs';
import { reactionScores, setEmbedder } from '../../packages/models/src/index.ts';
import { sets } from './translate.ts';

setEmbedder('bge-small-en');
const out: Record<string, { scores: Record<string, number>; serious: number }> = {};
const items = sets().rtrain;
const t0 = Date.now();
for (const it of items) {
  const r = await reactionScores(it.text, it.before ? it.before.split('\n') : []);
  if (r) out[it.id] = { scores: r.scores, serious: r.serious };
}
writeFileSync(new URL('./work/teacher.json', import.meta.url), JSON.stringify(out));
console.log(
  `${Object.keys(out).length} of ${items.length} scored in ${((Date.now() - t0) / 1000).toFixed(0)} s`
);
process.exit(0);
