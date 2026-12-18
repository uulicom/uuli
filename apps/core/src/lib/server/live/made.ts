// What a chat changed on this Mac, for Settings' "What Uuli changed": each answer's change set that
// changed something (a file made, edited, moved or deleted, a command, a commit) and each tool Uuli
// installed, newest first, with Undo. Changes still waiting for Apply changed nothing yet and stay
// on their card in the chat. List changes are on Your list, with their own Undo.
// Decision: docs/decisions/2026-12-07_uuli-writes-on-the-mac.md, "What Uuli changed".
import { basename, dirname } from 'node:path';
import { shownTitle } from '../chat-privacy.ts';
import { allSets, type ChangeSet, type Item } from './changes.ts';
import { installsMade, installView } from './installs.ts';

/** One row of "What Uuli changed" that a chat made. */
export interface ChatChange {
  /** The set's id, or the install's. */
  id: string;
  kind: 'files' | 'install';
  at: string;
  /** "Made Wednesday blocks.ics", "Changed 3 files", "Installed ffmpeg". */
  title: string;
  /** Where, as the user writes it: "~/Downloads", or the package manager. */
  where: string;
  /** The chat it came from, for its link, and its title as lists show it. */
  chat: string;
  chatTitle: string | null;
  /** Every change undone, some (the count back), or none. */
  undone: boolean;
  undoneCount: number;
  count: number;
}

/** What one item did, in a few words. */
function itemWords(i: Item): string {
  const name = i.doc?.name ?? basename(i.toShown ?? i.shown);
  switch (i.kind) {
    case 'create':
      return `Made ${name}`;
    case 'write':
      return i.base == null ? `Made ${name}` : `Changed ${name}`;
    case 'edit':
      return `Changed ${name}`;
    case 'delete':
      return `Deleted ${basename(i.shown)}`;
    case 'move':
      return dirname(i.shown) === dirname(i.toShown ?? i.shown)
        ? `Renamed ${basename(i.shown)} to ${name}`
        : `Moved ${basename(i.shown)}`;
    case 'command':
    case 'check':
      return `Ran ${i.command ?? 'a command'}`;
    case 'commit':
      return 'Made a commit';
  }
}

/** A set's row: its first change named, and how many more. */
function setRow(set: ChangeSet, title: string | null): ChatChange | null {
  // Only what reached the Mac: applied, or applied and undone since.
  const done = set.items.filter(
    (i) =>
      (i.state === 'applied' || i.state === 'undone') &&
      ((i.kind !== 'command' && i.kind !== 'check') || !!i.changed?.length)
  );
  if (!done.length) return null;
  const back = done.filter((i) => i.state === 'undone').length;
  const where = [...new Set(done.map((i) => dirname(i.toShown ?? i.shown)))];
  return {
    id: set.id,
    kind: 'files',
    at: set.at,
    title:
      done.length === 1 ? itemWords(done[0]) : `${itemWords(done[0])} and ${done.length - 1} more`,
    where: where.length === 1 ? where[0] : 'more than one folder',
    chat: set.chat,
    chatTitle: title,
    undone: back === done.length,
    undoneCount: back,
    count: done.length
  };
}

/** Every change a chat made on this Mac, newest first. Never throws: a set it cannot read is left out. */
export async function chatChanges(): Promise<ChatChange[]> {
  const titles = new Map<string, string | null>();
  const titleOf = async (chat: string) => {
    if (!titles.has(chat)) titles.set(chat, await shownTitle(chat).catch(() => null));
    return titles.get(chat) ?? null;
  };
  const out: ChatChange[] = [];
  for (const set of allSets()) {
    const row = setRow(set, await titleOf(set.chat));
    if (row) out.push(row);
  }
  for (const i of installsMade()) {
    const v = installView(i);
    out.push({
      id: i.id,
      kind: 'install',
      at: i.installed ?? i.at,
      title: `Installed ${i.name}`,
      where: v.manager,
      chat: i.chat,
      chatTitle: await titleOf(i.chat),
      undone: i.state === 'uninstalled',
      undoneCount: i.state === 'uninstalled' ? 1 : 0,
      count: 1
    });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
