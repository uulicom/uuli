// The sorter names the calendar event a plan is, by number (decision 15 in
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). With "Let my AI sort what
// Uuli flags" and the Calendar switch on, the sort call is shown the titles of events within two
// days of its lines; the AI names one by its number, the Mac checks it was shown, and the item is
// linked to it by the calendar's own id, so a plan titled otherwise than its event shows no Add to
// Calendar. With the Calendar switch off no title is shown. A fake AI app answers; every person,
// event and line is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { dayOf } from '@uuli/contract';
const { calendarDb } = await import('./calendar-db.ts');
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('sorter-names-event', { tmp: true, closeMemory: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { sortLines } = await import('../src/lib/server/processors/commitments.ts');
const { refresh } = await import('../src/lib/server/watch/keepers.ts');
const linked = await import('../src/lib/server/truth/linked-event.ts');
const cal = await import('../src/lib/server/live/calendar.ts');
const { calendarStore } = await import('../src/lib/server/live/calendar-store.ts');
type Msg = import('@uuli/funnel').Msg;
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;

const mem = await memory();
const agent = { cli: 'claude' as const, profileDir: join(dir, 'profile') };
mkdirSync(agent.profileDir, { recursive: true });

const NOW = new Date();
/** Tomorrow at 7 pm, local time: within two days of a line sent now. */
const SUPPER = new Date(NOW);
SUPPER.setDate(SUPPER.getDate() + 1);
SUPPER.setHours(19, 0, 0, 0);
const EVENT_TITLE = 'Supper at the Okafors';
const LINE = 'See you both tomorrow at 7, I will bring the pudding';

const msg: Msg = {
  id: 'imessage:okafor-1',
  app: 'Messages',
  conversation: 'chat-ada',
  conversationName: 'Ada Okafor',
  group: false,
  at: new Date(NOW.getTime() - 60_000).toISOString(),
  fromMe: true,
  text: LINE
};

/** The AI app: a plan for the line, naming the event shown with the title, when one was. */
function sorter() {
  const inputs: string[] = [];
  const fake = fakeCli((run: CliRun) => {
    inputs.push(run.input);
    const shown = /^E(\d+) [^\n]*Supper at the Okafors/m.exec(run.input);
    return {
      value: {
        items: [
          {
            n: 0,
            keep: true,
            kind: 'plan',
            title: 'Dinner with Ada and Kemi',
            due: `${dayOf(SUPPER)}T19:00`,
            item: null,
            event: shown ? Number(shown[1]) : null
          }
        ]
      }
    };
  });
  useCliRunner(fake.runner);
  return inputs;
}

async function onCalendar(): Promise<string> {
  calendarDb(home, [{ title: EVENT_TITLE, at: SUPPER }]);
  await cal.readCalendarAgain(calendarStore());
  const r = await mem.db.query<{ id: string }>(`select id from calendar_ahead where title = $1`, [
    EVENT_TITLE
  ]);
  assert.ok(r.rows[0], 'the supper is in what Uuli holds');
  return linked.eventRefOf(r.rows[0].id);
}

async function plan() {
  return (
    await mem.db.query<{ id: string; event_ref: string | null; title: string }>(
      `select id, event_ref, title from keepers where kind = 'plan'`
    )
  ).rows;
}

beforeEach(async () => {
  for (const t of ['keepers', 'claims', 'moments', 'calendar_ahead', 'egress'])
    await mem.db.query(`delete from ${t}`).catch(() => undefined);
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
});

test('the sorter names the event by number and the plan is linked to it, under another title', async () => {
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: { calendar: true },
    folders: [],
    agent
  });
  const ref = await onCalendar();
  const inputs = sorter();
  await sortLines([msg], { agent, context: [msg], now: NOW });
  assert.match(inputs[0] ?? '', /^E1 [^\n]*Supper at the Okafors/m, 'the event is shown');
  const [k] = await plan();
  assert.equal(k?.title, 'Dinner with Ada and Kemi');
  assert.equal(k?.event_ref, ref, 'linked by the id the AI named');
  // The watcher's pass keeps the link: the row offers no Add to Calendar (`!k.event_ref`).
  await refresh(mem.db, await linked.calendarForList(mem.db, NOW), NOW);
  assert.equal((await plan())[0]?.event_ref, ref);
});

test('an event number the call was not shown links nothing', async () => {
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: { calendar: true },
    folders: [],
    agent
  });
  await onCalendar();
  const fake = fakeCli(() => ({
    value: {
      items: [
        {
          n: 0,
          keep: true,
          kind: 'plan',
          title: 'Dinner with Ada and Kemi',
          due: `${dayOf(SUPPER)}T19:00`,
          item: null,
          event: 7
        }
      ]
    }
  }));
  useCliRunner(fake.runner);
  await sortLines([msg], { agent, context: [msg], now: NOW });
  assert.equal((await plan())[0]?.event_ref, null);
});

test('with the Calendar switch off, no event title goes to the sorter', async () => {
  // Read while the switch was on, then turned off: what Uuli holds is not sent.
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: { calendar: true },
    folders: [],
    agent
  });
  await onCalendar();
  await mem.setSetting('access', { aiReadsText: true, sources: {}, folders: [], agent });
  const inputs = sorter();
  await sortLines([msg], { agent, context: [msg], now: NOW });
  assert.ok(inputs[0], 'the line was sorted');
  assert.doesNotMatch(inputs[0], /Okafors|^E1 /m);
  assert.equal((await plan())[0]?.event_ref, null);
});
