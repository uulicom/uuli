// Answers grounded in what Uuli has: a week named by its weekdays is read ahead, so the plan has
// every event in it; a date the user set on their list is marked as theirs; the chat is told where
// facts come from and to give money with its sign; the first profile never takes how often someone
// writes for closeness; and a reveal line's question can be answered, kept as something the user
// told Uuli. A throwaway memory; every person and line is made up.
import assert from 'node:assert/strict';
import { calendarFromNodes, claimFor, seedBeliefs, type SeedLine } from './claims-seed.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import type { AccessChoice, Reveal } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('answers-grounded', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder, useQuestionReader } = await import('@uuli/models');
useEmbedder(async (texts) =>
  texts.map((_, i) => Array.from({ length: 384 }, (_, d) => (d === i % 384 ? 1 : 0)))
);
const { aheadFrom, aheadLines } = await import('../src/lib/server/recall/ahead.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { PLAN_RULE, SOURCE_RULE, moneyRule, zoneCurrency } =
  await import('../src/lib/server/answer-rules.ts');
const { dueSetByUser, DUE_SET_MARK } = await import('../src/lib/server/watch/due-set.ts');
const { answerClaim, revealAnswers, unanswer } =
  await import('../src/lib/server/reveal-answers.ts');
const { standing } = await import('../src/lib/server/truth/now.ts');

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(dir, 'agent') };
mkdirSync(agent.profileDir, { recursive: true });

beforeEach(async () => {
  useQuestionReader(null);
  await mem.db.query('delete from keepers');
  await mem.db.query('delete from passages');
  await mem.db.query(`delete from nodes where source = 'calendar'`);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
});

const local = (d: number, h = 0, m = 0) => new Date(2026, 11, d, h, m);
// Tuesday 1 December 2026, late evening.
const TUESDAY = local(1, 23, 50);
const WEEK =
  "Can you lay out the rest of my week, Wednesday to Sunday? I want the video out, and I don't want to edit past midnight. Where do the edits fit?";

test('a week named by weekdays still to come is read ahead, not as the days gone by', () => {
  assert.equal(
    aheadFrom('Can you lay out the rest of my week?', TUESDAY)?.to.getTime(),
    local(7).getTime()
  );
});

test('"plan up to Saturday" runs from now to the end of Saturday, not Saturday alone', () => {
  for (const q of [
    'Can you plan up to Saturday?',
    "What's on until Saturday?",
    'plan my days till Saturday'
  ]) {
    const w = aheadFrom(q, TUESDAY);
    assert.deepEqual([w?.from, w?.to], [TUESDAY, local(6)], q);
  }
  // A run of two weekdays still starts on its first one.
  const run = aheadFrom('Lay out Wednesday through Sunday', TUESDAY);
  assert.deepEqual([run?.from, run?.to], [local(2), local(7)]);
  // Saturday alone is still Saturday alone.
  assert.deepEqual(aheadFrom("What's on Saturday?", TUESDAY)?.from, local(5));
});

test('the week plan has every calendar entry in it, the Sunday call too', async () => {
  await mem.upsertNodes(
    [
      { id: 'cal-film', label: 'Filming: the tandem', at: local(2, 10) },
      { id: 'cal-call', label: 'Tyre sponsor call', at: local(6, 14) }
    ].map((r) => ({
      id: r.id,
      type: 'item' as const,
      source: 'calendar' as const,
      kind: 'upcoming',
      label: r.label,
      text: `Coming up: "${r.label}" (personal).`,
      at: r.at.toISOString(),
      facts: { kind: 'personal', allDay: false, invited: false }
    }))
  );
  // The calendar ahead holds the same occurrences, as the calendar's processor writes them.
  await calendarFromNodes(TUESDAY);
  const r = await recall(
    { question: WEEK, purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat'), now: TUESDAY }
  );
  const ahead = r.evidence.filter((e) => e.cite.startsWith('ahead'));
  assert.ok(
    ahead.some((e) => e.text.includes('Tyre sponsor call')),
    ahead.map((e) => e.text).join('\n')
  );
  // A chat carries today; no day gone by is read.
  const days = r.evidence.filter((e) => e.cite === 'day' && e.text.startsWith('Their day'));
  assert.ok(
    days.every((e) => /today/.test(e.text)),
    days.map((e) => e.text).join('\n')
  );
});

test('a date the user set on their list is marked as theirs; one from a message is not', async () => {
  // Who set the date is the line's `dueBy`, written by the list's one writer; never its words.
  assert.equal(dueSetByUser([{ at: '', change: 'Due 4 Dec, 5 PM', dueBy: 'you' }]), true);
  assert.equal(dueSetByUser([{ at: '', change: 'Due 4 Dec, 5 PM' }]), false);
  assert.equal(
    dueSetByUser([
      { at: '', change: 'Due 4 Dec, 5 PM', dueBy: 'you' },
      { at: '', change: 'Rowan said Saturday (was Friday)', dueBy: 'them' }
    ]),
    false
  );
  // A line about something else after the user's date leaves it theirs.
  assert.equal(
    dueSetByUser([
      { at: '', change: 'Due 4 Dec, 5 PM', dueBy: 'you' },
      { at: '', change: 'Rowan wrote: "see you there"' }
    ]),
    true
  );
  assert.equal(dueSetByUser([]), false);
  const THURSDAY = local(3, 15);
  for (const [id, history] of [
    ['k:set', [{ at: THURSDAY.toISOString(), change: 'Due 4 Dec, 5 PM', dueBy: 'you' }]],
    ['k:said', []]
  ] as const)
    await mem.db.query(
      `insert into keepers (id, kind, title, who, app, conversation, due, status, evidence, found,
         committed, title_by, history)
       values ($1, 'promise', $2, 'Ade Ola', 'WhatsApp', 'Ade Ola', $3, 'open', '[]', $4, true,
         'you', $5)`,
      [
        id,
        id === 'k:set' ? "i'll bring 30 loaves" : "i'll bring the tent",
        local(4, 17).toISOString(),
        local(2, 9).toISOString(),
        JSON.stringify(history)
      ]
    );
  const lines = await aheadLines(aheadFrom('plan the rest of my week', THURSDAY)!, {
    now: THURSDAY,
    gate: await openGate('chat'),
    theirWords: true
  });
  const loaves = lines.find((l) => l.whole.includes('30 loaves'))?.whole ?? '';
  const tent = lines.find((l) => l.whole.includes('the tent'))?.whole ?? '';
  assert.ok(loaves.includes(DUE_SET_MARK), loaves);
  assert.ok(tent && !tent.includes(DUE_SET_MARK), tent);
});

test('a chat is told where facts come from, to plan every open item, and money with its sign', async () => {
  assert.match(PLAN_RULE, /"Now" in "Their list"/);
  assert.match(PLAN_RULE, /Bring biscuits/);
  assert.match(PLAN_RULE, /is what that person thinks/);
  assert.match(SOURCE_RULE, /a date they set on their list/);
  assert.equal(zoneCurrency('Europe/London'), '£');
  assert.equal(zoneCurrency('Europe/Lisbon'), '€');
  assert.equal(zoneCurrency('America/Los_Angeles'), '$');
  assert.equal(zoneCurrency('America/Toronto'), 'CA$');
  assert.equal(zoneCurrency('Asia/Dubai'), null);
  assert.match(moneyRule('£'), /£18, never a bare 18/);
  assert.match(moneyRule(null), /never a bare number/);
  assert.match(moneyRule(null), /short list, one amount per line/);
  assert.match(moneyRule(null), /single calculation give the result inline/);
  const built = await chatPrompt({ question: 'how much do I owe Rowan?' });
  assert.ok(built.system.includes(SOURCE_RULE));
  assert.ok(built.system.includes('Write every amount of money with its currency sign'));
});

test('an answer is kept as something the user told Uuli, shown on its line, and Undo takes it back', async () => {
  const claim = 'You feed the cat next door and take in her parcels. Is she your neighbour?';
  const question = { text: 'Is she your neighbour?', expects: 'yes_no' as const };
  const obs: SeedLine = {
    id: 'finding:neighbour',
    statement: claim,
    about: [],
    kind: 'trait',
    confidence: 'low',
    status: 'heard',
    evidence: [],
    since: '2026-12-01T10:00:00.000Z',
    lastConfirmed: '2026-12-01T10:00:00.000Z',
    receipts: [],
    by: 'uuli.reveal'
  };
  await seedBeliefs([obs]);
  await mem.startRun('run-a', {});
  await mem.saveReveal('r-a', 'run-a', {
    headline: 'A good neighbour',
    observations: [
      {
        id: 'people-3',
        claim,
        question,
        evidence: [],
        confidence: 'low',
        claimId: claimFor(obs.id)
      }
    ],
    questions: [],
    withheld: [],
    createdAt: '2026-12-01T10:00:00.000Z'
  } as unknown as Reveal);

  assert.equal(await answerClaim('c:none', { button: 'yes' }), null);
  const kept = await answerClaim(claimFor(obs.id)!, { button: 'yes' });
  assert.ok(kept && 'id' in kept, JSON.stringify(kept));
  // The question as the reveal's AI gave it, and the button: no sentence is turned round.
  assert.equal(kept.words, 'Is she your neighbour? Yes.');
  // Their claim stands under the handle the answer was kept as.
  const told = await standing({ handles: [kept.id] });
  assert.deepEqual(
    told.map((c) => c.source),
    ['you']
  );
  // The reveal line itself still stands: its question was answered, not corrected.
  const { claimById } = await import('../src/lib/server/truth/bind.ts');
  assert.equal((await claimById(claimFor(obs.id)!))?.status, 'standing');
  assert.deepEqual(await revealAnswers(), { 'people-3': kept });

  assert.equal(await unanswer(kept.id), true);
  assert.deepEqual(await standing({ handles: [kept.id] }), []);
  assert.deepEqual(await revealAnswers(), {});
});
