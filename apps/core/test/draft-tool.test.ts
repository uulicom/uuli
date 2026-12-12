// A piece is what the chat's AI declares: each `draft` call is a card, checked inside the call for
// the reader its `to` names. Properties, each over invented rules, people and pieces:
// 1. The cards are the calls, byte for byte: who it is for, its kind and its words, in order, and a
//    `replaces` writes a card again in its place.
// 2. A rule the AI says it wrote around counts for the call's reader only: a rule that keeps a
//    topic from one person is said on that person's card, never another's, and never on a piece
//    that is the user's own. No card's words are changed or held for a rule.
// 3. `how_they_write` gives no sample of their writing with "Let my AI study how I write" off.
// Every name, place and thing here is made up.
// docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { forAll, type Rng } from './property/gen.ts';

useThrowawayHome('draft-tool', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { draftChecksOf, draftsOf, howTheyWrite, takeDraft } =
  await import('../src/lib/server/live/draft-tool.ts');
const { DRAFT_AS } = await import('../src/lib/draft-cards.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

beforeEach(async () => {
  await emptyMemory();
  const mem = await memory();
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

const THINGS = ['kiln', 'lathe', 'sublet', 'audition', 'tribunal', 'biopsy'];
const PLACES = ['Varrow', 'Kestlebury', 'Oddmere', 'Hollin Yard'];
const PEOPLE = ['Odile', 'Bram', 'Teodor', 'Ilse', 'Femi', 'Sabine'];
const WORDS = ['Friday', 'works', 'for', 'me', 'see', 'you', 'then', 'thanks', 'the', 'float'];

const pick = <T>(r: Rng, xs: readonly T[]): T => xs[r.int(0, xs.length - 1)];
const lineOf = (r: Rng) => Array.from({ length: r.int(1, 8) }, () => pick(r, WORDS)).join(' ');

async function rule(phrase: string, over: Partial<Guardrail> = {}): Promise<void> {
  await (
    await memory()
  ).saveGuardrail({
    id: `mine:${phrase}`,
    kind: 'never_say',
    phrase,
    builtin: false,
    enabled: true,
    ...over
  });
}

test('the cards are the calls, byte for byte, in order', async () => {
  await forAll(
    20261214,
    100,
    (r) => ({
      calls: Array.from({ length: r.int(1, 4) }, () => ({
        to: r.int(0, 2) ? pick(r, PEOPLE) : undefined,
        as: pick(r, DRAFT_AS),
        text: Array.from({ length: r.int(1, 3) }, () => lineOf(r)).join(pick(r, ['\n', '\n\n']))
      })),
      again: r.int(0, 1) ? lineOf(r) : null
    }),
    async ({ calls, again }) => {
      const turn = { now: new Date() };
      for (const c of calls) await takeDraft(turn, c);
      if (again) await takeDraft(turn, { as: 'note', text: again, replaces: 1 });
      const want = calls.map((c, i) => ({
        n: i + 1,
        to: i === 0 && again ? null : (c.to ?? null),
        as: i === 0 && again ? 'note' : c.as,
        text: i === 0 && again ? again : c.text
      }));
      const got = draftsOf(turn).map((d) => ({ n: d.n, to: d.to, as: d.as, text: d.text }));
      return JSON.stringify(got) === JSON.stringify(want) ? true : JSON.stringify(got);
    }
  );
});

test("a rule written around counts for the call's reader only, and no card is held", async () => {
  await forAll(
    20261215,
    30,
    (r) => {
      const kept = pick(r, PEOPLE);
      return {
        kept,
        other: pick(
          r,
          PEOPLE.filter((p) => p !== kept)
        ),
        phrase: `the ${pick(r, THINGS)} at ${pick(r, PLACES)}`
      };
    },
    async ({ kept, other, phrase }) => {
      const mem = await memory();
      for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
      await rule(phrase, { people: [kept] });
      const id = `mine:${phrase}`;
      const text = `Hi, Friday works. I have ${phrase} on Thursday.`;
      const around = [id, 'mine:never-given'];
      const one = { now: new Date() };
      const to = await takeDraft(one, { to: kept, as: 'text', text, around });
      const left = draftChecksOf(one).left;
      if (left.length !== 1 || left[0].rule !== id || left[0].to !== kept)
        return `left for ${kept}: ${JSON.stringify(left)}`;
      const two = { now: new Date() };
      const not = await takeDraft(two, { to: other, as: 'text', text, around });
      const own = await takeDraft(two, { as: 'note', text, around });
      if (draftChecksOf(two).left.length) return `left for ${other} or their own note`;
      for (const c of [to, not, own]) if (c.card?.text !== text) return 'a card was changed';
      return true;
    }
  );
});

test('how_they_write sends no sample of their writing with the study switch off', async () => {
  const turn = {};
  const read = await howTheyWrite(
    turn,
    { register: 'texting', to: 'Bram', about: 'Friday' },
    await openGate('live:how_they_write')
  );
  const text = JSON.stringify(read);
  assert.match(text, /Uuli has not studied how they write/);
  assert.doesNotMatch(text, /"""/, 'no passage of theirs');
});

test("a draft call is kept, never a read, and has its own way out ('live:draft')", async () => {
  const { LIVE_TOOLS } = await import('../src/lib/server/ai/purposes.ts');
  const { EXITS } = await import('../src/lib/server/gate/index.ts');
  assert.equal(LIVE_TOOLS.draft.does, 'keep');
  assert.ok(EXITS['live:draft'], 'a card names its exit');
  assert.equal(LIVE_TOOLS.how_they_write.does, 'read');
});
