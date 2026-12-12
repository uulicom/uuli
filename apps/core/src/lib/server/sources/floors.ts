// What the old watcher and writing collector had read when the update's one-time reset ran
// (`RESET_FLOORS`, by `core-swap-reset` in `packages/memory/src/once.ts`). What sits at or below a
// floor was read before the update, or skipped in a breather, and never reaches the Day, the list
// or the writing study again. Each floor is a cursor in its source's format.
//
// Read only by the moments, commitments and writing processors, the visits source's first read,
// and `setWatch`. With no floor, each behaves as on a fresh install.
import type { UuliEvent } from '@uuli/contract';
import { memory, RESET_FLOORS } from '@uuli/memory';
import { NO_HOME, readHome } from '../homes.ts';
import { inLogTurn } from '../processors/run.ts';
import { messagesSource, newestCursor } from './messages.ts';

/** Who had read: the watcher (the Day and the list) or the writing collector. */
type Reader = 'watch' | 'writing';

/** A reader's floors by new source id. The ids are also in the once step's SQL. */
type ReaderFloors = { messages?: string; 'browser.visits'?: string };

type Floors = Partial<Record<Reader, ReaderFloors>>;

const READERS: Reader[] = ['watch', 'writing'];

/** The setting, checked: it comes back as JSON, so only string cursors are kept. */
async function floors(): Promise<Floors> {
  const saved = await (await memory()).getSetting<unknown>(RESET_FLOORS);
  const out: Floors = {};
  if (!saved || typeof saved !== 'object') return out;
  for (const reader of READERS) {
    const raw = (saved as Record<string, unknown>)[reader];
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const kept: ReaderFloors = {};
    if (typeof r.messages === 'string') kept.messages = r.messages;
    if (typeof r['browser.visits'] === 'string') kept['browser.visits'] = r['browser.visits'];
    out[reader] = kept;
  }
  return out;
}

async function saveFloors(next: Floors): Promise<void> {
  await (await memory()).setSetting(RESET_FLOORS, next);
}

/** Whether the old `reader` had read or skipped this message before the update. */
export async function readBeforeUpdate(reader: Reader): Promise<(event: UuliEvent) => boolean> {
  const floor = (await floors())[reader]?.messages;
  return (event) => floor !== undefined && messagesSource.passed(floor, event);
}

/** The time the old watcher had read visits to, or null when it never read them. */
export async function visitsFloor(): Promise<Date | null> {
  const at = (await floors()).watch?.['browser.visits'];
  const date = at === undefined ? null : new Date(at);
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/**
 * Moves the old watcher's floors to now, if it had read at least once, so a breather spanning the
 * update stays out. A database that cannot be read keeps its floor.
 */
export function raiseWatchFloors(now: Date): Promise<void> {
  // In the log's turn, like `dropWritingFloor`: each rewrites the whole setting.
  return inLogTurn(async () => {
    const all = await floors();
    const watch = all.watch;
    if (!watch || Object.keys(watch).length === 0) return;
    const was = watch['browser.visits'];
    const at = now.toISOString();
    await saveFloors({
      ...all,
      watch: {
        messages: await newestCursor(readHome() ?? NO_HOME, watch.messages),
        'browser.visits': was && was > at ? was : at
      }
    });
  });
}

/**
 * Drops the writing floor, so turning the study on again reads a year of sent lines. The caller
 * holds the log's turn (`forgetState` does).
 */
export async function dropWritingFloor(): Promise<void> {
  const { writing, ...rest } = await floors();
  if (writing) await saveFloors(rest);
}
