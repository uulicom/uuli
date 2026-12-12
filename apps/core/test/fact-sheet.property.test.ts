// One fact sheet (docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md): for a generated
// window, after generated changes from the writer and the card buttons, every reader gives the same
// facts as the sheet (`truth/sheet.ts`): which items fall in the window, where each sits, and its
// due day. The readers: Your list and Home (`listRows`, `orderList`), Your day (the day's sheet, as
// `/api/day` reads it), the truth layer's items (the working set, `read_calendar`), a chat's list lines
// (`keepersContext`), a chat's Coming up (`aheadLines`), `read_calendar`, the MCP answer (`myList`)
// and the overlap card (`timedBetween` against Coming up's clash lines). The same events, by id, in
// Coming up and read_calendar. Every word here is invented.
import { test } from 'node:test';
import { addDays, dayOf, dueDay, type ItemSection, type ItemState } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { forAll, rng, seedOf, type Rng } from './property/gen.ts';

useThrowawayHome('fact-sheet-property', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { factSheet, factsOf, dueIn } = await import('../src/lib/server/truth/sheet.ts');
const { listRows } = await import('../src/lib/server/truth/list.ts');
const { items } = await import('../src/lib/server/truth/now.ts');
const { applyChange, sectionOfRow, stateOf } =
  await import('../src/lib/server/watch/item-state.ts');
const { answer: press } = await import('../src/lib/server/watch/keepers.ts');
const { orderList } = await import('../src/lib/server/order/index.ts');
const { keepersContext } = await import('../src/lib/server/watch/context.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { aheadLines } = await import('../src/lib/server/recall/ahead.ts');
const { sectionLead } = await import('../src/lib/server/recall/truth-lines.ts');
const { readCalendarRange } = await import('../src/lib/server/live/known.ts');
const { myList } = await import('../src/lib/server/mcp-reads.ts');
const { findClashes, timedBetween } = await import('../src/lib/server/clashes.ts');
const { nodesAsCalendar } = await import('./claims-seed.ts');

useEmbedder(ownAxes());
const mem = await memory();
const db = mem.db;
// Tuesday 17 November 2026, 10 AM; the window is the rest of that week.
const NOW = new Date(2026, 10, 17, 10, 0);
const WINDOW = { from: new Date(2026, 10, 17, 0, 0), to: new Date(2026, 10, 23, 0, 0) };
const PEOPLE = ['Hal Brennan', 'Owen Marsh', 'Rafi Sato', 'June Ebbs'] as const;
const KINDS = ['ask', 'support', 'promise', 'remember', 'plan'] as const;
const TITLES = [
  'Bring the long ladder to the barn',
  'Send the chair quote',
  'Book the van for the market',
  'Collect the glazed bowls',
  'Lunch at the boathouse',
  'Return the tile saw'
];
const EVENTS = ['Pottery class', 'Dentist check', 'Choir practice', 'Council drop-in'];

/** Your list's sections as the one reader names them. */
const PLACED: Record<string, ItemSection> = {
  waiting: 'Waiting on you',
  older: 'Waiting on you',
  'on-it': "You're on it",
  theirs: 'Waiting on them',
  dates: 'Dates ahead'
};

/** A due drawn in or around the window: a day, or a time on it. */
function dueOf(r: Rng): { due: string | null; due_day: string | null } {
  const day = addDays(dayOf(NOW), r.int(-2, 9));
  if (r.chance(0.5)) return { due: null, due_day: day };
  const at = new Date(`${day}T${String(r.int(8, 19)).padStart(2, '0')}:00:00`);
  return { due: at.toISOString(), due_day: null };
}

/** One generated item. */
function genItem(r: Rng, n: number) {
  const kind = r.pick(KINDS);
  return {
    id: `k:${n}`,
    kind,
    title: r.pick(TITLES),
    who: r.chance(0.8) ? r.pick(PEOPLE) : null,
    committed: kind === 'promise' || kind === 'remember' ? true : r.chance(0.5),
    waiting: r.chance(0.25) ? r.pick(PEOPLE) : null,
    ...dueOf(r)
  };
}

/** One change of the state, drawn as any caller may say it. */
function genStep(r: Rng): Partial<ItemState> {
  const f = r.pick(['holder', 'answer', 'status', 'due'] as const);
  if (f === 'holder') return { holder: r.chance(0.5) ? 'you' : r.pick(PEOPLE) };
  if (f === 'answer')
    return { answer: r.pick(['asked', 'maybe', 'no', 'yes', 'offered'] as const) };
  if (f === 'status') return { status: r.pick(['done', 'dropped', 'open'] as const) };
  const d = dueOf(r);
  return { due: d.due ? { at: d.due } : { day: d.due_day as never } };
}

async function seed(r: Rng) {
  await db.query('delete from keepers');
  await db.query('delete from claims');
  const its = Array.from({ length: r.int(2, 7) }, (_, i) => genItem(r, i));
  for (const k of its)
    await db.query(
      `insert into keepers (id, kind, title, who, committed, waiting_on, confidence, title_by,
         evidence, due, due_day, found)
       values ($1, $2, $3, $4, $5, $6, 'heard', 'them', '[]'::jsonb, $7, $8, $9)`,
      [
        k.id,
        k.kind,
        k.title,
        k.who,
        k.committed,
        k.waiting,
        k.due,
        k.due_day,
        new Date(NOW.getTime() - 3_600_000).toISOString()
      ]
    );
  // Timed events the user made, close together on the first days and some at an item's own time,
  // so clashes come up between events and with plans.
  const timedItems = its.filter((k) => k.due);
  await nodesAsCalendar(
    Array.from({ length: r.int(0, 5) }, (_, i) => ({
      id: `e${i}`,
      label: r.pick(EVENTS),
      at:
        timedItems.length && r.chance(0.4)
          ? r.pick(timedItems).due!
          : new Date(
              `${addDays(dayOf(NOW), r.int(0, 2))}T${String(r.int(11, 13)).padStart(2, '0')}:00:00`
            ).toISOString(),
      facts: { invited: false, minutes: r.pick([30, 60, 120]) }
    })),
    NOW
  );
  return its.map((k) => k.id);
}

/** A step through the writer or the card's own buttons. */
async function change(id: string, s: Partial<ItemState>, byPress: boolean): Promise<void> {
  if (!byPress) {
    await applyChange(
      db,
      { item: id, after: s, because: 'test' },
      { who: 'you', how: 'test', now: NOW, truth: { action: 'test' } }
    );
    return;
  }
  if (s.status)
    await press(db, id, s.status === 'open' ? 'reopen' : s.status === 'done' ? 'done' : 'dismiss');
  if (s.holder !== undefined) await press(db, id, s.holder === 'you' ? 'mine' : 'wait');
  if (s.answer === 'yes' || s.answer === 'offered') await press(db, id, 'commit');
  else if (s.answer === 'no') await press(db, id, 'no');
  else if (s.answer) await press(db, id, 'uncommit');
  if (s.due) await press(db, id, 'due', 'day' in s.due ? s.due.day : s.due.at.slice(0, 10));
}

/** "id section day" for each item, sorted: what a reader says. */
const said = (rows: [string, ItemSection, string | null][]) =>
  rows
    .map(([id, s, d]) => `${id} ${s} ${d ?? '-'}`)
    .sort()
    .join(' | ');

test('every reader gives the sheet facts for a window, after any changes', async () => {
  await forAll(
    seedOf('fact-sheet: every reader'),
    30,
    (r) => ({
      seed: r.int(1, 1e9),
      steps: Array.from({ length: r.int(0, 5) }, () => ({
        pick: r.int(0, 6),
        step: genStep(r),
        press: r.chance(0.4)
      }))
    }),
    async ({ seed: s, steps }) => {
      const r = rng(s);
      const ids = await seed(r);
      for (const { pick, step, press: byPress } of steps)
        await change(ids[pick % ids.length], step, byPress);

      const sheet = await factSheet(NOW, WINDOW);
      const inWindow = sheet.items.filter((i) => i.inWindow);
      const want = said(inWindow.map((i) => [i.id, factsOf(i).section, factsOf(i).due]));
      const ours = new Set(inWindow.map((i) => i.id));
      const got: Record<string, string> = {};

      // Your list and Home: the open list as it stands, placed by the one reader.
      const open = (await listRows({ status: 'open' }, { now: NOW })).filter((k) =>
        dueIn(stateOf(k).due, WINDOW)
      );
      got.list = said(
        open.map((k) => {
          const d = stateOf(k).due;
          return [k.id, sectionOfRow(k), d ? dueDay(d) : null];
        })
      );
      // Your list's order, which Home's counts and the MCP answer read.
      const { ordered } = await orderList(NOW);
      got.order = said(
        ordered.items
          .filter((p) => ours.has(p.id))
          .map((p) => [
            p.id,
            PLACED[p.section] ?? ('absent' as ItemSection),
            factsOf(inWindow.find((i) => i.id === p.id)!).due
          ])
      );
      // Your day: each day of the window, the open items due on it, as `/api/day` reads its day.
      const days: [string, ItemSection, string | null][] = [];
      for (let d = dayOf(WINDOW.from); d < dayOf(WINDOW.to); d = addDays(d, 1)) {
        const from = new Date(`${d}T00:00:00`);
        const day = await factSheet(
          NOW,
          { from, to: new Date(`${addDays(d, 1)}T00:00:00`) },
          { day: d }
        );
        for (const i of day.items) {
          const k = i.row;
          const due = stateOf(k).due;
          if (k.status !== 'open' && k.status !== 'maybe-changed') continue;
          if (due && dueDay(due) === d) days.push([k.id, sectionOfRow(k), d]);
        }
      }
      got.day = said(days);
      // The truth layer's items, which the working set and read_calendar say.
      got.truth = said(
        (await items({ ids: [...ours] }, { now: NOW })).map((i) => [
          i.id,
          i.section,
          i.due ? dueDay(i.due) : null
        ])
      );
      // A chat's list lines.
      const chatGate = await openGate('chat');
      got.chat = said(
        (await keepersContext(chatGate, true, NOW)).rows
          .filter((x) => x.id && ours.has(x.id))
          .map((x) => [x.id!, x.section!, x.day ?? null])
      );
      // The MCP answer, by its sections.
      const mcp = (await myList(NOW, true)).value;
      const bySection: [string, ItemSection][] = [
        ...mcp.waiting_on_you.map((e) => [e.id!, 'Waiting on you'] as [string, ItemSection]),
        ...mcp.dates_ahead.map((e) => [e.id!, 'Dates ahead'] as [string, ItemSection]),
        ...mcp.you_are_on_it.map(
          (e) => [e.id!, e.waiting_on ? 'Waiting on them' : "You're on it"] as [string, ItemSection]
        )
      ];
      got.mcp = said(
        bySection
          .filter(([id]) => ours.has(id))
          .map(([id, sec]) => [id, sec, factsOf(inWindow.find((i) => i.id === id)!).due])
      );
      for (const [reader, text] of Object.entries(got))
        if (text !== want) return `${reader} says ${text}; the sheet says ${want}`;

      // A chat's Coming up and read_calendar say each item's section in the same words.
      const gate = await openGate('chat');
      const ahead = await aheadLines(
        { ...WINDOW, label: 'this week', weekend: false },
        { now: NOW, gate, theirWords: true }
      );
      const cal = await readCalendarRange(
        dayOf(WINDOW.from),
        addDays(dayOf(WINDOW.to), -1),
        gate,
        NOW
      );
      for (const i of inWindow) {
        const lead = sectionLead(
          { ...i.state, section: i.section, kind: i.row.kind, who: i.row.who },
          gate.name
        );
        const line = ahead.find((l) => l.refs?.includes(i.ref));
        if (!line?.text.startsWith(lead))
          return `Coming up says "${line?.text}" for ${i.id}; the sheet says ${lead}`;
        const read = cal.lines.find((l) => l.refs?.includes(i.ref));
        if (!read?.text.startsWith(lead))
          return `read_calendar says "${read?.text}" for ${i.id}; the sheet says ${lead}`;
        // The same line, word for word: one formatter for both.
        if (read.text !== line.text)
          return `read_calendar says "${read.text}"; Coming up says "${line.text}"`;
      }

      // The same events, by id, in the sheet, Coming up and read_calendar.
      const evs = (refs: (string[] | undefined)[]) =>
        [...new Set(refs.flatMap((x) => x ?? []).filter((x) => x.startsWith('event:')))]
          .sort()
          .join(' ');
      const sheetEvents = evs([sheet.events.map((e) => e.ref)]);
      if (evs(ahead.map((l) => l.refs)) !== sheetEvents)
        return `Coming up's events ${evs(ahead.map((l) => l.refs))}; the sheet's ${sheetEvents}`;
      if (evs(cal.lines.map((l) => l.refs)) !== sheetEvents)
        return `read_calendar's events ${evs(cal.lines.map((l) => l.refs))}; the sheet's ${sheetEvents}`;

      // The overlap card and Coming up raise the same clashes.
      const home = findClashes(await timedBetween(WINDOW.from, WINDOW.to, { now: NOW }), NOW)
        .filter((c) => c.b.at > NOW)
        .map((c) => `clash:${c.a.ref}:${c.b.ref}`)
        .sort()
        .join(' ');
      const chat = ahead
        .filter((l) => l.cite.includes('clash:'))
        .map((l) => l.cite.slice(l.cite.indexOf('clash:')))
        .sort()
        .join(' ');
      return home === chat || `Home's clashes ${home}; Coming up's ${chat}`;
    }
  );
});
