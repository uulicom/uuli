// "What Uuli changed" as one list: Organize's moves and saved drafts from the journal, and what a
// chat changed (files made, edited, moved or deleted, commands, commits, tools installed), newest
// first. Plain TypeScript, so a test reads the order and words without rendering.
import type { JournalBatch } from '#lib/organize/types.ts';
import type { ChatChange } from '#lib/server/live/made.ts';

export type ChangedRow =
  | { from: 'journal'; id: string; at: string; batch: JournalBatch }
  | { from: 'chat'; id: string; at: string; change: ChatChange };

/** Both lists as one, newest first. */
export function changedRows(batches: JournalBatch[], changes: ChatChange[]): ChangedRow[] {
  return [
    ...batches.map((b) => ({ from: 'journal' as const, id: `j:${b.id}`, at: b.at, batch: b })),
    ...changes.map((c) => ({ from: 'chat' as const, id: `c:${c.id}`, at: c.at, change: c }))
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The line under a chat's row: where, and the chat it came from. */
export function chatRowLine(c: ChatChange): string {
  return [c.where, c.chatTitle ? `from the chat ${c.chatTitle}` : 'from a chat'].join(' · ');
}

/** What a chat row's Undo says it does. */
export const chatUndoLabel = (c: ChatChange): string =>
  c.kind === 'install' ? 'Uninstall' : 'Undo';
