// Time in apps from Biome's ScreenTime.AppUsage stream (about four weeks, active use only). The
// front-app stream (App.InFocus) is never read: a Mac left on keeps an app "in focus" for hours
// with nobody there. With Screen Time off there is no AppUsage, and app time says so.
// macOS guards the folder, so it is read only with Full Disk Access; a refused read is a quiet skip.
//
// The files are Apple's SEGB format, which Apple does not document. What this reader relies on,
// checked against macOS 26:
// - A 32-byte header: "SEGB", then the record count (u32, little-endian).
// - Records from byte 32: an 8-byte header, then a protobuf body; each starts on a 4-byte boundary.
// - An index at the end of the file, 16 bytes per record, newest first: where the record ends
//   (u32, counted from byte 32), its state (u32, 1 is a live record) and a time (f64).
// - ScreenTime.AppUsage's body: field 1 is 1 when use began and 0 when it ended, field 2 the time
//   (f64, seconds since 1970), field 3 the bundle id.
// Anything that does not look like this is skipped, never guessed at.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CopyResult } from '../util/sqlite.ts';

export const biomeUsageDir = (home: string) =>
  join(home, 'Library', 'Biome', 'streams', 'restricted', 'ScreenTime.AppUsage', 'local');

/** Use of one app beginning or ending. */
export interface FocusEvent {
  /** Milliseconds since 1970. */
  at: number;
  /** True when use began, false when it ended. */
  starting: boolean;
  bundleId: string;
}

/** One stretch an app spent in front. Times are milliseconds since 1970. */
export interface FocusSpan {
  bundleId: string;
  start: number;
  end: number;
}

/**
 * The lock screen and the screen saver take the front while the user is away. They are time
 * away, never an app the user was in. Bundle ids from Biome, names from the watcher.
 */
const AWAY = new Set([
  'com.apple.loginwindow',
  'loginwindow',
  'com.apple.screensaver.engine',
  'screensaverengine'
]);

export function isAway(idOrName: string | null | undefined): boolean {
  return AWAY.has(
    String(idOrName ?? '')
      .trim()
      .toLowerCase()
  );
}

const HEADER = 32;
const ENTRY = 16;

/** The bodies of a SEGB file's live records, oldest first. [] when the file is not SEGB. */
export function segbRecords(buf: Uint8Array): Uint8Array[] {
  if (buf.length < HEADER) return [];
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) !== 'SEGB') return [];
  const count = view.getUint32(4, true);
  const index = buf.length - count * ENTRY;
  if (count === 0 || index < HEADER) return [];
  const out: Uint8Array[] = [];
  let start = HEADER;
  // The index is newest first; records sit in the file oldest first.
  for (let k = count - 1; k >= 0; k--) {
    const end = HEADER + view.getUint32(index + k * ENTRY, true);
    const state = view.getUint32(index + k * ENTRY + 4, true);
    if (end < start + 8 || end > index) break;
    if (state === 1) out.push(buf.subarray(start + 8, end));
    start = (end + 3) & ~3;
  }
  return out;
}

function varint(b: Uint8Array, i: number): [number, number] {
  let v = 0;
  let mul = 1;
  for (let n = 0; n < 10 && i < b.length; n++) {
    const x = b[i++];
    v += (x & 0x7f) * mul;
    if (x < 0x80) return [v, i];
    mul *= 128;
  }
  throw new Error('bad varint');
}

/** Where an AppUsage body keeps starting, the time (seconds since 1970) and the bundle id. */
const FIELDS = { starting: 1, time: 2, bundle: 3 };

/** One ScreenTime.AppUsage record's body as use beginning or ending, or null. */
export function usageEvent(body: Uint8Array): FocusEvent | null {
  const f = FIELDS;
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  // A zero may be left out of a protobuf body, so starting defaults to false.
  let starting = false;
  let seconds: number | null = null;
  let bundleId: string | null = null;
  try {
    let i = 0;
    while (i < body.length) {
      const [key, next] = varint(body, i);
      i = next;
      const field = Math.floor(key / 8);
      const wire = key & 7;
      if (wire === 0) {
        const [v, n] = varint(body, i);
        i = n;
        if (field === f.starting) starting = v === 1;
      } else if (wire === 1) {
        if (i + 8 > body.length) return null;
        if (field === f.time) seconds = view.getFloat64(i, true);
        i += 8;
      } else if (wire === 2) {
        const [len, n] = varint(body, i);
        i = n;
        if (i + len > body.length) return null;
        if (field === f.bundle) bundleId = new TextDecoder().decode(body.subarray(i, i + len));
        i += len;
      } else if (wire === 5) i += 4;
      else return null;
    }
  } catch {
    return null;
  }
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0 || !bundleId) return null;
  return { at: Math.round(seconds * 1000), starting, bundleId };
}

/**
 * Pairs each "came to the front" with its "left", in time order. A start with no end closes when
 * the next app starts; the app still in front at the end runs to `now`.
 */
export function focusSpans(events: FocusEvent[], now: number): FocusSpan[] {
  const sorted = [...events].sort((a, b) => a.at - b.at || Number(a.starting) - Number(b.starting));
  const out: FocusSpan[] = [];
  let open: { bundleId: string; start: number } | null = null;
  for (const e of sorted) {
    if (e.starting) {
      if (open && e.at > open.start) out.push({ ...open, end: e.at });
      open = { bundleId: e.bundleId, start: e.at };
    } else if (open && open.bundleId === e.bundleId) {
      if (e.at > open.start) out.push({ ...open, end: e.at });
      open = null;
    }
  }
  if (open && now > open.start) out.push({ ...open, end: now });
  return out;
}

/** Every event in AppUsage's numbered files, or why the folder could not be read. */
async function readUsage(home: string): Promise<CopyResult<FocusEvent[]>> {
  const dir = biomeUsageDir(home);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return {
      ok: false,
      reason:
        code === 'EPERM' || code === 'EACCES' ? 'denied' : code === 'ENOENT' ? 'missing' : 'other'
    };
  }
  const events: FocusEvent[] = [];
  for (const name of names.filter((n) => /^\d+$/.test(n)).sort()) {
    let buf: Buffer;
    try {
      buf = await readFile(join(dir, name));
    } catch {
      continue;
    }
    for (const body of segbRecords(buf)) {
      const e = usageEvent(body);
      if (e) events.push(e);
    }
  }
  return { ok: true, value: events };
}

/**
 * Screen Time's stretches of active use, oldest first, never the front app. `ok: false` with
 * 'denied' means no Full Disk Access; 'missing' means no AppUsage stream (Screen Time is off).
 */
export async function readBiomeUsage(home: string, now: Date): Promise<CopyResult<FocusSpan[]>> {
  const usage = await readUsage(home);
  return usage.ok ? { ok: true, value: focusSpans(usage.value, now.getTime()) } : usage;
}
