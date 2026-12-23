// Files changed in the picked folders, read every two minutes while the watcher collects: from
// Spotlight on the Mac, elsewhere `watch/file-events.ts`. Names and places only, never contents,
// Uuli's own folders or the system's app data.
import { basename, sep } from 'node:path';
import type { Missed, ReadContext, UuliEvent } from '@uuli/contract';
import { runFile } from '@uuli/funnel';
import { available, os } from '@uuli/platform';
import { neverNoted, within } from '../watch/changed.ts';
import { changedOffMac, stopFileNotices } from '../watch/file-events.ts';
import type { DayKind } from '../processors/moments.ts';
import { nowOrLater } from './jump.ts';
import type { JumpableSource } from './read.ts';

const SOURCE_ID = 'files.changes';
const EVERY_MINUTES = 2;
/** Spotlight's answer per folder is cut here, so one busy folder cannot flood the day. */
const PER_FOLDER = 80;

/**
 * An instant for Spotlight's `$time.iso`, rounded down to the second: Spotlight misreads
 * fractions. Earlier, never later, so a re-read beats a skip.
 */
const toSecond = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();

/** Files changed in the picked folders from `since` to `now`, and the folders read in part. */
async function changedFiles(
  folders: string[],
  since: Date,
  now: Date,
  exec: typeof runFile
): Promise<{ paths: string[]; missed: Missed[] }> {
  const paths: string[] = [];
  const missed: Missed[] = [];
  if (!available('watch-files')) return { paths, missed };
  if (os !== 'darwin') {
    const changed = await changedOffMac(folders, since);
    return { paths: changed.filter((f) => new Date(f.at) <= now).map((f) => f.path), missed };
  }
  const never = neverNoted();
  for (const folder of folders) {
    const r = await exec(
      '/usr/bin/mdfind',
      [
        '-onlyin',
        folder,
        // The upper bound keeps a read for a past moment from noting a later change.
        `kMDItemFSContentChangeDate >= $time.iso(${toSecond(since)}) && kMDItemFSContentChangeDate <= $time.iso(${toSecond(now)}) && kMDItemContentType != public.folder`
      ],
      { timeoutMs: 15_000 }
    );
    if (!r.ok) {
      missed.push({ part: folder, why: r.timedOut ? 'timeout' : 'unreadable' });
      continue;
    }
    const found = r.stdout.split('\n').filter(Boolean);
    // Spotlight answers in no order of time, so a cut folder cannot hold the cursor: it is a gap.
    if (found.length > PER_FOLDER) missed.push({ part: folder, why: 'cap' });
    for (const p of found.slice(0, PER_FOLDER)) {
      if (
        /\/(\.|node_modules\/|\.git\/|Library\/|target\/|dist\/|build\/)/.test(
          p.slice(folder.length)
        ) ||
        within(p, never)
      )
        continue;
      paths.push(p);
    }
  }
  return { paths, missed };
}

/** `/Users/sam/Documents/plan.md` to `~/Documents/plan.md`, with `/` on every system. */
function underHome(path: string, home: string): string {
  return path.startsWith(home + sep) || path.startsWith(home + '/')
    ? '~' + path.slice(home.length).replaceAll('\\', '/')
    : path;
}

/** The files source over a process runner. `exec` is for tests: it fakes Spotlight's output. */
export function filesSourceWith(exec: typeof runFile) {
  return {
    id: SOURCE_ID,
    reads: 'The names of files that change in the places you picked',
    runs: { everyMinutes: EVERY_MINUTES },
    async *read(ctx: ReadContext, since?: string): AsyncIterable<UuliEvent> {
      // Off: the folder watchers (Windows) close too, until files are read again.
      if (
        !ctx.folders.length ||
        (os === 'linux' ? ctx.switches.files !== true : ctx.switches.files === false)
      ) {
        stopFileNotices();
        return;
      }
      // No cursor: from this read's own moment, with no look back.
      const from = since ? new Date(since) : ctx.now;
      const at = ctx.now.toISOString();
      const changed = await changedFiles(ctx.folders, from, ctx.now, exec);
      for (const path of changed.paths) {
        const where = underHome(path, ctx.home);
        yield {
          id: `${SOURCE_ID}:${where}:${at.slice(0, 13)}`,
          at,
          seen: at,
          source: SOURCE_ID,
          kind: 'file' satisfies DayKind,
          // The path is a handle, not body: the door's secret check would read it as a random
          // run and keep real files out. The user's rules still read the path.
          handles: [where],
          body: { name: basename(path) }
        };
      }
      for (const m of changed.missed) ctx.missed(m.part, m.why);
      // A folder Spotlight could not answer holds the one cursor back, so the next read asks again.
      const failed = changed.missed.some((m) => m.why !== 'cap');
      ctx.cursor(failed ? (since ?? at) : at);
    },
    cursorNow: nowOrLater
  } satisfies JumpableSource;
}

export const filesSource = filesSourceWith(runFile);
