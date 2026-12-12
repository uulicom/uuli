// A chat's read tool refused only because the folder is not one Uuli reads yet, or is set to
// titles and dates only: the answer offers it, "Let Uuli read <folder>?", and one press adds it the
// way Settings would and asks again. Never a place a hard rule keeps out: Library, a dot-folder, a
// key or secrets file, Uuli's own data, a system folder or another person's home folder.
// docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md
import { realpathSync, statSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { os } from '@uuli/platform';
import { READ_ASKS_MAX, type ReadAsk } from '#lib/chats/read-asks.ts';
import { setTitlesOnly } from '../folder-modes.ts';
import { isScratchCopy, readHome } from '../homes.ts';
import type { LiveRead } from './lines.ts';
import { check, expand, REFUSED, refusalOf, shown, titlesOnlyAt } from './scope.ts';
import type { LiveTurn } from './turn.ts';

/** Top folders of the Mac's own disk that hold the system and apps, never offered. */
const SYSTEM = new Set([
  'Applications',
  'Library',
  'System',
  'bin',
  'cores',
  'dev',
  'etc',
  'opt',
  'private',
  'sbin',
  'tmp',
  'usr',
  'var'
]);

/** The real path, or null when nothing is there. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Whether a folder outside the home may be offered: a folder on another drive (`/Volumes/<drive>`
 * and below), `/Users/Shared`, or a folder of its own at the disk's top level. Never the disk
 * itself, a system folder, `/Volumes` itself, another person's home folder or a hidden folder.
 */
export function offerable(folder: string, homeReal: string): boolean {
  if (refusalOf(folder, homeReal)) return false;
  const parts = folder.split(sep).filter(Boolean);
  const [top, next] = parts;
  if (!top || SYSTEM.has(top)) return false;
  // A hidden folder anywhere on the way, as in the home: where keys and logins live.
  if (parts.some((p) => p.startsWith('.'))) return false;
  if (top === 'Volumes') return parts.length >= 2;
  if (top === 'Users') return next === 'Shared';
  return true;
}

/**
 * The folder to offer for `asked`, or null. `opens` is true for a tool that opens a file's text,
 * the only kind a titles-only folder refuses. Mac only, and never in a copy that reads no picked
 * folder of the owner's.
 */
export function offerFor(
  asked: string,
  access: AccessChoice | null,
  opens: boolean
): ReadAsk | null {
  if (os !== 'darwin' || isScratchCopy() || process.env.UULI_SCAN_HOME) return null;
  return offerIn(asked, access, opens);
}

/** `offerFor` in any copy: tests reach it on an invented home. */
export function offerIn(
  asked: string,
  access: AccessChoice | null,
  opens: boolean
): ReadAsk | null {
  const home = readHome();
  if (!home) return null;
  const c = check(asked, access);
  if (c.ok) {
    if (!opens || !titlesOnlyAt(c.path, access)) return null;
    // The saved entry, as Settings keeps it, so the same switch turns it back.
    const saved = (access?.titlesOnly ?? []).find((f) => {
      const r = realOrNull(expand(f, home));
      return r !== null && (c.path === r || c.path.startsWith(r + sep));
    });
    return saved
      ? { path: saved, shown: shown(realOrNull(expand(saved, home))!, home), kind: 'titles' }
      : null;
  }
  if (c.why !== 'outside') return null;
  const homeReal = realOrNull(home) ?? resolve(home);
  // Only a place that is there: a file's own folder, or the folder asked for.
  const at = realOrNull(resolve(expand(asked, home)));
  if (!at) return null;
  const folder = statSync(at, { throwIfNoEntry: false })?.isDirectory() ? at : dirname(at);
  if (!offerable(folder, homeReal)) return null;
  return { path: folder, shown: shown(folder, home), kind: 'outside' };
}

/** A titles-only refusal, without the way to Settings. */
const TITLES_ONLY =
  'That folder is set to titles and dates only: Uuli lists its files by name and date but never opens them.';

/** What the AI is told when the user now sees the offer. */
export const offeredLine = (where: string) =>
  `Under your answer the user now sees "Let Uuli read ${where}?" with a button that adds it and asks again. Say that, in one sentence; do not send them to Settings.`;

const offered = new WeakMap<LiveTurn, ReadAsk[]>();

/**
 * Runs one read tool, and when it was refused for a folder Uuli could read with the user's yes,
 * keeps the offer on the turn and tells the AI the user sees it.
 */
export async function withReadOffer(
  turn: LiveTurn,
  asked: string,
  opens: boolean,
  read: () => Promise<LiveRead>
): Promise<LiveRead> {
  const got = await read();
  if (got.lines.length) return got;
  const ask = offerFor(asked, turn.access, opens);
  if (!ask) return got;
  const kept = offered.get(turn) ?? [];
  if (!kept.some((k) => k.path === ask.path) && kept.length < READ_ASKS_MAX)
    offered.set(turn, [...kept, ask]);
  // The refusal's own pointer to Settings gives way to the offer the user now sees.
  const notes = got.notes.map((n) => (n === REFUSED.titles ? TITLES_ONLY : n));
  return { ...got, notes: [...notes, offeredLine(ask.shown)] };
}

/** The folders a turn offered, in the order its tools met them. */
export const readAsksOf = (turn: object | null | undefined): ReadAsk[] =>
  (turn && offered.get(turn as LiveTurn)) ?? [];

/**
 * The user's Yes: a folder not picked joins the picked folders, as Settings would add it; a
 * titles-only folder is read again in full. Checked again here, never trusted from the page.
 */
export async function addReadFolder(
  ask: Pick<ReadAsk, 'path' | 'kind'>
): Promise<{ ok: true } | { ok: false; message: string }> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (ask.kind === 'titles') {
    const done = await setTitlesOnly(ask.path, false);
    return done.ok ? { ok: true } : { ok: false, message: 'That folder is not one you picked.' };
  }
  const again = offerFor(ask.path, access, false);
  if (!again || again.kind !== 'outside' || again.path !== ask.path)
    return { ok: false, message: 'Uuli cannot add that folder.' };
  const folders = access?.folders ?? [];
  // Only this field, so a save of another switch at the same moment is never written over.
  if (!folders.includes(ask.path))
    await mem.mergeSetting('access', { folders: [...folders, ask.path] });
  return { ok: true };
}
