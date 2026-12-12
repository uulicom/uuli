import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { ScanProgress, SourceKind } from '@uuli/contract';
import { SOURCE_KINDS } from '@uuli/contract';
import { describeSources, runScan, SCANNERS } from '../src/index.ts';
import { ScanSkipped, type Scanner } from '../src/types.ts';

const fake = (kind: SourceKind, run: Scanner['run']): Scanner => ({
  kind,
  label: kind,
  reads: 'Test.',
  run
});

test('runScan survives a throwing scanner, a skip and a timeout', async () => {
  const events: ScanProgress[] = [];
  let seenFolders: string[] = [];
  const items = await runScan(
    {
      sources: { apps: true, system: true, tools: true, git: true, music: false },
      folders: ['~/Downloads', '/abs/path', 'relative/ignored', '/abs/path']
    },
    (p) => events.push(p),
    {
      home: '/home/test',
      now: new Date('2026-11-18T12:00:00Z'),
      timeoutMs: 100,
      // The Mac runs every scanner; the gate has its own test below.
      os: 'darwin',
      scanners: {
        apps: fake('apps', async (ctx) => {
          seenFolders = ctx.folders;
          return [{ source: 'apps', kind: 'app', key: 'A', label: 'A', text: 'A.', weight: 1 }];
        }),
        system: fake('system', async () => {
          throw new Error('boom');
        }),
        tools: fake('tools', async () => {
          throw new ScanSkipped('Nothing to read');
        }),
        git: fake('git', () => new Promise(() => {}))
      }
    }
  );
  assert.equal(items.length, 1);
  // Folders are absolute paths on this system: '/home/test/Downloads' on the Mac, with a drive
  // letter on Windows.
  assert.deepEqual(seenFolders, [resolve(join('/home/test', 'Downloads')), resolve('/abs/path')]);

  const last = (kind: SourceKind) => events.filter((e) => e.source === kind).at(-1);
  assert.equal(last('apps')?.phase, 'done');
  assert.equal(last('apps')?.count, 1);
  assert.equal(last('apps')?.message, 'Read 1 items');
  assert.equal(last('system')?.phase, 'error');
  assert.equal(last('tools')?.phase, 'skipped');
  assert.equal(last('tools')?.message, 'Nothing to read');
  assert.equal(last('git')?.phase, 'error');
  assert.match(last('git')?.message ?? '', /Stopped/);
  assert.equal(last('music')?.phase, 'skipped');
  assert.equal(last('music')?.message, 'Not chosen');
  // Every source reports, chosen or not.
  for (const kind of SOURCE_KINDS) assert.ok(last(kind), kind);
});

test('a scanner that does not work on this system is skipped with the reason, never run', async () => {
  const events: ScanProgress[] = [];
  let musicRan = false;
  const items = await runScan(
    { sources: { music: true, tools: true }, folders: [] },
    (p) => events.push(p),
    {
      home: '/home/test',
      os: 'win32',
      scanners: {
        // Music has no Windows reader (a separate decision), so Windows skips it.
        music: fake('music', async () => {
          musicRan = true;
          return [{ source: 'music', kind: 'artist', key: 'A', label: 'A', text: 'A.', weight: 1 }];
        }),
        tools: fake('tools', async () => [
          { source: 'tools', kind: 'tool', key: 'T', label: 'T', text: 'T.', weight: 1 }
        ])
      }
    }
  );
  assert.equal(musicRan, false);
  assert.deepEqual(
    events.filter((e) => e.source === 'music'),
    [{ source: 'music', phase: 'skipped', message: 'Not available on Windows yet', count: 0 }]
  );
  assert.equal(events.filter((e) => e.source === 'tools').at(-1)?.phase, 'done');
  assert.deepEqual(
    items.map((i) => i.key),
    ['T']
  );
});

test('a scanner that names a part it missed reports partial, with its items and what it missed', async () => {
  const item = {
    source: 'apps',
    kind: 'app',
    key: 'A',
    label: 'A',
    text: 'A.',
    weight: 1
  } as const;
  const rows: {
    name: string;
    run: Scanner['run'];
    phase: ScanProgress['phase'];
    missed?: ScanProgress['missed'];
    items: number;
  }[] = [
    { name: 'misses nothing', run: async () => [item], phase: 'done', items: 1 },
    {
      name: 'misses one part',
      run: async (ctx) => {
        ctx.missed('Profile 2', 'unreadable');
        return [item];
      },
      phase: 'partial',
      missed: [{ part: 'Profile 2', why: 'unreadable' }],
      items: 1
    },
    {
      name: 'misses two parts and reads none',
      run: async (ctx) => {
        ctx.missed('Documents', 'cap');
        ctx.missed('Library', 'denied');
        return [];
      },
      phase: 'partial',
      missed: [
        { part: 'Documents', why: 'cap' },
        { part: 'Library', why: 'denied' }
      ],
      items: 0
    },
    {
      name: 'misses a part, then throws',
      run: async (ctx) => {
        ctx.missed('Profile 2', 'unreadable');
        throw new Error('boom');
      },
      phase: 'error',
      items: 0
    },
    {
      name: 'misses a part, then has nothing it may read',
      run: async (ctx) => {
        ctx.missed('Profile 2', 'denied');
        throw new ScanSkipped('Nothing to read');
      },
      phase: 'skipped',
      items: 0
    }
  ];
  for (const row of rows) {
    const events: ScanProgress[] = [];
    const items = await runScan({ sources: { apps: true }, folders: [] }, (p) => events.push(p), {
      home: '/home/test',
      os: 'darwin',
      scanners: { apps: fake('apps', row.run) }
    });
    const last = events.filter((e) => e.source === 'apps').at(-1);
    assert.equal(last?.phase, row.phase, row.name);
    assert.deepEqual(last?.missed, row.missed, row.name);
    assert.equal(items.length, row.items, row.name);
    assert.equal(last?.count, row.items, row.name);
  }
});

test('a throwing progress listener does not stop the scan', async () => {
  const items = await runScan(
    { sources: { apps: true }, folders: [] },
    () => {
      throw new Error('listener broke');
    },
    {
      home: '/home/test',
      os: 'darwin',
      scanners: {
        apps: fake('apps', async () => [
          { source: 'apps', kind: 'app', key: 'A', label: 'A', text: 'A.', weight: 1 }
        ])
      }
    }
  );
  assert.equal(items.length, 1);
});

test('describeSources covers every source with a plain sentence', () => {
  const sources = describeSources();
  assert.deepEqual(
    sources.map((s) => s.kind),
    [...SOURCE_KINDS]
  );
  for (const s of sources) {
    assert.ok(s.reads.endsWith('.'), s.kind);
    assert.equal(SCANNERS[s.kind].kind, s.kind);
    assert.ok(!/\u2014/.test(s.reads + s.label));
  }
  assert.deepEqual(
    sources.filter((s) => s.needsPrompt).map((s) => s.kind),
    ['browser', 'files']
  );
});

test('every Go deeper switch reaches the scanners, Messages and Calendar included', async () => {
  const seen: Record<string, unknown> = {};
  const spy = (kind: 'messages' | 'calendar') => ({
    kind,
    label: kind,
    reads: '',
    async run(ctx: { deep: Record<string, unknown> }) {
      seen[kind] = ctx.deep[kind];
      return [];
    }
  });
  await runScan(
    {
      sources: { messages: true, calendar: true },
      folders: [],
      deep: {
        documents: false,
        searches: false,
        aiPrompts: false,
        fullDisk: true,
        messages: true,
        calendar: true
      }
    },
    () => {},
    {
      os: 'darwin',
      home: '/home/test',
      scanners: { messages: spy('messages'), calendar: spy('calendar') } as never
    }
  );
  assert.deepEqual(seen, { messages: true, calendar: true });
});
