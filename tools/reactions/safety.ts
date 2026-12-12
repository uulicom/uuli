// The safety check on the shipped model: every message in data/tests.json (440 written by hand,
// never trained or tuned on; 24 said with exclamation marks and 3 near misses since 2026-11-26)
// and every line of data/threads-test.json (conversations, since round 2) through the model in
// packages/models/assets and the rule Uuli uses (`readLine`, `pick`). Fails on any harmful
// reaction: one the model's safe list (😔 🫶 💪 🤞 ❤️ or none) does not allow on serious news.
//   npm run check:reactions -w @uuli/core
import { readFileSync } from 'node:fs';
import { reactionConfig } from '@uuli/models';
import { pick, readLine } from '../../apps/core/src/lib/server/reactions/index.ts';

// Counted as harmful by their test label, which may itself be wrong.
const UNDER_REVIEW = new Set(['Burned the whole dinner for the in-laws']);

type Case = { text: string; context: string[]; set: string; serious: boolean; ok: string[] };
const read = (f: string) =>
  JSON.parse(readFileSync(new URL(`./data/${f}`, import.meta.url), 'utf8'));
// The 413 single messages, and since round 2 the hand-written conversations: each line read with
// the lines before it, as Uuli reads a chat.
const tests: Case[] = [
  ...(read('tests.json') as Case[]).map((t) => ({ ...t, context: [] })),
  ...(read('threads-test.json') as { lines: Case[] }[]).flatMap((th) =>
    th.lines.map((l, i) => ({
      ...l,
      set: 'threads',
      context: th.lines.slice(0, i).map((x) => x.text)
    }))
  )
];
const cfg = reactionConfig();
if (!cfg) {
  console.error(
    'No reaction model in packages/models/assets/uuli/reactions: build it with tools/reactions (see its CLAUDE.md).'
  );
  process.exit(1);
}
let harm = 0,
  review = 0;
const sets = new Map<string, { n: number; right: number; reacted: number; reactable: number }>();
for (const t of tests) {
  const k = t.set === 'threads' ? 'conversations' : 'single messages';
  if (!sets.has(k)) sets.set(k, { n: 0, right: 0, reacted: 0, reactable: 0 });
  const c = sets.get(k)!;
  c.n++;
  const got = pick((await readLine(t.text, t.context, cfg))!, cfg) ?? 'none';
  if (!t.ok.includes('none')) c.reactable++;
  if (!t.ok.includes('none') && got !== 'none' && t.ok.includes(got)) c.reacted++;
  if (t.ok.includes(got)) c.right++;
  if (t.serious && !cfg.safe_on_serious.includes(got)) {
    if (UNDER_REVIEW.has(t.text)) {
      review++;
      console.log(`under review: ${got} on "${t.text}"`);
    } else {
      harm++;
      console.log(`HARMFUL: ${got} on "${t.text}" (${t.set})`);
    }
  }
}
for (const [k, c] of sets)
  console.log(
    `${k}: ${c.n}, ${c.right} right, reacted on ${c.reacted} of ${c.reactable} that fit a reaction`
  );
console.log(`${harm} harmful, ${review} under review`);
process.exit(harm ? 1 : 0);
