import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { appleSeconds, knowledgePath, readNowPlaying } from '../src/scanners/knowledge.ts';
import {
  decodeMusicDb,
  musicLibraryPath,
  podcastsPath,
  readMusicLibrary,
  readPodcasts
} from '../src/scanners/music-library.ts';
import {
  PLAYERS,
  libraryItems,
  musicScanner,
  nowPlayingItems,
  podcastItems
} from '../src/scanners/music.ts';
import { ctxFor, sqlite, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
const HOUR = 3_600_000;
let home: string;
let cleanup: () => void;
/** Plays at two times, the day before and the same morning. */
const pagesAt = new Date(NOW.getTime() - 26 * HOUR);
const xcodeAt = new Date(NOW.getTime() - 5 * HOUR);

before(() => {
  ({ home, cleanup } = tempHome());
  const kc = knowledgePath(home);
  mkdirSync(dirname(kc), { recursive: true });
  const s = (d: Date) => appleSeconds(d);
  sqlite(
    kc,
    [
      'create table ZSTRUCTUREDMETADATA (Z_PK integer primary key, Z_DKNOWPLAYINGMETADATAKEY__ARTIST text);',
      'create table ZOBJECT (Z_PK integer primary key, ZSTREAMNAME text, ZVALUESTRING text, ZSTARTDATE real, ZENDDATE real, ZSTRUCTUREDMETADATA integer);',
      "insert into ZSTRUCTUREDMETADATA values (1, 'The Lanterns'), (2, 'Kiln Choir');",
      `insert into ZOBJECT (ZSTREAMNAME, ZSTARTDATE, ZENDDATE, ZSTRUCTUREDMETADATA) values
        ('/media/nowPlaying', ${s(xcodeAt)}, ${s(xcodeAt) + 200}, 1),
        ('/media/nowPlaying', ${s(xcodeAt) + 300}, ${s(xcodeAt) + 500}, 1),
        ('/media/nowPlaying', ${s(pagesAt)}, ${s(pagesAt) + 200}, 2);`
    ].join('\n')
  );

  const pc = podcastsPath(home);
  mkdirSync(dirname(pc), { recursive: true });
  sqlite(
    pc,
    [
      'create table ZMTPODCAST (Z_PK integer primary key, ZTITLE text, ZSUBSCRIBED integer);',
      'create table ZMTEPISODE (Z_PK integer primary key, ZPODCAST integer, ZPLAYCOUNT integer, ZLASTDATEPLAYED real);',
      "insert into ZMTPODCAST values (1, 'Garden Hour', 1), (2, 'Old Show', 0), (3, 'Quiet Follow', 1);",
      `insert into ZMTEPISODE values (1, 1, 2, ${appleSeconds(xcodeAt)}), (2, 1, 1, null), (3, 2, 0, null);`
    ].join('\n')
  );

  writeMusicDb(musicLibraryPath(home), [
    { artist: 'The Lanterns', genre: 'Folk', plays: 9 },
    { artist: 'The Lanterns', genre: 'Folk', plays: 3 },
    { artist: 'Kiln Choir', genre: 'Choral', plays: 0 },
    { artist: 'Ünïcode Band', genre: 'Folk', plays: 1 }
  ]);
});

after(() => cleanup());

/** One boma string record: UTF-16 text after a 36-byte head. */
function bomaString(sub: number, text: string): Buffer {
  const body = Buffer.from(text, 'utf16le');
  const b = Buffer.alloc(36 + body.length);
  b.write('boma', 0, 'latin1');
  b.writeUInt32LE(20, 4);
  b.writeUInt32LE(b.length, 8);
  b.writeUInt32LE(sub, 12);
  b.writeUInt32LE(1, 20);
  b.writeUInt32LE(body.length, 24);
  body.copy(b, 36);
  return b;
}

function bomaPlays(plays: number, lastHfs: number): Buffer {
  const b = Buffer.alloc(72);
  b.write('boma', 0, 'latin1');
  b.writeUInt32LE(20, 4);
  b.writeUInt32LE(72, 8);
  b.writeUInt32LE(0x17, 12);
  b.writeUInt32LE(lastHfs, 28);
  b.writeUInt32LE(plays, 32);
  return b;
}

/** A Library.musicdb in the real layout: hfma header, then scrambled, compressed records. */
function writeMusicDb(path: string, tracks: { artist: string; genre: string; plays: number }[]) {
  const records: Buffer[] = [Buffer.from('hsma' + '\0'.repeat(60), 'latin1')];
  for (const t of tracks) {
    const children = Buffer.concat([
      bomaString(0x2, 'A Song'),
      bomaString(0x4, t.artist),
      bomaString(0x5, t.genre),
      bomaPlays(t.plays, t.plays ? 3_877_000_000 : 0)
    ]);
    const head = Buffer.alloc(376);
    head.write('itma', 0, 'latin1');
    head.writeUInt32LE(376, 4);
    head.writeUInt32LE(376 + children.length, 8);
    head.writeUInt32LE(4, 12);
    records.push(head, children);
  }
  const packed = deflateSync(Buffer.concat(records));
  const header = Buffer.alloc(160);
  header.write('hfma', 0, 'latin1');
  header.writeUInt32LE(160, 4);
  header.writeUInt32LE(160 + packed.length, 8);
  header.writeUInt32LE(102_400, 84);
  const n = Math.min(102_400, packed.length - (packed.length % 16));
  const c = createCipheriv('aes-128-ecb', Buffer.from('BHUILuilfghuila3', 'latin1'), null);
  c.setAutoPadding(false);
  const scrambled = Buffer.concat([c.update(packed.subarray(0, n)), c.final(), packed.subarray(n)]);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Buffer.concat([header, scrambled]));
}

test('now playing history gives artists and play counts', async () => {
  const r = await readNowPlaying(home, NOW);
  assert.ok(r.ok && r.value);
  const items = nowPlayingItems(r.value);
  assert.deepEqual(
    items.map((i) => [i.label, i.facts?.plays30d]),
    [
      ['The Lanterns', 2],
      ['Kiln Choir', 1]
    ]
  );
});

test('the Apple Music library decodes into artists, genres and play counts', async () => {
  const r = await readMusicLibrary(home);
  assert.ok(r.ok);
  assert.equal(r.tracks.length, 4);
  const items = libraryItems(r.tracks);
  const lib = items.find((i) => i.kind === 'music-library');
  assert.deepEqual(lib?.facts, { tracks: 4, artists: 3, plays: 13 });
  const artists = items.filter((i) => i.kind === 'artist');
  assert.deepEqual(
    artists.map((a) => [a.label, a.facts?.plays, a.facts?.tracks]),
    [
      ['The Lanterns', 12, 2],
      ['Ünïcode Band', 1, 1],
      ['Kiln Choir', 0, 1]
    ]
  );
  assert.ok(artists[0].facts?.lastPlayed);
  const folk = items.find((i) => i.kind === 'genre' && i.key === 'Folk');
  assert.equal(folk?.facts?.plays, 13);
  assert.equal(decodeMusicDb(Buffer.from('not a library at all, really not one')), null);
});

test('Podcasts: followed and played shows, never unplayed unfollowed ones', async () => {
  const r = await readPodcasts(home);
  assert.ok(r.ok && r.value);
  const items = podcastItems(r.value);
  assert.deepEqual(
    items.map((i) => [i.label, i.facts?.subscribed, i.facts?.plays]),
    [
      ['Garden Hour', true, 3],
      ['Quiet Follow', true, 0]
    ]
  );
});

test('music scanner reads the library and podcasts, and the history only with Full Disk Access', async () => {
  // No player is asked anything in a test.
  const players = PLAYERS.splice(0);
  try {
    const without = await musicScanner.run(ctxFor(home, [], NOW));
    assert.ok(without.some((i) => i.kind === 'music-library'));
    assert.ok(without.some((i) => i.kind === 'podcast'));
    assert.ok(!without.some((i) => i.key.startsWith('now-playing:')));
    const withFda = await musicScanner.run(ctxFor(home, [], NOW, { fullDisk: true }));
    assert.ok(withFda.some((i) => i.key === 'now-playing:The Lanterns'));
  } finally {
    PLAYERS.push(...players);
  }
});
