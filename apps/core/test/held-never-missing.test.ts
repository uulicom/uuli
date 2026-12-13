// A held thing is never missing, only unnamed. Where the secrets check holds a line, an AI reads a
// stand-in with its kind and a token new every call; the answer gets the real words back on the
// user's own screen and neutral words in a piece for someone else. A rule says who it keeps a
// topic from, and the user's own AI reads it whole in their own chat. Every name, place and time
// is made up.
// docs/decisions/2026-12-07_held-never-missing.md,
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Guardrail } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('held-never-missing', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { answerQuestion } = await import('../src/lib/server/ask.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { StandIns, cutHalfToken, scrubTokens, hasToken, STAND_IN_RULE } =
  await import('../src/lib/server/gate/stand-ins.ts');
const { OWN, ANYONE, keptFrom } = await import('../src/lib/server/gate/audience.ts');

before(() => useEmbedder(ownAxes()));
after(() => {
  useCliRunner(null);
  useEmbedder(null);
});

const NOW = new Date();
/** Two days ahead at `h` o'clock, local. */
const ahead = (h: number, m = 0) => {
  const d = new Date(NOW.getTime() + 2 * 86_400_000);
  d.setHours(h, m, 0, 0);
  return d;
};
const WEEKDAY = ahead(9).toLocaleDateString('en-GB', { weekday: 'long' });

const ACCESS = {
  aiReadsText: true,
  sources: { calendar: true },
  deep: { calendar: true },
  folders: [],
  agent: { cli: 'claude' as const }
};

beforeEach(async () => {
  await emptyMemory();
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  for (const g of await mem.guardrails()) if (!g.builtin) await mem.deleteGuardrail(g.id);
});

/** Saves a Never say rule of the user's own, with who it is kept from. */
async function rule(phrase: string, more: Partial<Guardrail> = {}): Promise<Guardrail> {
  const g: Guardrail = {
    id: `mine:${phrase}`,
    kind: 'never_say',
    phrase,
    builtin: false,
    enabled: true,
    ...more
  };
  await (await memory()).saveGuardrail(g, null);
  return g;
}

/** Calendar occurrences as the calendar processor keeps them, each half an hour unless given. */
async function calendar(rows: { id: string; title: string; at: Date; minutes?: number }[]) {
  await (
    await memory()
  ).replaceCalendarAhead({
    from: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(),
    to: new Date(NOW.getTime() + 40 * 86_400_000).toISOString(),
    readAt: NOW.toISOString(),
    rows: rows.map((r) => ({
      id: r.id,
      series: null,
      title: r.title,
      at: r.at.toISOString(),
      end: new Date(r.at.getTime() + (r.minutes ?? 30) * 60_000).toISOString(),
      allDay: false,
      day: null,
      calendar: 'Home',
      location: null,
      invited: false,
      cancelled: false,
      people: 0,
      readAt: NOW.toISOString(),
      node: `n-${r.id}`
    }))
  });
}

// The stand-in itself.

test('a stand-in names its kind and time, its token is new every call, and it swaps back by reader', () => {
  const work: Guardrail = {
    id: 'r1',
    kind: 'never_say',
    phrase: "Grandad's hip operation",
    builtin: false,
    enabled: true,
    groups: ['work'],
    standIn: 'a family commitment'
  };
  const one = new StandIns();
  const said = one.add({
    kind: 'appointment',
    when: 'Thu 3 Dec, 2:00 PM to 4:00 PM',
    real: "Grandad's hip operation",
    rule: work,
    category: 'custom'
  });
  assert.match(said, /^\[private appointment P1-[A-Z0-9]{4}, Thu 3 Dec, 2:00 PM to 4:00 PM\]$/);
  const token = one.all()[0].token;
  // The same thing twice in one call shares its token; another call has another.
  assert.equal(one.add({ ...one.all()[0] }), said);
  const two = new StandIns();
  two.add({ ...one.all()[0] });
  assert.notEqual(two.all()[0].token, token);

  const answer = `Thursday is tight: ${token} runs into the 3 PM review.`;
  assert.equal(
    one.swap(answer, OWN),
    "Thursday is tight: Grandad's hip operation runs into the 3 PM review."
  );
  // For a work reader, the rule's own neutral words. Only the token is swapped: the AI is told to
  // write it with no article (`STAND_IN_RULE`), and nothing around it is read.
  assert.equal(
    one.swap(`I can't make it, I have ${token}.`, { to: 'someone', who: 'Petra', group: 'work' }),
    "I can't make it, I have a family commitment."
  );
  // For a home reader, a work rule lets the real words through.
  assert.match(
    one.swap(`Visiting for ${token}.`, { to: 'someone', who: 'Aunt Bea', group: 'family' }),
    /hip operation/
  );
  // The stand-in exactly as Uuli wrote it goes whole; anywhere else only the token is swapped.
  assert.equal(
    one.swap(`See ${said} and your private appointment ${token}.`, OWN),
    "See Grandad's hip operation and your private appointment Grandad's hip operation."
  );
  // Unsure whether the reader is work: neutral words.
  const unsure = one.final(`Sorry, ${token} that day.`, {
    to: 'someone',
    who: 'Rowan',
    group: null
  });
  assert.equal(unsure, 'Sorry, a family commitment that day.');
});

test('no half token ever shows while streaming, and a stray token never reaches a reader', () => {
  assert.equal(cutHalfToken('Your Tuesday has [private appo'), 'Your Tuesday has ');
  assert.equal(cutHalfToken('Then P2-K'), 'Then ');
  assert.equal(cutHalfToken('All clear.'), 'All clear.');
  const stray = 'Skip [private message P4-ZZ22, from Mon 7 Dec] and P9-QQ33 too.';
  assert.ok(hasToken(stray));
  assert.equal(scrubTokens(stray), 'Skip something private and something private too.');
  assert.ok(!hasToken(scrubTokens(stray)));
});

test('who a rule keeps a topic from', () => {
  const r = (groups: Guardrail['groups'], people?: string[]) =>
    ({ kind: 'never_say', groups, people }) as const;
  // Nothing is kept from the user's own screen or their AI.
  assert.equal(keptFrom(r(['work']), OWN), false);
  assert.equal(keptFrom(r(undefined), OWN), false);
  assert.equal(keptFrom(r(undefined), { to: 'tools' }), false);
  // No group and no one named: anyone the user writes to.
  assert.equal(keptFrom(r(undefined), ANYONE), true);
  // Named people only.
  const named = r([], ['Ilse', 'Tomasz']);
  assert.equal(keptFrom(named, { to: 'someone', who: 'Ilse Brandt' }), true);
  assert.equal(keptFrom(named, { to: 'someone', who: 'Femi' }), false);
});

test('a held secret leaves as a stand-in, is set aside from the held count, and the AI is told how to use it', async () => {
  const gate = await openGate('chat');
  const real = 'Side gate code 2580 for the plumber';
  const said = await gate.standIn({ text: real }, { kind: 'note', real });
  assert.match(said ?? '', /^\[private note P1-[A-Z0-9]{4}\]$/);
  assert.equal(await gate.standIn({ text: 'Pick up the dry cleaning' }, { kind: 'note' }), null);
  assert.deepEqual(gate.heldSaid(), []);
  assert.equal(gate.withheld()[0]?.count, 1, 'the ledger still counts it');
  const sealed = await gate.seal({ system: ['Rules.'], prompt: [said!] });
  assert.ok(sealed.system.text.includes(STAND_IN_RULE));
  assert.ok(!/2580/.test(sealed.prompt.text));
  const token = gate.standIns.all()[0].token;
  assert.equal(gate.swap(`Yes: ${token}.`, OWN), `Yes: ${real}.`);
});

test('a rule kept from work leaves the own chat whole, and a draft for work says what it was written around', async () => {
  await rule("my nan's eye surgery", { groups: ['work'] });
  await calendar([
    { id: 'eye', title: "Nan's eye surgery at the infirmary", at: ahead(9), minutes: 120 },
    { id: 'sync', title: 'Warehouse sync', at: ahead(10) }
  ]);
  const prompts: string[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      // What the AI was sent: the prompt, and the system text on the command line.
      prompts.push(`${run.input}\n${run.args.join('\n')}`);
      return {
        text: /draft|text to/i.test(run.input)
          ? `To your manager:\n> Hi, I'll miss the warehouse sync on ${WEEKDAY}. I have Nan's eye surgery at the infirmary.`
          : `${WEEKDAY}: Nan's eye surgery at the infirmary clashes with the Warehouse sync at 10.\n\nUsed: 1`
      };
    }).runner
  );
  // Their own chat: the user's own AI reads the entry as it is.
  const own = await answerQuestion({ question: 'What clashes in the next few days?' });
  assert.match(prompts[0], /eye surgery at the infirmary/, 'their own AI sees it');
  assert.ok(!hasToken(prompts[0]), 'no stand-in for a rule kept only from work');
  assert.match(own.answer, /eye surgery at the infirmary clashes with the Warehouse sync/);

  // A text to their manager: the AI is told every rule first, and the card its `draft` call
  // makes says the rules it wrote around, for the reader it names.
  await answerQuestion({
    question: `Draft a text to my manager saying I'll miss the warehouse sync on ${WEEKDAY}`
  });
  assert.match(prompts[1], /"my nan's eye surgery" \(id [^)]+\): Kept from: work people\./i);
  assert.match(prompts[1], /Never a stock phrase, a blank or a bracket/);
  const { draftChecksOf, takeDraft } = await import('../src/lib/server/live/draft-tool.ts');
  const id = (await (await memory()).guardrails()).find(
    (g) => g.phrase === "my nan's eye surgery"
  )!.id;
  const turn = { now: new Date() };
  const card = await takeDraft(turn, {
    to: 'your manager',
    as: 'text',
    text: `Hi, I'll miss the warehouse sync on ${WEEKDAY}. Something has come up at home.`,
    around: [id]
  });
  const piece = card.card?.text ?? '';
  assert.match(piece, /Something has come up at home\./);
  assert.doesNotMatch(piece, /P\d+-|personal matter|family commitment/i);
  // Under the card, never in it, on the user's own screen only, Uuli says what it left out.
  assert.deepEqual(
    draftChecksOf(turn).left.map((l) => [l.phrase, l.who]),
    [["my nan's eye surgery", 'your manager']]
  );
});
