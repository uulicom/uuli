// Reads one source into the log: events since its cursor pass the door, the cursor and read time
// are saved, gaps noted, and the processors run. Every source the core reads goes through here.
import type {
  AccessChoice,
  Missed,
  Processor,
  ReadContext,
  Source,
  SourceKind,
  UuliEvent
} from '@uuli/contract';
import { memory, type Memory } from '@uuli/memory';
import { admit } from '../core/door.ts';
import { readableNow } from '../folder-access.ts';
import { NO_HOME, readHome } from '../homes.ts';
import { inLogTurn, runProcessors, type CoreProcessor } from '../processors/run.ts';
import { timeRead } from '../timing.ts';
import { noteGaps } from './gaps.ts';

/** A source that can read again from a time, to bring back text the processors took out. */
export interface RereadSource extends Source {
  /**
   * The rows after `since` and the rows dated `from` on. When done it hands `covered` a check:
   * whether this read would have returned an event dated `from` to `ctx.now`, had it still held it.
   */
  readFrom(
    ctx: ReadContext,
    since: string | undefined,
    from: Date,
    covered: (covers: (event: UuliEvent) => boolean) => void
  ): AsyncIterable<UuliEvent>;
  /** Whether a read that ended at `cursor` has already seen `event`. */
  passed(cursor: string, event: UuliEvent): boolean;
}

/** A source whose cursor can move to the present, so what happened while paused stays out. */
export interface JumpableSource extends Source {
  /** The cursor a read made now would end at, never before `since`. */
  cursorNow(ctx: ReadContext, since: string): Promise<string>;
}

/**
 * A source that logs its whole window each read (the calendar), its events leaving the log after
 * the processors, so its entry keeps its last finished read.
 */
/** Kinds a window source logs to mark a whole read, not an event in it. */
export const READ_MARKS: readonly string[] = ['calendar-read'];

export interface WindowSource extends Source {
  rereadsWindow: true;
}

/** 'partial': the read finished but named parts it left unread, so it may end nothing. */
type ReadPhase = 'done' | 'partial' | 'error';

/** A window source's last finished read: when, and how many events the door wrote. */
type WindowRead = { at: string; events: number };

/** One source's entry in the `sources` setting. A failed read changes none of it. */
type SourceEntry = {
  cursor?: string;
  window?: WindowRead;
  firstRead?: string;
};

type ReadOptions = {
  now: Date;
  /** What runs over the log after the read. Passed in, so this file imports no processor. */
  processors: (Processor | CoreProcessor)[];
  /** The scanner can use admitted rows while processors build the list and passages. */
  onRead?: (read: Read) => void;
};

export type Read = { admitted: number; phase: ReadPhase; events: UuliEvent[]; missed: Missed[] };

const SETTING = 'sources';

/**
 * When each scan kind last finished a read (Settings' "last read"). Writers run concurrently, so
 * each writes only its own kind, in one statement.
 */
const LAST_READ = 'last-read';

/**
 * Reads `source` since its cursor through the door. With `from`, re-reads rows dated `from` on:
 * logged ones get their text back, unlogged ones at or before the cursor stay out (a breather's
 * messages are never logged). Logged events the re-read no longer returns go to the processors as
 * unreturned. A read that names a missed part ends 'partial'. The first finished read that sets a
 * cursor is the source's first read, even with no rows. A source that throws changes nothing.
 * Returns the events the door wrote or refreshed.
 */
export async function readSource(
  source: RereadSource,
  opts: ReadOptions & { from?: Date }
): Promise<Read>;
export async function readSource(source: Source, opts: ReadOptions): Promise<Read>;
export async function readSource(
  source: Source | RereadSource,
  opts: ReadOptions & { from?: Date }
): Promise<Read> {
  const mem = await memory();
  const since = (await entries(mem))[source.id]?.cursor;
  let cursor = since;
  let setCursor = false;
  const missed: Missed[] = [];
  const ctx = await contextFor(mem, source.id, opts.now, {
    cursor: (next) => {
      cursor = next;
      setCursor = true;
    },
    missed: (m) => missed.push(m)
  });
  const at = opts.now.toISOString();
  let read: { admitted: number; written: UuliEvent[] };
  let unreturned: Set<string> | undefined;
  try {
    const reread = 'readFrom' in source && opts.from ? { source, from: opts.from } : null;
    // An object, so the check set from inside the read keeps its type here.
    const reached: { covers?: (event: UuliEvent) => boolean } = {};
    const events: UuliEvent[] = [];
    const rows = reread
      ? reread.source.readFrom(ctx, since, reread.from, (covers) => (reached.covers = covers))
      : source.read(ctx, since);
    for await (const e of rows) events.push(e);
    // In the log's turn, or a Forget between the check and the write would see its message return.
    read = await inLogTurn(async () =>
      admit(
        source,
        reread && since !== undefined
          ? await leaveOutUnlogged(mem, reread.source, since, events)
          : events
      )
    );
    if (reread && reached.covers)
      unreturned = await notReturned(mem, source.id, {
        from: reread.from,
        now: opts.now,
        covers: reached.covers,
        written: read.written
      });
  } catch (e) {
    console.error(`uuli: source ${source.id} failed`, e);
    return { admitted: 0, phase: 'error', events: [], missed: [] };
  }
  // A read's own mark (`calendar-read`) is no event of the window.
  const window =
    'rereadsWindow' in source
      ? { at, events: read.written.filter((e) => !READ_MARKS.includes(e.kind)).length }
      : undefined;
  // Saved before the processors run, so the list's cut-off already reads it on a first read.
  await updateEntry(source.id, (old) => {
    const firstRead = old?.firstRead ?? (setCursor ? at : undefined);
    return { cursor, window, ...(firstRead ? { firstRead } : {}) };
  });
  const kind = kindOf(source.id);
  const finished = new Date();
  await noteRead(kind, finished);
  await noteGaps(kind, finished.toISOString(), missed);
  const result: Read = {
    admitted: read.admitted,
    phase: missed.length ? 'partial' : 'done',
    events: read.written,
    missed
  };
  opts.onRead?.(result);
  await timeRead('processors.run', () =>
    runProcessors(opts.processors, { now: opts.now, unreturned })
  );
  return result;
}

/** Moves a source's cursor to the present. A source with no cursor keeps none. */
export async function jumpSource(source: JumpableSource, opts: { now: Date }): Promise<void> {
  const mem = await memory();
  const since = (await entries(mem))[source.id]?.cursor;
  if (since === undefined) return;
  // A jump reads no rows, so there is nothing for it to miss.
  const ctx = await contextFor(mem, source.id, opts.now, { cursor: () => {}, missed: () => {} });
  const cursor = await source.cursorNow(ctx, since);
  // An entry Forget removed meanwhile stays removed.
  await updateEntry(source.id, (old) => old && { ...old, cursor });
}

/**
 * When the source's first finished read ran: the list's anchor for messages already there when
 * Uuli started. Null before it, and after a Forget of its kind until the next read.
 */
export async function firstReadAt(sourceId: string): Promise<Date | null> {
  const first = (await entries(await memory()))[sourceId]?.firstRead;
  return first ? new Date(first) : null;
}

/** A window source's last finished read, or null when it has none since it was last forgotten. */
export async function lastWindowRead(source: WindowSource): Promise<WindowRead | null> {
  return (await entries(await memory()))[source.id]?.window ?? null;
}

/** Records that a scan kind finished a read at `at`. The later time wins, never moving back. */
export async function noteRead(kind: string, at: Date): Promise<void> {
  await (await memory()).keepLaterTime(LAST_READ, kind, at.toISOString());
}

/** When each scan kind last finished a read; a kind forgotten since, or never read, has none. */
export async function lastReads(): Promise<Partial<Record<string, string | null>>> {
  return (await (await memory()).getSetting<Record<string, string | null>>(LAST_READ)) ?? {};
}

/** Forgets when a scan kind was last read, so its row says nothing was read until it is again. */
export async function forgetLastRead(kind: SourceKind): Promise<void> {
  await (await memory()).mergeSetting(LAST_READ, { [kind]: null });
}

/** Forgets the first read of a scan kind's sources. The cursor stays, so the next read is first. */
export async function forgetFirstRead(kind: SourceKind): Promise<void> {
  const ids = Object.keys(await entries(await memory())).filter((id) => kindOf(id) === kind);
  for (const id of ids) await updateEntry(id, (old) => old && { ...old, firstRead: undefined });
}

/** Forgets a window source's last read, so its row counts nothing until the next read. */
export async function forgetWindowRead(source: WindowSource): Promise<void> {
  await updateEntry(source.id, (old) => old && { ...old, window: undefined });
}

/** Of a re-read's events: those after the cursor, and those at or before it the log holds. */
async function leaveOutUnlogged(
  mem: Memory,
  source: RereadSource,
  since: string,
  events: UuliEvent[]
): Promise<UuliEvent[]> {
  const seen = events.filter((e) => source.passed(since, e));
  const logged = await mem.loggedIds(seen.map((e) => e.id));
  return events.filter((e) => !source.passed(since, e) || logged.has(e.id));
}

/** Logged events dated `from` to `now` that a re-read covered and did not write back. */
async function notReturned(
  mem: Memory,
  id: string,
  reread: { from: Date; now: Date; covers: (event: UuliEvent) => boolean; written: UuliEvent[] }
): Promise<Set<string>> {
  const back = new Set(reread.written.map((e) => e.id));
  const lost = new Set<string>();
  for await (const page of mem.eventPages({
    sources: [id],
    from: reread.from.toISOString(),
    to: reread.now.toISOString()
  })) {
    for (const e of page) if (!back.has(e.id) && reread.covers(e)) lost.add(e.id);
  }
  return lost;
}

/** A live reader belongs to the scan kind its id starts with: `apps.front` is a read of `apps`. */
function kindOf(sourceId: string): string {
  return sourceId.split('.')[0];
}

async function entries(mem: Memory): Promise<Record<string, SourceEntry>> {
  return (await mem.getSetting<Record<string, SourceEntry>>(SETTING)) ?? {};
}

/** What a source is handed: home, folders, the user's yeses, the clock, and its report hooks. */
async function contextFor(
  mem: Memory,
  id: string,
  now: Date,
  says: { cursor: (next: string) => void; missed: (m: Missed) => void }
): Promise<ReadContext> {
  const access = await mem.getSetting<AccessChoice>('access');
  // The deep switches win where both name one: they are the ones Settings sets.
  const yeses = Object.entries({ ...access?.sources, ...access?.deep }).filter(
    (kv): kv is [string, boolean] => typeof kv[1] === 'boolean'
  );
  return {
    home: readHome() ?? NO_HOME,
    // A read on its own clock never opens a guarded folder macOS has not allowed, so it asks nothing.
    folders: await readableNow(access?.folders ?? []),
    now,
    switches: Object.fromEntries(yeses),
    cursor: says.cursor,
    log: (line) => console.log(`uuli: ${id}: ${line}`),
    missed: (part, why) => says.missed({ part, why })
  };
}

// Saves run one at a time (each rewrites the whole setting), on globalThis to survive a dev reload.
const g = globalThis as unknown as { uuliSourcesSave?: Promise<unknown> };

/** Saves one source's entry from its current one; `change` returning undefined saves nothing. */
function updateEntry(
  id: string,
  change: (old: SourceEntry | undefined) => SourceEntry | undefined
): Promise<void> {
  const next = (g.uuliSourcesSave ?? Promise.resolve()).then(async () => {
    const mem = await memory();
    const all = await entries(mem);
    const entry = change(all[id]);
    if (entry) await mem.setSetting(SETTING, { ...all, [id]: entry });
  });
  // The chain only orders saves; each caller gets its own save's failure.
  g.uuliSourcesSave = next.catch(() => {});
  return next;
}
