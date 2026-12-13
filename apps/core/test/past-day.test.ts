// A day gone by, asked for by its date: the chat's AI calls read_day with ISO days, and the day
// comes back hour by hour with its app time and calendar; a day Uuli did not note says why. No
// word of a question is read to pick the day. Every name is made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { dayOf, type AccessChoice } from '@uuli/contract';
// The file installs a CLI runner, so Codex's system files are pointed away first.
import './no-codex-system-files.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-past-day-'));
const savedEnv = { HOME: process.env.HOME, UULI_HOME: process.env.UULI_HOME };
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
mkdirSync(process.env.HOME, { recursive: true });
process.env.UULI_SCAN_HOME = process.env.HOME;
process.env.UULI_NO_WATCH = '1';
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
useEmbedder(async (texts) =>
  texts.map((_, i) => Array.from({ length: 384 }, (_, d) => (d === i % 384 ? 1 : 0)))
);
const { readDays } = await import('../src/lib/server/live/read-day-tool.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { DAY_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(root, 'login') };
mkdirSync(agent.profileDir, { recursive: true });

// Saturday 5 December 2026, 9:30 am, local time. Uuli started noting on Friday 20 November.
const SATURDAY = new Date(2026, 11, 5, 9, 30);
const local = (d: number, h = 0, m = 0, month = 11) => new Date(2026, month, d, h, m);
const STARTED = local(20, 8, 0, 10);

let n = 0;
async function moment(
  at: Date,
  kind: string,
  title: string,
  more: {
    app?: string;
    detail?: string;
    who?: string;
    minutes?: number;
    conversation?: string;
  } = {}
): Promise<void> {
  await mem.db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes)
     values ($1, $2, 'test', $3, $4, $5, $6, $7, $8, false, $9)`,
    [
      `m:${++n}`,
      at.toISOString(),
      more.app ?? null,
      kind,
      title,
      more.detail ?? null,
      more.who ?? null,
      more.conversation ?? null,
      more.minutes ?? null
    ]
  );
}

/** Friday 4 December: a morning on the kiln schedule, a call, an afternoon of pages. */
async function friday(): Promise<void> {
  await moment(local(4, 9, 5), 'focus', 'Pages', {
    app: 'Pages',
    detail: 'Kiln firing schedule',
    minutes: 50
  });
  await moment(local(4, 10, 15), 'agent', 'Claude Code', { detail: 'glaze-notes' });
  await moment(local(4, 11, 0), 'event', 'Call with the clay supplier');
  await moment(local(4, 14, 20), 'visit', 'Cone 6 glaze recipes', { detail: 'example.org' });
  await moment(local(4, 16, 40), 'message', 'Wren Hollis', {
    app: 'Messages',
    detail: 'Can you bring the wax resist on Monday?',
    who: 'Wren Hollis',
    conversation: 'chat-wren'
  });
}

beforeEach(async () => {
  useCliRunner(null);
  await mem.db.query('delete from moments');
  await mem.db.query('delete from passages');
  await mem.db.query('delete from keepers');
  await mem.db.query('delete from egress');
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: null,
    aiSort: false,
    started: STARTED.toISOString()
  });
});

/** What read_day gives for typed days, through the chat's policy. */
const read = async (args: Parameters<typeof readDays>[0], now = SATURDAY) =>
  readDays(args, await openGate('chat'), now);
const texts = (r: Awaited<ReturnType<typeof read>>) => r.lines.map((l) => l.text);

test('read_day for Friday 4 December loads that day, its app time and its calendar', async () => {
  await friday();
  await mem.upsertPassages([
    {
      id: 'cal:supplier',
      source: 'calendar',
      kind: 'event',
      item: 'calendar:supplier',
      title: 'Calendar',
      text: 'Studio open evening',
      at: local(4, 18, 0).toISOString()
    }
  ]);
  const r = await read({ from: '2026-12-04' });
  const day = r.lines.filter((l) => l.cite === 'day');
  assert.match(day[0].text, /^Their day, Friday, December 4 \(yesterday\), as Uuli noted it/);
  assert.match(day[1].text, /^The whole day: From 09:05 to 16:40; most time in Pages 50m/);
  const all = day.map((l) => l.text).join('\n');
  for (const want of [
    'Kiln firing schedule',
    'AI coding sessions in glaze-notes',
    'Cone 6 glaze recipes',
    'Wren Hollis'
  ])
    assert.ok(all.includes(want), want);
  // A chat carries no calendar titles, from the day's moments or the calendar's passages.
  assert.ok(!all.includes('Call with the clay supplier'));
  assert.ok(!all.includes('Studio open evening'));
  assert.ok(r.lines.some((l) => l.cite === 'apps' && l.text.includes('Pages')));
  assert.deepEqual(r.notes, []);
});

test('read_day refuses a day ahead, more than a week and hours across days, in its own words', async () => {
  for (const args of [
    { from: '2026-12-06' },
    { from: '2026-11-20', to: '2026-12-04' },
    { from: '2026-12-02', to: '2026-12-03', from_hour: 12, to_hour: 17 },
    { from: '2026-12-04', to: '2026-12-02' }
  ]) {
    const r = await read(args);
    assert.deepEqual(r.lines, [], JSON.stringify(args));
    assert.equal(r.notes.length, 1, JSON.stringify(args));
  }
});

test('a span gives a line for each day, then their hours in brief', async () => {
  await moment(local(30, 9, 0, 10), 'visit', 'Monday throwing practice', { detail: 'example.org' });
  await moment(local(2, 13, 0), 'visit', 'Wednesday trimming', { detail: 'example.org' });
  const day = texts(await read({ from: '2026-11-30', to: '2026-12-02' }));
  assert.match(day[0], /^Their days, 30 Nov to 2 Dec/);
  assert.match(day[1], /^30 Nov: From 09:00/);
  assert.match(day[2], /^1 Dec: Uuli noted nothing this day: it was closed, turned off/);
  assert.match(day[3], /^2 Dec: From 13:00/);
  assert.ok(day.some((t) => t.startsWith('30 Nov, 09:00')));
});

test('a part of one day gives only the hours of that part', async () => {
  await friday();
  const r = await read({ from: '2026-12-04', from_hour: 12, to_hour: 17 });
  const all = texts(r).join('\n');
  assert.ok(all.includes('Cone 6 glaze recipes'), all);
  assert.ok(!all.includes('Kiln firing schedule'), all);
});

test('a busy day fits its budget with every hour', async () => {
  for (let h = 6; h < 23; h++)
    for (let i = 0; i < 6; i++)
      await moment(local(4, h, i * 9), 'focus', 'Pages', {
        app: `App ${i}`,
        detail: `A long window title about glaze chemistry number ${h}-${i} `.repeat(6),
        minutes: 8
      });
  const r = await read({ from: '2026-12-04' });
  const day = r.lines.filter((l) => l.cite === 'day' || l.cite === 'apps');
  assert.ok(day.reduce((s, l) => s + l.text.length, 0) <= DAY_BUDGET.chat);
  const hours = day.filter((l) => /^\d\d:00 /.test(l.text));
  assert.equal(hours.length, 17, 'every hour from 06:00 to 22:00');
});

test('a day before Uuli started says so, with its calendar and what Uuli keeps from that date', async () => {
  await mem.upsertPassages([
    {
      id: 'msg:nov10',
      source: 'messages',
      kind: 'message',
      item: 'messages:nov10',
      title: 'Messages, with Wren Hollis',
      text: 'The bisque came out of the kiln without a crack',
      at: local(10, 19, 0, 10).toISOString(),
      from_me: false,
      who: 'Wren Hollis',
      conversation: 'chat-wren',
      app: 'Messages'
    },
    {
      id: 'cal:nov10',
      source: 'calendar',
      kind: 'event',
      item: 'calendar:nov10',
      title: 'Calendar',
      text: 'Glaze workshop',
      at: local(10, 18, 0, 10).toISOString()
    }
  ]);
  const r = await read({ from: '2026-11-10' });
  const lines = texts(r);
  assert.ok(
    lines.some((t) =>
      /^Their day, Tuesday, November 10: Uuli started noting the day on 20 Nov/.test(t)
    ),
    lines.join('\n')
  );
  assert.ok(lines.some((t) => t.includes('never that it knows nothing')));
  // The day's calendar, its title fenced as someone else's words.
  const glaze = r.lines.find((l) => l.text.startsWith('Calendar, 18:00: '));
  assert.deepEqual(
    glaze?.theirs?.map((t) => [t.words, t.invite]),
    [['Glaze workshop', undefined]]
  );
  assert.ok(!glaze?.text.includes('Glaze'));
  assert.ok(
    lines.some((t) => t.startsWith('What Uuli keeps word for word from that day: 1 message'))
  );
  const said = r.lines.find((l) => l.cite === 'passage:msg:nov10');
  assert.ok(said?.passage && !said.passage.mine, 'their words, for the gate to fence');
});

test('a week Uuli did not note still carries what was read then, nearest what the AI looks for', async () => {
  // Monday 23 to Sunday 29 November: Uuli was not noting. Twenty of the user's own messages that
  // week, which come first by kind, and one page read on the Thursday.
  const passage = (id: string, kind: string, text: string, at: Date, mine = false) => ({
    id,
    source: kind === 'message' ? 'messages' : 'browser',
    kind,
    item: `item:${id}`,
    title: text,
    text,
    at: at.toISOString(),
    ...(kind === 'message'
      ? { from_me: mine, who: null, conversation: 'chat-wren', app: 'Messages' }
      : {})
  });
  await mem.upsertPassages([
    ...Array.from({ length: 20 }, (_, i) =>
      passage(
        `msg:chatter${i}`,
        'message',
        `See you at the studio, round ${i}`,
        local(23 + (i % 7), 12, i, 10),
        true
      )
    ),
    passage(
      'page:slip',
      'page',
      'Mixing a casting slip that never cracks (potterynotes)',
      local(26, 21, 0, 10)
    )
  ]);
  // The fake embedder reads a lone text as the first axis: the page sits on it, the messages on
  // another.
  const axis = (d: number) =>
    JSON.stringify(Array.from({ length: 384 }, (_, i) => (i === d ? 1 : 0)));
  await mem.db.query(`update passages set embedding = $1::vector where kind = 'page'`, [axis(0)]);
  await mem.db.query(`update passages set embedding = $1::vector where kind = 'message'`, [
    axis(7)
  ]);
  const r = await read({ from: '2026-11-23', to: '2026-11-29', about: 'clay slip' });
  const lines = texts(r);
  assert.ok(
    lines.some((t) => /^Their days, 23 Nov to 29 Nov/.test(t)),
    lines.join('\n')
  );
  assert.ok(
    lines.some((t) =>
      t.startsWith('What Uuli keeps word for word from 23 Nov to 29 Nov: 20 messages, 1 page')
    ),
    lines.join('\n')
  );
  assert.ok(
    r.lines.some((l) => l.cite === 'passage:page:slip'),
    lines.join('\n')
  );
});

test('with noting off, today with nothing says it is off rather than knowing nothing', async () => {
  await mem.setSetting('watch', {
    on: false,
    pausedUntil: null,
    aiSort: false,
    started: STARTED.toISOString()
  });
  const r = await read({ from: dayOf(SATURDAY) });
  assert.ok(
    texts(r).some((t) => t.includes('Uuli noted nothing today: noting the day is turned off'))
  );
});

test('a past day carries other people’s words apart from the line, for the gate to fence', async () => {
  await friday();
  const r = await read({ from: '2026-12-04' });
  const line = r.lines.find((l) => l.theirs?.some((t) => t.words.includes('wax resist')));
  assert.ok(line && !line.text.includes('wax resist'));
});
