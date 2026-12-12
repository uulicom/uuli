// Settings' "What Uuli has read": each row's "last read" is when Uuli last finished reading that
// source, by the watcher or a scan, read back from the route the page calls. Every scanner and
// live reader here is a test one or reads nothing, over a made-up home. Every name is made up.
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AccessChoice, RawItem, Source, SourceKind, UuliEvent } from '@uuli/contract';
import type { ReadSource } from '../src/lib/api.ts';
import { useThrowawayHome } from './home.ts';
import { sameVector } from './fake-embed.ts';

useThrowawayHome('last-read', { scan: true });

type Scanner = import('@uuli/funnel').Scanner;
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { scanAll } = await import('#lib/server/sources/scan.ts');
const { readSource } = await import('#lib/server/sources/read.ts');
const { frontSource } = await import('#lib/server/sources/front.ts');
const { forget } = await import('#lib/server/forget.ts');
const { heldLabel } = await import('#lib/settings/read-label.ts');
const { GET } = await import('../src/routes/api/forget/+server.ts');

/**
 * The time each scan and read is asked for, long before the clock: a row that showed it, and not
 * when the read finished, would fall outside the clock's bounds below.
 */
const ASKED = new Date('2026-01-05T09:00:00.000Z');

const item = (source: SourceKind, key: string): RawItem => ({
  source,
  kind: source === 'git' ? 'repo' : source === 'files' ? 'file' : 'app',
  key,
  label: key,
  text: key,
  weight: 1
});

/** A test scanner of one kind that lists `items`, or fails. */
const lists = (kind: SourceKind, items: RawItem[]): Scanner => ({
  kind,
  label: kind,
  reads: 'test',
  run: async () => items
});
const fails = (kind: SourceKind): Scanner => ({
  kind,
  label: kind,
  reads: 'test',
  run: async () => {
    throw new Error('the made-up disk went away');
  }
});

/** One scan of the kinds `scanners` names, each chosen. */
const scan = (scanners: Partial<Record<SourceKind, Scanner>>) => {
  const choice: AccessChoice = {
    sources: Object.fromEntries(Object.keys(scanners).map((k) => [k, true])),
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false }
  };
  return scanAll(choice, { now: ASKED, onProgress: () => {}, scanners });
};

/** A live reader of `kind`, as the watcher's are, that logs one note or fails. */
function liveReader(kind: SourceKind, opts: { fail?: boolean } = {}): Source {
  const id = `${kind}.test`;
  return {
    id,
    reads: 'test',
    runs: 'live',
    async *read(): AsyncIterable<UuliEvent> {
      if (opts.fail) throw new Error('the made-up store went away');
      const at = ASKED.toISOString();
      yield { id: `${id}:1`, at, seen: at, source: id, kind: 'note', handles: [], body: {} };
    }
  };
}
const watcherRead = (source: Source) => readSource(source, { now: ASKED, processors: [] });

/** The row the route gives Settings for `kind`. */
async function row(kind: SourceKind): Promise<ReadSource> {
  const listed = (await (await GET()).json()) as { sources: ReadSource[] };
  const r = listed.sources.find((s) => s.id === kind);
  assert.ok(r, `a row for ${kind}`);
  return r;
}

/** Runs `step` and returns the clock just before and after it. */
async function timed(step: () => Promise<unknown>): Promise<{ from: number; to: number }> {
  // Apart from the step before, so "later" is never the same millisecond.
  await delay(5);
  const from = Date.now();
  await step();
  const to = Date.now();
  await delay(5);
  return { from, to };
}

/** The row's time, checked to fall while `span` ran. */
async function readDuring(kind: SourceKind, span: { from: number; to: number }): Promise<string> {
  const last = (await row(kind)).last;
  assert.ok(last, `${kind} has a last read`);
  const t = Date.parse(last);
  assert.ok(span.from <= t && t <= span.to, `${last} falls while the read ran`);
  return last;
}

// Forget rebuilds items, which embeds them: every text gets the same vector.
useEmbedder(sameVector);
after(() => useEmbedder(null));

beforeEach(async () => {
  await (await memory()).resetGathered();
});

test('a scan read that finds nothing new still moves the time', async () => {
  const apps = { apps: lists('apps', [item('apps', 'Inkwell')]) };
  const first = await readDuring('apps', await timed(() => scan(apps)));
  let again: Awaited<ReturnType<typeof scan>> | undefined;
  const second = await readDuring('apps', await timed(async () => (again = await scan(apps))));
  assert.equal(again?.admitted.apps, 0, 'the second scan found nothing new');
  assert.ok(Date.parse(second) > Date.parse(first));
});

test('a failed read keeps the earlier time, from a scan or the watcher', async () => {
  const first = await readDuring('apps', await timed(() => scan({ apps: lists('apps', []) })));
  const failed = await scan({ apps: fails('apps') });
  assert.equal(failed.phases.apps, 'error');
  assert.equal((await row('apps')).last, first);
  const r = await watcherRead(liveReader('apps', { fail: true }));
  assert.equal(r.phase, 'error');
  assert.equal((await row('apps')).last, first);
});

test('after a Forget the row says "Nothing read" until the next read', async () => {
  const apps = { apps: lists('apps', [item('apps', 'Inkwell'), item('apps', 'Tidepool')]) };
  await scan(apps);
  assert.match(heldLabel(await row('apps')), /^2 things, last read /);

  await forget('apps');
  const forgotten = await row('apps');
  assert.deepEqual([forgotten.count, forgotten.last], [0, null]);
  assert.equal(heldLabel(forgotten), 'Nothing read');

  const next = await timed(() => scan(apps));
  await readDuring('apps', next);
  assert.match(heldLabel(await row('apps')), /^2 things, last read /);
});

test('a source read by the watcher and then by a scan shows the later, in either order', async () => {
  const files = { files: lists('files', [item('files', 'pears.md')]) };
  await readDuring('files', await timed(() => watcherRead(liveReader('files'))));
  await readDuring('files', await timed(() => scan(files)));
  await readDuring('files', await timed(() => watcherRead(liveReader('files'))));
});

test('a watcher read that finishes during a scan is not moved back by the scan', async () => {
  // Git's scan waits, so the files scan reports done first and the scan writes it after.
  let release!: () => void;
  const waiting = new Promise<void>((r) => (release = r));
  let gitStarted!: () => void;
  const started = new Promise<void>((r) => (gitStarted = r));
  const git: Scanner = {
    kind: 'git',
    label: 'git',
    reads: 'test',
    run: async () => {
      gitStarted();
      await waiting;
      return [];
    }
  };
  const scanning = scan({ files: lists('files', [item('files', 'pears.md')]), git });
  await started;
  // The files scan has finished; its door write waits for git.
  await delay(5);
  const watcher = await timed(() => watcherRead(liveReader('files')));
  const during = await readDuring('files', watcher);
  release();
  await scanning;
  assert.equal((await row('files')).last, during);
});

test('git, which no watcher reads, shows the time its scan finished', async () => {
  await readDuring('git', await timed(() => scan({ git: lists('git', [item('git', 'orchard')]) })));
});

test('apps shows the later of its last front read and its scan', async () => {
  const apps = { apps: lists('apps', [item('apps', 'Inkwell')]) };
  await readDuring('apps', await timed(() => scan(apps)));
  // The app in front, read as the front sampler reads it: nothing ended, so nothing new.
  await readDuring('apps', await timed(() => watcherRead(frontSource)));
  await readDuring('apps', await timed(() => scan(apps)));
});

test('a row says what it holds and when it was last read, in calendar days, never a time that is not a read', () => {
  // Monday 23 November 2026; "night" is 00:30 on Tuesday.
  const day = new Date(2026, 10, 23, 15, 0);
  const night = new Date(2026, 10, 24, 0, 30);
  const at = (h: number, m = 0) => new Date(2026, 10, 23, h, m).toISOString();
  const none = { events: 0, moments: 0, writing: 0 };
  const rows: [string, Parameters<typeof heldLabel>[0], Date, string][] = [
    ['nothing held, a read noted', { count: 0, last: at(9, 14), ...none }, day, 'Nothing read'],
    ['nothing held, no read noted', { count: 0, last: null, ...none }, day, 'Nothing read'],
    [
      'held with no read noted',
      { count: 1204, last: null, events: 1204, moments: 0, writing: 0 },
      day,
      `${(1204).toLocaleString()} things`
    ],
    [
      'a read this morning',
      { count: 1, last: at(9, 14), events: 1, moments: 0, writing: 0 },
      day,
      '1 thing, last read today, 9:14 AM'
    ],
    [
      'a read at 11 PM, seen at 00:30',
      { count: 1, last: at(23), events: 1, moments: 0, writing: 0 },
      night,
      '1 thing, last read yesterday, 11 PM'
    ],
    [
      'a last read that found nothing, with things held',
      { count: 0, last: at(9, 14), events: 3, moments: 1, writing: 0 },
      day,
      '4 things. Last read today, 9:14 AM, found nothing new.'
    ],
    [
      'things held, no read noted, the last read count none',
      { count: 0, last: null, events: 0, moments: 0, writing: 2 },
      day,
      '2 things'
    ]
  ];
  for (const [name, row, now, said] of rows) assert.equal(heldLabel(row, now), said, name);
});
