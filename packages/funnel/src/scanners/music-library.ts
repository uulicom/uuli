// The user's music, read from files on disk without asking any app:
// - Apple Music's Library.musicdb, scrambled with a fixed, publicly documented
//   key and compressed; we undo both in memory and read artist, album, genre
//   and play counts.
// - Podcasts, a SQLite database, copied and queried.
// - Spotify's own cache on this Mac: its last 200 plays and the track names it
//   keeps beside them (a LevelDB, copied first), so plays resolve to artists
//   without the network.
// - A Spotify data export the user downloaded into a picked folder.
// A refusal is a quiet skip.
import { constants } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { run } from '../util/exec.ts';
import { APPLE_EPOCH_OFFSET, queryCopy, type CopyResult, type Row } from '../util/sqlite.ts';
import { isDenied, list } from '../util/fs.ts';

/** The key every Music install uses for the start of Library.musicdb. */
const MUSICDB_KEY = Buffer.from('BHUILuilfghuila3', 'latin1');
/** Seconds between 1904-01-01 (the classic Mac epoch) and 1970-01-01. */
const HFS_EPOCH_OFFSET = 2_082_844_800;

const BOMA_ALBUM = 0x3;
const BOMA_ARTIST = 0x4;
const BOMA_GENRE = 0x5;
const BOMA_PLAYS = 0x17;
const BOMA_ALBUM_ARTIST = 0x1b;

export interface Track {
  artist: string;
  album: string;
  /** The album's artist, which stays the same across a compilation's guests. */
  albumArtist: string;
  genre: string;
  plays: number;
  /** ISO date of the last play, when known. */
  lastPlayed: string | null;
}

export function musicLibraryPath(home: string): string {
  return join(home, 'Music', 'Music', 'Music Library.musiclibrary', 'Library.musicdb');
}

/** Undoes the scrambling and compression, giving the record stream. */
export function decodeMusicDb(file: Buffer): Buffer | null {
  if (file.length < 104 || file.toString('latin1', 0, 4) !== 'hfma') return null;
  const header = file.readUInt32LE(4);
  // The header says how many bytes after it are scrambled; older files use 100 KB.
  const cryptSize = file.readUInt32LE(84) || 102_400;
  const body = file.subarray(header);
  const n = Math.min(cryptSize, body.length - (body.length % 16));
  try {
    const d = createDecipheriv('aes-128-ecb', MUSICDB_KEY, null);
    d.setAutoPadding(false);
    const plain = Buffer.concat([d.update(body.subarray(0, n)), d.final(), body.subarray(n)]);
    return inflateSync(plain);
  } catch {
    return null;
  }
}

function bomaString(buf: Buffer, at: number, len: number): string | null {
  if (len < 36) return null;
  const encoding = buf.readUInt32LE(at + 20);
  const size = buf.readUInt32LE(at + 24);
  if (size <= 0 || at + 36 + size > at + len) return null;
  if (encoding === 1) return buf.toString('utf16le', at + 36, at + 36 + size);
  if (encoding === 2) return buf.toString('utf8', at + 36, at + 36 + size);
  return null;
}

/** Every track's artist, album, genre and play count from the decoded record stream. */
export function parseTracks(buf: Buffer): Track[] {
  const tracks: Track[] = [];
  let i = 0;
  while (i + 16 <= buf.length) {
    if (buf.toString('latin1', i, i + 4) !== 'itma') {
      i++;
      continue;
    }
    const headerLen = buf.readUInt32LE(i + 4);
    const total = buf.readUInt32LE(i + 8);
    // The four letters can turn up inside a name; a real record has a sane header.
    if (headerLen < 16 || headerLen > 4096 || total < headerLen || total > 1_048_576) {
      i++;
      continue;
    }
    const end = Math.min(buf.length, i + Math.max(total, headerLen));
    const t: Track = {
      artist: '',
      album: '',
      albumArtist: '',
      genre: '',
      plays: 0,
      lastPlayed: null
    };
    let j = i + headerLen;
    while (j + 16 <= end && buf.toString('latin1', j, j + 4) === 'boma') {
      const len = buf.readUInt32LE(j + 8);
      const sub = buf.readUInt32LE(j + 12);
      if (len < 16) break;
      if (sub === BOMA_ARTIST) t.artist = bomaString(buf, j, len) ?? '';
      else if (sub === BOMA_ALBUM) t.album = bomaString(buf, j, len) ?? '';
      else if (sub === BOMA_ALBUM_ARTIST) t.albumArtist = bomaString(buf, j, len) ?? '';
      else if (sub === BOMA_GENRE) t.genre = bomaString(buf, j, len) ?? '';
      else if (sub === BOMA_PLAYS && len >= 36) {
        t.plays = buf.readUInt32LE(j + 32);
        const last = buf.readUInt32LE(j + 28);
        if (last > HFS_EPOCH_OFFSET)
          t.lastPlayed = new Date((last - HFS_EPOCH_OFFSET) * 1000).toISOString();
      }
      j += len;
    }
    if (t.artist || t.genre || t.plays) tracks.push(t);
    i = Math.max(j, i + 4);
  }
  return tracks;
}

export type LibraryRead =
  { ok: true; tracks: Track[] } | { ok: false; why: 'missing' | 'denied' | 'unreadable' };

export async function readMusicLibrary(home: string): Promise<LibraryRead> {
  let file: Buffer;
  try {
    file = await readFile(musicLibraryPath(home));
  } catch (err) {
    return { ok: false, why: isDenied(err) ? 'denied' : 'missing' };
  }
  const decoded = decodeMusicDb(file);
  if (!decoded) return { ok: false, why: 'unreadable' };
  return { ok: true, tracks: parseTracks(decoded) };
}

export function podcastsPath(home: string): string {
  return join(
    home,
    'Library',
    'Group Containers',
    '243LU875E5.groups.com.apple.podcasts',
    'Documents',
    'MTLibrary.sqlite'
  );
}

/** One row per show: title, followed, episodes played and plays. */
export const PODCASTS_SQL = `select p.ZTITLE as title, coalesce(p.ZSUBSCRIBED, 0) as subscribed, count(e.Z_PK) as episodes, coalesce(sum(e.ZPLAYCOUNT), 0) as plays, max(e.ZLASTDATEPLAYED) as last from ZMTPODCAST p left join ZMTEPISODE e on e.ZPODCAST = p.Z_PK where p.ZTITLE is not null group by p.Z_PK order by plays desc, subscribed desc limit 60;`;

export function readPodcasts(home: string): Promise<CopyResult<Row[] | null>> {
  return queryCopy(podcastsPath(home), PODCASTS_SQL);
}

/** Apple seconds (since 2001) as an ISO date, or null. */
export function appleDate(v: unknown): string | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date((n + APPLE_EPOCH_OFFSET) * 1000).toISOString();
}

// ---------------------------------------------------------------------------
// Spotify's cache on this Mac.
//
// Spotify keeps two things we can read without decryption or the network:
// `list_player_play_history`, its last 200 plays as track ids with times, and
// `primary.ldb`, a LevelDB whose metadata cache holds each track's name, album
// and artists beside its id, plus the saved tracks and a recently played index.
// The `cached` file next to them is encrypted and is never opened, nor is the
// top-level `prefs`, which holds sign-in tokens.

export function spotifyUsersDir(home: string): string {
  return join(home, 'Library', 'Application Support', 'Spotify', 'PersistentCache', 'Users');
}

/** A protobuf or LevelDB varint at `o`: [value, next offset]. Throws past the end. */
export function varint(b: Buffer, o: number): [number, number] {
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 10; i++) {
    if (o >= b.length) throw new RangeError('varint past end');
    const x = b[o++];
    value += (x & 0x7f) * 2 ** shift;
    shift += 7;
    if (!(x & 0x80)) return [value, o];
  }
  throw new RangeError('varint too long');
}

/** Snappy, the block compression LevelDB uses. Null when the input is not valid. */
export function unsnappy(src: Buffer): Buffer | null {
  try {
    let [len, p] = varint(src, 0);
    if (len > 64 * 1024 * 1024) return null;
    const out = Buffer.alloc(len);
    let o = 0;
    while (p < src.length) {
      const tag = src[p++];
      const type = tag & 3;
      if (type === 0) {
        let n = tag >>> 2;
        if (n >= 60) {
          const bytes = n - 59;
          n = src.readUIntLE(p, bytes);
          p += bytes;
        }
        n += 1;
        if (p + n > src.length || o + n > len) return null;
        src.copy(out, o, p, p + n);
        p += n;
        o += n;
        continue;
      }
      let n: number;
      let off: number;
      if (type === 1) {
        n = ((tag >>> 2) & 7) + 4;
        off = ((tag >>> 5) << 8) | src[p++];
      } else if (type === 2) {
        n = (tag >>> 2) + 1;
        off = src.readUInt16LE(p);
        p += 2;
      } else {
        n = (tag >>> 2) + 1;
        off = src.readUInt32LE(p);
        p += 4;
      }
      if (off === 0 || off > o || o + n > len) return null;
      // A copy may overlap what it writes (a run), so short offsets go byte by byte.
      if (off >= n) out.copy(out, o, o - off, o - off + n);
      else for (let k = 0; k < n; k++) out[o + k] = out[o - off + k];
      o += n;
    }
    return o === len ? out : null;
  } catch {
    return null;
  }
}

/** One LevelDB entry: the user key, its value (null for a deletion) and its sequence number. */
export type LdbEntry = (key: string, value: Buffer | null, seq: number) => void;

/** Splits an internal key into the user key, sequence number and whether it is a deletion. */
function internalKey(k: Buffer): [string, number, boolean] {
  const n = k.length - 8;
  const lo = k.readUInt32LE(n);
  const hi = k.readUInt32LE(n + 4);
  return [k.toString('latin1', 0, n), hi * 2 ** 24 + (lo >>> 8), (lo & 0xff) === 0];
}

function blockEntries(block: Buffer, fn: (key: Buffer, value: Buffer) => void): void {
  if (block.length < 4) return;
  const restarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - 4 * restarts;
  let p = 0;
  let last = Buffer.alloc(0);
  while (p < end) {
    let shared: number;
    let own: number;
    let size: number;
    [shared, p] = varint(block, p);
    [own, p] = varint(block, p);
    [size, p] = varint(block, p);
    const key = Buffer.concat([last.subarray(0, shared), block.subarray(p, p + own)]);
    p += own;
    fn(key, block.subarray(p, p + size));
    p += size;
    last = key;
  }
}

function tableBlock(file: Buffer, offset: number, size: number): Buffer | null {
  if (offset + size + 1 > file.length) return null;
  const raw = file.subarray(offset, offset + size);
  const kind = file[offset + size];
  if (kind === 0) return raw;
  if (kind === 1) return unsnappy(raw);
  return null;
}

/** Every entry in one LevelDB table file (.ldb). A damaged block is skipped. */
export function readLdbTable(file: Buffer, fn: LdbEntry): void {
  if (file.length < 48) return;
  const footer = file.subarray(file.length - 48);
  let p = 0;
  let indexOffset: number;
  let indexSize: number;
  [, p] = varint(footer, p);
  [, p] = varint(footer, p);
  [indexOffset, p] = varint(footer, p);
  [indexSize] = varint(footer, p);
  const index = tableBlock(file, indexOffset, indexSize);
  if (!index) return;
  const handles: [number, number][] = [];
  blockEntries(index, (_k, v) => {
    const [offset, q] = varint(v, 0);
    handles.push([offset, varint(v, q)[0]]);
  });
  for (const [offset, size] of handles) {
    const block = tableBlock(file, offset, size);
    if (!block) continue;
    try {
      blockEntries(block, (k, v) => {
        if (k.length < 8) return;
        const [key, seq, deleted] = internalKey(k);
        fn(key, deleted ? null : v, seq);
      });
    } catch {
      // One bad block costs only its own entries.
    }
  }
}

/** Every write in a LevelDB log file (.log), the newest entries not yet in a table. */
export function readLdbLog(file: Buffer, fn: LdbEntry): void {
  const records: Buffer[] = [];
  let parts: Buffer[] = [];
  for (let block = 0; block < file.length; block += 32_768) {
    const end = Math.min(block + 32_768, file.length);
    let p = block;
    while (p + 7 <= end) {
      const len = file.readUInt16LE(p + 4);
      const type = file[p + 6];
      if (type === 0 || p + 7 + len > end) break;
      const data = file.subarray(p + 7, p + 7 + len);
      if (type === 1) records.push(data);
      else if (type === 2) parts = [data];
      else if (type === 3) parts.push(data);
      else if (type === 4) records.push(Buffer.concat([...parts, data]));
      p += 7 + len;
    }
  }
  for (const r of records) {
    if (r.length < 12) continue;
    const base = r.readUInt32LE(4) * 2 ** 32 + r.readUInt32LE(0);
    const count = r.readUInt32LE(8);
    let p = 12;
    try {
      for (let i = 0; i < count && p < r.length; i++) {
        const tag = r[p++];
        let n: number;
        [n, p] = varint(r, p);
        const key = r.toString('latin1', p, p + n);
        p += n;
        if (tag === 1) {
          [n, p] = varint(r, p);
          fn(key, r.subarray(p, p + n), base + i);
          p += n;
        } else fn(key, null, base + i);
      }
    } catch {
      // A torn write at the end of the log is normal while Spotify runs.
    }
  }
}

type PbField = { field: number; value: number | Buffer };

/** A protobuf message's top-level fields, or null when the bytes are not one. */
export function pbFields(b: Buffer): PbField[] | null {
  const out: PbField[] = [];
  let o = 0;
  try {
    while (o < b.length) {
      let key: number;
      [key, o] = varint(b, o);
      const field = Math.floor(key / 8);
      const wire = key & 7;
      if (field === 0) return null;
      if (wire === 0) {
        let v: number;
        [v, o] = varint(b, o);
        out.push({ field, value: v });
      } else if (wire === 2) {
        let n: number;
        [n, o] = varint(b, o);
        if (o + n > b.length) return null;
        out.push({ field, value: b.subarray(o, o + n) });
        o += n;
      } else if (wire === 1) o += 8;
      else if (wire === 5) o += 4;
      else return null;
    }
  } catch {
    return null;
  }
  return o === b.length ? out : null;
}

const TRACK_URI = /spotify:track:[A-Za-z0-9]{22}/;

/**
 * Artist names in a cached track's metadata. Each artist is a small message
 * whose field 1 is the name and field 2 the artist's id; we look for that
 * shape a few levels down rather than trusting one fixed path, so a new
 * cache version that moves it still reads.
 */
export function artistsInMetadata(b: Buffer, depth = 0, out: string[] = []): string[] {
  const fields = depth > 5 ? null : pbFields(b);
  if (!fields) return out;
  const name = fields.find((f) => f.field === 1 && Buffer.isBuffer(f.value));
  const id = fields.find((f) => f.field === 2 && Buffer.isBuffer(f.value));
  if (name && id && (id.value as Buffer).toString('latin1').startsWith('spotify:artist:')) {
    const n = (name.value as Buffer).toString('utf8').trim();
    if (n && !out.includes(n)) out.push(n);
    return out;
  }
  for (const f of fields)
    if (Buffer.isBuffer(f.value) && f.value.length > 2) artistsInMetadata(f.value, depth + 1, out);
  return out;
}

/** One play from the history file: the track id and when it started. */
export interface SpotifyPlay {
  track: string;
  at: string;
}

/** The plays in `list_player_play_history`: one message per play, track id and start time. */
export function parsePlayHistory(b: Buffer): SpotifyPlay[] {
  const plays: SpotifyPlay[] = [];
  for (const f of pbFields(b) ?? []) {
    if (f.field !== 1 || !Buffer.isBuffer(f.value)) continue;
    const entry = pbFields(f.value);
    if (!entry) continue;
    const t = entry.find((e) => e.field === 1 && Buffer.isBuffer(e.value));
    const track = t ? TRACK_URI.exec((t.value as Buffer).toString('latin1'))?.[0] : undefined;
    const when = entry.find((e) => e.field === 4 && Buffer.isBuffer(e.value));
    const secs = when ? pbFields(when.value as Buffer)?.find((e) => e.field === 1)?.value : null;
    if (!track || typeof secs !== 'number' || secs < 1e9) continue;
    plays.push({ track, at: new Date(secs * 1000).toISOString() });
  }
  return plays;
}

export interface SpotifyLocal {
  /** Accounts signed in on this Mac (folders, never names). */
  accounts: number;
  plays: SpotifyPlay[];
  /** Spotify's recently played index: track ids, no times. */
  recent: string[];
  /** Saved tracks: liked songs and the tracks of saved albums. */
  saved: string[];
  /** Playlists the app keeps on this Mac, followed ones included. */
  playlists: number;
  /** Track id to artist names, from the metadata cache. */
  artists: Map<string, string[]>;
}

export function emptySpotifyLocal(): SpotifyLocal {
  return { accounts: 0, plays: [], recent: [], saved: [], playlists: 0, artists: new Map() };
}

/** Reads the cache entries we use from one LevelDB folder's files. */
export function spotifyFromLevelDb(files: { name: string; data: Buffer }[], into: SpotifyLocal) {
  // The newest write of each key wins, and a deletion removes it, as LevelDB itself reads.
  const latest = new Map<string, { seq: number; live: boolean }>();
  const note = (key: string, live: boolean, seq: number) => {
    const was = latest.get(key);
    if (!was || seq > was.seq) latest.set(key, { seq, live });
  };
  let playlists = 0;
  const entry: LdbEntry = (key, value, seq) => {
    if (key.startsWith('!xmeta#cache#')) {
      const id = TRACK_URI.exec(key)?.[0];
      if (!id || !value || into.artists.has(id)) return;
      const names = artistsInMetadata(value);
      if (names.length) into.artists.set(id, names);
    } else if (/^!col#col(\.trk|\.albtrk)?#/.test(key) || key.startsWith('!rp#trk#')) {
      if (TRACK_URI.test(key)) note(key, value !== null, seq);
    } else if (key.startsWith('!pl#cinfo#') && key.includes('spotify:playlist:')) {
      if (value) playlists++;
    }
  };
  for (const f of files) {
    try {
      if (f.name.endsWith('.ldb')) readLdbTable(f.data, entry);
      else if (f.name.endsWith('.log')) readLdbLog(f.data, entry);
    } catch {
      // A file Spotify was rewriting as we copied it is skipped, not fatal.
    }
  }
  for (const [key, v] of latest) {
    if (!v.live) continue;
    const id = TRACK_URI.exec(key)?.[0];
    if (!id) continue;
    if (key.startsWith('!rp#')) into.recent.push(id);
    else into.saved.push(id);
  }
  into.playlists += playlists;
}

/** Copies a LevelDB folder's files into a temp folder (a clone where the disk allows), reads them, deletes the copy. */
async function readLevelDbCopy(dir: string): Promise<{ name: string; data: Buffer }[] | null> {
  const r = await list(dir);
  if (!r.ok) return null;
  const tmp = await mkdtemp(join(tmpdir(), 'uuli-ldb-'));
  try {
    const out: { name: string; data: Buffer }[] = [];
    for (const e of r.entries) {
      if (!/\.(ldb|log)$/.test(e.name)) continue;
      const target = join(tmp, e.name);
      try {
        await copyFile(join(dir, e.name), target, constants.COPYFILE_FICLONE);
        out.push({ name: e.name, data: await readFile(target) });
      } catch {
        // Spotify compacts while it runs; a file that vanished was merged into a newer one.
      }
    }
    return out;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export type SpotifyLocalRead =
  { ok: true; value: SpotifyLocal } | { ok: false; why: 'missing' | 'denied' };

/** Everything Spotify's cache on this Mac can say, for every account signed in here. */
export async function readSpotifyLocal(home: string): Promise<SpotifyLocalRead> {
  const users = await list(spotifyUsersDir(home));
  if (!users.ok) return { ok: false, why: users.reason === 'denied' ? 'denied' : 'missing' };
  const value = emptySpotifyLocal();
  for (const u of users.entries) {
    if (!u.isDirectory()) continue;
    const dir = join(spotifyUsersDir(home), u.name);
    const history = await readFile(join(dir, 'list_player_play_history')).catch(() => null);
    const files = await readLevelDbCopy(join(dir, 'primary.ldb'));
    if (!history && !files) continue;
    value.accounts++;
    if (history) value.plays.push(...parsePlayHistory(history));
    if (files) spotifyFromLevelDb(files, value);
  }
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// A Spotify data export ("Download your data" on spotify.com), in a picked folder.
//
// Two kinds exist. Account data has `StreamingHistory*.json` (the last year,
// minute times). Extended streaming history has `Streaming_History_Audio_*.json`
// (older exports: `endsong_*.json`), the whole account's life. Both arrive as
// `my_spotify_data.zip` or unpacked. We keep only time, milliseconds played and
// the artist, track, album, show and episode names; never the IP address,
// country, device or username fields that sit in the same rows.

export type ExportKind = 'account' | 'extended';

export function exportKindOf(name: string): ExportKind | null {
  const n = basename(name);
  if (/^StreamingHistory(_music|_podcast)?_?\d*\.json$/i.test(n)) return 'account';
  if (/^(Streaming_History_Audio_.*|endsong_\d+)\.json$/i.test(n)) return 'extended';
  return null;
}

export function isExportZip(name: string): boolean {
  return /^(my_spotify_data|spotify[ _-]?(account|extended|data)).*\.zip$/i.test(basename(name));
}

/** One stream: when it ended, how long it played, and what it was. */
export interface Stream {
  at: string;
  ms: number;
  artist: string;
  track: string;
  album: string;
  show: string;
  episode: string;
  kind: ExportKind;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Streams from one export file's JSON. Rows of any other shape are skipped. */
export function streamsFromJson(text: string): Stream[] {
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: Stream[] = [];
  for (const r of rows) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    if (typeof o.ts === 'string') {
      const at = new Date(o.ts);
      if (Number.isNaN(at.getTime())) continue;
      out.push({
        at: at.toISOString(),
        ms: Number(o.ms_played) || 0,
        artist: str(o.master_metadata_album_artist_name),
        track: str(o.master_metadata_track_name),
        album: str(o.master_metadata_album_album_name),
        show: str(o.episode_show_name),
        episode: str(o.episode_name),
        kind: 'extended'
      });
    } else if (typeof o.endTime === 'string') {
      // Account data gives "2024-05-01 13:45" in UTC.
      const at = new Date(o.endTime.replace(' ', 'T') + ':00Z');
      if (Number.isNaN(at.getTime())) continue;
      out.push({
        at: at.toISOString(),
        ms: Number(o.msPlayed) || 0,
        artist: str(o.artistName),
        track: str(o.trackName),
        album: '',
        show: str(o.podcastName),
        episode: str(o.episodeName),
        kind: 'account'
      });
    }
  }
  return out;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'Library', '.Trash']);
const EXPORT_DIR_HINT = /spotify|my_?data|streaming|account data/i;

/** Where an export lies: an unpacked JSON file, or a zip and the member inside it. */
export interface ExportFile {
  path: string;
  member?: string;
  kind: ExportKind;
}

/**
 * Finds export files in the picked folders: two levels everywhere, and deeper
 * inside folders whose names look like an export, so a large code folder costs
 * little. `spotlight` adds what Spotlight knows deeper down.
 */
export async function findSpotifyExports(
  folders: string[],
  spotlight = true
): Promise<ExportFile[]> {
  const files: ExportFile[] = [];
  const zips: string[] = [];
  const seen = new Set<string>();
  let budget = 5_000;
  const walk = async (dir: string, depth: number, hinted: boolean): Promise<void> => {
    if (budget-- <= 0) return;
    const r = await list(dir);
    if (!r.ok) return;
    for (const e of r.entries) {
      if (e.name.startsWith('.')) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || e.name.endsWith('.app')) continue;
        const hint = hinted || EXPORT_DIR_HINT.test(e.name);
        if (depth < 2 || (hint && depth < 6)) await walk(path, depth + 1, hint);
      } else if (e.isFile()) {
        if (seen.has(path)) continue;
        const kind = exportKindOf(e.name);
        if (kind) {
          seen.add(path);
          files.push({ path, kind });
        } else if (isExportZip(e.name)) {
          seen.add(path);
          zips.push(path);
        }
      }
    }
  };
  for (const f of folders) await walk(f, 0, EXPORT_DIR_HINT.test(basename(f)));
  if (spotlight && folders.length) {
    const r = await run(
      '/usr/bin/mdfind',
      [
        '-0',
        ...folders.flatMap((f) => ['-onlyin', f]),
        'kMDItemFSName == "my_spotify_data*.zip"c || kMDItemFSName == "StreamingHistory*.json"c || kMDItemFSName == "Streaming_History_Audio_*.json"c || kMDItemFSName == "endsong_*.json"c'
      ],
      { timeoutMs: 20_000 }
    );
    for (const path of r.ok ? r.stdout.split('\0').filter(Boolean) : []) {
      if (seen.has(path) || path.includes('/node_modules/')) continue;
      seen.add(path);
      const kind = exportKindOf(path);
      if (kind) files.push({ path, kind });
      else if (isExportZip(path)) zips.push(path);
    }
  }
  for (const zip of zips) {
    const r = await run('/usr/bin/unzip', ['-Z1', zip], { timeoutMs: 15_000 });
    if (!r.ok) continue;
    for (const member of r.stdout.split('\n').map((l) => l.trim())) {
      const kind = member && !member.startsWith('__MACOSX') ? exportKindOf(member) : null;
      if (kind) files.push({ path: zip, member, kind });
    }
  }
  return files;
}

/** One export file's text: read directly, or one member printed by unzip. */
async function exportText(f: ExportFile): Promise<string> {
  if (!f.member) return readFile(f.path, 'utf8').catch(() => '');
  // unzip treats member names as patterns; brackets would otherwise match a class.
  const member = f.member.replace(/[[\]*?\\]/g, '\\$&');
  const r = await run('/usr/bin/unzip', ['-p', f.path, member], {
    timeoutMs: 60_000,
    maxBuffer: 512 * 1024 * 1024
  });
  return r.ok ? r.stdout : '';
}

/**
 * Every stream across the export files, each counted once. When both kinds
 * are there, the extended history wins for the time it covers, and account
 * data only adds what came after it.
 */
export async function readSpotifyExport(files: ExportFile[]): Promise<Stream[]> {
  const all: Stream[] = [];
  for (const f of files) all.push(...streamsFromJson(await exportText(f)));
  let extendedEnd = '';
  for (const s of all) if (s.kind === 'extended' && s.at > extendedEnd) extendedEnd = s.at;
  const seen = new Set<string>();
  const out: Stream[] = [];
  for (const s of all) {
    if (s.kind === 'account' && extendedEnd && s.at <= extendedEnd) continue;
    const key = `${s.at}|${s.ms}|${s.track}|${s.episode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}
