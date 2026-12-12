// What a telling bears on (round 2, Shape B). Generated runs, seeded, so a failure names its seed.
// Properties:
// - a telling about a person finds everything Uuli holds about them by id (open items, told lines,
//   beliefs, copies, rules), and each one comes back settled, asked about, or left with a reason:
//   none is silently skipped, and nothing about someone else is found by id;
// - what is found depends only on the ids: any words of the telling find the same things;
// - on a card (no AI was given the lines) every open item, told line and belief left open is asked;
//   in a chat (its AI was given them) each is left as the AI left it, except one the rules held
//   from the AI, which is asked;
// - an open item made from a message a fixed line was formed from is found by that message's id;
// - a line the user said is not right is never in a question again, for any number of copies with
//   the same text, kept before or after the rejection;
// - a telling with days (`holds`): before its first day the old line is what a chat reads, from
//   that day the new one, and after its last day the old one again; Undo puts the old line back.
// Every person, word and line is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { addDays, dayBounds, dayOf, type ClaimId, type Day, type Holds } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { axis, DIM } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { anyWording, rng, type Rng } from './property/gen.ts';

useThrowawayHome('bearing-property');

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const { standingOn } = await import('#lib/server/truth/holds.ts');
const { rejectedTexts, sameTextKey } = await import('#lib/server/truth/held-about.ts');
const { scoredCandidates } = await import('#lib/server/truth/candidates.ts');
const { bearingOf, bearingSettled, settleBearing, LEFT } =
  await import('#lib/server/live/bearing.ts');

/** Every text on an axis of its own: meaning ranks nothing here, and bearing reads none. */
function ownAxes() {
  const own = new Map<string, number>();
  return async (texts: string[]) =>
    texts.map((t) => axis(own.get(t) ?? own.set(t, 10 + (own.size % (DIM - 10))).get(t)!));
}

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const PEOPLE = [
  { node: 'e:p-mira0000001', name: 'Mira Holt' },
  { node: 'e:p-oskar000002', name: 'Oskar Venn' }
] as const;

async function people(): Promise<void> {
  await (
    await memory()
  ).upsertNodes(
    PEOPLE.map((p) => ({
      id: p.node,
      type: 'entity' as const,
      label: p.name,
      facts: { kind: 'person' }
    }))
  );
}

/** A prose claim about a person, by its writer. */
async function line(
  text: string,
  about: string,
  source: 'you' | 'uuli.reveal' | 'uuli.mirror',
  handle?: string
): Promise<ClaimId> {
  const done = await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'self',
        about: [about],
        text,
        source,
        force: source === 'you' ? 'settles' : 'states',
        bound: 'sure',
        ...(handle ? { handle } : {})
      }
    }
  ]);
  return done.added[0];
}

/** An open list item that is a person's, as the watcher keeps it. */
async function item(id: string, title: string, person: string, who: string): Promise<void> {
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found, person)
     values ($1, 'ask', $2, $3, 'Messages', 'chat-x', 'open', '[]', now(), $4)`,
    [id, title, who, person]
  );
}

/** A never-say rule kept from a person by name. */
async function rule(id: string, phrase: string, who: string) {
  await (
    await memory()
  ).saveGuardrail({
    id,
    kind: 'never_say',
    phrase,
    builtin: false,
    enabled: true,
    people: [who]
  });
}

/** A text near the telling (about pottery) or far from it, each one different. */
const textOf = (r: Rng, n: number, near: boolean, kind: string) =>
  near
    ? `${r.pick(['Pottery', 'The kiln', 'Glaze work', 'Clay'])} is part of ${kind} ${n}.`
    : `${r.pick(['Sailing', 'The allotment', 'Chess', 'Choir'])} is part of ${kind} ${n}.`;

const RUNS = 10;

test('a telling about a person finds all they hold, and each is settled, asked or left with a reason', async () => {
  for (let run = 0; run < RUNS; run++) {
    const r = rng(7100 + run);
    await emptyMemory();
    await people();
    const [mira, oskar] = PEOPLE;
    const held: { ref: string; near: boolean; kind: string }[] = [];
    const n = r.int(1, 7);
    for (let i = 0; i < n; i++) {
      const near = r.chance(0.5);
      const kind = r.pick(['item', 'told', 'belief', 'copy', 'rule'] as const);
      const text = textOf(r, i, near, kind);
      if (kind === 'item') {
        await item(`k:${run}-${i}`, text, mira.node, mira.name);
        held.push({ ref: `item:k:${run}-${i}`, near, kind });
      } else if (kind === 'told') {
        held.push({ ref: `claim:${await line(text, mira.node, 'you')}`, near, kind });
      } else if (kind === 'rule') {
        const id = `rule-${run}-${i}`;
        await rule(id, text, r.chance(0.5) ? mira.name : 'Mira');
        held.push({ ref: `rule:${id}`, near, kind });
      } else {
        const a = await line(text, mira.node, 'uuli.reveal', `finding:${run}-${i}`);
        held.push({ ref: `claim:${a}`, near, kind });
        if (kind === 'copy') {
          // The Mirror's copy of the same line, about nobody by id: found by its text.
          const b = await line(text, 'self', 'uuli.mirror', `finding:${run}-${i}-m`);
          held.push({ ref: `claim:${b}`, near, kind: 'same-text' });
        }
      }
    }
    // Things about someone else, never found by id.
    const noise = [
      `claim:${await line(textOf(r, 90, true, 'noise'), oskar.node, 'uuli.reveal', `finding:n-${run}`)}`
    ];
    await item(`k:n-${run}`, textOf(r, 91, true, 'noise'), oskar.node, oskar.name);
    noise.push(`item:k:n-${run}`);

    const who = r.pick([mira.node, mira.name]);
    const found = await bearingOf({ words: [anyWording(r)], people: [who] });
    const refs = new Set(found.map((b) => b.ref));
    for (const h of held)
      assert.ok(refs.has(h.ref), `seed ${7100 + run}: ${h.kind} ${h.ref} was not found`);
    for (const x of noise)
      assert.ok(
        !found.some((b) => b.ref === x && b.by === 'id'),
        `seed ${7100 + run}: ${x} about someone else was found by id`
      );
    // Any words, the same ids: the same things found, in the same order.
    const again = await bearingOf({ words: [anyWording(r), anyWording(r)], people: [who] });
    assert.deepEqual(
      again.map((b) => b.ref),
      found.map((b) => b.ref),
      `seed ${7100 + run}: the telling's words changed what was found`
    );

    // Any subset answered by the turn: every thing comes back once, settled, asked or left.
    const answered = new Set(found.filter(() => r.chance(0.4)).map((b) => b.ref));
    // Some lines the rules held from the chat's AI: it was not given them.
    const given = new Set(found.filter(() => !r.chance(0.3)).map((b) => b.ref));
    for (const ask of [false, true]) {
      const settled = settleBearing(found, answered, new Set(), { ask, given });
      assert.equal(settled.length, found.length);
      assert.deepEqual(settled.map((s) => s.bearing.ref).sort(), found.map((b) => b.ref).sort());
      for (const s of settled) {
        const b = s.bearing;
        if (answered.has(b.ref)) assert.equal(s.how, 'settled');
        else if (b.kind === 'rule' || b.kind === 'event')
          assert.ok(s.how === 'left' && s.why === LEFT.ownTool);
        else if (ask || !given.has(b.ref))
          assert.equal(s.how, 'ask', `seed ${7100 + run}: ${b.ref} was not asked`);
        else assert.ok(s.how === 'left' && s.why === LEFT.aiLeft, `seed ${7100 + run}: ${b.ref}`);
      }
    }

    // Through a chat's gate, the user's own rules are named too: nothing is kept from their AI.
    const { openGate } = await import('#lib/server/gate/index.ts');
    const wording = anyWording(r);
    const gated = await bearingOf(
      { words: [wording], people: [who] },
      { gate: await openGate('live:note') }
    );
    const ungated = await bearingOf({ words: [wording], people: [who] });
    assert.equal(
      gated.filter((x) => x.kind === 'rule').length,
      ungated.filter((x) => x.kind === 'rule').length
    );
  }
});

test('an open item made from a message a telling names is found by that message, in any words', async () => {
  for (let run = 0; run < RUNS; run++) {
    const r = rng(7400 + run);
    await emptyMemory();
    const msgs = Array.from({ length: r.int(1, 4) }, (_, i) => `messages:m${run}-${i}`);
    const from = new Set(msgs.filter(() => r.chance(0.5)));
    const ids: string[] = [];
    for (const [i, m] of msgs.entries()) {
      const id = `k:e${run}-${i}`;
      await (
        await memory()
      ).db.query(
        `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found)
         values ($1, 'ask', $2, 'Someone', 'Messages', 'chat-e', 'open', $3::jsonb, now())`,
        [id, anyWording(r), JSON.stringify([m])]
      );
      if (from.has(m)) ids.push(`item:${id}`);
    }
    const found = await bearingOf({ words: [anyWording(r)], events: [...from] });
    assert.deepEqual(
      found.map((b) => b.ref).sort(),
      ids.sort(),
      `seed ${7400 + run}: the items from the named messages, and only those`
    );
    assert.ok(found.every((b) => b.kind === 'item' && b.by === 'id'));
  }
});

test('a line said not right is never asked about again, in any copy', async () => {
  const T = 'You throw pottery for the Saturday market.';
  for (let run = 0; run < RUNS; run++) {
    const r = rng(7200 + run);
    await emptyMemory();
    await people();
    const [mira] = PEOPLE;
    const copies: ClaimId[] = [];
    const k = r.int(1, 4);
    for (let i = 0; i < k; i++)
      copies.push(
        await line(
          T,
          r.chance(0.6) ? mira.node : 'self',
          r.pick(['uuli.reveal', 'uuli.mirror'] as const),
          `finding:copy-${run}-${i}`
        )
      );
    const siblings: ClaimId[] = [];
    for (let i = 0; i < r.int(1, 3); i++)
      siblings.push(
        await line(
          `Clay dust is on your coat ${i}.`,
          mira.node,
          'uuli.reveal',
          `finding:s-${run}-${i}`
        )
      );

    const target = r.pick(copies);
    const first = await bind.notRight(target, { words: 'I stopped pottery last year.' });
    // Every copy goes with it, in one change.
    for (const c of copies)
      assert.equal(
        (await (await memory()).claims({ ids: [c] }))[0].status,
        'superseded',
        `seed ${7200 + run}: a copy still stands`
      );
    assert.ok(!first.stillRight.some((s) => s.text === T));
    assert.ok((await rejectedTexts()).has(sameTextKey(T)));

    // A copy formed again later, under a new handle, is not asked either.
    const later = await line(T, mira.node, 'uuli.mirror', `finding:later-${run}`);
    const again = await bind.notRight(r.pick(siblings), { words: 'I never wear that coat.' });
    assert.ok(
      !again.stillRight.some((s) => s.text === T),
      `seed ${7200 + run}: the rejected line was asked again`
    );
    assert.deepEqual(await bind.stillAsking([...copies, later]), []);
    const settled = await bearingSettled(
      { words: ['Mira and the pottery stall'], people: [mira.name] },
      new Set()
    );
    for (const s of settled.filter((x) => x.bearing.text === T)) {
      assert.equal(s.how, 'left');
      assert.equal(s.how === 'left' && s.why, LEFT.rejected);
    }
    // Never proposed as a line a correction may be about.
    const offered = await scoredCandidates(['pottery at the market']);
    assert.ok(!offered.some((f) => f.label === T), `seed ${7200 + run}: offered again`);

    // Undo of the rejection: the line holds again, and may be asked.
    assert.ok(first.change && (await bind.undoChange(first.change)));
    assert.ok(!(await rejectedTexts()).has(sameTextKey(T)));
  }
});

/** The texts of the user's own lines that hold at an instant. */
const toldAt = async (at: Date) =>
  (await standingOn({ sources: ['you'], slots: [null] }, at)).map((c) => c.text).sort();

test('a telling with days: before its first day the old line holds, from it the new one', async () => {
  const OLD = 'Owen works harbour shifts.';
  const NEW = 'Owen works late shifts.';
  const today = dayOf(new Date());
  for (let run = 0; run < RUNS * 2; run++) {
    const r = rng(7300 + run);
    await emptyMemory();
    const old = await line(OLD, 'e:p-owen0000003', 'you');
    const from = r.chance(0.7) ? addDays(today, r.int(-20, 20)) : undefined;
    const until =
      !from || r.chance(0.4) ? addDays(from ?? today, r.int(from ? 0 : -5, 20)) : undefined;
    const holds: Holds = { ...(from ? { from } : {}), ...(until ? { until } : {}) };
    const claim = (await bind.claimById(old))!;
    const done = await bind.chatFix(
      NEW,
      [{ target: { kind: 'claim', claim }, tag: { lines: [1], kind: 'claim' } }],
      {
        holds
      }
    );
    const inside = (day: Day) => (!from || day >= from) && (!until || day <= until);
    for (let i = 0; i < 12; i++) {
      const day = addDays(today, r.int(-30, 30));
      const { from: start, to } = dayBounds(day);
      // Any instant of the day: its first, its last, or one between.
      const at = new Date(
        r.pick([start.getTime(), to.getTime() - 1, start.getTime() + r.int(1, 23) * 3_600_000])
      );
      assert.deepEqual(
        await toldAt(at),
        [inside(day) ? NEW : OLD],
        `seed ${7300 + run}: on ${day} with ${JSON.stringify(holds)}`
      );
    }
    // Undo puts the old line back, with no window, on every day.
    assert.ok(done.change && (await bind.undoChange(done.change)));
    assert.deepEqual(await toldAt(new Date(dayBounds(addDays(today, 25)).from)), [OLD]);
    assert.deepEqual(await toldAt(new Date(dayBounds(addDays(today, -25)).from)), [OLD]);
  }
});

test('narrowing an incorrect claim to a time window replaces it outside the window too', async () => {
  await emptyMemory();
  const old = await line('I reserve every Sunday.', 'self', 'you');
  const claim = (await bind.claimById(old))!;
  const first = dayOf(new Date());
  const last = addDays(first, 7);
  const replacement = 'I reserve only these two Sundays.';
  const change = await bind.chatFix(
    replacement,
    [{ target: { kind: 'claim', claim }, tag: { lines: [1], kind: 'claim' } }],
    { holds: { from: first, until: last, replacesEntireClaim: true } }
  );
  for (const day of [addDays(first, -1), first, last, addDays(last, 1)])
    assert.deepEqual(
      await toldAt(dayBounds(day).from),
      day < first || day > last ? [] : [replacement]
    );
  assert.ok(change.change && (await bind.undoChange(change.change)));
  assert.deepEqual(await toldAt(dayBounds(addDays(last, 1)).from), ['I reserve every Sunday.']);
});
