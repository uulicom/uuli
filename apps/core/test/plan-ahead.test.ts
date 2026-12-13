// A plan holds everything Uuli has for the time asked about: every time the question names is
// one window, a follow-up keeps the window the line before asked for, what was agreed for earlier
// today and what the user answered go with the item, and two timed things that overlap are said
// as a clash, here and on Home. Every name is made up.
import assert from 'node:assert/strict';
import { calendarFromNodes, seedBeliefs, type SeedLine } from './claims-seed.ts';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';

const root = mkdtempSync(join(tmpdir(), 'uuli-plan-ahead-'));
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
const { useEmbedder, useQuestionReader } = await import('@uuli/models');
useEmbedder(async (texts) =>
  texts.map((_, i) => Array.from({ length: 384 }, (_, d) => (d === i % 384 ? 1 : 0)))
);
const { aheadFrom, aheadLines, mergeAhead } = await import('../src/lib/server/recall/ahead.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { LATEST_WORD_RULE, LIMITS_RULE, PLAN_RULE } =
  await import('../src/lib/server/answer-rules.ts');
const { attends, comingClashes, findClashes } = await import('../src/lib/server/clashes.ts');

const mem = await memory();
const { apply } = await import('../src/lib/server/truth/apply.ts');
const agent = { cli: 'claude' as const, profileDir: join(root, 'login') };
mkdirSync(agent.profileDir, { recursive: true });

beforeEach(async () => {
  useQuestionReader(null);
  await mem.db.query('delete from keepers');
  await mem.db.query('delete from passages');
  await mem.db.query(`delete from nodes where source = 'calendar'`);
  await mem.db.query(`delete from calendar_ahead`);
  await mem.db.query(`delete from claims`);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
});

// Thursday 3 December 2026, 2 pm, local time.
const local = (d: number, h = 0, m = 0) => new Date(2026, 11, d, h, m);
const THURSDAY = local(3, 14);

/** Calendar items as the scanner makes them, the user's own. */
async function events(rows: { id: string; label: string; at: Date }[]): Promise<void> {
  await mem.upsertNodes(
    rows.map((r) => ({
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
  // The calendar ahead holds the same occurrences, read from the start of the month.
  await calendarFromNodes(local(1));
}

/** One list item, with its evidence ids. */
async function keeper(k: {
  id: string;
  kind: string;
  title: string;
  who: string;
  due: Date;
  evidence: string[];
  committed?: boolean;
}): Promise<void> {
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due, status, evidence, found,
       committed, title_by)
     values ($1, $2, $3, $4, 'Messages', $4, $5, 'open', $6, $7, $8, 'them')`,
    [
      k.id,
      k.kind,
      k.title,
      k.who,
      k.due.toISOString(),
      JSON.stringify(k.evidence),
      local(1, 9).toISOString(),
      k.committed === true
    ]
  );
}

/** A message, the user's own when `mine`. */
async function message(id: string, text: string, at: Date, mine: boolean, who = 'Wren Hale') {
  await mem.upsertPassages([
    {
      id: `msg:${id}`,
      source: 'messages',
      kind: 'message',
      item: `messages:${id}`,
      title: `Messages, with ${who}`,
      text,
      at: at.toISOString(),
      from_me: mine,
      who: mine ? null : who,
      conversation: who,
      app: 'Messages'
    }
  ]);
}

test('every time a question names is one window, so "tonight" never shrinks "the rest of my week"', () => {
  const week = aheadFrom(
    "It's Thursday afternoon. Can you help me plan the rest of my week, through Sunday? I have futsal tonight.",
    THURSDAY
  );
  assert.deepEqual(
    [week?.from, week?.to, week?.label],
    [THURSDAY, local(7), 'the rest of this week']
  );
  const kids = aheadFrom(
    "What have I got on for the rest of this week? Kids are at Pat's tomorrow night.",
    THURSDAY
  );
  assert.deepEqual(kids?.to, local(7));
  // A move names the day it leaves and the day it goes to: both, and the days between.
  const moved = aheadFrom(
    "I'm not climbing Saturday any more, I'm moving it to Tuesday at 7. Before or after the physio?",
    THURSDAY
  );
  assert.deepEqual([moved?.from, moved?.to], [local(5), local(9)]);
  assert.equal(moved?.label, 'the days asked about');
  assert.equal(mergeAhead([undefined, undefined]), undefined);
  assert.deepEqual(aheadFrom('what is on tomorrow?', THURSDAY)?.from, local(4));
});

test('a weekend asked about midweek starts on Saturday, and the window line names today', async () => {
  // Monday 7 December, 8 pm.
  const monday = local(7, 20);
  const w = aheadFrom('what do I get up to at the weekend?', monday);
  assert.deepEqual([w?.from, w?.to], [local(12), local(14)]);
  const friday = aheadFrom('anything this weekend?', local(4, 14));
  assert.deepEqual(friday?.from, local(4, 17));
  const r = await recall(
    { question: 'what is on this weekend?', purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat'), now: monday }
  );
  assert.match(
    r.evidence.find((e) => e.cite === 'ahead')?.text ?? '',
    /^Today is Mon 7 Dec.*\. The time asked about: this weekend, Sat 12 Dec/
  );
});

test('a plan for the week keeps what was agreed for earlier today and what they answered, and says a clash first', async () => {
  await keeper({
    id: 'k:lunch',
    kind: 'plan',
    title: 'Lunch Thursday? Same place?',
    who: 'Wren Hale',
    due: local(3, 12, 30),
    evidence: ['imessage:1', 'imessage:2']
  });
  await message('imessage:1', 'Lunch Thursday? Same place?', local(1, 12), false);
  await message('imessage:2', 'yes!! 12:30 at the corner cafe', local(1, 12, 5), true);
  await keeper({
    id: 'k:shift',
    kind: 'ask',
    title: 'Could you cover Saturday morning 9 till 1?',
    who: 'Ash Ford',
    due: local(5, 9),
    evidence: ['imessage:3'],
    committed: true
  });
  await mem.db.query(`update keepers set reply = $1 where id = 'k:shift'`, [
    'I can do 9 till 12, I have a party at 1'
  ]);
  await events([
    { id: 'cal-nurse', label: 'Nurse review', at: local(4, 10) },
    { id: 'cal-coffee', label: 'Coffee with Rowan', at: local(4, 10) }
  ]);
  const lines = await aheadLines(aheadFrom('help me plan the rest of my week', THURSDAY)!, {
    now: THURSDAY,
    gate: await openGate('chat'),
    theirWords: true
  });
  const whole = lines.map((l) => l.whole);
  assert.match(
    whole[0],
    /^Clash, Fri 4 Dec, 10 AM: (Nurse review|Coffee with Rowan) at 10 AM and (Nurse review|Coffee with Rowan) at 10 AM overlap$/
  );
  const lunch = whole.find((l) => l.includes('Lunch Thursday'));
  assert.match(lunch ?? '', /12:30 PM \(earlier today, already past\)/);
  assert.match(lunch ?? '', /they answered: "yes!! 12:30 at the corner cafe"/);
  const shift = whole.find((l) => l.includes('9 till 1'));
  assert.match(shift ?? '', /^They said they would \(Ash Ford asked\)/);
  assert.match(shift ?? '', /they answered: "I can do 9 till 12, I have a party at 1"/);
  // Another person's words stay apart for the fence in what is sent.
  const sent = lines.find((l) => l.whole === lunch);
  assert.ok(sent && !sent.text.includes('Lunch Thursday'));
});

test('a follow-up that names a day keeps the week the line before asked for', async () => {
  await events([
    { id: 'cal-shift', label: 'Bike shop shift', at: local(10, 9) },
    { id: 'cal-doctor', label: "Doctor's appointment", at: local(11, 9) },
    { id: 'cal-call', label: 'Sponsor call', at: local(13, 14) }
  ]);
  const TUESDAY = local(8, 22);
  const r = await recall(
    {
      question: 'I finish the Brompton on Thursday, can you fix that?',
      purpose: 'chat',
      budget: 4000
    },
    {
      gate: await openGate('chat'),
      now: TUESDAY,
      earlier: ['Lay out my week for me, Wednesday to Sunday.']
    }
  );
  const ahead = r.evidence.filter((e) => e.cite.startsWith('ahead'));
  assert.ok(
    ahead.some((e) => e.text.includes("Doctor's appointment")),
    ahead.map((e) => e.text).join('\n')
  );
});

test('a correction that names no time, or only a day gone by, keeps every event of the week asked for', async () => {
  await events([
    { id: 'cal-tea', label: 'Grandkids for tea', at: local(12, 16) },
    { id: 'cal-match', label: 'Canal match', at: local(13, 8) }
  ]);
  const MONDAY = local(7, 9);
  const earlier = ['What have I got on this week, Monday to Sunday?'];
  for (const question of [
    'The draw at 8 was for last Sunday, not this one. Tidy it up.',
    'A few of those are wrong. Tidy it up.'
  ]) {
    const r = await recall(
      { question, purpose: 'chat', budget: 4000 },
      { gate: await openGate('chat'), now: MONDAY, earlier }
    );
    const ahead = r.evidence.filter((e) => e.cite.startsWith('ahead'));
    const said = ahead.map((e) => e.text).join('\n');
    assert.match(said, /Grandkids for tea/, question);
    assert.match(said, /Canal match/, question);
    // The window line says where the calendar read stops, so no day past it is called clear.
    assert.match(said, /it stops at Sun 13 Dec, 11:59 PM: never say a day outside it is clear/);
  }
});

test('a told line that names a time goes early, so the told budget never drops a move or kept time', async () => {
  const told = (id: string, statement: string): SeedLine => ({
    id,
    statement,
    yourWords: statement,
    about: [],
    kind: 'fact',
    confidence: 'high',
    status: 'confirmed',
    evidence: [],
    since: '2026-11-01T00:00:00.000Z',
    lastConfirmed: '2026-11-01T00:00:00.000Z',
    receipts: [],
    by: 'you'
  });
  await seedBeliefs([
    told('you:a', 'My cousin is called Robin and she lives by the sea with two dogs'),
    told('you:b', 'I prefer oat milk in coffee and never take sugar in anything at all'),
    told('you:c', 'The studio has three people and a very old printer we all love'),
    told('you:d', 'I want my Sundays free')
  ]);
  try {
    const r = await recall(
      { question: 'what should I cook?', purpose: 'chat', budget: 400 },
      { gate: await openGate('chat'), now: THURSDAY }
    );
    assert.ok(r.evidence.some((e) => e.text.includes('Sundays free')));
  } finally {
    await mem.db.query(`delete from claims where handle like 'you:%'`);
  }
});

test('a move they told Uuli, bound to the event, shows on it beside the calendar, and not on the one it moved next to', async () => {
  await events([
    { id: 'cal-sat', label: 'Bouldering with Rowan at the wall', at: local(5, 14) },
    { id: 'cal-tue', label: 'Climbing with Rowan', at: local(8, 19) }
  ]);
  // "I'm moving my climb with Rowan to Tuesday at 7", bound by a chat's fix tag to Saturday's.
  await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'event:ev:cal-sat',
        slot: 'event.start',
        value: { at: local(8, 19).toISOString(), end: local(8, 20).toISOString() },
        text: 'You are moving your climb with Rowan to Tuesday at 7.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  const r = await recall(
    { question: 'what is on Saturday and Tuesday?', purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat'), now: THURSDAY }
  );
  const sat = r.evidence.find((e) => e.cite === 'ahead:event:ev:cal-sat');
  const tue = r.evidence.find((e) => e.cite === 'ahead:event:ev:cal-tue');
  assert.match(
    sat?.text ?? '',
    /^Calendar, Tue 8 Dec, 7 PM: Bouldering .*\(you told Uuli Tue 8 Dec, 7 PM; the calendar still says Sat 5 Dec, 2 PM\)$/
  );
  assert.ok(tue && !tue.text.includes('told Uuli'), tue?.text);
});

test('a day the user is not going, bound to its event, marks only that event, never another that shares its words', async () => {
  const tuesday = local(1, 20);
  await events([
    { id: 'cal-wed', label: 'Shop shift', at: local(2, 9) },
    { id: 'cal-thu', label: 'Shop shift', at: local(3, 9) },
    { id: 'cal-sun', label: 'Sponsor call with Hana', at: local(6, 14) }
  ]);
  // "I'm not working Wednesday", bound by id to Wednesday's shift (Home's "I'm not going").
  await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'event:ev:cal-wed',
        slot: 'event.attending',
        value: { going: false },
        text: 'You are not working Wednesday.',
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  const r = await recall(
    { question: 'lay out my week, Wednesday to Sunday', purpose: 'chat', budget: 4000 },
    { gate: await openGate('chat'), now: tuesday }
  );
  const line = (id: string) =>
    r.evidence.find((e) => e.cite === `ahead:event:ev:${id}`)?.text ?? '';
  assert.match(line('cal-wed'), /\(you told Uuli you are not going\)/);
  assert.ok(line('cal-thu') && !line('cal-thu').includes('told Uuli'), line('cal-thu'));
  assert.ok(line('cal-sun') && !line('cal-sun').includes('told Uuli'), line('cal-sun'));
});

test('a chat is told their latest word wins, a plan holds everything, and kept time is raised', async () => {
  const built = await chatPrompt({ question: 'what is on this weekend?' });
  for (const rule of [LATEST_WORD_RULE, PLAN_RULE, LIMITS_RULE])
    assert.ok(built.system.includes(rule));
});

test('two timed things that overlap on one day clash; a deadline and an event said twice do not', () => {
  const t = (ref: string, title: string, at: Date, source: 'calendar' | 'list' = 'calendar') => ({
    ref,
    title,
    at,
    minutes: null,
    source
  });
  const clashes = findClashes(
    [
      t('node:nurse', 'Nurse review, Harbour Surgery', local(3, 10)),
      t('node:coffee', 'Coffee with Rowan', local(3, 10)),
      // The same appointment said again on the list: it gives way to the event.
      t('keeper:nurse', 'Yes, nurse review Thursday at 10:20', local(3, 10, 20), 'list'),
      t('node:lunch', 'Lunch with Ash', local(3, 13))
    ],
    local(1)
  );
  assert.deepEqual(
    clashes.map((c) => [c.a.ref, c.b.ref]),
    [['node:nurse', 'node:coffee']]
  );
  assert.match(
    clashes[0].line,
    /Nurse review, Harbour Surgery at 10 AM and Coffee with Rowan at 10 AM overlap\.$/
  );
  // Two list items about one appointment are one thing: only the shift clashes with it.
  const twice = findClashes(
    [
      t('node:shift', 'Library shift', local(7, 9)),
      t('keeper:gp', "Rowan's appointment with Dr Lee at 9:10", local(7, 9, 10), 'list'),
      t('keeper:tell', "Tell Sam about Rowan's appointment at 9:10", local(7, 9, 10), 'list')
    ],
    local(1)
  );
  assert.deepEqual(
    twice.map((c) => [c.a.ref, c.b.ref]),
    [['node:shift', 'keeper:gp']]
  );
  const due = { at: local(3, 9).toISOString() };
  assert.equal(
    attends({ kind: 'ask', committed: true, confidence: 'confirmed', due: due.at }),
    false
  );
  assert.equal(
    attends({ kind: 'plan', committed: false, confidence: 'heard', due: due.at }),
    false
  );
  assert.equal(
    attends({ kind: 'plan', committed: false, confidence: 'heard', due: due.at }, true),
    true
  );
});

test("Home's clash check reads the coming week's events and the plans they said yes to", async () => {
  const now = new Date();
  const at = new Date(now.getTime() + 2 * 86_400_000);
  at.setHours(10, 0, 0, 0);
  // Home reads the calendar ahead, through the truth layer.
  await mem.replaceCalendarAhead({
    from: now.toISOString(),
    to: new Date(now.getTime() + 120 * 86_400_000).toISOString(),
    readAt: now.toISOString(),
    rows: [
      ['cal-a', 'Nurse review'],
      ['cal-b', 'Coffee with Rowan']
    ].map(([id, title]) => ({
      id,
      series: null,
      title,
      at: at.toISOString(),
      end: new Date(at.getTime() + 3_600_000).toISOString(),
      allDay: false,
      day: null,
      calendar: 'Home',
      location: null,
      invited: false,
      cancelled: false,
      people: 0,
      readAt: now.toISOString(),
      node: id
    }))
  });
  const clashes = await comingClashes(now);
  assert.equal(clashes.length, 1);
  assert.deepEqual([clashes[0].a.title, clashes[0].b.title].sort(), [
    'Coffee with Rowan',
    'Nurse review'
  ]);
});

test('a weekday said with its day number is that date, never the nearest weekday', () => {
  // Wednesday 2 December 2026: the nearest Tuesday is the 8th and the nearest Friday the 4th.
  // A date in other words ("Tuesday the 15th") is the AI's to ask for by its date with read_day
  // (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md); no date reader runs here.
  const now = new Date(2026, 11, 2, 10);
  const day = (q: string) => aheadFrom(q, now)?.from.getDate();
  assert.equal(day('and Tuesday 15th?'), 15);
  assert.equal(day('What is on Friday 11 December?'), 11);
  assert.equal(day('What is on Friday?'), 4);
});

test('a weekday cut short with its day number is that date, and a clock time is not a date', () => {
  // Wednesday 2 December 2026.
  const now = new Date(2026, 11, 2, 10);
  const span = (q: string) => {
    const w = aheadFrom(q, now);
    return w ? [w.from.getDate(), w.to.getDate()] : null;
  };
  assert.deepEqual(span('Map out Tue 15 to Fri 18 for me'), [15, 19]);
  assert.deepEqual(span('Anything on Wed 9?'), [9, 10]);
  assert.deepEqual(span('Can you check Sunday 13 for me?'), [13, 14]);
  // "Saturday 7pm" is this Saturday at seven; "sat 3" names no day when the 3rd is no Saturday.
  assert.deepEqual(span('Dinner Saturday 7pm, what else is on?'), [5, 6]);
  assert.equal(aheadFrom('I sat 3 exams this term', now), undefined);
});

test('the next few weeks are read to their last day, and a date alone names no window', () => {
  const now = new Date(2026, 11, 2, 10);
  const weeks = aheadFrom('Which evening suits a weekly class over the next few weeks?', now);
  assert.deepEqual([weeks?.from, weeks?.to, weeks?.label], [now, local(24), 'the next 3 weeks']);
  assert.deepEqual(aheadFrom('What do the coming two weeks hold?', now)?.to, local(17));
  // A date is read by no code on the Mac: the AI asks for that day by its date.
  assert.equal(aheadFrom('The fair is on the 19th, what else is that day?', now), undefined);
  assert.equal(aheadFrom('What about 21 December?', now), undefined);
  assert.equal(aheadFrom('Is 12/4 free?', now), undefined);
});

test('a question naming its own week reads that week, whatever day an earlier line named', async () => {
  await events([
    { id: 'cal-game', label: 'Junior football game', at: local(12, 9) },
    { id: 'cal-stall', label: 'Pottery market stall', at: local(13, 10) }
  ]);
  const r = await recall(
    {
      question: 'Lay out next week for me, Mon 7 to Sun 13, and flag anything that overlaps.',
      purpose: 'chat',
      budget: 4000
    },
    {
      gate: await openGate('chat'),
      now: THURSDAY,
      // Read alone, this line names last Tuesday night.
      earlier: [
        "Turns out I had it the wrong way round: Sam has my Tuesday, so I'm on Wednesday night."
      ]
    }
  );
  assert.match(
    r.evidence.find((e) => e.cite === 'ahead')?.text ?? '',
    /The time asked about: next week, Mon 7 Dec, 12 AM to Sun 13 Dec/
  );
  const coming = r.evidence.map((e) => e.text);
  assert.ok(
    coming.some((t) => t.startsWith('Calendar, Sat 12 Dec, 9 AM')),
    coming.join('\n')
  );
  assert.ok(
    coming.some((t) => t.startsWith('Calendar, Sun 13 Dec, 10 AM')),
    coming.join('\n')
  );
});
