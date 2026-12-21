// The one path into Your list (docs/decisions/2026-12-08_one-path-into-your-list.md): every line
// finds the open item it is about first, then changes it, and only a new thing makes a new item.
// The user's AI reads new lines with sorting on, which is the default; the Mac checks what it says.
// A fake AI app answers; every person, errand and date is made up.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { dayOf, type AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';

const root = useThrowawayHome('one-path', { closeMemory: true });
process.env.UULI_SCAN_HOME = process.env.HOME;

const { memory } = await import('@uuli/memory');
const { useAskReader, useEmbedder } = await import('@uuli/models');
useEmbedder(byPlace);
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { attach, checkedTitle } = await import('../src/lib/server/watch/path.ts');
const { sortLines, retrySorts, SORT_TRIES } =
  await import('../src/lib/server/processors/commitments.ts');
const { messageEvent } = await import('../src/lib/server/sources/messages.ts');
const { watchState, saveState } = await import('../src/lib/server/watch/state.ts');
const { setAiSort } = await import('../src/lib/server/watch/sweep.ts');
const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
const { takeBack } = await import('../src/lib/server/undo.ts');
const { apply: truthApply } = await import('../src/lib/server/truth/apply.ts');
const { POST: rememberRoute } = await import('../src/routes/api/remember/+server.ts');
type Keeper = import('../src/lib/server/watch/keepers.ts').Keeper;
type Msg = import('@uuli/funnel').Msg;
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
type FakeAnswer = import('./fake-cli.ts').FakeAnswer;

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(root, 'profile') };
mkdirSync(agent.profileDir, { recursive: true });

function install(answer: (run: CliRun) => FakeAnswer) {
  const fake = fakeCli(answer);
  useCliRunner(fake.runner);
  return fake;
}

/** A Monday morning, 7 Dec 2026, on this Mac's clock. */
const MON = new Date(2026, 11, 7, 9, 0);

async function rows(): Promise<Keeper[]> {
  return (await mem.db.query<Keeper>(`select * from keepers order by found`)).rows;
}

async function item(id: string, fields: Partial<Keeper> & { title: string }) {
  const k = {
    kind: 'ask',
    who: null,
    conversation: null,
    app: 'Messages',
    due: null,
    due_day: null,
    committed: false,
    title_by: 'them',
    sorter: 'rules',
    found: new Date(MON.getTime() - 86_400_000).toISOString(),
    ...fields
  };
  await mem.db.query(
    `insert into keepers (id, kind, title, who, conversation, app, due, due_day, committed, title_by,
       sorter, found, evidence, subject)
     values ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,'["first"]'::jsonb,$13)`,
    [
      id,
      k.kind,
      k.title,
      k.who,
      k.conversation,
      k.app,
      k.due,
      k.due_day,
      k.committed,
      k.title_by,
      k.sorter,
      k.found,
      k.title.toLowerCase()
    ]
  );
}

/** A message `minutes` before `MON`. */
function msg(id: string, text: string, o: Partial<Msg> = {}): Msg {
  return {
    id,
    app: 'Messages',
    conversation: 'chat-gloria',
    conversationName: 'Gloria',
    group: false,
    at: new Date(MON.getTime() - 30 * 60_000).toISOString(),
    fromMe: false,
    sender: 'Gloria',
    text,
    ...o
  };
}

beforeEach(async () => {
  await mem.db.query(`delete from keepers`);
  await mem.db.query(`delete from claims`).catch(() => undefined);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent,
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: true }
  } satisfies AccessChoice);
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false });
});

test('sorting is on until the user turns it off, whatever an older save holds', async () => {
  // A save from before the default changed holds aiSort false the user never picked.
  await saveState({ on: true, pausedUntil: null, aiSort: false });
  assert.equal((await watchState()).aiSort, true);
  await setAiSort(false);
  assert.equal((await watchState()).aiSort, false);
  await setAiSort(true);
  assert.equal((await watchState()).aiSort, true);
});

test('AI titles keep their text and reject blanks', async () => {
  assert.equal(
    await checkedTitle('Pick up Gloria at the airport Monday'),
    'Pick up Gloria at the airport Monday'
  );
  assert.equal(
    await checkedTitle('Use key sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123'),
    'Use key sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz0123'
  );
  assert.equal(await checkedTitle('   '), null);
});

test('a later line about an item moves it and renames it; no second item', async () => {
  await item('k:pickup', {
    title: 'Can you get me from the airport Sunday 2:10?',
    who: 'Andre',
    conversation: 'chat-andre',
    due: new Date(2026, 11, 13, 14, 10).toISOString()
  });
  // Gloria writes in another chat. Every new line goes to the sorter.
  const line = msg('m-1', "Flight's changed, it's Monday 9:50 now");
  const fake = install(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'plan',
          title: "Pick up Gloria at O'Hare",
          due: '2026-12-14T09:50',
          item: 1
        }
      ]
    }
  }));
  const read = await sortLines([line], { agent, context: [line], now: MON });
  assert.deepEqual([...read], ['m-1']);
  assert.equal(fake.runs.length, 1);
  assert.match(fake.runs[0].input, /Open items on their list/);
  // Gloria's words and the item's went fenced.
  assert.match(fake.runs[0].input, /<their_words_[0-9a-f]+>[^<]*Monday 9:50/);
  const [k] = await rows();
  assert.equal((await rows()).length, 1);
  assert.equal(new Date(k.due!).getDate(), 14);
  assert.equal(new Date(k.due!).getHours(), 9);
  assert.equal(new Date(k.due!).getMinutes(), 50);
  assert.equal(k.title, "Pick up Gloria at O'Hare");
  assert.ok(k.evidence.includes('m-1'), 'the line joins its evidence');
  assert.ok(k.history.some((h) => /^Gloria said .*\(was /.test(h.change)));
});

test('the same ask from another app joins the item already listed', async () => {
  await item('k:slides', {
    title: 'Can you put the Q3 slide together?',
    who: 'Callie',
    conversation: 'discord-callie',
    app: 'Discord'
  });
  const ask = msg('m-2', 'Could you do the Q3 slide for Thursday?', {
    conversation: 'chat-callie',
    conversationName: 'Callie',
    sender: 'Callie'
  });
  install(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'ask',
          title: 'Make the Q3 slide for Callie',
          due: '2026-12-10',
          item: 1
        }
      ]
    }
  }));
  await sortLines([ask], { agent, context: [ask], now: MON });
  const all = await rows();
  assert.deepEqual(
    all.map((k) => [k.id, k.title, k.due_day && String(k.due_day).slice(0, 10)]),
    [['k:slides', 'Make the Q3 slide for Callie', '2026-12-10']]
  );
});

test('an item number the AI was never shown is no item: the line is a new one', async () => {
  const ask = msg('m-3', 'Can you send me the venue address?');
  install(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'ask',
          title: 'Send Gloria the venue address',
          due: null,
          item: 7
        }
      ]
    }
  }));
  await sortLines([ask], { agent, context: [ask], now: MON });
  assert.deepEqual(
    (await rows()).map((k) => k.title),
    ['Send Gloria the venue address']
  );
});

test("a date the user gave is pinned: someone else's later line cannot undo it", async () => {
  await item('k:tea', {
    title: 'Tea at Karen’s',
    who: 'Karen',
    conversation: 'chat-karen',
    due_day: '2026-12-19'
  });
  await truthApply('list-press', [
    {
      op: 'add',
      claim: {
        subject: 'item:k:tea',
        slot: 'item.due',
        value: { due: { day: '2026-12-19' } },
        text: 'You gave it a new date.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  const line = {
    id: 'm-4',
    text: 'Still on for the 12th?',
    at: MON.toISOString(),
    fromMe: false,
    who: 'Karen',
    source: 'message' as const
  };
  await attach(mem.db, 'k:tea', line, { due: { day: '2026-12-12' } }, MON);
  const [k] = await rows();
  assert.equal(String(k.due_day).slice(0, 10), '2026-12-19');
  assert.ok(k.history.some((h) => /you set .* so it stays/.test(h.change)));
  // The user's own later word moves it.
  await attach(
    mem.db,
    'k:tea',
    { ...line, id: 'm-5', fromMe: true, who: null },
    { due: { day: '2026-12-12' } },
    MON
  );
  assert.equal(String((await rows())[0].due_day).slice(0, 10), '2026-12-12');
});

/** The Add box: a typed line through the route, as Your list sends it. */
async function box(text: string): Promise<{ ok: boolean; id?: string; changed?: string }> {
  const request = new Request('http://127.0.0.1/api/remember', {
    method: 'POST',
    body: JSON.stringify({ text, typed: true })
  });
  return (await (
    await rememberRoute({ request } as Parameters<typeof rememberRoute>[0])
  ).json()) as {
    ok: boolean;
    id?: string;
    changed?: string;
  };
}

test('the Add box with no AI keeps every word typed and reads no date from them', async () => {
  await setAiSort(false);
  const typed = "Swap the brake pads on Jess's bike before Friday, she asked this morning";
  const r = await box(typed);
  assert.equal(r.ok, true);
  const [k] = await rows();
  assert.equal(k.title, typed);
  assert.deepEqual([k.due, k.due_day], [null, null]);
});

test('with sorting on, the Add box asks the AI once which item a line is about', async () => {
  await setAiSort(true);
  await item('k:pickup', {
    title: 'Can you get me from the airport when I land?',
    who: 'Gloria',
    committed: true
  });
  const fake = install(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'plan',
          title: 'Pick up Gloria at the airport',
          due: '2026-12-14T09:50',
          item: 1
        }
      ]
    }
  }));
  const before = (await mem.egress({ limit: 100 })).length;
  const r = await box('Gloria lands Monday 9:50 now');
  assert.equal(r.id, 'k:pickup');
  assert.equal(fake.runs.length, 1, 'one call: Change asks no AI again');
  const ledger = await mem.egress({ limit: 100 });
  assert.deepEqual(
    ledger.slice(0, ledger.length - before).map((e) => e.purpose),
    ['change']
  );
  const all = await rows();
  assert.equal(all.length, 1);
  assert.equal(new Date(all[0].due!).getHours(), 9);
  // Her raw line gives way to the job's name.
  assert.equal(all[0].title, 'Pick up Gloria at the airport');
});

test('Change… on an item said to be the same as another makes one item, and Undo splits them', async () => {
  await item('k:a', { title: 'Airport pickup Sunday', who: 'Andre', committed: true });
  await item('k:b', { title: 'Pick up Gloria Monday', who: 'Gloria', due_day: '2026-12-14' });
  install(() => ({
    value: {
      due: '2026-12-14',
      clearDue: false,
      title: null,
      commit: null,
      status: null,
      same: 1,
      said: 'Moved to Mon 14 Dec and joined it with the other pickup.'
    }
  }));
  const r = await editKeeper('k:a', "It moved to Monday, same as Gloria's one", MON);
  assert.ok('undo' in r && r.undo);
  const after = await rows();
  assert.deepEqual(
    after.map((k) => [k.id, k.status]),
    [
      ['k:a', 'open'],
      ['k:b', 'dismissed']
    ]
  );
  assert.ok(after[0].evidence.includes('first'));
  await takeBack(mem.db, r.undo!);
  assert.deepEqual(
    (await rows()).map((k) => [k.id, k.status]),
    [
      ['k:a', 'open'],
      ['k:b', 'open']
    ]
  );
});

test('a line saying the user waits on them sets the one waiting state, and no owner word', async () => {
  const { apply } = await import('../src/lib/server/watch/path.ts');
  await item('k:scope', { title: "Greg's January protocol", who: 'Greg', committed: true });
  const line = {
    id: 'm-6',
    text: "I've asked Greg for the scope, waiting on him",
    at: MON.toISOString(),
    fromMe: true,
    who: null,
    source: 'chat' as const
  };
  assert.equal(
    await apply(mem.db, line, { item: 'k:scope', holder: 'Greg', by: 'ai' }, MON),
    'k:scope'
  );
  const [k] = await rows();
  assert.equal(k.waiting_on, 'Greg');
  assert.ok(k.evidence.includes('m-6'));
  const owner = await mem.db.query(
    `select 1 from claims where subject = 'item:k:scope' and slot = 'item.owner'`
  );
  assert.equal(owner.rows.length, 0);
});

/** A line logged as the messages source logs it, its moment kept as the moments processor does. */
async function logged(m: Msg): Promise<void> {
  await mem.appendEvents([messageEvent(m, m.at)]);
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
     values ($1, $2, 'messages', $3, 'message', $4, $5, $6, $7, $8) on conflict (id) do nothing`,
    [m.id, m.at, m.app, m.sender ?? 'You', m.text, m.sender ?? null, m.conversation, m.fromMe]
  );
}

test('a sort call that fails leaves its lines for the next sweep, in smaller batches, and the reader on this Mac after the last try', async () => {
  await saveState({ on: true, pausedUntil: null, aiSort: true });
  await mem.setSetting('sort-retry', []);
  const ask = msg('m-retry', 'Can you send me the venue deposit form by Friday?');
  const before = msg('m-retry-0', 'Morning! Quick one about the party', {
    at: new Date(MON.getTime() - 40 * 60_000).toISOString()
  });
  await logged(before);
  await logged(ask);
  // The first call runs out of time: nothing is kept yet, and the line waits.
  const failed = install(() => ({ timedOut: true }));
  const read = await sortLines([ask], { agent, context: [before, ask], now: MON });
  assert.equal(failed.runs.length, 1);
  assert.deepEqual([...read], ['m-retry'], 'the reader on this Mac leaves the line alone too');
  assert.equal((await rows()).length, 0);
  assert.deepEqual(await mem.getSetting('sort-retry'), [{ ids: ['messages:m-retry'], tries: 1 }]);

  // The next sweep sends it again, with the line before it, and keeps what the AI read.
  const again = install(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'ask',
          title: 'Send Gloria the venue deposit form',
          due: '2026-12-11'
        }
      ]
    }
  }));
  await retrySorts(MON);
  assert.equal(again.runs.length, 1);
  assert.match(again.runs[0].input, /Quick one about the party/, 'the line before goes too');
  const [k] = await rows();
  assert.equal((await rows()).length, 1);
  assert.equal(k.title, 'Send Gloria the venue deposit form');
  assert.equal(k.sorter, 'ai');
  assert.deepEqual(await mem.getSetting('sort-retry'), []);

  // Failing every try: the reader on this Mac reads it, once.
  await mem.db.query(`delete from keepers`);
  install(() => ({ code: 1 }));
  useAskReader(async () => ({
    scores: { ask: 0.99, promise: 0, moved: 0, called_off: 0 },
    kinds: ['ask']
  }));
  try {
    await sortLines([ask], { agent, context: [ask], now: MON });
    for (let i = 1; i < SORT_TRIES; i++) await retrySorts(MON);
  } finally {
    useAskReader(null);
  }
  const ruled = await rows();
  assert.equal(ruled.length, 1);
  assert.equal(ruled[0].sorter, 'rules');
  assert.deepEqual(await mem.getSetting('sort-retry'), []);
});

/** The Add box's answer in full: its Undo too. */
async function boxed(
  text: string
): Promise<{ ok: boolean; id?: string; changed?: string; undo?: string | null }> {
  const request = new Request('http://127.0.0.1/api/remember', {
    method: 'POST',
    body: JSON.stringify({ text, typed: true })
  });
  return (await (
    await rememberRoute({ request } as Parameters<typeof rememberRoute>[0])
  ).json()) as {
    ok: boolean;
    id?: string;
    changed?: string;
    undo?: string | null;
  };
}

/** The next `weekday` (0 Sunday) after today, as the sorter gives a day. */
function next(weekday: number): string {
  const d = new Date();
  d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7 || 7));
  return dayOf(d);
}

/** One answer of the sorter's about a typed line. */
const entry = (e: Record<string, unknown>) => ({
  n: 0,
  keep: true,
  kind: 'promise',
  due: null,
  item: null,
  ...e
});

test("the Add box: what the AI reads as nothing adds nothing, and a new thing takes the AI's checked title", async () => {
  await setAiSort(true);
  await item('k:plumber', { title: 'Call the plumber', committed: true });
  install(() => ({
    value: {
      items: [
        entry({
          title: 'Book the boat trailer in for a service',
          due: next(5),
          part: 'Book the boat trailer in for a service Friday.'
        }),
        entry({
          keep: false,
          kind: 'ask',
          title: 'Thanks',
          part: 'Thanks for sorting the rest.'
        })
      ]
    }
  }));
  const r = await boxed(
    'Book the boat trailer in for a service Friday. Thanks for sorting the rest.'
  );
  assert.equal(r.ok, true);
  const added = (await rows()).filter((k) => k.id !== 'k:plumber');
  assert.equal(added.length, 1, 'the thanks is no item');
  assert.equal(added[0].title, 'Book the boat trailer in for a service');
  assert.equal(new Date(`${String(added[0].due_day).slice(0, 10)}T12:00:00`).getDay(), 5);
  assert.match(r.changed ?? '', /Added "Book the boat trailer in for a service"/);
  assert.match(r.changed ?? '', /Nothing added for "Thanks for sorting the rest\."/);

  // A line that is nothing for the list at all adds nothing, says so, and stays in the box.
  install(() => ({
    value: { items: [entry({ keep: false, title: 'Good job' })] }
  }));
  const none = await boxed('Good job on all that, cheers');
  assert.equal(none.undo ?? null, null);
  assert.match(none.changed ?? '', /^Nothing added for "Good job on all that, cheers"/);
  assert.equal((await rows()).length, 2);
});

test('the Add box applies two things about one item in turn, never only the first', async () => {
  await setAiSort(true);
  await item('k:plumber', { title: 'Call the plumber', committed: true });
  install(() => ({
    value: {
      items: [
        entry({
          title: 'Call the plumber',
          due: next(4),
          item: 1,
          part: 'Plumber call is Thursday now'
        }),
        entry({
          title: 'Call the plumber about the boiler',
          item: 1,
          part: 'it is about the boiler'
        })
      ]
    }
  }));
  const r = await boxed('Plumber call is Thursday now, it is about the boiler');
  assert.equal(r.ok, true);
  const all = await rows();
  assert.equal(all.length, 1, 'no new item');
  assert.equal(all[0].title, 'Call the plumber about the boiler');
  assert.equal(new Date(`${String(all[0].due_day).slice(0, 10)}T12:00:00`).getDay(), 4);
});

test('the Add box opens an item closed lately again, waiting on whoever has it now, with one Undo', async () => {
  await setAiSort(true);
  await item('k:plumber', { title: 'Call the plumber', committed: true });
  await item('k:deposit', { title: 'Pay the kayak hire deposit', who: 'Ines', committed: true });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await mem.db.query(`update keepers set status = 'done', history = $2::jsonb where id = $1`, [
    'k:deposit',
    JSON.stringify([{ at: yesterday, change: 'Done: you said so' }])
  ]);
  const fake = install(() => ({
    value: {
      items: [
        entry({
          title: 'Pay the kayak hire deposit',
          item: 2,
          status: 'open',
          part: "The kayak deposit isn't done."
        }),
        entry({
          title: 'Pay the kayak hire deposit',
          item: 2,
          holder: 'Bram',
          part: "Bram is paying it, I'm waiting on him."
        })
      ]
    }
  }));
  const r = await boxed("The kayak deposit isn't done. Bram is paying it, I'm waiting on him.");
  assert.equal(r.ok, true);
  // The closed item is shown after the open ones, saying it closed.
  assert.match(
    fake.runs[0].input,
    /Closed lately[^]*#2 ask, with Ines, no date, closed lately \(done /
  );
  const k = (await rows()).find((x) => x.id === 'k:deposit')!;
  assert.equal(k.status, 'open');
  assert.equal(k.waiting_on, 'Bram');
  assert.equal((await rows()).length, 2, 'never a new item in its words');
  assert.match(r.changed ?? '', /Opened "Pay the kayak hire deposit" again\./);
  assert.match(r.changed ?? '', /now waits on Bram/);
  assert.ok(r.undo);
  await takeBack(mem.db, r.undo!);
  const back = (await rows()).find((x) => x.id === 'k:deposit')!;
  assert.equal(back.status, 'done');
  assert.equal(back.waiting_on, null);
});

test('the Add box opens a passed item again first, like a done one, with one Undo', async () => {
  await setAiSort(true);
  await item('k:plumber', { title: 'Call the plumber', committed: true });
  await item('k:quote', { title: 'Send Ines the boat repair quote', who: 'Ines', committed: true });
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  await mem.db.query(`update keepers set status = 'past', history = $2::jsonb where id = $1`, [
    'k:quote',
    JSON.stringify([{ at: yesterday, change: 'Its date went by' }])
  ]);
  const fake = install(() => ({
    value: {
      items: [
        entry({
          title: 'Send Ines the boat repair quote',
          item: 2,
          status: 'open',
          holder: 'Bram',
          part: "The boat quote still isn't sent, Bram is doing it."
        })
      ]
    }
  }));
  const r = await boxed("The boat quote still isn't sent, Bram is doing it.");
  assert.equal(r.ok, true);
  assert.match(
    fake.runs[0].input,
    /Closed lately[^]*#2 ask, with Ines, no date, closed lately \(passed /
  );
  const k = (await rows()).find((x) => x.id === 'k:quote')!;
  assert.equal(k.status, 'open');
  assert.equal(k.waiting_on, 'Bram');
  assert.equal((await rows()).length, 2, 'never a new item in its words');
  assert.match(r.changed ?? '', /Opened "Send Ines the boat repair quote" again\./);
  assert.ok(r.undo);
  await takeBack(mem.db, r.undo!);
  assert.equal((await rows()).find((x) => x.id === 'k:quote')!.status, 'past');
});

test("waiting means someone else has it now: the line names who, over the item's own person", async () => {
  const { apply } = await import('../src/lib/server/watch/path.ts');
  await item('k:ski', { title: 'Pay the ski trip deposit', who: 'Ines', committed: true });
  const line = {
    id: 'm-8',
    text: "Bram said he'll pay the ski deposit after all, so that's on him now",
    at: MON.toISOString(),
    fromMe: true,
    who: null,
    source: 'box' as const
  };
  await apply(mem.db, line, { item: 'k:ski', holder: 'Bram', by: 'ai' }, MON);
  const [k] = await rows();
  assert.equal(k.status, 'open');
  assert.equal(k.waiting_on, 'Bram');
});

test('Change… that hands the item to someone else makes it wait on them, and Undo makes it theirs again', async () => {
  await item('k:boiler', {
    kind: 'remember',
    title: 'Be home for the boiler engineer',
    committed: true,
    title_by: 'you',
    due_day: '2026-12-10'
  });
  const fake = install(() => ({
    value: {
      due: null,
      clearDue: false,
      title: 'Wren lets the boiler engineer in',
      commit: null,
      status: null,
      holder: 'Wren',
      same: null,
      said: 'Wren has it now: she lets the engineer in on Thu 10 Dec.'
    }
  }));
  const r = await editKeeper('k:boiler', 'Wren is home Thursday and will let him in, not me', MON);
  assert.ok('undo' in r && r.undo);
  // The AI is asked who has it, as a field it fills.
  assert.match(JSON.stringify(fake.runs[0]), /holder/);
  const [k] = await rows();
  assert.equal(k.waiting_on, 'Wren');
  assert.equal(k.status, 'open');
  assert.equal(k.title, 'Wren lets the boiler engineer in');
  await takeBack(mem.db, r.undo!);
  const [back] = await rows();
  assert.equal(back.waiting_on, null);
  assert.equal(back.title, 'Be home for the boiler engineer');
});

test('Join keeps the title the user set, on whichever side it is', async () => {
  const { joinItems } = await import('../src/lib/server/watch/path.ts');
  await item('k:slides', { title: 'Get demo slides in by Wednesday night', who: 'Priti' });
  await item('k:closing', {
    title: 'Make the closing slide for the demo',
    who: 'Priti',
    title_by: 'you',
    sorter: 'you'
  });
  const undo = await joinItems('k:slides', 'k:closing', MON);
  assert.ok(undo);
  const all = await rows();
  const kept = all.find((k) => k.id === 'k:slides')!;
  assert.equal(kept.title, 'Make the closing slide for the demo');
  assert.equal(kept.title_by, 'you');
  assert.equal(all.find((k) => k.id === 'k:closing')!.status, 'dismissed');
  await takeBack(mem.db, undo!);
  assert.equal(
    (await rows()).find((k) => k.id === 'k:slides')!.title,
    'Get demo slides in by Wednesday night'
  );
  // When both titles are theirs, or neither, the kept item keeps its own.
  await mem.db.query(`delete from keepers`);
  await item('k:a', { title: 'Book the ferry', who: 'Priti' });
  await item('k:b', { title: 'Ferry tickets', who: 'Priti' });
  await joinItems('k:a', 'k:b', MON);
  assert.equal((await rows()).find((k) => k.id === 'k:a')!.title, 'Book the ferry');
});

test("the Add box: a yes with a new time takes the AI's title for the job too, so the old time is not left in it", async () => {
  await setAiSort(true);
  const sat = next(6);
  await item('k:tables', {
    title: "Help set up tables for Leila's dinner, Saturday 3pm",
    who: 'Mariam',
    due: new Date(`${sat}T15:00`).toISOString()
  });
  install(() => ({
    value: {
      items: [
        entry({
          kind: 'ask',
          title: "Help Mum set up tables for Leila's dinner",
          due: `${sat}T15:30`,
          item: 1,
          holder: 'you',
          answer: 'yes'
        })
      ]
    }
  }));
  const r = await boxed(
    "Mum's tables for Leila's dinner: yes I'll help, but I'll get there at 3:30, not 3"
  );
  assert.equal(r.ok, true);
  const [k] = await rows();
  assert.equal(k.title, "Help Mum set up tables for Leila's dinner");
  assert.equal(new Date(k.due!).getHours(), 15);
  assert.equal(new Date(k.due!).getMinutes(), 30);
  assert.equal(k.committed, true);
  assert.ok(r.undo);
  await takeBack(mem.db, r.undo!);
  assert.equal((await rows())[0].title, "Help set up tables for Leila's dinner, Saturday 3pm");
});

test('a message cut through an emoji keeps its list change and valid history', async () => {
  await item('k:boats', { title: 'Bring the oars' });
  for (const n of [159, 158]) {
    const text = 'a'.repeat(n) + '🛶 on Sunday';
    const line = {
      id: 'boat-' + n,
      text,
      at: MON.toISOString(),
      fromMe: true,
      who: null,
      source: 'message' as const
    };
    await attach(mem.db, 'k:boats', line, { title: 'Bring the oars ' + n }, MON);
    const [row] = await rows();
    assert.equal(row.title, 'Bring the oars ' + n);
    assert.ok(row.evidence.includes(line.id));
    assert.ok(
      row.history.some((h) => h.change.includes('a'.repeat(n) + (n === 158 ? '🛶' : '') + '"'))
    );
  }
});

test('an interactive reveal queues commitment IDs and sorting waits for playback', async () => {
  const { hold, played, afterReveal } = await import('#lib/server/after-run.ts');
  const { commitments } = await import('#lib/server/processors/commitments.ts');
  const ask = msg('m-playback', 'Can you return the blue canoe?');
  await logged(ask);
  await saveState({ on: true, pausedUntil: null, aiSort: true });
  await mem.setSetting('sort-retry', []);
  const fake = install(() => ({
    value: { items: [{ n: 0, keep: true, kind: 'ask', title: 'Return the canoe' }] }
  }));
  hold('fixture');
  let work: Promise<void> | undefined;
  try {
    afterReveal('fixture', 'commitments.sort', () => (work = retrySorts(MON)));
    const events = await mem.events({ kinds: ['message'] });
    await commitments.run(
      events.filter((e) => e.id === 'messages:m-playback'),
      MON
    );
    await retrySorts(MON);
    assert.equal(fake.runs.length, 0);
    assert.deepEqual(await mem.getSetting('sort-retry'), [
      { ids: ['messages:m-playback'], tries: 0 }
    ]);
  } finally {
    played('fixture');
    await work;
  }
  assert.equal(fake.runs.length, 1);
  assert.equal((await rows())[0]?.title, 'Return the canoe');
  assert.deepEqual(await mem.getSetting('sort-retry'), []);
  await mem.setSetting('sort-retry', [{ ids: ['messages:m-playback'], tries: 0 }]);
  await mem.setSetting('access', { aiReadsText: true, agent, folders: [], sources: {} });
  await retrySorts(MON);
  assert.equal(fake.runs.length, 1, 'a queued line cannot go to the AI after losing access');
  assert.deepEqual(await mem.getSetting('sort-retry'), []);
});

test('an expired session pauses new batches and preserves queued lines until a working request', async () => {
  const { trackRequest } = await import('#lib/server/ai/health.ts');
  trackRequest(agent)({ ok: true });
  await saveState({ on: true, pausedUntil: null, aiSort: true });
  await mem.setSetting('sort-retry', []);
  const first = msg('auth-1', 'Will you bring the mugs?');
  const next = msg('auth-2', 'Can you bring the plates too?');
  await logged(first);
  await logged(next);
  const failed = install(() => ({
    code: 1,
    stdout: JSON.stringify({ type: 'result', is_error: true, error: 'authentication_failed' })
  }));
  for (const line of [first, next]) {
    const read = await sortLines([line], { agent, context: [line], now: MON });
    assert.ok(read.has(line.id));
  }
  for (let i = 0; i < 5; i++) await retrySorts(MON);
  assert.equal(failed.runs.length, 1);
  assert.deepEqual(await mem.getSetting('sort-retry'), [
    { ids: ['messages:auth-1'], tries: 1 },
    { ids: ['messages:auth-2'], tries: 0 }
  ]);
  trackRequest(agent)({ ok: true });
  const working = install(() => ({ value: { items: [{ n: 0, keep: false }] } }));
  await retrySorts(MON);
  assert.equal(working.runs.length, 2);
  assert.deepEqual(await mem.getSetting('sort-retry'), []);
});
