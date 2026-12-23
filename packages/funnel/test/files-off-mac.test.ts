// In a file of its own: the platform logs a refused program once per process, so a scan here
// is the first to ask, and a refusal would show in the log. Every site and name is fictional.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { available, indexedDetails, run as platformRun } from '@uuli/platform';
import { filesScanner, keepMedia, siteFromUrls } from '../src/scanners/files.ts';
import { run } from '../src/util/exec.ts';
import { ctxFor, tempHome } from './helpers.ts';

type Starter = (file: string, ...rest: unknown[]) => unknown;
const STARTERS = ['execFile', 'spawn', 'execFileSync', 'spawnSync'] as const;

/** The file of every process `fn` asks Node to start. Each start still happens. */
async function processStarts(fn: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  // Node's own functions, swapped for ones that note the file and pass every argument on.
  const node = cp as unknown as Record<(typeof STARTERS)[number], Starter>;
  const originals = STARTERS.map((name) => node[name]);
  STARTERS.forEach((name, i) => {
    node[name] = (file, ...rest) => {
      seen.push(file);
      return Reflect.apply(originals[i], cp, [file, ...rest]);
    };
  });
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    STARTERS.forEach((name, i) => (node[name] = originals[i]));
    syncBuiltinESMExports();
  }
  return seen;
}

test('the scanners start programs through the platform runner and no other', () => {
  assert.equal(run, platformRun);
});

test('the page a file was saved from wins over its own address, and only the domain is kept', () => {
  // Windows' order: HostUrl, then ReferrerUrl.
  assert.equal(
    siteFromUrls(['https://cdn.example-files.net/kit/setup.zip', 'https://www.example.org/dl?x=1']),
    'example.org'
  );
  assert.equal(siteFromUrls(['https://files.example.net/a.pdf', null]), 'example.net');
  assert.equal(siteFromUrls([null, 'https://shop.example.co.uk/']), 'example.co.uk');
  assert.equal(siteFromUrls(['about:internet', null]), null);
  assert.equal(siteFromUrls([null, null]), null);
});

test('media facts keep a length for audio and video, a size and camera for pictures and video', () => {
  const all = { durationSec: 125.6, width: 4032, height: 3024, device: 'Fictional Cam 7' };
  assert.deepEqual(keepMedia(all, 'video'), {
    durationSec: 126,
    width: 4032,
    height: 3024,
    device: 'Fictional Cam 7'
  });
  assert.deepEqual(keepMedia(all, 'image'), {
    width: 4032,
    height: 3024,
    device: 'Fictional Cam 7'
  });
  assert.deepEqual(keepMedia(all, 'audio'), { durationSec: 126 });
  assert.deepEqual(keepMedia({ ...all, authors: 2 }, 'document'), { authors: 2 });
  assert.deepEqual(keepMedia({ width: 640 }, 'image'), {});
});

test(
  'on Linux a files scan asks for no program at all',
  {
    skip: available('file-details') ? 'Spotlight or Windows Search answers on this system' : false
  },
  async (t) => {
    const { home, cleanup } = tempHome();
    t.after(cleanup);
    const docs = join(home, 'Documents');
    mkdirSync(docs);
    for (let i = 0; i < 20; i++) writeFileSync(join(docs, `fictional note ${i}.txt`), 'x');
    const warn = t.mock.method(console, 'warn', () => {});
    let items = 0;
    const starts = await processStarts(async () => {
      // A freshly created file can have a fractional millisecond birth time past Date.now().
      items = (await filesScanner.run(ctxFor(home, [docs], new Date(Date.now() + 1_000)))).length;
    });
    assert.ok(items >= 20, `${items} items`);
    assert.deepEqual(starts, []);
    assert.deepEqual(
      warn.mock.calls.map((c) => c.arguments.join(' ')),
      [],
      'no program was asked for and refused'
    );
  }
);

const NO_SEARCH = 'Windows Search did not answer, so no photo, video or document details';

/**
 * A files scan of a fictional Downloads folder on Windows: two files saved from the web, one
 * from the intranet, one of the user's own, and with `unreadable`, one whose mark this user is
 * denied. What it found, what it logged and which programs it started.
 */
async function scanMarkedDownloads(t: TestContext, { unreadable = false } = {}) {
  const { home, cleanup } = tempHome();
  t.after(cleanup);
  const downloads = join(home, 'Downloads');
  mkdirSync(downloads);
  const mark = (name: string, lines: string[]) => {
    const file = join(downloads, name);
    writeFileSync(file, 'fictional');
    writeFileSync(`${file}:Zone.Identifier`, ['[ZoneTransfer]', ...lines].join('\r\n'));
    return file;
  };
  mark('setup.zip', [
    'ZoneId=3',
    'ReferrerUrl=https://www.example.org/downloads',
    'HostUrl=https://cdn.example-files.net/kit/setup.zip'
  ]);
  mark('guide.pdf', ['ZoneId=3', 'HostUrl=https://files.example.net/guide.pdf']);
  mark('handbook.docx', ['ZoneId=1']);
  writeFileSync(join(downloads, 'notes.txt'), 'fictional');
  if (unreadable) {
    const locked = mark('locked.zip', ['ZoneId=3', 'HostUrl=https://files.example.com/a.zip']);
    // Everyone is denied reading its data, and so its mark; its name and size stay readable.
    cp.execFileSync('icacls', [locked, '/deny', '*S-1-1-0:(RD)'], { stdio: 'ignore' });
  }
  const warn = t.mock.method(console, 'warn', () => {});
  const logs: string[] = [];
  let items: RawItem[] = [];
  const starts = await processStarts(async () => {
    items = await filesScanner.run({ ...ctxFor(home, [downloads]), log: (m) => logs.push(m) });
  });
  return { items, logs, starts, warns: warn.mock.calls.map((c) => c.arguments.join(' ')) };
}

test(
  'on Windows a files scan takes download sites from the Mark of the Web, counts a mark it cannot read, and asks only PowerShell',
  { skip: process.platform !== 'win32' && 'needs NTFS alternate data streams' },
  async (t) => {
    const { items, logs, starts, warns } = await scanMarkedDownloads(t, { unreadable: true });
    const sites = Object.fromEntries(
      items.filter((i) => i.kind === 'file').map((i) => [i.label, i.facts?.site])
    );
    assert.deepEqual(sites, {
      'setup.zip': 'example.org',
      'guide.pdf': 'example.net',
      'handbook.docx': null,
      'notes.txt': null,
      'locked.zip': null
    });
    assert.deepEqual(
      items
        .filter((i) => i.kind === 'download-site')
        .map((i) => i.key)
        .sort(),
      ['example.net', 'example.org']
    );
    // The one program is the Windows Search question, whether or not the index answers it.
    assert.deepEqual(
      starts.map((s) => win32.basename(s).toLowerCase()),
      ['powershell.exe']
    );
    assert.deepEqual(
      logs.filter((l) => l !== NO_SEARCH),
      ['Could not read where 1 files were downloaded from']
    );
    assert.deepEqual(warns, []);
  }
);

/** Why this PC's Windows Search index cannot be asked, or false when it answers. */
async function searchOff(): Promise<string | false> {
  if (process.platform !== 'win32') return 'needs Windows Search';
  const dir = mkdtempSync(join(tmpdir(), 'uuli-search-probe-'));
  try {
    return (await indexedDetails([join(dir, 'probe.jpg')]))
      ? false
      : 'Windows Search did not answer on this PC';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test(
  'on Windows a files scan gets its details from Windows Search, and logs nothing when it answers',
  { skip: await searchOff() },
  async (t) => {
    const { logs, starts, warns } = await scanMarkedDownloads(t);
    assert.deepEqual(
      starts.map((s) => win32.basename(s).toLowerCase()),
      ['powershell.exe']
    );
    assert.deepEqual(logs, []);
    assert.deepEqual(warns, []);
  }
);
