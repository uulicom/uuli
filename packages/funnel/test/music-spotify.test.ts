import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  artistsInMetadata,
  findSpotifyExports,
  parsePlayHistory,
  readSpotifyExport,
  readSpotifyLocal,
  spotifyUsersDir,
  streamsFromJson,
  unsnappy,
  type Track
} from '../src/scanners/music-library.ts';
import {
  APP_ROOTS,
  PLAYERS,
  findMusicApps,
  libraryItems,
  mainArtist,
  musicScanner,
  spotifyExportStatus,
  spotifyItems
} from '../src/scanners/music.ts';
import { ctxFor, notMac, tempHome } from './helpers.ts';

const NOW = new Date('2026-11-18T12:00:00Z');
let home: string;
let cleanup: () => void;

// Fictional ids and names only.
const id = (c: string) => c.repeat(22);
const T1 = `spotify:track:${id('a')}`;
const T2 = `spotify:track:${id('b')}`;
const T3 = `spotify:track:${id('c')}`;
const T4 = `spotify:track:${id('d')}`;

// ---- small protobuf, snappy and LevelDB writers for the fixtures ----

function vint(n: number): Buffer {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Buffer.from(out);
}
const pbBytes = (field: number, v: Buffer | string) => {
  const b = Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8');
  return Buffer.concat([vint(field * 8 + 2), vint(b.length), b]);
};
const pbInt = (field: number, n: number) => Buffer.concat([vint(field * 8), vint(n)]);

/** A cached track's metadata in Spotify's shape: album and artists as name plus id. */
function trackMeta(name: string, artists: string[]): Buffer {
  const inner = Buffer.concat([
    pbBytes(1, 'x0'),
    pbBytes(2, name),
    pbBytes(4, Buffer.concat([pbBytes(1, 'Some Album'), pbBytes(2, `spotify:album:${id('z')}`)])),
    ...artists.map((a, i) =>
      pbBytes(5, Buffer.concat([pbBytes(1, a), pbBytes(2, `spotify:artist:${id(String(i))}`)]))
    )
  ]);
  return Buffer.concat([
    pbInt(1, 1),
    pbBytes(2, Buffer.concat([pbBytes(1, 'f'.repeat(40)), pbBytes(2, inner)]))
  ]);
}

/** Snappy with literals only: valid input for the decoder's literal paths. */
function snappyLiterals(b: Buffer): Buffer {
  const parts: Buffer[] = [vint(b.length)];
  for (let i = 0; i < b.length; i += 200) {
    const chunk = b.subarray(i, i + 200);
    parts.push(
      chunk.length <= 60
        ? Buffer.from([(chunk.length - 1) << 2])
        : Buffer.from([60 << 2, chunk.length - 1]),
      chunk
    );
  }
  return Buffer.concat(parts);
}

function internal(key: string, seq: number, live = true): Buffer {
  const k = Buffer.from(key, 'latin1');
  const t = Buffer.alloc(8);
  t.writeUInt32LE(((seq & 0xffffff) << 8) | (live ? 1 : 0), 0);
  t.writeUInt32LE(Math.floor(seq / 2 ** 24), 4);
  return Buffer.concat([k, t]);
}

function block(entries: [Buffer, Buffer][]): Buffer {
  const parts = entries.map(([k, v]) =>
    Buffer.concat([vint(0), vint(k.length), vint(v.length), k, v])
  );
  const tail = Buffer.alloc(8);
  tail.writeUInt32LE(0, 0);
  tail.writeUInt32LE(1, 4);
  return Buffer.concat([...parts, tail]);
}

/** A LevelDB table: one data block (snappy or plain), an index block, the footer. */
function table(entries: [string, number, Buffer | null][], compress: boolean): Buffer {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const raw = block(
    sorted.map(([k, seq, v]) => [internal(k, seq, v !== null), v ?? Buffer.alloc(0)])
  );
  const data = compress ? snappyLiterals(raw) : raw;
  const out: Buffer[] = [data, Buffer.from([compress ? 1 : 0, 0, 0, 0, 0])];
  const meta = block([]);
  const metaOffset = data.length + 5;
  out.push(meta, Buffer.alloc(5));
  const index = block([[internal('\xff', 0), Buffer.concat([vint(0), vint(data.length)])]]);
  const indexOffset = metaOffset + meta.length + 5;
  out.push(index, Buffer.alloc(5));
  const footer = Buffer.alloc(48);
  Buffer.concat([vint(metaOffset), vint(meta.length), vint(indexOffset), vint(index.length)]).copy(
    footer
  );
  Buffer.from('57fb808b247547db', 'hex').copy(footer, 40);
  out.push(footer);
  return Buffer.concat(out);
}

/** A LevelDB log with one write batch in one full record. */
function logFile(seq: number, writes: [string, Buffer | null][]): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt32LE(seq, 0);
  head.writeUInt32LE(writes.length, 8);
  const body = Buffer.concat([
    head,
    ...writes.map(([k, v]) =>
      v
        ? Buffer.concat([
            Buffer.from([1]),
            vint(k.length),
            Buffer.from(k, 'latin1'),
            vint(v.length),
            v
          ])
        : Buffer.concat([Buffer.from([0]), vint(k.length), Buffer.from(k, 'latin1')])
    )
  ]);
  const rec = Buffer.alloc(7);
  rec.writeUInt16LE(body.length, 4);
  rec[6] = 1;
  return Buffer.concat([rec, body]);
}

const key = (prefix: string, uri: string) => `${prefix}${String.fromCharCode(uri.length)}${uri}`;

before(() => {
  ({ home, cleanup } = tempHome());
  const user = join(spotifyUsersDir(home), 'listener-user');
  const ldb = join(user, 'primary.ldb');
  mkdirSync(ldb, { recursive: true });
  const secs = (d: string) => Date.parse(d) / 1000;
  const play = (uri: string, at: string) =>
    pbBytes(1, Buffer.concat([pbBytes(1, uri), pbBytes(3, 'ctx'), pbBytes(4, pbInt(1, secs(at)))]));
  writeFileSync(
    join(user, 'list_player_play_history'),
    Buffer.concat([
      play(T1, '2026-11-01T10:00:00Z'),
      play(T1, '2026-11-02T10:00:00Z'),
      play(T2, '2026-11-10T10:00:00Z'),
      play(`spotify:track:${id('q')}`, '2026-11-11T10:00:00Z')
    ])
  );
  writeFileSync(
    join(ldb, '000010.ldb'),
    table(
      [
        [key('!xmeta#cache#\x01\xd3#', T1), 5, trackMeta('Song One', ['The Lanterns'])],
        [
          key('!xmeta#cache#\x01\xd3#', T2),
          6,
          trackMeta('Song Two', ['Kiln Choir', 'The Lanterns'])
        ],
        [key('!xmeta#cache#\x01\xd3#', T3), 7, trackMeta('Song Three', ['Harbor Lights'])],
        [key('!col#col#', T3), 8, Buffer.from([1])],
        [key('!col#col.albtrk#', T4), 9, Buffer.from([1])],
        [key('!rp#trk#', T3), 10, Buffer.from([1])],
        [key('!pl#cinfo#', `spotify:playlist:${id('p')}`), 11, Buffer.from([1])]
      ],
      true
    )
  );
  // The log is newer: it removes one saved track and adds the metadata for another.
  writeFileSync(
    join(ldb, '000011.log'),
    logFile(20, [
      [key('!col#col.albtrk#', T4), null],
      [key('!xmeta#cache#\x01\xd3#', T4), trackMeta('Song Four', ['Old Pier'])]
    ])
  );
  writeFileSync(join(ldb, 'LOCK'), '');
});

after(() => cleanup());

test('snappy: literals, copies and overlapping runs; bad input gives null', () => {
  const copy = Buffer.from([12, 3 << 2, ...Buffer.from('abcd'), (4 << 2) | 1, 4]);
  assert.equal(unsnappy(copy)?.toString(), 'abcdabcdabcd');
  const run = Buffer.from([6, 0, 0x61, (1 << 2) | 1, 1]);
  assert.equal(unsnappy(run)?.toString(), 'aaaaaa');
  assert.equal(unsnappy(Buffer.from([20, (4 << 2) | 1, 9])), null);
  assert.equal(unsnappy(snappyLiterals(Buffer.alloc(500, 7)))?.length, 500);
});

test('the play history gives track ids and start times', async () => {
  const plays = parsePlayHistory(
    Buffer.concat([
      pbBytes(1, Buffer.concat([pbBytes(1, T1), pbBytes(4, pbInt(1, 1_790_000_000))]))
    ])
  );
  assert.deepEqual(plays, [{ track: T1, at: new Date(1_790_000_000_000).toISOString() }]);
  assert.deepEqual(artistsInMetadata(trackMeta('S', ['A', 'B'])), ['A', 'B']);
});

test("Spotify's cache resolves plays and saved tracks to artists, and a newer deletion wins", async () => {
  const r = await readSpotifyLocal(home);
  assert.ok(r.ok);
  const v = r.value;
  assert.equal(v.accounts, 1);
  assert.equal(v.plays.length, 4);
  assert.deepEqual(v.saved, [T3], 'the saved album track deleted in the log is gone');
  assert.deepEqual(v.recent, [T3]);
  assert.equal(v.playlists, 1);
  assert.deepEqual(v.artists.get(T2), ['Kiln Choir', 'The Lanterns']);
  assert.deepEqual(v.artists.get(T4), ['Old Pier'], 'metadata written only to the log still reads');
  const none = await readSpotifyLocal(join(home, 'nowhere'));
  assert.deepEqual(none, { ok: false, why: 'missing' });
});

/** Fictional export rows, with the network fields Spotify includes, which must never come out. */
const extended = [
  {
    // UTC noon, so the play is in June in every time zone.
    ts: '2025-06-01T12:00:00Z',
    ms_played: 200_000,
    master_metadata_track_name: 'Song One',
    master_metadata_album_artist_name: 'The Lanterns',
    master_metadata_album_album_name: 'Lamps',
    ip_addr: '203.0.113.9',
    conn_country: 'ZZ',
    username: 'listener'
  },
  {
    ts: '2025-06-02T08:00:00Z',
    ms_played: 200_000,
    master_metadata_track_name: 'Song One',
    master_metadata_album_artist_name: 'The Lanterns',
    ip_addr: '203.0.113.9'
  },
  {
    ts: '2025-07-02T08:00:00Z',
    ms_played: 5_000,
    master_metadata_track_name: 'Song Two',
    master_metadata_album_artist_name: 'Kiln Choir feat. Guest',
    ip_addr: '203.0.113.9'
  },
  {
    ts: '2025-07-03T08:00:00Z',
    ms_played: 120_000,
    master_metadata_track_name: 'Song Two',
    master_metadata_album_artist_name: 'Kiln Choir',
    ip_addr: '203.0.113.9'
  },
  {
    ts: '2025-07-04T08:00:00Z',
    ms_played: 1_800_000,
    master_metadata_track_name: null,
    episode_name: 'Ep 1',
    episode_show_name: 'Garden Hour',
    ip_addr: '203.0.113.9'
  }
];
const account = [
  {
    endTime: '2025-07-03 08:00',
    artistName: 'Kiln Choir',
    trackName: 'Song Two',
    msPlayed: 120_000
  },
  { endTime: '2025-08-01 09:30', artistName: 'Harbor Lights', trackName: 'Tide', msPlayed: 60_000 }
];

test('export rows: both shapes read, network fields never kept', () => {
  const s = streamsFromJson(JSON.stringify(extended));
  assert.equal(s.length, 5);
  assert.ok(!JSON.stringify(s).includes('203.0.113'));
  assert.ok(!JSON.stringify(s).includes('ZZ'));
  const a = streamsFromJson(JSON.stringify(account));
  assert.equal(a[1].at, '2025-08-01T09:30:00.000Z');
  assert.deepEqual(streamsFromJson('not json'), []);
});

test('an unpacked Spotify export is found, and each stream counts once', async () => {
  const downloads = join(home, 'Downloads');
  const deep = join(downloads, 'my_spotify_data', 'Spotify Extended Streaming History');
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'Streaming_History_Audio_2025_0.json'), JSON.stringify(extended));
  const acct = join(downloads, 'my_spotify_data', 'Spotify Account Data');
  mkdirSync(acct, { recursive: true });
  writeFileSync(join(acct, 'StreamingHistory_music_0.json'), JSON.stringify(account));
  const files = await findSpotifyExports([downloads], false);
  assert.equal(files.length, 2);
  const streams = await readSpotifyExport(files);
  // Five extended rows, plus only the account row that came after the extended history.
  assert.equal(streams.length, 6);
  const status = await spotifyExportStatus([downloads]);
  assert.equal(status.found, true);
  assert.deepEqual(status.kinds.sort(), ['account', 'extended']);
  assert.equal((await spotifyExportStatus([join(home, 'nowhere')])).found, false);
});

test(
  'a zipped Spotify export is found, and a stream in it and unpacked counts once',
  { skip: notMac('zip and unzip') },
  async () => {
    const downloads = join(home, 'Downloads');
    // The same export as above again, inside the zip it came in.
    const zipDir = join(home, 'Desktop');
    mkdirSync(zipDir, { recursive: true });
    execFileSync(
      '/usr/bin/zip',
      ['-q', '-r', join(zipDir, 'my_spotify_data.zip'), 'my_spotify_data'],
      { cwd: downloads }
    );
    const files = await findSpotifyExports([downloads, zipDir], false);
    assert.equal(files.length, 4);
    assert.equal(files.filter((f) => f.member).length, 2);
    const streams = await readSpotifyExport(files);
    // Five extended rows, plus only the account row that came after the extended history.
    assert.equal(streams.length, 6);
    const status = await spotifyExportStatus([zipDir]);
    assert.equal(status.found, true);
    assert.deepEqual(status.kinds.sort(), ['account', 'extended']);
  }
);

test('Spotify items: one per artist from the export and the cache, with months and a summary', async () => {
  const local = await readSpotifyLocal(home);
  assert.ok(local.ok);
  const streams = await readSpotifyExport(
    await findSpotifyExports([join(home, 'Downloads')], false)
  );
  const items = spotifyItems(local.value, streams, true, NOW);
  const artist = (n: string) => items.find((i) => i.kind === 'artist' && i.label === n);
  const lanterns = artist('The Lanterns');
  assert.equal(lanterns?.facts?.provider, 'spotify');
  assert.equal(lanterns?.facts?.plays, 2);
  assert.equal(lanterns?.facts?.['m2025-06'], 2);
  assert.equal(lanterns?.facts?.recentPlays, 3, 'two plays of one track, one of a shared track');
  assert.equal(lanterns?.weight, 5);
  assert.equal(lanterns?.facts?.rank, 1);
  const kiln = artist('Kiln Choir');
  assert.equal(
    kiln?.facts?.plays,
    1,
    'a five-second skip is not a play; "feat." folds into the artist'
  );
  assert.equal(artist('Harbor Lights')?.facts?.saved, 1);
  assert.ok(items.some((i) => i.kind === 'podcast' && i.key === 'spotify:Garden Hour'));
  assert.ok(items.some((i) => i.kind === 'track' && i.label === 'Song One'));
  const summary = items.find((i) => i.kind === 'music-library' && i.key === 'spotify');
  assert.equal(summary?.facts?.export, true);
  assert.equal(summary?.facts?.recentPlays, 4);
  assert.equal(summary?.facts?.recentResolved, 3);
  assert.equal(summary?.facts?.saved, 1);
  assert.ok(!JSON.stringify(items).includes('203.0.113'));
  const bare = spotifyItems(null, [], false, NOW);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].facts?.export, false);
});

test('Apple Music: every artist, weighted by plays and ranked, with albums by plays', () => {
  const tracks: Track[] = [];
  for (let i = 0; i < 60; i++)
    tracks.push({
      artist: `Band ${i}`,
      album: `Record ${i}`,
      albumArtist: '',
      genre: 'Folk',
      plays: i,
      lastPlayed: null
    });
  tracks.push({
    artist: 'Band 59 feat. Someone',
    album: 'Record 59',
    albumArtist: 'Band 59',
    genre: 'Folk',
    plays: 3,
    // Local noon, so the day is the same in any time zone.
    lastPlayed: new Date(2026, 10, 1, 12).toISOString()
  });
  const items = libraryItems(tracks);
  const artists = items.filter((i) => i.kind === 'artist');
  assert.equal(artists.length, 60, 'no cap: every artist is an item');
  assert.equal(artists[0].label, 'Band 59');
  assert.equal(artists[0].weight, 62);
  assert.deepEqual(
    [
      artists[0].facts?.rank,
      artists[0].facts?.provider,
      artists[0].facts?.tracks,
      artists[0].facts?.lastPlayed
    ],
    [1, 'apple-music', 2, '2026-11-01']
  );
  assert.equal(artists.at(-1)?.facts?.rank, null, 'an unplayed artist has no rank');
  const albums = items.filter((i) => i.kind === 'album');
  assert.equal(albums.length, 59, 'albums with plays only');
  assert.equal(albums[0].facts?.plays, 62);
  assert.equal(mainArtist('A ft. B'), 'A');
  assert.equal(mainArtist('Feat'), 'Feat');
});

test('music apps: found in the app folders and browser web apps, never launched', async () => {
  const roots = APP_ROOTS.splice(0);
  try {
    mkdirSync(join(home, 'Applications', 'Chrome Apps.localized', 'YouTube Music.app'), {
      recursive: true
    });
    mkdirSync(join(home, 'Applications', 'TIDAL.app'), { recursive: true });
    mkdirSync(join(home, 'Applications', 'Notes Plus.app'), { recursive: true });
    const found = await findMusicApps(home);
    assert.deepEqual(found.map((f) => f.id).sort(), ['tidal', 'youtube-music']);
  } finally {
    APP_ROOTS.push(...roots);
  }
});

test('music scanner: cache, export and apps together, with no real app or player asked', async () => {
  const roots = APP_ROOTS.splice(0);
  const players = PLAYERS.splice(0);
  try {
    const items = await musicScanner.run(ctxFor(home, [join(home, 'Downloads')], NOW));
    assert.ok(items.some((i) => i.kind === 'music-app' && i.key === 'tidal'));
    assert.ok(items.some((i) => i.kind === 'artist' && i.facts?.provider === 'spotify'));
    assert.equal(
      items.find((i) => i.key === 'spotify' && i.kind === 'music-library')?.facts?.export,
      true
    );
    assert.match(musicScanner.summarize?.(items) ?? '', /Spotify artists/);
  } finally {
    APP_ROOTS.push(...roots);
    PLAYERS.push(...players);
  }
});
