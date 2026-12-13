// App time in a chat: the chat's AI calls app_time with typed days, and gets the days it named,
// the weekdays it gave and one app by name; "everything" starts on the first day Uuli has. Every
// chat-like prompt opens with today's date, so the AI can work the days out. A throwaway memory and
// an empty made-up home; every app stretch is made up, and the clock is frozen in each test.
import assert from 'node:assert/strict';
import { after, afterEach, before, mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { todayLine } from '#lib/server/today.ts';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';

useThrowawayHome('apptime-chat', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { chatPrompt } = await import('../src/lib/server/ask.ts');
const { overlayAsk } = await import('../src/lib/server/overlay.ts');
const { readAppTime } = await import('../src/lib/server/live/read-day-tool.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { fakeCli } = await import('./fake-cli.ts');

// Every text points one way: no test here turns on meaning.
const SAME = axis(0);
before(() => useEmbedder(async (texts) => texts.map(() => SAME)));
after(() => useEmbedder(null));
afterEach(() => mock.timers.reset());

// Tuesday 24 November 2026, 3 pm, local time.
const NOW = new Date(2026, 10, 24, 15, 0, 0, 0);
const at = (m: number, d: number, h: number, min = 0) => new Date(2026, m, d, h, min);
const freeze = () => mock.timers.enable({ apis: ['Date'], now: NOW.getTime() });

/** Replaces the kept app history with these stretches: [app, start, end]. */
async function seed(stretches: [string, Date, Date][]): Promise<void> {
  const db = (await memory()).db;
  await db.query('delete from app_history');
  for (const [i, [app, start, end]] of stretches.entries())
    await db.query(
      `insert into app_history (id, start_at, end_at, bundle, app) values ($1, $2, $3, $4, $5)`,
      [`h${i}`, start.toISOString(), end.toISOString(), `test.${app}`, app]
    );
}

/** A working day of Warp and Slack on each of these days (month, day). */
const workDays = (days: [number, number][]): [string, Date, Date][] =>
  days.flatMap(([m, d]): [string, Date, Date][] => [
    ['Warp', at(m, d, 9), at(m, d, 11)],
    ['Slack', at(m, d, 11), at(m, d, 11, 30)]
  ]);

/** What the chat's app_time tool gives for typed days, through the chat's policy. */
const appTime = async (args: Parameters<typeof readAppTime>[0]) =>
  (await readAppTime(args, await openGate('chat'), NOW)).lines.map((l) => l.text);

test('app_time for everything starts on the first day Uuli has, and never before the record', async () => {
  freeze();
  // 26 days back is Thursday 29 October.
  await seed(
    workDays([
      [9, 29],
      [10, 23]
    ])
  );
  assert.match(
    (await appTime({ everything: true }))[0],
    /^App time, everything Uuli has \(29 Oct to 24 Nov\):/
  );
  // With no app time, the heading names today, never a day before the record.
  await seed([]);
  const none = (await appTime({ everything: true })).join('\n');
  assert.match(none, /App time, everything Uuli has \(24 Nov to 24 Nov\):/);
  assert.doesNotMatch(none, /1970|Dec 31|Jan 1\b/);
});

test('app_time keeps the typed days, the weekdays given and one app by its name', async () => {
  freeze();
  await seed(
    workDays([
      [10, 16],
      [10, 17],
      [10, 23]
    ])
  );
  const week = await appTime({ from: '2026-11-16', to: '2026-11-22' });
  assert.match(week[0], /\(16 Nov to 22 Nov\):$/);
  assert.ok(
    week.some((l) => l.startsWith('2 days with app time.')),
    week.join('\n')
  );
  const mondays = await appTime({ from: '2026-11-16', to: '2026-11-24', weekdays: [1] });
  assert.ok(
    mondays.some((l) => l.startsWith('2 days with app time.')),
    mondays.join('\n')
  );
  const slack = (await appTime({ from: '2026-11-23', app: 'slack' })).join('\n');
  assert.match(slack, /Slack/);
  assert.doesNotMatch(slack, /Warp/);
  // Words where a day goes read nothing: Uuli says why.
  const r = await readAppTime({ from: 'last week' }, await openGate('chat'), NOW);
  assert.deepEqual(r.lines, []);
  assert.equal(r.notes.length, 1);
});

test("a chat prompt carries today's date", async () => {
  await (await memory()).mergeSetting('access', { aiReadsText: true });
  freeze();
  const prompt = await chatPrompt({ question: 'what is on my plate?' });
  assert.equal(prompt.text.split('\n')[0], todayLine(NOW));
});

test("the panel prompt carries today's date", async () => {
  freeze();
  const access: AccessChoice = {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  };
  await (await memory()).setSetting('access', access);
  const fake = fakeCli(() => ({ value: { text: 'It means the pears are ready.' } }));
  useCliRunner(fake.runner);
  try {
    await overlayAsk('explain', { app: 'Notes', selection: 'The pears are ripe' });
  } finally {
    useCliRunner(null);
  }
  assert.equal(fake.runs.length, 1);
  assert.equal(fake.runs[0].input.split('\n')[0], todayLine(NOW));
});
