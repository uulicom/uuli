// A corrected belief is written again, never shown as the user's words (round 2, Shape B,
// decision 6). "Not right" on one sentence keeps the rest in Uuli's words and the user's words as
// theirs; with an AI picked, one call through the reveal's gate (its ledger row first) writes the
// belief again under its handle. A relation keeps its group. Every person and word here is
// invented.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('belief-rewrite', { tmp: true });

const { standInAgent } = await import('./stand-in-agent.ts');
const { agent, sent } = standInAgent(
  join(dir, 'ai'),
  `({ text: 'You row at dawn, and Kit keeps a bench in the boathouse as family.' })`
);

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const rebuild = await import('#lib/server/truth/rebuild.ts');
const { roleOf, openRoles, setRelation, relationBearing } =
  await import('#lib/server/truth/relation.ts');

before(() => useEmbedder(ownAxes()));
after(() => {
  useEmbedder(null);
  rebuild.clearRebuilds();
  rebuild.rebuildHold();
});
beforeEach(async () => {
  await emptyMemory();
  rebuild.clearRebuilds();
  rebuild.rebuildHold(3_600_000);
});

const ACCESS: AccessChoice = {
  aiReadsText: true,
  sources: {},
  folders: [],
  agent,
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: false }
};

const KIT = 'e:p-kit00000001';
const HANDLE = 'finding:boathouse';
const BELIEF = 'You row at dawn. You rent the boathouse bench to Kit.';
const WORDS = 'No, Kit is my cousin and pays me nothing for the bench.';

/** The reveal's line about Kit, as a claim under its finding's handle. */
async function belief(): Promise<ClaimId> {
  const mem = await memory();
  await mem.upsertNodes([
    { id: KIT, type: 'entity', label: 'Kit Moss', facts: { kind: 'person' } }
  ]);
  return (
    await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          about: [KIT],
          text: BELIEF,
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure',
          handle: HANDLE
        }
      }
    ])
  ).added[0];
}

/** Uuli's own claims standing under the belief's handle: the belief as it shows now. */
const beliefNow = async () =>
  (await (await memory()).claims({ handles: [HANDLE], statuses: ['standing'] })).filter((c) =>
    c.source.startsWith('uuli.')
  );

/** The words of the user's that carry what they said, as a reader would spot them. */
const THEIRS = ['cousin', 'pays', 'nothing', 'no,'];

test('offline, "Not right" on one sentence gives a belief with none of the user’s words', async () => {
  const id = await belief();
  const done = await bind.notRight(id, { wrong: [1], words: WORDS });
  assert.equal(done.rewriting, false, 'no AI picked: nothing is queued');
  assert.equal(done.told, WORDS);
  const now = await beliefNow();
  assert.deepEqual(
    now.map((c) => c.text),
    ['You row at dawn.']
  );
  for (const c of now) {
    for (const w of THEIRS) assert.ok(!c.text.toLowerCase().includes(w), `"${w}" in the belief`);
    assert.equal(c.words, null);
  }
  // The user's words are theirs: kept on their own claim, shown as "You corrected".
  const [mine] = await (await memory()).claims({ sources: ['you'], statuses: ['standing'] });
  assert.equal(mine.words, WORDS);
  assert.equal(mine.wordsBy, 'you');
  assert.deepEqual(rebuild.queuedRebuilds(), []);
  assert.equal(await rebuild.rewriteBelief(HANDLE), false);
  assert.equal(sent().length, 0);
});

test('with an AI picked, one call through the reveal’s gate writes the belief again', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  const id = await belief();
  const before = sent().length;
  const done = await bind.notRight(id, { wrong: [1], words: WORDS });
  assert.equal(done.rewriting, true);
  assert.deepEqual(rebuild.queuedRebuilds(), [`${rebuild.BELIEF}${HANDLE}`]);
  assert.equal(await rebuild.rebuildNow(`${rebuild.BELIEF}${HANDLE}`), true);
  assert.equal(sent().length, before + 1, 'one call');
  const prompt = sent().at(-1) ?? '';
  assert.match(prompt, /You row at dawn\./);
  assert.match(prompt, /You told Uuli: No, Kit is my cousin/);
  // The sentence the user said is wrong is never sent back.
  assert.doesNotMatch(prompt, /rent the boathouse/);
  // The ledger row is the reveal's, written before the call.
  const rows = await mem.egress({ limit: 10 });
  assert.deepEqual(
    rows.map((r) => r.purpose),
    ['reveal']
  );
  // The belief under its handle is the AI's, in Uuli's words; what was kept is retired.
  assert.deepEqual(
    (await beliefNow()).map((c) => c.text),
    ['You row at dawn, and Kit keeps a bench in the boathouse as family.']
  );
  assert.deepEqual((await beliefNow())[0].about, [KIT]);
  // One call per correction: asked again, nothing more is sent.
  assert.equal(await rebuild.rewriteBelief(HANDLE), false);
  assert.equal(sent().length, before + 1);
  // Undo of the correction puts the belief back as it was.
  assert.ok(done.change && (await bind.undoChange(done.change)));
  assert.equal((await mem.claims({ ids: [id] }))[0].status, 'standing');
});

test('a relation keeps its group, every reader names it, and finds what it bears on', async () => {
  await belief();
  await setRelation({ who: 'Kit Moss', relation: 'cousin', from: 'told', group: 'family' });
  assert.equal((await roleOf(KIT)).group, 'family');
  assert.equal((await openRoles()).byName('Kit Moss')?.group, 'family');
  // A group the contract does not name is not kept; the relation is.
  await setRelation({
    who: 'Kit Moss',
    relation: 'client',
    from: 'told',
    group: 'pals' as unknown as 'friends'
  });
  const role = await roleOf(KIT);
  assert.equal(role.is, 'client');
  assert.equal(role.group, undefined);
  // The belief about Kit is found by Kit's id, though no line named it.
  const found = await relationBearing({ who: 'Kit Moss', relation: 'cousin' });
  assert.ok(found.some((b) => b.kind === 'belief' && b.text === BELIEF && b.by === 'id'));
});
