import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { namesOff, useThrowawayHome } from './home.ts';

// The context reads real rows, whose dates come back as Date objects.
useThrowawayHome('context');

test('the chat context lists kept things, with dates from the database', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, app, due, found, confidence) values
     ('k1', 'plan', 'Dinner at Mia''s', 'Messages', now() + interval '2 days', now(), 'heard'),
     ('k2', 'ask', 'Send the deck', 'Slack', null, now(), 'heard')`
  );
  // Neither title is the user's own, so each comes apart from its line, for the fence.
  const text = (await keepersContext(await openGate('chat'))).rows.map(withTheirWords).join('\n');
  assert.match(text, /Dinner at Mia's/);
  assert.match(text, /Send the deck/);
  assert.match(text, /noted \d{4}-\d{2}-\d{2}/);
});

test('your yes, as the sorter reads it, turns the open ask into one commitment, with the deadline', async () => {
  const { memory } = await import('@uuli/memory');
  const { messageEvent } = await import('../src/lib/server/sources/messages.ts');
  const { keep } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  const db = (await memory()).db;
  const base = {
    app: 'Messages',
    conversation: '+15550001',
    conversationName: 'Tobi',
    group: false
  };
  const sent = new Date();
  sent.setHours(10, 0, 0, 0);
  const ask = {
    ...base,
    id: 'imessage:901',
    at: sent.toISOString(),
    fromMe: false,
    sender: 'Tobi',
    text: 'Can you get the deck done by end of day?'
  };
  const yes = {
    ...base,
    id: 'imessage:902',
    at: new Date(sent.getTime() + 60_000).toISOString(),
    fromMe: true,
    text: 'Yes, on it'
  };
  // The watcher logs each message before it looks for asks and answers.
  await (await memory()).appendEvents([messageEvent(ask, ask.at)]);
  const askId = await keep(db, lineAs(ask, 'ask', 'someone asked'));
  assert.ok(askId);
  // The sorter reads the yes, the ask it answers and the day: with none, a reply is never a yes.
  const due = new Date(sent);
  due.setHours(17, 0, 0, 0);
  await keep(db, lineAs(yes, 'promise', 'you said you would'), {
    keep: true,
    answer: 'yes' as const,
    item: askId,
    due: { at: due.toISOString() }
  });
  const r = await db.query<{
    kind: string;
    who: string;
    due: Date;
    confidence: string;
    committed: boolean;
    reply: string;
  }>(
    `select kind, who, due, confidence, committed, reply from keepers where conversation = '+15550001'`
  );
  assert.equal(r.rows.length, 1);
  // Still what it was (Tobi asked), now committed, with both sides kept.
  assert.equal(r.rows[0].kind, 'ask');
  assert.equal(r.rows[0].committed, true);
  assert.equal(r.rows[0].reply, 'Yes, on it');
  assert.equal(r.rows[0].who, 'Tobi');
  assert.equal(r.rows[0].confidence, 'confirmed');
  assert.equal(new Date(r.rows[0].due).getHours(), 17);
});

test('committing in Uuli takes on an ask with a due date, and it can go back', async () => {
  const { memory } = await import('@uuli/memory');
  const { answer } = await import('../src/lib/server/watch/keepers.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, found) values ('k-commit', 'ask', 'Review the moodboard', now())`
  );
  const due = new Date(Date.now() + 86_400_000).toISOString();
  await answer(db, 'k-commit', 'commit', due);
  let r = await db.query<{ committed: boolean; due: Date }>(
    `select committed, due from keepers where id = 'k-commit'`
  );
  assert.equal(r.rows[0].committed, true);
  assert.equal(new Date(r.rows[0].due).toISOString(), due);
  await answer(db, 'k-commit', 'uncommit');
  r = await db.query(`select committed, due from keepers where id = 'k-commit'`);
  assert.equal(r.rows[0].committed, false);
});

test('without an AI, Change… reads no words: nothing changes and it says to use the card', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper, NO_AI_SAID } = await import('../src/lib/server/watch/edit.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, found) values ('k-say', 'ask', 'Complete the tenant inspection', now())`
  );
  // Thursday 19 November 2026.
  const now = new Date(2026, 10, 19, 10, 0, 0);
  for (const words of [
    "That's been rescheduled to be completed by 11:22 and I will do it by then",
    'I already moved it to Friday',
    "I'm already on it"
  ]) {
    const r = await editKeeper('k-say', words, now);
    assert.ok(!('held' in r));
    assert.equal(r.ok, false);
    assert.equal(r.said, NO_AI_SAID);
  }
  const k = await db.query<{
    status: string;
    due: Date | null;
    due_day: string | null;
    committed: boolean;
  }>(`select status, due, due_day::text as due_day, committed from keepers where id = 'k-say'`);
  assert.deepEqual(k.rows[0], { status: 'open', due: null, due_day: null, committed: false });
});

test('Change… never closes an item, whatever its words say: the list has a Done of its own', async () => {
  const { memory } = await import('@uuli/memory');
  const { editKeeper } = await import('../src/lib/server/watch/edit.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, found) values ('k-report', 'ask', 'Finish the report', now())`
  );
  const now = new Date(2026, 10, 19, 10, 0, 0);
  const status = async () =>
    (await db.query<{ status: string }>(`select status from keepers where id = 'k-report'`)).rows[0]
      .status;
  const notDone = [
    "I haven't finished it",
    "It isn't done yet, I'm on it",
    'I never sent it',
    'I did not send it',
    'I did not finish it',
    'Colin sent the form, I still need to sign it',
    'did the school reply?',
    "I paid the deposit but haven't booked it"
  ];
  const done = ['I finished it', 'The slide is done', "I can't make Tuesday, but I sent it"];
  const after: [string, string][] = [];
  for (const words of [...notDone, ...done]) {
    // Each sentence starts from an open item, so no row passes or fails on another's change.
    await db.query(`update keepers set status = 'open' where id = 'k-report'`);
    await editKeeper('k-report', words, now);
    after.push([words, await status()]);
  }
  assert.deepEqual(after, [
    ...notDone.map((words) => [words, 'open']),
    ...done.map((words) => [words, 'open'])
  ]);
});

/** The newest line in an item's history. */
async function lastChange(id: string): Promise<string | undefined> {
  const { memory } = await import('@uuli/memory');
  const r = await (
    await memory()
  ).db.query<{ history: { change: string }[] }>(`select history from keepers where id = $1`, [id]);
  return r.rows[0].history.at(-1)?.change;
}

test('a date set or moved on an item goes into its history in the one date style', async () => {
  const { memory } = await import('@uuli/memory');
  const { answer } = await import('../src/lib/server/watch/keepers.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, found) values ('k-time', 'ask', 'Book the venue', now())`
  );
  // This year, since a line says the year only for a date outside the year it is written in.
  const year = new Date().getFullYear();
  await answer(db, 'k-time', 'due', new Date(year, 10, 25, 9, 0).toISOString());
  assert.equal(await lastChange('k-time'), 'Due 25 Nov, 9 AM');
  await answer(db, 'k-time', 'move', new Date(year, 10, 25, 9, 30).toISOString());
  assert.equal(await lastChange('k-time'), 'You moved it to 25 Nov, 9:30 AM');
});

test('a time set for midnight goes into history with its time, and only a day as the day alone', async () => {
  const { memory } = await import('@uuli/memory');
  const { answer } = await import('../src/lib/server/watch/keepers.ts');
  const db = (await memory()).db;
  await db.query(
    `insert into keepers (id, kind, title, found) values ('k-midnight', 'ask', 'Post the forms', now())`
  );
  const year = new Date().getFullYear();
  await answer(db, 'k-midnight', 'due', new Date(year, 10, 25, 0, 0).toISOString());
  assert.equal(await lastChange('k-midnight'), 'Due 25 Nov, 12 AM');
  await answer(db, 'k-midnight', 'due', `${year}-11-25`);
  assert.equal(await lastChange('k-midnight'), 'Due 25 Nov');
});

test('in a group, a yes accepts an ask only as the sorter names it, and an unlinked one never again', async () => {
  const { memory } = await import('@uuli/memory');
  const { messageEvent } = await import('../src/lib/server/sources/messages.ts');
  const { keep, answer } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  const db = (await memory()).db;
  const base = {
    app: 'Messages',
    conversation: 'chat-studio',
    conversationName: 'Studio',
    group: true
  };
  const t0 = new Date();
  t0.setHours(9, 0, 0, 0);
  const at = (m: number) => new Date(t0.getTime() + m * 60_000).toISOString();
  const lines = [
    {
      id: 'imessage:801',
      at: at(0),
      fromMe: false,
      sender: 'Dana',
      text: 'Can you set up the workflow pipeline for the build?'
    },
    {
      id: 'imessage:802',
      at: at(20),
      fromMe: false,
      sender: 'Pat',
      text: 'I think we should ship the docs first'
    },
    { id: 'imessage:803', at: at(21), fromMe: true, text: 'Yep, agreed' }
  ];
  // Kept as the reader on this Mac reads them, with no AI: Dana's ask and the user's own line.
  for (const m of lines) {
    await (await memory()).appendEvents([messageEvent({ ...base, ...m }, m.at)]);
    if (m.id === 'imessage:802') continue;
    await keep(db, lineAs({ ...base, ...m }, m.fromMe ? 'promise' : 'ask', 'read'));
  }
  const r = await db.query<{ id: string; committed: boolean }>(
    `select id, committed from keepers where conversation = 'chat-studio' and kind = 'ask'`
  );
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].committed, false);

  // The sorter names the ask a yes answers: then it accepts it; unlinking keeps them apart for good.
  const yes = lineAs({ ...base, ...lines[2], id: 'imessage:804' }, 'promise', 'read');
  await keep(db, yes, { keep: true, answer: 'yes' as const, item: r.rows[0].id });
  let k = await db.query<{ committed: boolean }>(`select committed from keepers where id = $1`, [
    r.rows[0].id
  ]);
  assert.equal(k.rows[0].committed, true);
  await answer(db, r.rows[0].id, 'unlink');
  await keep(db, yes, { keep: true, answer: 'yes' as const, item: r.rows[0].id });
  k = await db.query(`select committed from keepers where id = $1`, [r.rows[0].id]);
  assert.equal(k.rows[0].committed, false);
});

test('the chat list counts a held item only among the first 40, and the next item takes its place', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await memory();
  await mem.db.query(`delete from keepers`);
  // Newest first: item 0 leads the list. Items 2 and 42 are held; 42 is past the 40 sent.
  for (let i = 0; i < 45; i++)
    await mem.db.query(
      `insert into keepers (id, kind, title, found) values ($1, 'ask', $2, now() - $3 * interval '1 minute')`,
      [
        `k-list-${i}`,
        i === 2 || i === 42 ? `Reset the api key: orchard42, ${i}` : `Water plot ${i}`,
        i
      ]
    );
  const gate = await openGate('chat');
  const read = await keepersContext(gate);
  assert.deepEqual(gate.withheld(), [{ category: 'credentials', count: 1 }]);
  assert.equal(read.rows.filter((r) => r.under).length, 40);
  const text = read.rows.map(withTheirWords).join('\n');
  assert.match(text, /Water plot 40\b/);
  assert.doesNotMatch(text, /api key|Water plot 41\b/i);
});

test("another person's item says what it is, who and when, its title apart with text and out without; the user's own keep their words", async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext, SLOT } = await import('../src/lib/server/watch/context.ts');
  const { EXITS, openGate } = await import('../src/lib/server/gate/index.ts');
  const { keep, remember } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  // Wednesday 25 November at 2 PM, so "tonight", "by Friday" and "on Saturday" read the same at
  // any hour the test runs.
  const now = new Date(2026, 10, 25, 14);
  // Sent an hour ago.
  const at = new Date(now.getTime() - 3_600_000).toISOString();
  const message = (id: string, name: string, fromMe: boolean, text: string) => ({
    id,
    app: 'Messages',
    conversation: `chat-${name}`,
    conversationName: name,
    group: false,
    at,
    fromMe,
    sender: fromMe ? undefined : name,
    text
  });
  // Kept the way the watcher keeps them: an ask from Tobi, a promise the user sent Ines, and
  // Pat's ask with the day the AI gave it.
  const ask = (id: string, name: string, text: string) =>
    lineAs(message(id, name, false, text), 'ask', 'someone asked');
  await keep(
    db,
    ask('imessage:ctx-ask', 'Tobi', 'Can you please send me the boathouse key code?'),
    undefined,
    now
  );
  await keep(
    db,
    ask('imessage:ctx-took', 'Pat', 'Could you please return the ladder by Friday?'),
    { keep: true, kind: 'ask', due: { day: '2026-11-27' } },
    now
  );
  await keep(
    db,
    lineAs(
      message('imessage:ctx-mine', 'Ines', true, "I'll bring the folding chairs on Saturday"),
      'promise',
      'you said you would'
    ),
    undefined,
    now
  );
  // The sorter may call someone else's line a promise: its title is still their words.
  const cat = ask('imessage:ctx-sorted', 'Ola', 'Could you please feed the cat tonight?');
  await keep(
    db,
    cat,
    {
      keep: true,
      kind: 'promise',
      title: 'Feed the cat for Ola tonight',
      due: { day: '2026-11-25' }
    },
    now
  );
  await db.query(`update keepers set committed = true where conversation = 'chat-Pat'`);
  assert.equal((await remember(db, 'Water the fig tree on Sunday', { typed: true })).ok, true);

  // With text, Tobi's title comes apart from its line, for the fence, never in the line.
  const chat = await keepersContext(await openGate('chat'), true, now);
  const chatText = chat.rows.map((r) => r.text).join('\n');
  assert.doesNotMatch(chatText, /boathouse|ladder|feed the cat/i);
  const asked = chat.rows.find((r) => r.text.startsWith('Asked of you, from Tobi'));
  assert.deepEqual(
    asked?.theirs?.map((t) => t.who),
    ['Tobi'],
    'the title carries who wrote it'
  );
  assert.match(asked?.theirs?.[0].words ?? '', /boathouse key code/);
  assert.match(chatText, /You said you would, to Ines: I'll bring the folding chairs on Saturday/);
  assert.ok(
    !chat.rows.some((r) => r.text.includes('to Ines') && r.theirs),
    "the user's own title stays in its line"
  );
  const sent = (await keepersContext(await openGate('chat'), false, now)).rows
    .map((r) => r.text)
    .join('\n');
  assert.match(
    sent,
    /^Asked of you, from Tobi \(Messages; heard once; noted [\d-]+\)\. Why: Tobi\. Buttons: Get it ready \(writes a reply to send\)$/m
  );
  assert.match(sent, /^You said you would \(Pat asked\), \w{3} \d+ \w{3} \(/m);
  assert.doesNotMatch(sent, /boathouse|key code|ladder|feed the cat/i);
  assert.match(sent, /^You said you would, to Ola, /m);
  assert.match(sent, /You said you would, to Ines: I'll bring the folding chairs on Saturday/);
  assert.match(sent, /You asked Uuli to remember: Water the fig tree on Sunday/);
  // An exit that does not fence other people's words gets no slot and no words, text or not.
  assert.equal(EXITS['mcp:who_am_i'].theirs, 'none');
  const unfenced = (await keepersContext(await openGate('mcp:who_am_i'), true, now)).rows;
  assert.ok(
    !unfenced.some((r) => r.theirs || r.text.includes(SLOT)),
    unfenced.map((r) => r.text).join('\n')
  );
});

test('a "tonight" sent at 11:30 pm and read after midnight keeps its when, never earlier than it was said', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { keep } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  const sent = new Date(2026, 10, 25, 23, 30);
  const read = new Date(2026, 10, 26, 0, 13);
  const msg = (id: string, fromMe: boolean, text: string) => ({
    id,
    app: 'Messages',
    conversation: 'chat-Ola',
    conversationName: 'Ola',
    group: false,
    at: sent.toISOString(),
    fromMe,
    sender: fromMe ? undefined : 'Ola',
    text
  });
  // The AI reads "tonight" from the day the line was sent, never from the day it is read.
  const tonight = { day: '2026-11-25' as const };
  await keep(
    db,
    lineAs(msg('imessage:late-ask', false, 'Could you please feed the cat tonight?'), 'ask', 'r'),
    { keep: true, kind: 'ask', due: tonight },
    read
  );
  await keep(
    db,
    lineAs(msg('imessage:late-mine', true, "I'll sort the bins tonight"), 'promise', 'r'),
    { keep: true, kind: 'promise', due: tonight },
    read
  );

  const lines = (await keepersContext(await openGate('chat'), false, read)).rows
    .map((r) => r.text)
    .join('\n');
  assert.match(lines, /^Asked of you, from Ola, Wed 25 Nov \(/m);
  assert.match(lines, /^You said you would, to Ola: I'll sort the bins tonight, Wed 25 Nov \(/m);
});

/** A plan Linda proposed and a promise the user typed to her, as the watcher keeps them. */
async function lindasItems(db: import('@uuli/memory').Db, now: Date) {
  await db.query(`delete from keepers`);
  const found = new Date(now.getTime() - 3_600_000).toISOString();
  await db.query(
    `insert into keepers (id, kind, title, who, app, found, confidence, committed, title_by) values
     ('k-lasagne', 'plan', 'Shall I do Friday pick-up as usual? I could bring a lasagne for tea',
      'Linda Hughes', 'Messages', $1, 'heard', false, 'them'),
     ('k-dish', 'promise', 'Return the casserole dish on Friday',
      'Linda Hughes', 'Messages', $1, 'heard', false, 'you')`,
    [found]
  );
}

test("a chat's list line names the person the item came from, beside what they said", async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const now = new Date(2026, 10, 25, 14);
  await lindasItems((await memory()).db, now);

  const lines = (await keepersContext(await openGate('chat'), true, now)).rows.map(withTheirWords);

  assert.ok(
    lines.some((l) => l.includes('lasagne') && l.includes('from Linda Hughes')),
    lines.join('\n')
  );
  assert.ok(
    lines.some((l) => l.includes('casserole dish') && l.includes('to Linda Hughes')),
    lines.join('\n')
  );
});

test('on an MCP exit a list line names its person as a role, never by name', async (t) => {
  await namesOff(t);
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const now = new Date(2026, 10, 25, 14);
  await lindasItems((await memory()).db, now);

  const lines = (await keepersContext(await openGate('mcp:who_am_i'), false, now)).rows.map(
    (r) => r.text
  );

  const items = lines.filter((l) => l.startsWith('Plan') || l.startsWith('You said you would'));
  assert.equal(items.length, 2, lines.join('\n'));
  for (const l of items) {
    assert.doesNotMatch(l, /Linda|Hughes/);
    assert.match(l, /, (from|to) contact \d+/);
  }
});

/** Two items whose due order and place order differ: one snoozed past its due, one due today. */
async function snoozedAndToday(db: import('@uuli/memory').Db, now: Date) {
  const day = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
  await db.query(
    `insert into keepers (id, kind, title, due, quiet_until, found, confidence, committed, title_by) values
     ('k-snoozed', 'promise', 'Post the parcel', $1, $2, $3, 'heard', false, 'you'),
     ('k-today', 'promise', 'Call the plumber', $4, null, $3, 'heard', false, 'you')`,
    [day(23, 9), day(25, 9), now.toISOString(), day(24, 18)]
  );
}

test('a chat, my_list, Home and the menu bar name the same first item from one order', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { myList } = await import('../src/lib/server/mcp-reads.ts');
  const { orderList } = await import('../src/lib/server/order/index.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  // Tuesday 24 November, 3 PM. By due alone the snoozed parcel would lead; the order puts the
  // user's own Ask me tomorrow behind what is due today.
  const now = new Date(2026, 10, 24, 15);
  await snoozedAndToday(db, now);
  // Home and the menu bar both read this order's first item.
  const first = (await orderList(now)).ordered.items[0].id;
  assert.equal(first, 'k-today');
  const { rows } = await keepersContext(await openGate('chat'), true, now);
  assert.match(rows.find((r) => r.under)?.text ?? '', /Call the plumber/);
  const { value } = await myList(now, true);
  const sections = [value.waiting_on_you, value.you_are_on_it, value.dates_ahead, value.older_asks];
  assert.equal(sections.find((s) => s.some((e) => e.id === first))?.[0].id, first);
});

test('the chat list carries 40 items under one heading per place, with a why only where it helps', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  const now = new Date(2026, 10, 24, 15);
  await snoozedAndToday(db, now);
  for (let i = 0; i < 43; i++)
    await db.query(
      `insert into keepers (id, kind, title, found, confidence, committed, title_by) values ($1, 'ask', $2, $3, 'heard', true, 'them')`,
      [`k-many-${i}`, `Water plot ${i}`, new Date(now.getTime() - i * 60_000).toISOString()]
    );
  const { rows } = await keepersContext(await openGate('chat'), true, now);
  const items = rows.filter((r) => r.under).map((r) => r.text);
  assert.equal(items.length, 40);
  const headings = rows.filter((r) => !r.under).map((r) => r.text);
  assert.deepEqual(headings, ['Now:', 'Can wait:'], 'one heading per place, in order');
  assert.match(items.find((l) => l.includes('Call the plumber')) ?? '', /\. Why: /);
  const parcel = items.find((l) => l.includes('Post the parcel'));
  assert.ok(parcel, 'the snoozed item is listed');
  assert.doesNotMatch(parcel, /Why:/, 'an item that can wait says no why');
});

test('an item due on a day with no time keeps its day in the chat list and in my_list', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { myList } = await import('../src/lib/server/mcp-reads.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  // Stored as a day alone: no time in `due`.
  await db.query(
    `insert into keepers (id, kind, title, due, due_day, found, confidence, title_by) values
     ('k-day', 'promise', 'Pick up the kiln shelves', null, '2026-11-27', now(), 'heard', 'you')`
  );
  const now = new Date(2026, 10, 24, 15);
  const chat = (await keepersContext(await openGate('chat'), true, now)).rows
    .map((r) => r.text)
    .join('\n');
  assert.match(chat, /^You said you would: Pick up the kiln shelves, Fri 27 Nov \(/m);
  // The user's own title leaves my_list fenced as theirs, so its words are read from the block.
  const entry = (await myList(now)).value.you_are_on_it.find(
    (e) => typeof e.what !== 'string' && e.what.text === 'Pick up the kiln shelves'
  );
  assert.equal(entry?.due, '2026-11-27');
  assert.equal(entry?.when, 'Fri 27 Nov');
});

test('an item noted at 00:30 says it was noted on that calendar date, west of Greenwich too', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const zone = process.env.TZ;
  // New York: 00:30 on Thursday is 05:30 in Greenwich, already Thursday there.
  process.env.TZ = 'America/New_York';
  try {
    const db = (await memory()).db;
    await db.query(`delete from keepers`);
    await db.query(
      `insert into keepers (id, kind, title, found, confidence, title_by) values
       ('k-late', 'promise', 'Glaze the bowls', $1, 'heard', 'you')`,
      [new Date(2026, 10, 26, 0, 30).toISOString()]
    );
    const chat = (
      await keepersContext(await openGate('chat'), true, new Date(2026, 10, 26, 10))
    ).rows
      .map((r) => r.text)
      .join('\n');
    assert.match(chat, /Glaze the bowls \(Uuli; [^;]+; noted 2026-11-26\)/);
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

test("a day's moments run from 4 AM to 4 AM the next morning, its hours in time order past midnight", async () => {
  const { memory } = await import('@uuli/memory');
  const { dayContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const db = (await memory()).db;
  await db.query(`delete from moments`);
  // Thursday 26 November's user day, read at 00:45 on Friday: the visits at 03:30 Thursday and
  // 04:10 Friday are the days either side of it.
  const visits: [string, Date][] = [
    ['Kiln before dawn', new Date(2026, 10, 26, 3, 30)],
    ['Glaze notes', new Date(2026, 10, 26, 23, 10)],
    ['Clay order', new Date(2026, 10, 27, 0, 20)],
    ['Last firing', new Date(2026, 10, 27, 3, 50)],
    ['Kiln next morning', new Date(2026, 10, 27, 4, 10)]
  ];
  for (const [title, at] of visits)
    await db.query(
      `insert into moments (id, at, source, kind, title, detail) values ($1, $2, 'browser', 'visit', $1, 'pottery.example')`,
      [title, at.toISOString()]
    );
  const block = await dayContext(
    await openGate('chat'),
    { day: '2026-11-26' },
    true,
    new Date(2026, 10, 27, 0, 45)
  );
  assert.deepEqual(
    block.hours.map((h) => h.text),
    [
      '23:00 pages: Glaze notes [pottery.example]',
      '00:00 pages: Clay order [pottery.example]',
      '03:00 pages: Last firing [pottery.example]'
    ]
  );
});

test("a day's conversation keeps every last line apart for the fence, the user's own as theirs, a forward too", async () => {
  // Whose a line is comes from the store's from_me, never from its words
  // (docs/decisions/2026-12-09_everything-found-is-fenced-and-names-match-as-written.md).
  const { memory } = await import('@uuli/memory');
  const { dayContext, SLOT, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await memory();
  await mem.db.query(`delete from moments`);
  const at = (minute: number) => new Date(2026, 10, 26, 10, minute).toISOString();
  for (const [id, minute, conversation, who, fromMe, title, detail] of [
    ['day-tobi', 5, 'c-tobi', 'Tobi', false, 'Tobi', 'Can you bring the boathouse key?'],
    ['day-ines', 10, 'c-ines', null, true, 'Ines', "I'll bring the folding chairs"],
    // Forwarded from the user's account: theirs by the store, fenced like every line.
    ['day-ola', 15, 'c-ola', null, true, 'Ola', 'Hi Jodie, could you feed the cat tonight?']
  ] as const)
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
       values ($1, $2, 'messages', 'Messages', 'message', $3, $4, $5, $6, $7)`,
      [id, at(minute), title, detail, who, conversation, fromMe]
    );
  const read = async (withText: boolean) =>
    (
      await dayContext(
        await openGate('chat'),
        { day: '2026-11-26' },
        withText,
        new Date(2026, 10, 26, 22)
      )
    ).hours;
  try {
    const [hour] = await read(true);
    // Each last line leaves the hour for the fence, a slot where its quote stood.
    for (const who of ['Tobi', 'Ines', 'Ola'])
      assert.ok(hour.text.includes(`1 message (${who}, Messages): ${SLOT}`), hour.text);
    assert.doesNotMatch(hour.text, /boathouse|folding chairs|feed the cat/);
    assert.deepEqual(hour.theirs, [
      { who: 'Tobi', words: 'Can you bring the boathouse key?', quoted: true },
      { who: null, words: "I'll bring the folding chairs", quoted: true, yours: true },
      { who: null, words: 'Hi Jodie, could you feed the cat tonight?', quoted: true, yours: true }
    ]);
    assert.match(
      withTheirWords(hour),
      /1 message \(Tobi, Messages\): "Can you bring the boathouse key\?" \| /
    );
    // With the AI's tools on, no one's words go, the user's own included, as before.
    const [tools] = await read(false);
    assert.doesNotMatch(tools.text, /folding chairs|boathouse|feed the cat/);
    assert.ok(!tools.text.includes(SLOT), 'a line with no words fenced has no slot');
    assert.deepEqual(tools.theirs, []);
  } finally {
    await mem.db.query(`delete from moments`);
  }
});

test("an hour naming two people's conversations puts each one's label where their own words stood", async () => {
  const { memory } = await import('@uuli/memory');
  const { dayContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { HEADINGS, recallParts } = await import('../src/lib/server/recall/prompt.ts');
  const mem = await memory();
  await mem.db.query(`delete from moments`);
  const at = (minute: number) => new Date(2026, 10, 26, 10, minute).toISOString();
  for (const [id, minute, who, detail] of [
    ['two-tobi', 5, 'Tobi', 'Can you bring the boathouse key?'],
    ['two-pia', 10, 'Pia', 'Is the ferry at noon?']
  ] as const)
    await mem.db.query(
      `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me)
       values ($1, $2, 'messages', 'Messages', 'message', $3, $4, $3, $5, false)`,
      [id, at(minute), who, detail, `c-${who}`]
    );
  try {
    const gate = await openGate('chat');
    const [hour] = (await dayContext(gate, { day: '2026-11-26' }, true, new Date(2026, 10, 26, 22)))
      .hours;
    const parts = recallParts({
      evidence: [{ text: hour.text, cite: 'day', n: 1, theirs: hour.theirs }],
      omitted: [],
      gaps: []
    });
    assert.deepEqual(parts, [
      {
        heading: HEADINGS.day,
        lines: [
          '10:00 1 message (Tobi, Messages): (their words: A) | 1 message (Pia, Messages): (their words: B)'
        ]
      },
      { theirs: '[A] Can you bring the boathouse key?', who: 'Tobi' },
      { theirs: '[B] Is the ferry at noon?', who: 'Pia' }
    ]);
  } finally {
    await mem.db.query(`delete from moments`);
  }
});

test('each list item row carries its item id, so a note can close the one it finished', async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  await db.query(
    `insert into keepers (id, kind, title, found, confidence) values
     ('k-id-1', 'ask', 'Water the plot', now(), 'heard')`
  );
  const { rows } = await keepersContext(await openGate('chat'), true, new Date());
  assert.deepEqual(
    rows.filter((r) => r.under).map((r) => r.id),
    ['k-id-1']
  );
  assert.ok(
    rows.filter((r) => !r.under).every((r) => r.id === undefined),
    'a heading has no id'
  );
  await db.query(`delete from keepers`);
});

test("a chat app's window title is someone else's words: fenced where the exit fences, out where it does not", async () => {
  const { memory } = await import('@uuli/memory');
  const { dayContext, SLOT, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await memory();
  await mem.db.query(`delete from moments`);
  const at = new Date(2026, 10, 26, 10, 5).toISOString();
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, minutes) values
     ('win-slack', $1, 'focus', 'Slack', 'focus', 'Slack', 'Pia: the glaze order is late', 20),
     ('win-code', $1, 'focus', 'Code', 'focus', 'Code', 'kiln.ts', 10)`,
    [at]
  );
  const read = async (exit: 'chat' | 'mcp:who_am_i') =>
    (
      await dayContext(
        await openGate(exit),
        { day: '2026-11-26' },
        true,
        new Date(2026, 10, 26, 22)
      )
    ).hours[0];
  try {
    const chat = await read('chat');
    assert.ok(chat.text.includes(`Slack for 20 min (in front: ${SLOT})`), chat.text);
    assert.match(chat.text, /Code for 10 min \(in front: kiln\.ts\)/);
    assert.doesNotMatch(chat.text, /glaze/);
    assert.deepEqual(chat.theirs, [
      { who: null, words: 'Pia: the glaze order is late', quoted: false }
    ]);
    assert.match(withTheirWords(chat), /in front: Pia: the glaze order is late/);
    const mcp = await read('mcp:who_am_i');
    assert.match(mcp.text, /Slack for 20 min \|/);
    assert.doesNotMatch(mcp.text, /glaze/);
    assert.deepEqual(mcp.theirs, []);
  } finally {
    await mem.db.query(`delete from moments`);
  }
});

test('a day block says the whole day in one line, and a brief one leaves out window titles and words', async () => {
  const { memory } = await import('@uuli/memory');
  const { dayContext } = await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const mem = await memory();
  await mem.db.query(`delete from moments`);
  const at = (h: number, m = 0) => new Date(2026, 10, 26, h, m).toISOString();
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes) values
     ('sum-code', $1, 'focus', 'Code', 'focus', 'Code', 'kiln.ts', null, null, false, 75),
     ('sum-msg', $2, 'messages', 'Messages', 'message', 'Pia', 'Is the ferry at noon?', 'Pia', 'c-pia', false, null),
     ('sum-page', $3, 'browser', null, 'visit', 'Glaze notes', 'pottery.example', null, null, false, null)`,
    [at(9, 10), at(11, 30), at(17, 45)]
  );
  try {
    const gate = await openGate('chat');
    const full = await dayContext(gate, { day: '2026-11-26' }, true, new Date(2026, 10, 26, 22));
    assert.equal(
      full.summary,
      'From 09:10 to 17:45; most time in Code 1h 15m; 1 message in 1 conversation (0 sent by them); 1 page visited.'
    );
    assert.equal(full.moments, 3);
    assert.equal(full.events, 0);
    assert.match(full.hours[0].text, /in front: kiln\.ts/);
    const brief = await dayContext(
      gate,
      { day: '2026-11-26', detail: 'brief' },
      true,
      new Date(2026, 10, 26, 22)
    );
    assert.doesNotMatch(brief.hours.map((h) => h.text).join('\n'), /kiln\.ts|ferry/);
    assert.ok(brief.hours.every((h) => !h.theirs.length));
  } finally {
    await mem.db.query(`delete from moments`);
  }
});

test("a plan that may have changed carries the later line, fenced as its writer's, so a chat knows what changed", async () => {
  const { memory } = await import('@uuli/memory');
  const { keepersContext, SLOT, withTheirWords } =
    await import('../src/lib/server/watch/context.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { keep } = await import('../src/lib/server/watch/keepers.ts');
  const { lineAs } = await import('../src/lib/server/watch/extract.ts');
  const db = (await memory()).db;
  await db.query(`delete from keepers`);
  const now = new Date(2026, 10, 25, 14);
  const at = new Date(now.getTime() - 3_600_000).toISOString();
  const said = {
    id: 'imessage:ctx-fair',
    app: 'Messages',
    conversation: 'chat-Wren',
    conversationName: 'Wren Hale',
    group: false,
    at,
    fromMe: false,
    sender: 'Wren Hale',
    text: 'Could you help me run the pottery stall at the craft fair on Saturday at 10?'
  };
  await keep(db, lineAs(said, 'ask', 'someone asked'), undefined, now);
  // Marked as the watcher marks a plan its writer said moved (`noticeChanges`).
  const moved = await db.query(
    `update keepers set status = 'maybe-changed', history = history || $1::jsonb
     where conversation = 'chat-Wren' returning id`,
    [
      JSON.stringify([
        { at, change: 'Wren Hale may have changed it: "Fair moved to the church hall, same time"' }
      ])
    ]
  );
  assert.equal(moved.rows.length, 1);

  const chat = await keepersContext(await openGate('chat'), true, now);
  const row = chat.rows.find((r) => r.id === moved.rows[0].id);
  assert.ok(row, chat.rows.map((r) => r.text).join('\n'));
  assert.match(
    row.text,
    new RegExp(`may have changed; .*Since then, a later message said: ${SLOT}`)
  );
  assert.doesNotMatch(row.text, /church hall/, 'the words go apart from the line, for the fence');
  const change = row.theirs?.at(-1);
  assert.equal(change?.who, 'Wren Hale');
  assert.match(change?.words ?? '', /church hall/);
  assert.match(withTheirWords(row), /church hall/);
  // Without text, nobody's words go, and the line says nothing of a later one.
  const bare = await keepersContext(await openGate('chat'), false, now);
  const plain = bare.rows.find((r) => r.id === moved.rows[0].id);
  assert.ok(plain && !plain.text.includes('Since then') && !plain.theirs);
});
