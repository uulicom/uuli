// One item state, by property over generated lists and changes (the plan's Shape 2). Every
// caller says a change as the item's state after it (`ItemState`: holder, answer, status, due,
// title) and the one writer makes it (`applyChange` in `watch/item-state.ts`); one reader says
// where an item sits (`sectionOf`). Properties:
// - every reader agrees on an item's section after any sequence of changes from any caller: the
//   row, the list as the truth layer settles it, Your list's order (Home, Your list and the MCP
//   answer read it), the card predicates and a chat's list lines;
// - every caller leaves the same holder and answer for the same steps;
// - a change with two fields equals the two single changes, in either order, every pair,
//   holder "you" with a not-yes answer too;
// - Undo restores the exact row and the user's word as they were, from the writer and a press;
// - a date or a title the user set is never changed by another person's line, from any caller;
// - a Noted line never changes the list, whatever it cites;
// - a chat's list change acts only on words the user typed, whatever the wording, else it waits on
//   a card; beside a draft it waits on a card too.
// Every word here is invented.
// docs/decisions/2026-12-09_your-list-item-has-one-state.md
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import {
  ITEM_ANSWERS,
  type Due,
  type Holder,
  type ItemSection,
  type ItemState
} from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import {
  anyWording,
  askedSpanOf,
  forAll,
  noiseText,
  rng,
  seedOf,
  type Rng
} from './property/gen.ts';

useThrowawayHome('item-state-property', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { applyChange, sectionOfRow } = await import('../src/lib/server/watch/item-state.ts');
const { apply: pathApply } = await import('../src/lib/server/watch/path.ts');
const { answer: press, keep } = await import('../src/lib/server/watch/keepers.ts');
const { lineAs } = await import('../src/lib/server/watch/extract.ts');
const { changeItem } = await import('../src/lib/server/live/list.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { keepNotes } = await import('../src/lib/server/noted.ts');
const { apply: truthApply } = await import('../src/lib/server/truth/apply.ts');
const { standing } = await import('../src/lib/server/truth/now.ts');
const { listRow } = await import('../src/lib/server/truth/list.ts');
const { orderList } = await import('../src/lib/server/order/index.ts');
const { keepersContext } = await import('../src/lib/server/watch/context.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { prepareClose, prepareDue } = await import('../src/lib/server/mcp-writes.ts');
const { isCommitted, isTheirs, isWaiting } = await import('../src/lib/keepers/types.ts');
const { takeBack } = await import('../src/lib/server/undo.ts');
type ListTurn = import('../src/lib/server/live/list.ts').ListTurn;
type Keeper = import('../src/lib/server/watch/keepers.ts').Keeper;

const mem = await memory();
const db = mem.db;
const NOW = new Date(2026, 10, 17, 10, 0);
const PEOPLE = ['Hal Brennan', 'Owen Marsh', 'Rafi Sato', 'June Ebbs'] as const;
const KINDS = ['ask', 'support', 'promise', 'remember', 'plan'] as const;
const CHAT = 'chat-workshop';
const LINE = 'line-workshop';

before(() => useEmbedder(ownAxes()));
beforeEach(async () => {
  await db.query('delete from keepers');
  await db.query('delete from claims');
  await db.query('delete from chat_messages');
  await db.query('delete from chats');
  await db.query(`insert into chats (id, title) values ($1, 'Workshop')`, [CHAT]);
  await db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
    [LINE, CHAT]
  );
  // The MCP writes need "Let my AI see my list".
  await mem.mergeSetting('access', { aiSeesList: true });
});

/** A fresh start inside one property run. */
async function clean(): Promise<void> {
  await db.query('delete from keepers');
  await db.query('delete from claims');
  await db.query(`update chat_messages set noted = null where id = $1`, [LINE]);
}

/** An open item from someone, in a state drawn at random; an ask unless `kind` says otherwise. */
async function seedItem(r: Rng, id = 'k:item', kind: string = 'ask'): Promise<string> {
  const waiting = r.chance(0.3) ? r.pick(PEOPLE) : null;
  await db.query(
    `insert into keepers (id, kind, title, who, committed, waiting_on, confidence, title_by, evidence, due_day)
     values ($1, $2, $3, 'June Ebbs', $4, $5, 'heard', 'them', '[]'::jsonb, '2026-11-21')`,
    [
      id,
      kind,
      r.pick(['Cover the Saturday market stall', 'Send Dina the chair quote']),
      kind === 'promise' || kind === 'remember' ? true : r.chance(0.5),
      waiting
    ]
  );
  return id;
}

/** The row as it stands. */
const rowOf = async (id: string): Promise<Keeper> =>
  (await db.query<Keeper>(`select * from keepers where id = $1`, [id])).rows[0];

/** A chat turn on `typed`, as a chat opens it. */
const turnOn = (typed: string): ListTurn => ({
  chat: CHAT,
  line: LINE,
  own: ownWords(typed),
  done: []
});

/** A day the steps give, as the chat tool and the MCP tool take it. */
const dayOf = (d: Due): string => ('day' in d ? d.day : d.at.slice(0, 10));

/** One change of the state, a field or two, as any caller may say it. */
function genStep(r: Rng): Partial<ItemState> {
  const fields = r.pickN(['holder', 'answer', 'status', 'due'] as const, r.int(1, 2));
  return Object.fromEntries(fields.map((f) => [f, valueOf(r, f)]));
}

/** One field's value after a change, drawn alone. */
function valueOf(r: Rng, f: 'holder' | 'answer' | 'status' | 'due'): ItemState[typeof f] {
  if (f === 'holder') return r.chance(0.5) ? 'you' : r.pick(PEOPLE);
  if (f === 'answer') return r.pick(ITEM_ANSWERS.filter((a) => a !== 'none'));
  if (f === 'status') return r.pick(['open', 'done', 'dropped'] as const);
  return { day: `2026-11-${String(r.int(18, 30)).padStart(2, '0')}` as never };
}

const CALLERS = ['writer', 'press', 'add-box', 'message', 'chat', 'mcp'] as const;
type Caller = (typeof CALLERS)[number];

/** A line in the list's one path, from the user (the Add box) or from someone (a message). */
const lineFrom = (r: Rng, mine: boolean) => ({
  id: `${mine ? 'box' : 'm'}:${r.int(1, 1e9)}`,
  text: mine ? anyWording(r) : noiseText(r),
  at: NOW.toISOString(),
  fromMe: mine,
  who: mine ? null : r.pick(PEOPLE),
  source: mine ? ('box' as const) : ('message' as const)
});

/** One step through one caller, as that caller takes it. */
async function through(caller: Caller, id: string, s: Partial<ItemState>, r: Rng): Promise<void> {
  if (caller === 'writer') {
    await applyChange(
      db,
      { item: id, after: s, because: 'test' },
      { who: 'you', how: 'test', now: NOW, truth: { action: 'test' } }
    );
    return;
  }
  if (caller === 'press') {
    // Each field as the card's own button says it.
    if (s.status)
      await press(
        db,
        id,
        s.status === 'open' ? 'reopen' : s.status === 'done' ? 'done' : 'dismiss'
      );
    if (s.holder !== undefined) await press(db, id, s.holder === 'you' ? 'mine' : 'wait');
    if (s.answer === 'yes' || s.answer === 'offered') await press(db, id, 'commit');
    else if (s.answer === 'no') await press(db, id, 'no');
    else if (s.answer) await press(db, id, 'uncommit');
    if (s.due) await press(db, id, 'due', dayOf(s.due));
    return;
  }
  if (caller === 'add-box' || caller === 'message') {
    const mine = caller === 'add-box';
    await pathApply(
      db,
      lineFrom(r, mine),
      {
        item: id,
        ...(s.status === 'done' || s.status === 'dropped' ? { status: s.status } : {}),
        ...(s.holder !== undefined ? { holder: s.holder as Holder } : {}),
        ...(s.answer ? { answer: s.answer } : {}),
        ...(s.due ? { due: s.due } : {}),
        by: 'ai'
      },
      NOW
    );
    return;
  }
  if (caller === 'chat') {
    const { typed, because } = askedSpanOf(r, anyWording(r));
    await changeItem(
      turnOn(typed),
      id,
      {
        ...(s.holder !== undefined ? { holder: s.holder } : {}),
        ...(s.answer ? { answer: s.answer } : {}),
        ...(s.status ? { status: s.status } : {}),
        ...(s.due ? { due: dayOf(s.due) } : {})
      },
      NOW,
      { because }
    );
    return;
  }
  // The user's AI over MCP: only a close and a date, its ledger row first as the server writes it.
  const ready =
    s.status === 'done' || s.status === 'dropped'
      ? await prepareClose(id, s.status === 'done' ? 'done' : 'not-needed', undefined, NOW)
      : s.due
        ? await prepareDue(id, dayOf(s.due), undefined, NOW)
        : null;
  await ready?.write?.();
}

/** Your list's sections as the one reader names them. */
const PLACED: Record<string, ItemSection> = {
  waiting: 'Waiting on you',
  older: 'Waiting on you',
  'on-it': "You're on it",
  theirs: 'Waiting on them',
  dates: 'Dates ahead'
};

/** Where every reader puts the item: each reader's answer by name. */
async function readers(id: string): Promise<Record<string, ItemSection | 'absent'>> {
  const raw = await rowOf(id);
  const settled = await listRow(id);
  const { ordered } = await orderList(NOW);
  const placed = ordered.items.find((p) => p.id === id);
  const chat = (await keepersContext(await openGate('chat'), true, NOW)).rows.find(
    (x) => x.id === id
  );
  const open = raw.status === 'open' || raw.status === 'maybe-changed';
  const cards: ItemSection = !open
    ? 'Done'
    : raw.kind === 'plan'
      ? 'Dates ahead'
      : isTheirs(raw)
        ? 'Waiting on them'
        : isWaiting(raw)
          ? 'Waiting on you'
          : isCommitted(raw)
            ? "You're on it"
            : 'Done';
  return {
    row: sectionOfRow(raw),
    truth: settled ? sectionOfRow(settled) : 'Done',
    order: placed ? (PLACED[placed.section] ?? 'absent') : open ? 'absent' : 'Done',
    cards,
    chat: chat?.section ?? (open ? 'absent' : 'Done')
  };
}

test('every reader agrees on where an item sits, after any changes from any caller', async () => {
  await forAll(
    seedOf('item-state: every reader'),
    80,
    (r) => ({
      kind: r.pick(KINDS),
      steps: Array.from({ length: r.int(1, 4) }, () => ({
        caller: r.pick(CALLERS),
        step: genStep(r)
      })),
      seed: r.int(1, 1e9)
    }),
    async ({ kind, steps, seed }) => {
      await clean();
      const r = rng(seed);
      const id = await seedItem(r, 'k:item', kind);
      for (const { caller, step } of steps) {
        await through(caller, id, step, r);
        const got = await readers(id);
        const all = new Set(Object.values(got));
        if (all.size !== 1)
          return `after ${caller} ${JSON.stringify(step)} the readers differ: ${JSON.stringify(got)}`;
      }
      return true;
    }
  );
});

/** Who has it and whether the user said yes, as the row holds them. */
async function heldOf(id: string): Promise<{ holder: string; committed: boolean }> {
  const k = await rowOf(id);
  return { holder: k.waiting_on ?? 'you', committed: k.committed };
}

/** What a step says should hold after it: who has it, and whether it is a yes. */
function expected(was: { holder: string; committed: boolean }, s: Partial<ItemState>) {
  const next = { ...was };
  if (s.holder !== undefined) next.holder = s.holder;
  if (s.answer && s.answer !== 'none')
    next.committed = s.answer === 'yes' || s.answer === 'offered';
  return next;
}

test('every caller leaves the same holder and answer for the same steps', async () => {
  const SAME = ['writer', 'add-box', 'chat'] as const;
  await forAll(
    seedOf('item-state: every caller'),
    40,
    (r) => ({
      steps: Array.from({ length: r.int(1, 4) }, () => {
        const s: Partial<ItemState> = {};
        if (r.chance(0.6)) s.holder = r.chance(0.5) ? 'you' : r.pick(PEOPLE);
        if (!s.holder || r.chance(0.4)) s.answer = r.pick(ITEM_ANSWERS);
        return s;
      }),
      seed: r.int(1, 1e9)
    }),
    async ({ steps, seed }) => {
      const ends: string[] = [];
      for (const caller of SAME) {
        await clean();
        const r = rng(seed);
        const id = await seedItem(r);
        let want = await heldOf(id);
        for (const s of steps) {
          await through(caller, id, s, r);
          want = expected(want, s);
          const got = await heldOf(id);
          if (JSON.stringify(got) !== JSON.stringify(want))
            return `${caller} left ${JSON.stringify(got)}, the steps say ${JSON.stringify(want)}`;
        }
        ends.push(JSON.stringify(await heldOf(id)));
      }
      return ends.every((e) => e === ends[0]) || `callers differ: ${ends.join(' / ')}`;
    }
  );
});

/** What two changes are compared on: every field a section is read from, and the section. */
const stateRow = async (id: string) => {
  const k = await rowOf(id);
  return JSON.stringify({
    status: k.status,
    committed: k.committed,
    kind: k.kind,
    waiting_on: k.waiting_on,
    due: k.due ? new Date(k.due).toISOString() : null,
    due_day: k.due_day ? String(k.due_day).slice(0, 10) : null,
    section: sectionOfRow(k)
  });
};

test('a change with two fields equals the two single changes, in either order, every pair', async () => {
  await forAll(
    seedOf('item-state: two fields'),
    80,
    (r) => {
      const fields = r.pickN(['holder', 'answer', 'status', 'due'] as const, 2);
      const two: Partial<ItemState> = Object.fromEntries(fields.map((f) => [f, valueOf(r, f)]));
      // Holder "you" with a not-yes answer, the pair that once depended on the order, often.
      if (r.chance(0.3)) {
        for (const k of Object.keys(two)) delete two[k as keyof ItemState];
        two.holder = 'you';
        two.answer = r.pick(['asked', 'maybe', 'no'] as const);
      }
      return { two, kind: r.pick(KINDS), seed: r.int(1, 1e9) };
    },
    async ({ two, kind, seed }) => {
      const ends: string[] = [];
      const keys = Object.keys(two) as (keyof ItemState)[];
      for (const order of ['both', 'first-then-second', 'second-then-first'] as const) {
        await clean();
        const id = await seedItem(rng(seed), 'k:item', kind);
        const one = (k: keyof ItemState) => ({ [k]: two[k] }) as Partial<ItemState>;
        const steps =
          order === 'both'
            ? [two]
            : order === 'first-then-second'
              ? keys.map(one)
              : [...keys].reverse().map(one);
        // The caller says a closed item may change (`closedOk`): this is the writer's own field
        // independence, which the closed-item guard below would otherwise cut short.
        for (const s of steps)
          await applyChange(
            db,
            { item: id, after: s, because: 'test' },
            { who: 'you', how: 'test', now: NOW, truth: { action: 'test' }, closedOk: true }
          );
        ends.push(await stateRow(id));
      }
      return ends.every((e) => e === ends[0]) || `orders differ: ${ends.join(' / ')}`;
    }
  );
});

test('a closed item changes from no caller unless the change opens it', async () => {
  await forAll(
    seedOf('item-state: closed guard'),
    60,
    (r) => {
      // Any change that does not open it: status done or dropped, or none, with any other fields.
      const step = genStep(r);
      if (step.status === 'open') step.status = r.pick(['done', 'dropped'] as const);
      return {
        step,
        closed: r.pick(['done', 'dismissed', 'past'] as const),
        who: r.pick(['you', 'them', 'your-ai'] as const),
        kind: r.pick(KINDS),
        seed: r.int(1, 1e9)
      };
    },
    async ({ step, closed, who, kind, seed }) => {
      await clean();
      const id = await seedItem(rng(seed), 'k:item', kind);
      await db.query(`update keepers set status = $2 where id = $1`, [id, closed]);
      const was = await exactly(id);
      const done = await applyChange(
        db,
        { item: id, after: step, because: noiseText(rng(seed)) },
        { who, name: 'June Ebbs', how: 'test', now: NOW, truth: { action: 'test' } }
      );
      if (done?.changed.length) return `changed ${done.changed.join(', ')} on a ${closed} item`;
      return (await exactly(id)) === was || `the ${closed} item's row moved`;
    }
  );
  // The same change that opens it acts.
  await clean();
  const id = await seedItem(rng(1), 'k:item', 'ask');
  await db.query(`update keepers set status = 'done' where id = $1`, [id]);
  const opened = await applyChange(
    db,
    { item: id, after: { status: 'open', due: { day: '2026-11-25' as never } }, because: 'test' },
    { who: 'you', how: 'test', now: NOW, truth: { action: 'test' } }
  );
  assert.deepEqual(opened?.changed, ['status', 'due']);
});

test('Undo of a press that closed an item opens it again; Done acts on a closed one, a passed one too, nothing else does', async () => {
  await forAll(
    seedOf('item-state: undo a close'),
    20,
    (r) => ({
      how: r.pick(['done', 'dismiss'] as const),
      kind: r.pick(KINDS),
      seed: r.int(1, 1e9)
    }),
    async ({ how, kind, seed }) => {
      await clean();
      const id = await seedItem(rng(seed), 'k:item', kind);
      const was = await exactly(id);
      const handle = await press(db, id, how);
      if (!handle) return `${how} gave no Undo`;
      if ((await rowOf(id)).status === 'open') return `${how} left it open`;
      if (!(await takeBack(db, handle))) return 'the Undo was not taken';
      if ((await rowOf(id)).status !== 'open')
        return `Undo of ${how} left it ${(await rowOf(id)).status}`;
      return (await exactly(id)) === was || `Undo of ${how} left the row changed`;
    }
  );
  // Under What's done, a card's other buttons change nothing on a closed item.
  await clean();
  const id = await seedItem(rng(2), 'k:item', 'ask');
  await db.query(`update keepers set status = 'past' where id = $1`, [id]);
  for (const action of ['mine', 'wait', 'commit', 'no', 'uncommit'] as const) {
    const before = await exactly(id);
    await press(db, id, action);
    assert.equal(await exactly(id), before, `${action} changed a passed item`);
  }
  // Done on a passed one stores done, with its history line: the tick works on a past card.
  const lines = (await rowOf(id)).history.length;
  await press(db, id, 'done');
  assert.equal((await rowOf(id)).status, 'done');
  assert.equal((await rowOf(id)).history.length, lines + 1);
  // Done on one taken off the list marks it done.
  await db.query(`update keepers set status = 'dismissed' where id = $1`, [id]);
  await press(db, id, 'done');
  assert.equal((await rowOf(id)).status, 'done');
});

/** The row and the user's word on it, as they stand. */
const exactly = async (id: string) =>
  JSON.stringify({
    row: (await db.query(`select * from keepers where id = $1`, [id])).rows[0],
    said: (await standing({ subjects: [`item:${id}`] }))
      .map((c) => `${c.slot}:${JSON.stringify(c.value)}`)
      .sort()
  });

test("Undo restores the exact row and the user's word, from the writer and from a press", async () => {
  await forAll(
    seedOf('item-state: undo'),
    60,
    (r) => ({
      step: genStep(r),
      kind: r.pick(KINDS),
      by: r.pick(['writer', 'press'] as const),
      seed: r.int(1, 1e9)
    }),
    async ({ step, kind, by, seed }) => {
      await clean();
      const id = await seedItem(rng(seed), 'k:item', kind);
      const was = await exactly(id);
      const undos: string[] = [];
      if (by === 'writer') {
        const done = await applyChange(
          db,
          { item: id, after: step, because: 'test' },
          { who: 'you', how: 'test', now: NOW, truth: { action: 'test' } }
        );
        if (done?.undo) undos.push(done.undo);
      } else {
        // One press, the step's first field.
        const action =
          step.status !== undefined
            ? step.status === 'open'
              ? 'reopen'
              : step.status === 'done'
                ? 'done'
                : 'dismiss'
            : step.holder !== undefined
              ? step.holder === 'you'
                ? 'mine'
                : 'wait'
              : step.answer
                ? step.answer === 'no'
                  ? 'no'
                  : step.answer === 'yes' || step.answer === 'offered'
                    ? 'commit'
                    : 'uncommit'
                : 'due';
        const undo = await press(db, id, action, step.due ? dayOf(step.due) : undefined);
        if (undo) undos.push(undo);
      }
      for (const u of undos.reverse()) await takeBack(db, u);
      return (await exactly(id)) === was || 'the row or the word is not as it was';
    }
  );
});

/** A date the user gave the item themselves: their word on `item.due`, bound to it. */
async function pinDue(id: string, at: string): Promise<void> {
  await db.query(`update keepers set due = $2::timestamptz, due_day = null where id = $1`, [
    id,
    at
  ]);
  await truthApply('test', [
    {
      op: 'add',
      claim: {
        subject: `item:${id}`,
        slot: 'item.due',
        value: { due: { at } },
        text: 'You gave it a time.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
}

/** A title the user gave the item themselves: their word on `item.summary`. */
async function pinTitle(id: string, title: string): Promise<void> {
  await db.query(`update keepers set title = $2, title_by = 'you' where id = $1`, [id, title]);
  await truthApply('test', [
    {
      op: 'add',
      claim: {
        subject: `item:${id}`,
        slot: 'item.summary',
        value: { summary: title },
        text: 'You renamed it.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
}

test("a date or title the user set is never changed by another person's line, from any caller", async () => {
  await forAll(
    seedOf('item-state: pins'),
    40,
    (r) => ({
      hour: r.int(8, 20),
      said: r.int(8, 20),
      day: r.int(18, 29),
      title: r.pick(['Bring the long ladder', 'Return the tile saw']),
      by: r.pick(['message', 'writer'] as const),
      seed: r.int(1, 1e9),
      who: r.pick(PEOPLE)
    }),
    async ({ hour, said, day, title, by, seed, who }) => {
      await clean();
      const r = rng(seed);
      const id = await seedItem(r, 'k:item', r.pick(KINDS));
      const set = new Date(2026, 10, 21, hour, 0).toISOString();
      await pinDue(id, set);
      await pinTitle(id, 'Fix the shed door');
      const due = r.chance(0.5)
        ? { at: new Date(2026, 10, day, said, 30).toISOString() }
        : { day: `2026-11-${day}` as never };
      if (by === 'message')
        // A line of theirs in the one path, as the watcher reads it.
        await pathApply(
          db,
          {
            id: `m:${seed}`,
            text: noiseText(r),
            at: NOW.toISOString(),
            fromMe: false,
            who,
            source: 'message'
          },
          { item: id, due, title, by: 'ai' },
          NOW
        );
      else
        await applyChange(
          db,
          { item: id, after: { due, title }, because: noiseText(r) },
          { who: 'them', name: who, how: 'in a message', now: NOW }
        );
      const k = await rowOf(id);
      if (!k.due || new Date(k.due).toISOString() !== set)
        return `${by} moved it to ${k.due ? new Date(k.due).toISOString() : k.due_day}`;
      return k.title === 'Fix the shed door' || `${by} renamed it to ${k.title}`;
    }
  );
});

/** A message from someone, as the watcher reads it. */
const msg = (id: string, text: string, at: Date) => ({
  id,
  app: 'WhatsApp',
  text,
  at: at.toISOString(),
  fromMe: false,
  sender: 'Ma',
  conversation: 'c-ma',
  conversationName: 'Ma'
});

test('a Noted line never changes the list, whatever it cites', async () => {
  await forAll(
    seedOf('item-state: notes'),
    20,
    (r) => ({
      seed: r.int(1, 1e9),
      text: `I'll ${noiseText(r)}`,
      tag: r.pick(['done', 'took-on', 'not-going', 'day'] as const)
    }),
    async ({ seed, text, tag }) => {
      await clean();
      const r = rng(seed);
      const a = await seedItem(r, 'k:a');
      const b = await seedItem(r, 'k:b');
      const rows = async () =>
        JSON.stringify(
          (
            await db.query(
              `select id, status, committed, due, due_day, waiting_on, title from keepers order by id`
            )
          ).rows
        );
      const was = await rows();
      await keepNotes(LINE, [
        {
          text,
          fixes: [`list:${b}`],
          tagged: [{ cite: `list:${b}`, tag: { lines: [], kind: tag, day: '2026-11-24' } }]
        }
      ]);
      return (await rows()) === was || 'a note changed the list';
    }
  );
});

test("a chat's list change acts only on words the user typed, whatever the wording; else a card", async () => {
  await forAll(
    seedOf('item-state: chat consent'),
    30,
    (r) => {
      const asked = askedSpanOf(r, anyWording(r));
      const typed = asked.typed;
      const where = r.pick(['typed', 'not-typed', 'none', 'draft'] as const);
      return {
        typed,
        where,
        because:
          where === 'typed' || where === 'draft'
            ? asked.because
            : where === 'not-typed'
              ? `zq${r.int(1000, 9999)} ${noiseText(r)}`
              : undefined,
        seed: r.int(1, 1e9)
      };
    },
    async ({ typed, where, because, seed }) => {
      await clean();
      const id = await seedItem(rng(seed));
      const before = (await db.query<{ due_day: string }>(`select due_day::text from keepers`))
        .rows;
      const read = await changeItem(turnOn(typed), id, { due: '2026-11-26' }, NOW, {
        ...(because !== undefined ? { because } : {}),
        ...(where === 'draft' ? { said: 'in_a_draft' as const } : {})
      });
      const after = (await db.query<{ due_day: string }>(`select due_day::text from keepers`)).rows;
      const noted =
        (
          await db.query<{ noted: { waiting?: boolean }[] | null }>(
            `select noted from chat_messages where id = $1`,
            [LINE]
          )
        ).rows[0].noted ?? [];
      const moved = after[0].due_day === '2026-11-26';
      if (where === 'typed')
        return (
          (moved && noted.length === 1 && !noted[0].waiting) || `did not act: ${read.notes[0]}`
        );
      return (
        (!moved &&
          JSON.stringify(after) === JSON.stringify(before) &&
          noted.length === 1 &&
          noted[0].waiting === true) ||
        `${where}: moved ${moved}, cards ${JSON.stringify(noted)}`
      );
    }
  );
});

test('Codex accepts the sorter response shape and can leave a field inapplicable', async () => {
  const { sortSchema } = await import('../src/lib/server/watch/sort.ts');
  const schema = sortSchema('codex');
  const item = schema.properties.items.items;
  for (const obj of [schema, item]) {
    assert.equal(obj.additionalProperties, false);
    assert.deepEqual(obj.required, Object.keys(obj.properties));
  }
  assert.ok(item.properties.for.enum.some((audience) => audience === null));
});

test('the prompts this shape changed never grow past their size', async () => {
  // Shape 6: a prompt line comes in only as another goes. Sizes in characters: when the shape was
  // written, then after Shape 2 (D2) gave every caller the state after.
  const { sortSystem, PARTS_RULE, sortSchema } = await import('../src/lib/server/watch/sort.ts');
  const { wordsFor } = await import('../src/lib/platform.ts');
  const { NOTED_RULE } = await import('../src/lib/server/noted.ts');
  const { LIST_TOOLS_RULE } = await import('../src/lib/server/live/list-rule.ts');
  const { WRITE_LIMITS_RULE } = await import('../src/lib/server/answer-rules.ts');
  const system = sortSystem(wordsFor('Mac')).length;
  const schema = JSON.stringify(sortSchema('claude')).length;
  // 3821 after this shape; decision 15 (the sorter names the calendar event by number) added the
  // schema's event field, 36 characters. The events' own heading goes only when events are shown.
  // 2026-12-10: both trimmed with every rule kept, to 3467 and 4487 (the Add box had reached 5026).
  // 2026-12-11: the quote a new thing rests on, how sure the AI is and whose a named line is
  // (docs/decisions/2026-12-11_an-item-shows-the-words-it-rests-on.md) added 217 to each, and how a tool's
  // notification is read another 233. Who a job is asked of in a line that names several people,
  // a notification's place said as a fenced name, and "sure" as an explicit yes added 490.
  assert.ok(system + schema <= 4785, `the watcher's sort prompt is ${system + schema} (was 3863)`);
  assert.ok(
    system + PARTS_RULE.length + schema <= 5805,
    `the Add box's sort prompt is ${system + PARTS_RULE.length + schema} (was 4863)`
  );
  assert.ok(NOTED_RULE.length <= 6059, `the Noted rule is ${NOTED_RULE.length}`);
  // 1413 after this shape; decision 8 (a care the user did is closed by its id) added the care
  // line, paid for by the control-line rules the same change deleted.
  assert.ok(
    LIST_TOOLS_RULE.length <= 1445,
    `the list tools rule is ${LIST_TOOLS_RULE.length} (was 1447)`
  );
  assert.ok(
    WRITE_LIMITS_RULE.length <= 533,
    `the write limits rule is ${WRITE_LIMITS_RULE.length} (was 589)`
  );
});

// Shape F (round 2): every label reads the one state, and an item stays linked to its event.
// docs/decisions/2026-12-09_every-screen-reads-the-one-item-state.md
const { labelOf, sectionOf, stateOf, changedAt } = await import('../src/lib/keepers/item-state.ts');
const { sameOffered, isLive } = await import('../src/lib/keepers/types.ts');
const { handLink, linkEvent } = await import('../src/lib/server/truth/linked-event.ts');
const { onePerItem } = await import('../src/lib/server/watch/path.ts');
const { ITEM_SECTIONS } = await import('@uuli/contract');

/** Whether a label says the user said yes or offered. */
const saysYes = (label: string) => /\b(?:you said yes|you offered)\b/i.test(label);

/** What must hold of one state's label and section; true, or what broke. */
function oneLabel(
  s: Pick<ItemState, 'holder' | 'answer' | 'status'>,
  kind: string,
  asker: string | null
): true | string {
  const label = labelOf({ ...s, asker });
  if (!label.trim() || label !== labelOf({ ...s, asker })) return `no one label for ${s.answer}`;
  const section = sectionOf({ ...s, due: null, title: 'x', kind });
  if (!ITEM_SECTIONS.includes(section)) return `no section for ${JSON.stringify(s)}`;
  if (saysYes(label) !== (s.answer === 'yes' || s.answer === 'offered'))
    return `"${label}" for the answer ${s.answer}`;
  if (s.holder !== 'you' && !label.includes(s.holder)) return `"${label}" hides who has it`;
  if (s.holder === 'you' && /\bwith\b.* now$/i.test(label))
    return `"${label}" for an item of yours`;
  // Someone else has it exactly when an open item that is no date sits in Waiting on them.
  if (
    s.status === 'open' &&
    kind !== 'plan' &&
    (section === 'Waiting on them') !== (s.holder !== 'you')
  )
    return `"${label}" in ${section}`;
  return true;
}

test('every state has exactly one label and one section, and only a yes says yes', async () => {
  await forAll(
    seedOf('item-state: one label'),
    300,
    (r) => ({
      s: {
        holder: r.chance(0.5) ? 'you' : r.pick([...PEOPLE, 'them']),
        answer: r.pick(ITEM_ANSWERS),
        status: r.pick(['open', 'done', 'dropped'] as const)
      },
      kind: r.pick(KINDS),
      asker: r.chance(0.6) ? r.pick(PEOPLE) : null
    }),
    ({ s, kind, asker }) => oneLabel(s, kind, asker)
  );
});

test('after any changes from any caller, the card label agrees with the section every reader gives', async () => {
  await forAll(
    seedOf('item-state: label after changes'),
    40,
    (r) => ({
      kind: r.pick(KINDS),
      steps: Array.from({ length: r.int(1, 3) }, () => ({
        caller: r.pick(CALLERS),
        step: genStep(r)
      })),
      seed: r.int(1, 1e9)
    }),
    async ({ kind, steps, seed }) => {
      await clean();
      const r = rng(seed);
      const id = await seedItem(r, 'k:item', kind);
      for (const { caller, step } of steps) {
        await through(caller, id, step, r);
        const k = await rowOf(id);
        const got = oneLabel(stateOf(k), k.kind, k.who);
        if (got !== true) return `after ${caller} ${JSON.stringify(step)}: ${got}`;
        if (sectionOfRow(k) !== sectionOf({ ...stateOf(k), kind: k.kind }))
          return `the row's section is not its state's`;
      }
      return true;
    }
  );
});

/** One calendar occurrence, as the calendar read keeps it: `<event id>@<start>`. */
async function occurrence(ref: string, at: Date): Promise<void> {
  await db.query(
    `insert into calendar_ahead (id, series, title, at, end_at, read_at)
     values ($1, $2, 'Pottery class', $3, $4, now()) on conflict (id) do nothing`,
    [`${ref}@${at.toISOString()}`, ref, at.toISOString(), new Date(at.getTime() + 3_600_000)]
  );
}

test('an item linked to an event that moved has the new id; the rest of a repeat keep theirs', async () => {
  const WEEK = 7 * 86_400_000;
  const was = new Date(2026, 11, 3, 18, 0);
  const now = new Date(2026, 11, 4, 18, 0);
  await forAll(
    seedOf('item-state: moved link'),
    40,
    (r) => ({
      // Where each item linked to the event is due: the occurrence that moved, where it went, or
      // another week's occurrence of the same repeat.
      dues: Array.from({ length: r.int(1, 4) }, () => r.pick(['was', 'now', 'other'] as const)),
      // Whether other occurrences of the old id are still on the calendar (a repeat), or none.
      repeat: r.chance(0.6)
    }),
    async ({ dues, repeat }) => {
      await clean();
      await db.query(`delete from calendar_ahead`);
      if (repeat) await occurrence('ev-old', new Date(was.getTime() + WEEK));
      await occurrence('ev-new', now);
      const at = { was, now, other: new Date(was.getTime() + WEEK) };
      for (const [i, d] of dues.entries())
        await db.query(
          `insert into keepers (id, kind, title, who, confidence, title_by, evidence, due, event_ref)
           values ($1, 'plan', 'Pottery class', 'June Ebbs', 'heard', 'them', '[]'::jsonb, $2, 'ev-old')`,
          [`k:${i}`, at[d].toISOString()]
        );
      await handLink(
        db,
        'ev-old',
        'ev-new',
        { at: was.toISOString(), allDay: false },
        { at: now.toISOString(), allDay: false }
      );
      for (const [i, d] of dues.entries()) {
        const ref = (await rowOf(`k:${i}`)).event_ref;
        const want = !repeat || d !== 'other' ? 'ev-new' : 'ev-old';
        if (ref !== want) return `an item due at ${d} kept ${ref}, not ${want}`;
      }
      return true;
    }
  );
  // A link whose event is gone takes the event the item pairs with now; one still there stays.
  await clean();
  await db.query(`delete from calendar_ahead`);
  await occurrence('ev-there', now);
  await db.query(
    `insert into keepers (id, kind, title, confidence, title_by, evidence, due, event_ref)
     values ('k:gone', 'plan', 'Pottery class', 'heard', 'them', '[]'::jsonb, $1, 'ev-gone'),
            ('k:kept', 'plan', 'Pottery class', 'heard', 'them', '[]'::jsonb, $1, 'ev-there')`,
    [now.toISOString()]
  );
  await linkEvent(db, 'k:gone', 'ev-there');
  await linkEvent(db, 'k:kept', 'ev-other');
  assert.equal((await rowOf('k:gone')).event_ref, 'ev-there');
  assert.equal((await rowOf('k:kept')).event_ref, 'ev-there');
  await db.query(`delete from calendar_ahead`);
});

test('the watcher offers a near item as "Same as …?" and never joins it by a guess', async () => {
  await db.query(`delete from keepers`);
  const asked = new Date(2026, 11, 3, 9, 0);
  const ask = (id: string, conversation: string, at: Date) =>
    lineAs(
      { ...msg(id, 'Can you send me the chair quote by Friday?', at), conversation } as never,
      'ask',
      'someone asked'
    );
  const first = await keep(db, ask('wa:a', 'c-ma', asked), undefined, asked);
  const later = new Date(2026, 11, 3, 15, 0);
  const second = await keep(db, ask('wa:b', 'c-ma-2', later), undefined, later);
  assert.ok(first && second && first !== second, 'two items: nothing joined by a guess');
  const k = await rowOf(second!);
  const open = [await rowOf(first!), k].map((x) => ({ id: x.id, title: x.title }));
  assert.deepEqual(sameOffered(k as never, open), { id: first, title: open[0].title });
  // Keep both: the question goes, and both stay.
  await press(db, second!, 'apart');
  assert.equal(sameOffered((await rowOf(second!)) as never, open), null);
  assert.equal((await db.query(`select 1 from keepers where status = 'open'`)).rows.length, 2);
});

test('an old ask changed this week is never "Older", on the card and under Clear these', async () => {
  const day = 86_400_000;
  const now = Date.now();
  const at = (days: number) => new Date(now - days * day).toISOString();
  const base = { kind: 'ask' as const, committed: false, status: 'open' as const, catchup: false };
  assert.equal(isLive({ ...base, found: at(10), history: [] }, now), false, 'an old ask is older');
  assert.equal(
    isLive({ ...base, found: at(10), history: [{ at: at(0), change: 'You said maybe' }] }, now),
    true,
    'changed today, it is live'
  );
  assert.equal(changedAt({ found: at(10), history: [{ at: at(2) }] }), now - 2 * day);
  await db.query(`delete from keepers`);
  for (const [id, history] of [
    ['k:stale', []],
    ['k:changed', [{ at: at(0), change: 'Back to waiting on you' }]]
  ] as const)
    await db.query(
      `insert into keepers (id, kind, title, who, confidence, title_by, evidence, found, history)
       values ($1, 'ask', 'Send the quote', 'June Ebbs', 'heard', 'them', '[]'::jsonb, $2, $3::jsonb)`,
      [id, at(10), JSON.stringify(history)]
    );
  await press(db, 'k:stale', 'clear-older');
  assert.equal((await rowOf('k:stale')).status, 'dismissed');
  assert.equal((await rowOf('k:changed')).status, 'open', 'changed today: not cleared as older');
});

test('Add box parts that name one item are one change, each field the last one said', async () => {
  const FIELDS = ['status', 'title', 'due', 'holder', 'answer'] as const;
  await forAll(
    seedOf('item-state: one change per item'),
    200,
    (r) =>
      Array.from({ length: r.int(1, 5) }, (_, i) => {
        const part: Record<string, unknown> = {
          item: r.chance(0.8) ? r.pick(['k:a', 'k:b']) : null,
          by: r.pick(['ai', 'rules']),
          words: `part ${i}`
        };
        for (const f of r.pickN(FIELDS, r.int(0, 3)))
          part[f] =
            f === 'status'
              ? r.pick(['done', 'dropped', 'open'])
              : f === 'answer'
                ? r.pick(ITEM_ANSWERS)
                : f === 'holder'
                  ? r.pick(['you', ...PEOPLE])
                  : f === 'due'
                    ? { day: `2026-12-${String(r.int(10, 28))}` }
                    : `title ${i}`;
        return part as never as Parameters<typeof onePerItem>[0][number];
      }),
    (parts) => {
      const out = onePerItem(parts);
      for (const item of ['k:a', 'k:b']) {
        const mine = parts.filter((p) => p.item === item);
        const got = out.filter((o) => o.item === item);
        if (got.length !== (mine.length ? 1 : 0)) return `${item} is ${got.length} changes`;
        if (!mine.length) continue;
        for (const f of FIELDS) {
          const said = mine.filter((p) => p[f] !== undefined).at(-1)?.[f];
          if (JSON.stringify(got[0][f]) !== JSON.stringify(said))
            return `${item}'s ${f} is not the last said`;
        }
      }
      return (
        out.filter((o) => !o.item).length === parts.filter((p) => !p.item).length ||
        'a new thing was lost'
      );
    }
  );
});
