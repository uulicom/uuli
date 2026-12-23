// The AI sessions reader against its own clock: a log written in the same millisecond as the read
// is a session, not one from the future. A file's time carries fractions of a millisecond and the
// read's clock does not. Every folder is made up.
import assert from 'node:assert/strict';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ReadContext, UuliEvent } from '@uuli/contract';
import type { WatchState } from '../src/lib/server/watch/state.ts';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('agents-clock');
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;

const { memory } = await import('@uuli/memory');
const { agentsSource } = await import('#lib/server/sources/agents.ts');
const { readSource } = await import('#lib/server/sources/read.ts');
const { PROCESSORS } = await import('#lib/server/processors/index.ts');

// The read's clock: whole milliseconds, as `new Date()` gives.
const NOW = new Date('2026-11-20T10:00:00.000Z');

// One project's log, written 0.3 ms after the read's clock: inside the read's own millisecond.
const folder = join(home, '.claude', 'projects', '-Users-pat-code-orchard');
mkdirSync(folder, { recursive: true });
const log = join(folder, 'a.jsonl');
writeFileSync(log, '{}\n');
const written = (NOW.getTime() + 0.3) / 1000;
utimesSync(log, written, written);

async function read(
  since?: string,
  switches: ReadContext['switches'] = { agents: true }
): Promise<UuliEvent[]> {
  const ctx: ReadContext = {
    home,
    folders: [],
    now: NOW,
    switches,
    cursor: () => {},
    log: () => {},
    missed: () => {}
  };
  const events: UuliEvent[] = [];
  for await (const e of agentsSource.read(ctx, since)) events.push(e);
  return events;
}

test('a log written within the millisecond of the read is read as a session', async () => {
  const mtime = statSync(log).mtimeMs;
  assert.ok(
    mtime > NOW.getTime() && mtime < NOW.getTime() + 1,
    `the log is written inside the read's millisecond, after its clock (mtime ${mtime})`
  );
  if (process.platform === 'linux') assert.deepEqual(await read(undefined, {}), []);
  const first = await read();
  assert.equal(first.length, 1, 'the session is read');
  assert.deepEqual(first[0].body, { project: 'orchard' });
  // The next read starts at the cursor this one leaves, the read's clock, and sees the log again.
  const next = await read(NOW.toISOString());
  assert.deepEqual(
    next.map((e) => e.id),
    first.map((e) => e.id),
    'the next read gives the same event'
  );
});

test('two reads over a log from the same millisecond log one event and leave one moment', async () => {
  const mem = await memory();
  await mem.setSetting('access', { sources: { agents: true }, folders: [] });
  // The day's moments are written only while the watcher is collecting.
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: null,
    aiSort: false
  } satisfies WatchState);
  const ids: string[][] = [];
  for (let i = 0; i < 2; i++) {
    const r = await readSource(agentsSource, { now: NOW, processors: PROCESSORS });
    ids.push(r.events.map((e) => e.id));
  }
  // Both reads see the session, under one id: the second is the next read from the first's cursor.
  assert.equal(ids[0].length, 1, 'the first read logs the session');
  assert.deepEqual(ids[1], ids[0], 'the second read logs the same event, not a new one');
  const moments = await mem.db.query<{ title: string }>(
    `select title from moments where source = 'agents'`
  );
  assert.deepEqual(
    moments.rows.map((m) => m.title),
    ['AI coding session in orchard'],
    'one moment'
  );
});
