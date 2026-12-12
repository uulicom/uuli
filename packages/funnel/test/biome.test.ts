import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import {
  biomeUsageDir,
  focusSpans,
  isAway,
  readBiomeUsage,
  segbRecords,
  usageEvent
} from '../src/scanners/biome.ts';
import { APPLE_EPOCH_OFFSET } from '../src/util/sqlite.ts';
import { tempHome } from './helpers.ts';

interface Change {
  at: Date;
  starting: boolean;
  bundleId: string;
}

const varint = (n: number): number[] => {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};

/**
 * An App.InFocus body (the front app, idle or not) the way macOS writes one: type, starting, the
 * time in seconds since 2001, bundle id, versions, flags. Only to show it is never read.
 */
function body(c: Change): Buffer {
  const id = Buffer.from(c.bundleId);
  const time = Buffer.alloc(8);
  time.writeDoubleLE(c.at.getTime() / 1000 - APPLE_EPOCH_OFFSET);
  const version = Buffer.from('1.2.3');
  return Buffer.from([
    0x10,
    1,
    0x18,
    c.starting ? 1 : 0,
    0x21,
    ...time,
    0x32,
    ...varint(id.length),
    ...id,
    0x4a,
    version.length,
    ...version,
    0x58,
    1,
    0x60,
    1,
    0x68,
    0
  ]);
}

/** A ScreenTime.AppUsage body: starting, the time in seconds since 1970, the bundle id. */
function usageBody(c: Change): Buffer {
  const id = Buffer.from(c.bundleId);
  const time = Buffer.alloc(8);
  time.writeDoubleLE(c.at.getTime() / 1000);
  return Buffer.from([0x08, c.starting ? 1 : 0, 0x11, ...time, 0x1a, id.length, ...id, 0x28, 1]);
}

/** A SEGB file: header, 4-byte aligned records, then the index newest first. `dead` marks deleted records. */
function segb(
  changes: Change[],
  dead = new Set<number>(),
  encode: (c: Change) => Buffer = usageBody
): Buffer {
  const parts: Buffer[] = [];
  const index: Buffer[] = [];
  let at = 32;
  changes.forEach((c, i) => {
    const rec = Buffer.concat([Buffer.alloc(8), encode(c)]);
    const end = at + rec.length;
    const entry = Buffer.alloc(16);
    entry.writeUInt32LE(end - 32, 0);
    entry.writeUInt32LE(dead.has(i) ? 3 : 1, 4);
    entry.writeDoubleLE(c.at.getTime() / 1000 - APPLE_EPOCH_OFFSET, 8);
    index.unshift(entry);
    const padded = (end + 3) & ~3;
    parts.push(rec, Buffer.alloc(padded - end));
    at = padded;
  });
  const header = Buffer.alloc(32);
  header.write('SEGB', 0, 'latin1');
  header.writeUInt32LE(changes.length, 4);
  return Buffer.concat([header, ...parts, Buffer.alloc(64), ...index]);
}

const at = (h: number, m = 0) => new Date(2026, 10, 23, h, m, 0, 0);
const DAY = [
  { at: at(9), starting: true, bundleId: 'dev.warp.Warp-Stable' },
  { at: at(9, 30), starting: false, bundleId: 'dev.warp.Warp-Stable' },
  { at: at(9, 30), starting: true, bundleId: 'com.microsoft.edgemac' },
  { at: at(10, 15), starting: false, bundleId: 'com.microsoft.edgemac' },
  { at: at(10, 15), starting: true, bundleId: 'com.apple.loginwindow' },
  { at: at(11), starting: false, bundleId: 'com.apple.loginwindow' },
  { at: at(11), starting: true, bundleId: 'dev.warp.Warp-Stable' }
];

test('segbRecords reads live records oldest first and skips deleted ones', () => {
  const recs = segbRecords(segb(DAY, new Set([1])));
  assert.equal(recs.length, DAY.length - 1);
  assert.equal(usageEvent(recs[0])?.bundleId, 'dev.warp.Warp-Stable');
  assert.equal(usageEvent(recs[1])?.bundleId, 'com.microsoft.edgemac');
});

test('segbRecords gives nothing for a file that is not SEGB, and stops at a bad index', () => {
  assert.deepEqual(segbRecords(Buffer.from('not a segb file at all, just some bytes here')), []);
  const broken = segb(DAY);
  broken.writeUInt32LE(9_999, 4);
  assert.deepEqual(segbRecords(broken), []);
});

test('focusSpans pairs starts with ends and runs the last app to now', async () => {
  const { home, cleanup } = tempHome();
  mkdirSync(biomeUsageDir(home), { recursive: true });
  writeFileSync(`${biomeUsageDir(home)}/816000000000000`, segb(DAY));
  const r = await readBiomeUsage(home, at(11, 20));
  cleanup();
  assert.ok(r.ok);
  const spans = r.value;
  assert.deepEqual(
    spans.map((s) => [s.bundleId, (s.end - s.start) / 60_000]),
    [
      ['dev.warp.Warp-Stable', 30],
      ['com.microsoft.edgemac', 45],
      ['com.apple.loginwindow', 45],
      ['dev.warp.Warp-Stable', 20]
    ]
  );
});

test('a start with no end closes when the next app starts', () => {
  const spans = focusSpans(
    [
      { at: at(9).getTime(), starting: true, bundleId: 'a' },
      { at: at(9, 10).getTime(), starting: true, bundleId: 'b' },
      { at: at(9, 20).getTime(), starting: false, bundleId: 'b' }
    ],
    at(12).getTime()
  );
  assert.deepEqual(
    spans.map((s) => [s.bundleId, (s.end - s.start) / 60_000]),
    [
      ['a', 10],
      ['b', 10]
    ]
  );
});

test('isAway knows the lock screen and the screen saver, by bundle id and by name', () => {
  assert.ok(isAway('com.apple.loginwindow'));
  assert.ok(isAway('loginwindow'));
  assert.ok(isAway('ScreenSaverEngine'));
  assert.ok(!isAway('Warp'));
  assert.ok(!isAway(null));
});

test('readBiomeUsage reads every numbered file, and says missing without a folder', async () => {
  const { home, cleanup } = tempHome();
  try {
    assert.deepEqual(await readBiomeUsage(home, at(12)), { ok: false, reason: 'missing' });
    const dir = biomeUsageDir(home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/816000000000000`, segb(DAY.slice(0, 4)));
    writeFileSync(`${dir}/816100000000000`, segb(DAY.slice(4)));
    mkdirSync(`${dir}/tombstone`);
    const r = await readBiomeUsage(home, at(11, 20));
    assert.ok(r.ok);
    assert.equal(r.value.length, 4);
  } finally {
    cleanup();
  }
});

// chmod cannot take a folder away from its owner on Windows; Biome is the Mac's anyway.
const MAC_ONLY = { skip: process.platform !== 'darwin' };

test('readBiomeUsage says denied when the folder cannot be opened', MAC_ONLY, async () => {
  const { home, cleanup } = tempHome();
  const dir = biomeUsageDir(home);
  try {
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o000);
    const r = await readBiomeUsage(home, at(12));
    assert.deepEqual(r, { ok: false, reason: 'denied' });
  } finally {
    chmodSync(dir, 0o755);
    cleanup();
  }
});

test('usageEvent reads Screen Time records, whose clock starts in 1970', () => {
  assert.deepEqual(usageEvent(usageBody(DAY[2])), {
    at: at(9, 30).getTime(),
    starting: true,
    bundleId: 'com.microsoft.edgemac'
  });
  // A zero starting may be left out of the body: it reads as an end.
  const time = Buffer.alloc(8);
  time.writeDoubleLE(at(9).getTime() / 1000);
  assert.equal(usageEvent(Buffer.from([0x11, ...time, 0x1a, 1, 0x61]))?.starting, false);
});

test('readBiomeUsage never falls back to the front app', async () => {
  const { home, cleanup } = tempHome();
  // The front-app stream sits beside AppUsage in the same Biome folder.
  const inFocus = biomeUsageDir(home).replace('ScreenTime.AppUsage', 'App.InFocus');
  try {
    mkdirSync(inFocus, { recursive: true });
    writeFileSync(`${inFocus}/816000000000000`, segb(DAY, new Set(), body));
    assert.deepEqual(await readBiomeUsage(home, at(12)), { ok: false, reason: 'missing' });
  } finally {
    cleanup();
  }
});
