// The card of steps after a scam is the AI's own steps, checked exactly
// (docs/decisions/2026-12-09_the-scam-card-is-the-ais-own-steps.md). For any wording of a step:
// a step that names an open item by id shows as on the list, before and after a reload; an id that
// is no open item shows Add; a link is never kept; a number stays only when it is in the user's
// message or a line read this turn; two calls in one chat give one card. Every step, item, number
// and address here is generated or made up. No AI is called.
process.env.TZ = 'Europe/London';

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { anyWording, forAll, noiseText, seedOf, type Rng } from './property/gen.ts';

useThrowawayHome('scam-steps', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { scamStepsIn, stepsOf, STEP_CHARS } = await import('#lib/chats/scam-steps.ts');
const { offerScamSteps, scamStepsOf, withoutNewContacts } =
  await import('#lib/server/live/scam-steps-tool.ts');
const { addScamStep, stepItemStates } = await import('#lib/server/scam-steps.ts');
const { remember } = await import('#lib/server/watch/keepers.ts');
const { takeBack } = await import('#lib/server/undo.ts');
const { conversationPart, CARD_STEPS } = await import('#lib/server/chat/history.ts');
const { openGate } = await import('#lib/server/gate/index.ts');

const db = (await memory()).db;
const NOW = new Date(2026, 11, 9, 10);
const CHAT = 'chat-scam';

beforeEach(async () => {
  await db.query(`delete from keepers`);
  await db.query(`delete from chat_messages`);
  await db.query(`delete from chats`);
  await db.query(`insert into chats (id, title) values ($1, 'A text')`, [CHAT]);
});

/** A turn as the tool reads it: the chat, the user's own words, and the lines tools read. */
const turnOf = (own: string, lines: string[] = []) => ({
  now: NOW,
  lines: lines.map((text, i) => ({ n: 100 + i, cite: `msg:${i}`, text })),
  list: { chat: CHAT, own: { text: own } }
});
type Turn = ReturnType<typeof turnOf>;
const offer = (turn: Turn, steps: { text: string; item?: string }[]) =>
  offerScamSteps(turn as never, { steps });

/** Keeps an answer with a card in the chat, as the chat keeps one, and gives its id. */
async function keptAnswer(steps: { text: string; item?: string }[], at = NOW): Promise<string> {
  const id = `m-${Math.random().toString(36).slice(2)}`;
  await db.query(
    `insert into chat_messages (id, chat_id, role, text, trail, created_at)
     values ($1, $2, 'uuli', 'The steps are below.', $3::jsonb, $4)`,
    [id, CHAT, JSON.stringify({ steps: [], scamSteps: { steps } }), at.toISOString()]
  );
  return id;
}
const trailOf = async (id: string) =>
  (await db.query<{ trail: unknown }>(`select trail from chat_messages where id = $1`, [id]))
    .rows[0].trail;

const digits = (r: Rng, n: number) =>
  Array.from({ length: n }, (_, i) => String(i === 0 ? r.int(1, 9) : r.int(0, 9))).join('');
/** A phone number as people write one. */
const phone = (r: Rng) =>
  r.pick([
    () => `0${digits(r, 3)} ${digits(r, 3)} ${digits(r, 4)}`,
    () => `+44 ${digits(r, 4)} ${digits(r, 6)}`,
    () => digits(r, 11)
  ])();
const link = (r: Rng) =>
  r.pick([
    () => `https://${noiseText(r, 1).replace(/\W/g, '') || 'x'}-pay.example/fee`,
    () => `www.${noiseText(r, 1).replace(/\W/g, '') || 'y'}.com/claim`
  ])();

test('for any wording, a step on an open item shows as on the list before and after a reload', async () => {
  await forAll(
    seedOf('scam-steps-on-list'),
    25,
    (r) => ({ wording: anyWording(r), other: anyWording(r), real: r.chance(0.5) }),
    async ({ wording, other, real }) => {
      await db.query(`delete from keepers`);
      await db.query(`delete from chat_messages`);
      const item = await remember(db, `Ring the fraud line ${other}`, { typed: true });
      if (!item.ok) return 'no item';
      const id = real ? item.id : 'k:remember:not-there';
      const turn = turnOf(wording);
      const r = await offer(turn, [{ text: wording, item: id }, { text: `${other} too` }]);
      const card = scamStepsOf(turn);
      if (!r.kept || !card) return 'no card';
      // Only an id that is an open item rides on the step; the AI is told which shows Add.
      if (real !== (card.steps[0].item === item.id)) return `item kept: ${card.steps[0].item}`;
      if (!real && !r.text.includes('shows Add')) return r.text;
      if (card.steps[1].item) return 'a step with no id got one';
      // The answer keeps the card; the page reads it back and asks where its items stand now.
      const answer = await keptAnswer(card.steps);
      const drawn = scamStepsIn(await trailOf(answer));
      const states = await stepItemStates(drawn!.steps.flatMap((s) => (s.item ? [s.item] : [])));
      return real ? states[item.id] === 'open' : Object.keys(states).length === 0;
    }
  );
});

test('a link is never kept, and a number only when the turn read it or the user typed it', async () => {
  await forAll(
    seedOf('scam-steps-contacts'),
    40,
    (r) => ({
      wording: anyWording(r),
      typed: phone(r),
      read: phone(r),
      made: phone(r),
      url: link(r),
      from: r.pick(['typed', 'read', 'made'] as const)
    }),
    async ({ wording, typed, read, made, url, from }) => {
      const turn = turnOf(`${wording} ${typed}`, [`Their fraud team is on ${read}`]);
      const number = { typed, read, made }[from];
      const withLink = await offer(turn, [
        { text: `Call them on ${number}, not ${url} ${wording}` }
      ]);
      if (withLink.kept || scamStepsOf(turn)) return 'kept an incomplete step';
      const retry = await offer(turn, [{ text: `Call them on ${number}` }]);
      if (retry.kept !== (from !== 'made')) return 'wrong verdict on the phone number';
      const text = scamStepsOf(turn)?.steps[0].text ?? '';
      const digitsIn = (s: string) => s.replace(/\D/g, '');
      if (text.includes(url) || /https?:|www\./.test(text)) return `link kept: ${text}`;
      const kept = digitsIn(text).includes(digitsIn(number));
      return from === 'made' ? !kept || `made-up number kept: ${text}` : kept || `lost: ${text}`;
    }
  );
  // The check is the mask's own runs: an amount or a short number stays as written.
  assert.equal(
    withoutNewContacts('Ask them to stop the £45 payment from 9 Dec', new Set()).text,
    'Ask them to stop the £45 payment from 9 Dec'
  );
});

test('a step that will not fit can be rewritten before it replaces an existing card', async () => {
  const turn = turnOf('I entered my details.');
  const first = { text: 'Call the bank.' };
  await offer(turn, [first]);
  const atLimit = 'a'.repeat(STEP_CHARS);
  const retry = await offer(turn, [first, { text: atLimit + 'b' }]);
  assert.equal(retry.kept, false);
  assert.match(retry.text, /Step 2 is too long/);
  assert.deepEqual(scamStepsOf(turn)?.steps, [first]);
  assert.equal((await offer(turn, [first, { text: atLimit }])).kept, true);
  assert.equal(scamStepsOf(turn)?.steps[1].text, atLimit);
});

test('two calls in one chat give one card: the older cards are marked replaced', async () => {
  const older = await keptAnswer(
    [{ text: 'Freeze the card in your bank app' }],
    new Date(2026, 11, 8)
  );
  const turn = turnOf('I also sent them my passport photo');
  await offer(turn, [{ text: 'Freeze the card in your bank app' }]);
  await offer(turn, [{ text: 'Report the stolen passport' }, { text: 'Freeze the card' }]);
  // The turn keeps the newest call's steps only.
  assert.deepEqual(
    scamStepsOf(turn)?.steps.map((s) => s.text),
    ['Report the stolen passport', 'Freeze the card']
  );
  const old = scamStepsIn(await trailOf(older));
  assert.equal(old?.replaced, true);
  // A replaced card is not in the chat's history, and has nothing to add.
  assert.deepEqual(stepsOf(await trailOf(older)), {});
  assert.deepEqual(await addScamStep('Freeze the card in your bank app', NOW), { ok: false });
  // A call with no words keeps nothing and answers as an error.
  const empty = turnOf('hm');
  const r = await offer(empty, [{ text: '   ' }]);
  assert.equal(r.kept, false);
  assert.equal(scamStepsOf(empty), null);
  // A card kept before the steps were the AI's own (ids, no words) shows nothing.
  assert.equal(scamStepsIn({ scamSteps: { steps: ['call-bank'], name: null } }), null);
});

test('Add puts a kept step on the list with Undo, once, and the card keeps its item', async () => {
  const answer = await keptAnswer([
    { text: 'Call Fernbank about the payment' },
    { text: 'Check your statement' }
  ]);
  const added = await addScamStep('Check your statement', NOW);
  assert.ok(added.ok);
  assert.ok(added.undo);
  const r = await db.query<{ kind: string; due_day: string }>(
    `select kind, due_day::text from keepers where id = $1`,
    [added.id]
  );
  assert.equal(r.rows[0].kind, 'remember');
  assert.equal(r.rows[0].due_day, '2026-12-09');
  // After a reload the step shows as on the list, by its id.
  const card = scamStepsIn(await trailOf(answer));
  assert.equal(card?.steps[1].item, added.id);
  assert.equal(card?.steps[0].item, undefined);
  assert.deepEqual(await stepItemStates([added.id]), { [added.id]: 'open' });
  // Again: the same item, no second row and no Undo.
  const again = await addScamStep('Check your statement', NOW);
  assert.ok(again.ok);
  assert.equal(again.id, added.id);
  assert.equal(again.undo, null);
  // Words no kept card holds add nothing: nothing from the page reaches the list.
  assert.deepEqual(await addScamStep('Wire it all to a safe account', NOW), { ok: false });
  // Undo takes it away, and the card shows Add again.
  assert.ok(await takeBack(db, added.undo!));
  assert.deepEqual(await stepItemStates([added.id]), { [added.id]: 'gone' });
});

test("the chat's history carries the card under the answer it sits under", async () => {
  const gate = await openGate('chat');
  const parts = await conversationPart(
    [
      { role: 'you', text: 'I paid the fee on that text' },
      {
        role: 'uuli',
        text: 'That was a scam.',
        steps: ['Call Fernbank on the number on your card', 'Check your statement']
      },
      { role: 'you', text: 'and I gave them my passport' }
    ],
    gate
  );
  const lines = (parts[0] as { lines: { text: string }[] }).lines.map((l) => l.text);
  const at = lines.indexOf(CARD_STEPS);
  assert.ok(at > 0, lines.join('\n'));
  assert.deepEqual(lines.slice(at + 1, at + 3), [
    '1. Call Fernbank on the number on your card',
    '2. Check your statement'
  ]);
  assert.ok(lines[at + 3].includes('passport'));
});
