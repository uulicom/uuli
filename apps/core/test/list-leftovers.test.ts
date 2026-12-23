// What eval 12 left on Your list (docs/decisions/2026-12-08_names-on-your-list-and-each-change-said.md,
// docs/decisions/2026-12-08_a-change-reaches-the-item-and-its-event.md):
// - the list says the names the user knows, never the "contact N" an AI heard;
// - a line in the Add box that says several things does each, and says what it did with each;
// - a calendar event a chat moves takes the list items about it along.
// A fake AI app answers; every person, errand, date and event is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { addDays, dayOf, type AccessChoice } from '@uuli/contract';
const { calendarDb } = await import('./calendar-db.ts');
import { byPlace } from './fake-embed.ts';
import { namesOff, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('list-leftovers', { tmp: true, closeMemory: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { sortLines } = await import('../src/lib/server/processors/commitments.ts');
const { nameLabelledTitles } = await import('../src/lib/server/watch/keepers.ts');
const { setAiSort } = await import('../src/lib/server/watch/sweep.ts');
const { addTyped } = await import('../src/lib/server/watch/path.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { takeBack } = await import('../src/lib/server/undo.ts');
const cal = await import('../src/lib/server/live/calendar.ts');
const linked = await import('../src/lib/server/truth/linked-event.ts');
const { calendarStore } = await import('../src/lib/server/live/calendar-store.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { openTurn } = await import('../src/lib/server/live/turn.ts');
type Keeper = import('../src/lib/server/watch/keepers.ts').Keeper;
type Msg = import('@uuli/funnel').Msg;
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
type FakeAnswer = import('./fake-cli.ts').FakeAnswer;

before(async () => (await import('@uuli/models')).useEmbedder(byPlace));
after(async () => (await import('@uuli/models')).useEmbedder(null));

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(dir, 'profile') };
mkdirSync(agent.profileDir, { recursive: true });
const ACCESS = {
  aiReadsText: true,
  sources: { calendar: true },
  folders: [],
  liveCalendar: true,
  liveReads: true,
  agent
} satisfies AccessChoice;
const CHAT = 'chat-canal';
const LINE = 'line-canal';

function install(answer: (run: CliRun) => FakeAnswer) {
  const fake = fakeCli(answer);
  useCliRunner(fake.runner);
  return fake;
}

/** A Monday morning, 7 Dec 2026, on this Mac's clock. */
const MON = new Date(2026, 11, 7, 9, 0);

async function rows(): Promise<Keeper[]> {
  return (await mem.db.query<Keeper>(`select * from keepers order by found, id`)).rows;
}
const rowOf = async (id: string) => (await rows()).find((k) => k.id === id)!;
const dayIn = (k: Keeper) =>
  k.due_day ? String(k.due_day).slice(0, 10) : k.due ? dayOf(new Date(k.due)) : null;

async function item(id: string, fields: Partial<Keeper> & { title: string }) {
  const k = {
    kind: 'ask',
    who: null,
    conversation: null,
    due: null,
    due_day: null,
    committed: false,
    title_by: 'them',
    sorter: 'rules',
    event_ref: null,
    ...fields
  };
  await mem.db.query(
    `insert into keepers (id, kind, title, who, conversation, app, due, due_day, committed, title_by,
       sorter, found, evidence, subject, event_ref)
     values ($1,$2,$3,$4,$5,'Messages',$6,$7::date,$8,$9,$10,$11,'["first"]'::jsonb,$12,$13)`,
    [
      id,
      k.kind,
      k.title,
      k.who,
      k.conversation,
      k.due,
      k.due_day,
      k.committed,
      k.title_by,
      k.sorter,
      new Date(MON.getTime() - 86_400_000).toISOString(),
      k.title.toLowerCase(),
      k.event_ref
    ]
  );
}

beforeEach(async () => {
  for (const t of ['keepers', 'claims', 'chat_messages', 'chats', 'calendar_ahead'])
    await mem.db.query(`delete from ${t}`).catch(() => undefined);
  await mem.setSetting('access', ACCESS);
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false });
  // Gary heard as "contact 2", Sheila as "contact 3", as an AI with names off hears them.
  await mem.setSetting('person-labels', { 'gary pocock': 2, 'sheila moss': 3 });
});

describe('names on the user’s own list', () => {
  test('a title the sorter wrote with "contact 2" is kept with the name the user knows', async (t) => {
    await namesOff(t);
    const line: Msg = {
      id: 'm-gary',
      app: 'WhatsApp',
      conversation: 'chat-gary',
      conversationName: 'Gary Pocock',
      group: false,
      at: new Date(MON.getTime() - 30 * 60_000).toISOString(),
      fromMe: false,
      sender: 'Gary Pocock',
      text: 'Can you bring the £12.50 for the pools on Sunday?'
    };
    const fake = install(() => ({
      value: {
        items: [
          {
            n: 0,
            keep: true,
            kind: 'ask',
            title: 'Bring contact 2 £12.50',
            due: null,
            when: null,
            item: null
          }
        ]
      }
    }));
    await sortLines([line], { agent, context: [line], now: MON });
    assert.equal(fake.runs.length, 1);
    assert.doesNotMatch(fake.runs[0].input, /Gary Pocock/, 'the AI still hears a label');
    const [k] = await rows();
    assert.equal(k.title, 'Bring Gary Pocock £12.50');
  });

  test('a title kept with a label before this is named on the next refresh; typed words stay', async () => {
    await item('k-parcel', { title: "Take in contact 3's parcel", title_by: 'ai' });
    await item('k-typed', { title: 'Ring contact 2 at the club', title_by: 'you' });
    await item('k-unknown', { title: 'Answer contact 9', title_by: 'ai' });
    await nameLabelledTitles(mem.db);
    assert.equal((await rowOf('k-parcel')).title, "Take in Sheila Moss's parcel");
    assert.equal((await rowOf('k-typed')).title, 'Ring contact 2 at the club');
    assert.equal(
      (await rowOf('k-unknown')).title,
      'Answer contact 9',
      'a number never given out stays'
    );
  });
});

describe('the Add box, one line that says several things', () => {
  /** The number the finder showed an item by, read from what it was sent. */
  const numberOf = (run: CliRun, title: string) => {
    const m = new RegExp(`#(\\d+) [^\\n]*${title}`).exec(run.input);
    assert.ok(m, `the finder was shown ${title}`);
    return Number(m[1]);
  };

  test('each part is done, the line says each, and one Undo takes all back', async () => {
    await setAiSort(true);
    await item('k-gary', {
      title: 'Pay Gary Pocock £12.50',
      who: 'Gary Pocock',
      due_day: '2026-12-05'
    });
    await item('k-tea', {
      kind: 'plan',
      title: 'Tea visit with the grandchildren',
      who: 'Karen Thwaite',
      due_day: '2026-12-21'
    });
    const typed =
      "Paid Gary his 12.50 at the canal yesterday. Brian asked me to bring the club scales back for Sunday's match. And Karen's tea is Saturday the 19th not the 21st.";
    const fake = install((run) => ({
      value: {
        items: [
          {
            n: 0,
            keep: true,
            kind: 'ask',
            title: 'Pay Gary Pocock £12.50',
            due: null,
            when: null,
            item: numberOf(run, 'with Gary Pocock'),
            status: 'done',
            part: 'Paid Gary his 12.50 at the canal yesterday.'
          },
          {
            n: 0,
            keep: true,
            kind: 'ask',
            title: 'Bring the club scales back',
            due: '2026-12-13',
            when: "Sunday's match",
            item: null,
            part: "Brian asked me to bring the club scales back for Sunday's match."
          },
          {
            n: 0,
            keep: true,
            kind: 'plan',
            title: 'Tea visit with the grandchildren',
            due: '2026-12-19',
            when: 'Saturday the 19th',
            item: numberOf(run, 'with Karen Thwaite'),
            part: "And Karen's tea is Saturday the 19th not the 21st."
          }
        ]
      }
    }));
    const r = await addTyped(typed, MON);
    assert.equal(fake.runs.length, 1, 'one call reads the whole line');
    assert.match(fake.runs[0].args.join(' '), /several things at once/);
    assert.ok(r.ok && r.parts);
    assert.equal(r.parts.length, 3);
    assert.ok(
      r.parts.every((p) => p.done),
      JSON.stringify(r.parts)
    );
    assert.match(r.changed ?? '', /Marked "Pay Gary Pocock £12.50" done\./);
    // A new part takes the AI's checked title (docs/decisions/2026-12-08_one-path-into-your-list.md).
    assert.match(r.changed ?? '', /Added "Bring the club scales back"/);
    assert.match(r.changed ?? '', /Changed "Tea visit with the grandchildren"/);

    assert.equal((await rowOf('k-gary')).status, 'done');
    assert.equal(dayIn(await rowOf('k-tea')), '2026-12-19');
    const added = (await rows()).filter((k) => !['k-gary', 'k-tea'].includes(k.id));
    assert.equal(added.length, 1);
    assert.equal(added[0].title, 'Bring the club scales back');
    assert.equal(dayIn(added[0]), '2026-12-13');

    assert.ok(r.undo);
    assert.equal(await takeBack(mem.db, r.undo!), true);
    const back = await rows();
    assert.deepEqual(back.map((k) => k.id).sort(), ['k-gary', 'k-tea']);
    assert.equal((await rowOf('k-gary')).status, 'open');
    assert.equal(dayIn(await rowOf('k-tea')), '2026-12-21');
  });

  test('a change that changes nothing is said, never added as a new item', async () => {
    await setAiSort(true);
    await item('k-gary', {
      title: 'Pay Gary Pocock £12.50',
      who: 'Gary Pocock',
      due_day: '2026-12-05'
    });
    install((run) => ({
      value: {
        items: [
          {
            n: 0,
            keep: true,
            kind: 'ask',
            title: 'Pay Gary Pocock £12.50',
            due: null,
            when: null,
            item: numberOf(run, 'with Gary Pocock'),
            part: 'Gary is fine.'
          },
          {
            n: 0,
            keep: true,
            kind: 'promise',
            title: 'Buy maggots',
            due: null,
            when: null,
            item: null,
            part: 'Buy maggots.'
          }
        ]
      }
    }));
    const r = await addTyped('Gary is fine. Buy maggots.', MON);
    assert.ok(r.ok && r.parts, JSON.stringify(r));
    assert.equal(r.parts[0].done, false);
    assert.match(
      r.changed ?? '',
      /Nothing changed on "Pay Gary Pocock £12.50" from "Gary is fine\."/
    );
    assert.match(r.changed ?? '', /Added "Buy maggots"\./);
    assert.doesNotMatch(r.changed ?? '', /\."\./, 'a quoted sentence takes no second full stop');
    assert.deepEqual((await rows()).map((k) => k.title).sort(), [
      'Buy maggots',
      'Pay Gary Pocock £12.50'
    ]);
  });

  test('parts the line does not hold word for word make it one thing, as before', async () => {
    await setAiSort(true);
    await item('k-gary', { title: 'Pay Gary Pocock £12.50', who: 'Gary Pocock' });
    install(() => ({
      value: {
        items: [
          {
            n: 0,
            keep: true,
            kind: 'promise',
            title: 'Ring the vet',
            due: null,
            when: null,
            item: null,
            part: 'ring the vet'
          },
          {
            n: 0,
            keep: true,
            kind: 'promise',
            title: 'Buy bait',
            due: null,
            when: null,
            item: null,
            part: 'buy some bait'
          }
        ]
      }
    }));
    const r = await addTyped('Ring the vet and get bait', MON);
    assert.ok(r.ok);
    assert.equal(r.parts, undefined);
    assert.deepEqual((await rows()).map((k) => k.title).sort(), [
      'Pay Gary Pocock £12.50',
      'Ring the vet and get bait'
    ]);
  });

  test('with no AI, the line is one new item as typed, and no listed item changes', async () => {
    await mem.setSetting('access', { ...ACCESS, agent: undefined } as AccessChoice);
    const tomorrow = dayOf(new Date(Date.now() + 86_400_000));
    await item('k-ferrule', {
      title: 'Finish ferrule #57 for Casey',
      who: 'Casey',
      committed: true,
      due_day: tomorrow
    });
    const typed = 'Casey says ferrule #57 is now Monday. Buy oat milk.';
    const r = await addTyped(typed, new Date());
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.parts, undefined);
    const all = await rows();
    assert.equal(all.length, 2);
    assert.ok(all.some((k) => k.title === typed));
    assert.equal(dayIn(all.find((k) => k.id === 'k-ferrule')!), tomorrow);
  });
});

describe('a calendar event a chat moves takes its items along', () => {
  /** A Saturday at least four days ahead, at `hour`. */
  function saturday(hour: number): Date {
    const d = new Date();
    d.setHours(hour, 0, 0, 0);
    d.setDate(d.getDate() + 4);
    while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
    return d;
  }
  const VISIT = saturday(15);

  async function visitOnCalendar(): Promise<string> {
    calendarDb(home, [{ title: 'Host family tea visit', at: VISIT }]);
    await cal.readCalendarAgain(calendarStore());
    const r = await mem.db.query<{ id: string }>(`select id from calendar_ahead where title = $1`, [
      'Host family tea visit'
    ]);
    assert.ok(r.rows[0]);
    return r.rows[0].id;
  }

  async function call(token: string, name: string, args: Record<string, unknown>) {
    const res = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
    );
    const body = (await res.json()) as { result?: { content: { text: string }[] } };
    assert.ok(body.result, `${name} answered`);
    return body.result.content.map((c) => c.text).join('\n');
  }

  test('a linked item moves with it, with a card; an item on its old day that may be it is named', async () => {
    await mem.db.query(`insert into chats (id, title) values ($1, 'Tea')`, [CHAT]);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
      [LINE, CHAT]
    );
    const occurrence = await visitOnCalendar();
    await item('k-visit', {
      kind: 'plan',
      title: 'Host family tea visit',
      due: VISIT.toISOString(),
      event_ref: linked.eventRefOf(occurrence)
    });
    await item('k-cake', {
      kind: 'promise',
      title: 'Get a cake for the tea visit',
      due_day: dayOf(VISIT)
    });
    await item('k-other', {
      kind: 'promise',
      title: 'Get a cake for the tea visit',
      due_day: addDays(dayOf(VISIT), 3)
    });
    const said = 'Move the tea visit on my calendar back a week, same time.';
    const turn = openTurn({
      agent: ACCESS.agent,
      access: ACCESS,
      firstLine: 1,
      now: new Date(),
      chat: CHAT,
      question: said,
      list: { chat: CHAT, line: LINE, own: ownWords(said), done: [] }
    })!;
    const later = new Date(VISIT.getTime() + 7 * 86_400_000);
    const text = await call(turn.token, 'move_event', {
      id: occurrence,
      start: `${dayOf(later)}T15:00`,
      because: said
    });
    assert.match(text, /k-visit.*moved with the event/);
    assert.match(text, /k-cake/);
    assert.doesNotMatch(text, /k-other/, 'an item on another day is not named');
    const visit = await rowOf('k-visit');
    assert.equal(new Date(visit.due!).getTime(), later.getTime());
    assert.equal(dayIn(await rowOf('k-cake')), dayOf(VISIT), 'an unlinked item waits for the AI');
    const noted = (
      await mem.db.query<{ noted: { tool: string }[] }>(
        `select noted from chat_messages where id = $1`,
        [LINE]
      )
    ).rows[0].noted;
    assert.deepEqual(noted.map((n) => n.tool).sort(), ['change_item', 'move_event']);
  });
});
