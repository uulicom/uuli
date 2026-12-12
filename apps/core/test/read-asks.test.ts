// "Let Uuli read <folder>?" (docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md):
// which folders a refused read offers, which it never does, how the answer keeps the offer, and
// what Yes changes. Every name and file here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, describe, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('read-asks', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { offerable, offerFor, offerIn, addReadFolder } =
  await import('../src/lib/server/live/read-asks.ts');
const { readAsksIn, READ_ASKS_MAX } = await import('../src/lib/chats/read-asks.ts');

const SHELF = join(home, 'Shelf');
const ACCESS = { sources: {}, folders: [SHELF], titlesOnly: [SHELF], liveReads: true };

before(() => {
  mkdirSync(SHELF, { recursive: true });
  writeFileSync(join(SHELF, 'plum-jam.md'), 'Three jars for the fete.\n');
  mkdirSync(join(home, 'Library', 'Mail'), { recursive: true });
});

describe('which folders are offered', () => {
  test('a drive, a shared folder and a top-level folder of its own', () => {
    const homeReal = '/Users/robin';
    assert.equal(offerable('/Volumes/Orchard Drive', homeReal), true);
    assert.equal(offerable('/Volumes/Orchard Drive/Photos', homeReal), true);
    assert.equal(offerable('/Users/Shared/Recipes', homeReal), true);
    assert.equal(offerable('/Archive', homeReal), true);
  });

  test('never the disk, a system folder, another home or /Volumes itself', () => {
    const homeReal = '/Users/robin';
    for (const p of [
      '/',
      '/Volumes',
      '/System/Library',
      '/Library/Keychains',
      '/Applications',
      '/private/var',
      '/var/folders',
      '/usr/local',
      '/Users/sam',
      '/Users/sam/Documents',
      '/Users'
    ])
      assert.equal(offerable(p, homeReal), false, p);
  });

  test('never a hidden settings folder or a secrets file on another drive', () => {
    assert.equal(offerable('/Volumes/Orchard Drive/.ssh', '/Users/robin'), false);
  });
});

describe('a refused read', () => {
  test('a titles-only folder is offered as it is saved, only to a tool that opens text', () => {
    const ask = offerIn(join(SHELF, 'plum-jam.md'), ACCESS, true);
    assert.deepEqual(ask, { path: SHELF, shown: '~/Shelf', kind: 'titles' });
    assert.equal(offerIn(SHELF, ACCESS, false), null, 'listing it was never refused');
  });

  test('Library is refused and never offered', () => {
    assert.equal(offerIn(join(home, 'Library', 'Mail'), ACCESS, false), null);
  });

  test('a folder under a system folder is never offered', () => {
    // The throwaway folder lives under /var on the Mac: outside the home, and a system folder.
    assert.equal(offerIn(dir, ACCESS, false), null);
  });

  test('a copy that reads no picked folder offers nothing', () => {
    assert.equal(offerFor(join(SHELF, 'plum-jam.md'), ACCESS, true), null);
  });
});

describe('the answer keeps the offer', () => {
  test('only well-formed offers, at most three', () => {
    const one = {
      path: '/Volumes/Orchard Drive',
      shown: '/Volumes/Orchard Drive',
      kind: 'outside'
    };
    const trail = {
      readAsks: [
        one,
        { ...one, path: '/Volumes/B', answer: 'yes' },
        { ...one, kind: 'anywhere' },
        { path: 7 },
        { ...one, path: '/Volumes/C' },
        { ...one, path: '/Volumes/D' }
      ]
    };
    const asks = readAsksIn(trail);
    assert.equal(asks.length, READ_ASKS_MAX);
    assert.deepEqual(asks[1], { ...one, path: '/Volumes/B', answer: 'yes' });
    assert.deepEqual(readAsksIn(null), []);
  });
});

describe('Yes', () => {
  test('reads a titles-only folder in full', async () => {
    const mem = await memory();
    await mem.setSetting('access', ACCESS);
    assert.deepEqual(await addReadFolder({ path: SHELF, kind: 'titles' }), { ok: true });
    const access = await mem.getSetting<{ titlesOnly?: string[]; folders: string[] }>('access');
    assert.deepEqual(access?.titlesOnly, []);
    assert.deepEqual(access?.folders, [SHELF]);
  });

  test('refuses a folder the page names that was never offered', async () => {
    const r = await addReadFolder({ path: '/System', kind: 'outside' });
    assert.equal(r.ok, false);
    const access = await (await memory()).getSetting<{ folders: string[] }>('access');
    assert.deepEqual(access?.folders, [SHELF]);
  });
});
